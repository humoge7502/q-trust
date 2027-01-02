import { Worker } from "node:worker_threads";
import type { PqcBenchmarkReport, PqcVerifyDemoResult } from "./pqc-lab.js";

/**
 * Off-main-thread execution for the PQCLab compute endpoints. The worker
 * imports the same pqc-lab module via tsx in source/test mode and the compiled
 * .js in production, so results stay byte-for-byte compatible with the
 * synchronous reference functions.
 */
const WORKER_CODE = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const lab = await import(workerData.moduleUrl);
  parentPort.on("message", (msg) => {
    try {
      let result;
      if (msg.kind === "benchmark") result = lab.runPqcBenchmarkSuite(msg.message);
      else if (msg.kind === "verify") result = lab.runPqcVerifyDemo(msg.params);
      else throw new Error("Unsupported PQC worker task");
      parentPort.postMessage({ id: msg.id, ok: true, result });
    } catch (err) {
      parentPort.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
})().catch((err) => {
  setImmediate(() => {
    throw err;
  });
});
`;

export class PqcQueueFullError extends Error {
  readonly code = "pqc_compute_busy";

  constructor() {
    super("PQC compute queue is full; retry shortly");
    this.name = "PqcQueueFullError";
  }
}

export class PqcTaskTimeoutError extends Error {
  readonly code = "pqc_compute_timeout";
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`PQC compute task exceeded the ${timeoutMs}ms execution deadline`);
    this.name = "PqcTaskTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export interface PqcWorkerPoolOptions {
  /** Maximum queued (not in-flight) tasks before rejecting new work. */
  maxQueue?: number;
  /** Per-task execution deadline before the worker is terminated and recycled. */
  taskTimeoutMs?: number;
  /** Override for tests; defaults to the sibling pqc-lab module. */
  moduleUrl?: URL;
  /** Worker exec arguments; source TS mode defaults to the tsx loader. */
  execArgv?: string[];
}

interface PqcTask<T = unknown> {
  id: number;
  kind: "benchmark" | "verify";
  payload: Record<string, unknown>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

interface WorkerReply {
  id?: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

function sourceModuleUrl(url: URL = new URL(import.meta.url)): URL {
  const clean = new URL(url.href);
  clean.search = "";
  clean.hash = "";
  return clean;
}

function defaultPqcModuleUrl(): URL {
  const self = sourceModuleUrl();
  const extension = self.pathname.endsWith(".ts") ? "ts" : "js";
  return new URL(`./pqc-lab.${extension}`, self);
}

function defaultExecArgv(): string[] | undefined {
  return sourceModuleUrl().pathname.endsWith(".ts")
    ? ["--import", "tsx"]
    : undefined;
}

function envQueueLimit(): number {
  const parsed = Number(process.env.QTRUST_PQC_MAX_QUEUE);
  if (!Number.isFinite(parsed) || parsed < 1) return 32;
  return Math.min(1024, Math.floor(parsed));
}

const DEFAULT_TASK_TIMEOUT_MS = 30_000;
const MAX_TASK_TIMEOUT_MS = 10 * 60_000;

function envTaskTimeoutMs(): number {
  const parsed = Number(process.env.QTRUST_PQC_TASK_TIMEOUT_MS);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TASK_TIMEOUT_MS;
  return Math.min(MAX_TASK_TIMEOUT_MS, Math.max(1, Math.floor(parsed)));
}

export class PqcWorkerPool {
  private worker: Worker | null = null;
  private active: PqcTask | null = null;
  private taskTimer: NodeJS.Timeout | null = null;
  private readonly queue: PqcTask[] = [];
  private readonly terminating = new Set<Promise<void>>();
  private nextId = 1;
  private readonly maxQueue: number;
  private readonly taskTimeoutMs: number;
  private readonly moduleUrl: URL;
  private readonly execArgv: string[] | undefined;

  constructor(options: PqcWorkerPoolOptions = {}) {
    this.maxQueue = Math.max(
      1,
      Math.min(1024, Math.floor(options.maxQueue ?? envQueueLimit())),
    );
    const requestedTimeout = options.taskTimeoutMs ?? envTaskTimeoutMs();
    this.taskTimeoutMs =
      Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(MAX_TASK_TIMEOUT_MS, Math.max(1, Math.floor(requestedTimeout)))
        : DEFAULT_TASK_TIMEOUT_MS;
    this.moduleUrl = options.moduleUrl ?? defaultPqcModuleUrl();
    this.execArgv = options.execArgv ?? defaultExecArgv();
  }

  get pendingCount(): number {
    return this.queue.length + (this.active ? 1 : 0);
  }

  runBenchmark(message?: string): Promise<PqcBenchmarkReport> {
    return this.enqueue<PqcBenchmarkReport>("benchmark", { message });
  }

  runVerify(
    params: Parameters<typeof import("./pqc-lab.js").runPqcVerifyDemo>[0],
  ): Promise<PqcVerifyDemoResult> {
    return this.enqueue<PqcVerifyDemoResult>("verify", { params });
  }

  private enqueue<T>(
    kind: PqcTask["kind"],
    payload: Record<string, unknown>,
  ): Promise<T> {
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(new PqcQueueFullError());
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        id: this.nextId++,
        kind,
        payload,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.pump();
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(WORKER_CODE, {
      eval: true,
      workerData: { moduleUrl: this.moduleUrl.href },
      ...(this.execArgv ? { execArgv: this.execArgv } : {}),
    });
    worker.on("message", (message: WorkerReply) => this.onMessage(worker, message));
    worker.on("error", (error: Error) => this.onWorkerFailure(worker, error));
    worker.on("exit", (code: number) => {
      if (this.worker !== worker) return;
      this.worker = null;
      // The worker stays alive while it owns a listener and a task is only
      // settled via a reply, so any exit while active is unexpected even when
      // the code is 0. Reject it instead of leaving the request unsettled.
      if (this.active) {
        this.failActive(new Error(`PQC worker exited with code ${code}`));
      }
      this.pump();
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }

  private pump(): void {
    // Wait for any recycled worker to finish terminating before starting the
    // next task, so repeated timeouts cannot accumulate overlapping workers
    // beyond the intended single-worker concurrency bound.
    if (this.active || this.terminating.size > 0) return;
    const task = this.queue.shift();
    if (!task) {
      this.worker?.unref();
      return;
    }
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (err) {
      task.reject(err instanceof Error ? err : new Error(String(err)));
      queueMicrotask(() => this.pump());
      return;
    }
    this.active = task;
    worker.ref();
    this.startTaskTimer(worker, task);
    try {
      worker.postMessage({ id: task.id, kind: task.kind, ...task.payload });
    } catch (err) {
      this.clearTaskTimer();
      this.active = null;
      this.worker = null;
      void this.terminateWorker(worker);
      task.reject(err instanceof Error ? err : new Error(String(err)));
      queueMicrotask(() => this.pump());
    }
  }

  private onMessage(worker: Worker, message: WorkerReply): void {
    if (this.worker !== worker || !this.active || message.id !== this.active.id) {
      return;
    }
    const task = this.active;
    this.active = null;
    this.clearTaskTimer();
    if (message.ok) {
      task.resolve(message.result);
    } else {
      task.reject(new Error(message.error ?? "PQC worker task failed"));
    }
    this.pump();
  }

  private failActive(error: Error): void {
    this.clearTaskTimer();
    const task = this.active;
    this.active = null;
    task?.reject(error);
  }

  private startTaskTimer(worker: Worker, task: PqcTask): void {
    this.clearTaskTimer();
    this.taskTimer = setTimeout(
      () => this.onTaskTimeout(worker, task),
      this.taskTimeoutMs,
    );
    this.taskTimer.unref();
  }

  private clearTaskTimer(): void {
    if (!this.taskTimer) return;
    clearTimeout(this.taskTimer);
    this.taskTimer = null;
  }

  private onTaskTimeout(worker: Worker, task: PqcTask): void {
    if (this.worker !== worker || this.active !== task) return;
    this.clearTaskTimer();
    this.active = null;
    this.worker = null;
    // Recycle the stuck thread; queued work starts on a fresh worker.
    void this.terminateWorker(worker);
    task.reject(new PqcTaskTimeoutError(this.taskTimeoutMs));
    this.pump();
  }

  private terminateWorker(worker: Worker): Promise<void> {
    const terminated = worker.terminate().then(
      () => undefined,
      () => undefined,
    );
    this.terminating.add(terminated);
    void terminated.finally(() => {
      this.terminating.delete(terminated);
      this.pump();
    });
    return terminated;
  }

  private onWorkerFailure(worker: Worker, error: Error): void {
    if (this.worker !== worker) return;
    this.worker = null;
    this.failActive(error);
    this.pump();
  }

  /** Terminate the worker and reject pending work; the pool remains reusable. */
  async stop(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    const error = new Error("PQC worker pool stopped");
    this.failActive(error);
    for (const task of this.queue.splice(0)) task.reject(error);
    if (worker) await this.terminateWorker(worker);
    await Promise.all([...this.terminating]);
  }
}

const BENCHMARK_CACHE_TTL_MS = 5 * 60 * 1000;
const BENCHMARK_CACHE_MAX = 32;
const benchmarkCache = new Map<string, { expiresAt: number; result: PqcBenchmarkReport }>();
const benchmarkInFlight = new Map<string, Promise<PqcBenchmarkReport>>();
let defaultPool: PqcWorkerPool | null = null;

function getDefaultPool(): PqcWorkerPool {
  if (!defaultPool) defaultPool = new PqcWorkerPool();
  return defaultPool;
}

/** Cache validated benchmark runs; concurrent calls share one worker task. */
export async function runPqcBenchmarkOffThread(
  message?: string,
): Promise<PqcBenchmarkReport> {
  // QT-61 review: the lab applies its 37-byte default only to `undefined`;
  // an explicitly empty message is a distinct 0-byte input. Keep them
  // separate in the cache and single-flight maps.
  const key = message === undefined ? "default" : `message:${message}`;
  const now = Date.now();
  const cached = benchmarkCache.get(key);
  if (cached && cached.expiresAt > now) {
    benchmarkCache.delete(key);
    benchmarkCache.set(key, cached);
    return cached.result;
  }
  const inFlight = benchmarkInFlight.get(key);
  if (inFlight) return inFlight;

  const promise = getDefaultPool()
    .runBenchmark(message)
    .then((result) => {
      benchmarkCache.set(key, { expiresAt: Date.now() + BENCHMARK_CACHE_TTL_MS, result });
      if (benchmarkCache.size > BENCHMARK_CACHE_MAX) {
        const oldest = benchmarkCache.keys().next().value;
        if (oldest !== undefined) benchmarkCache.delete(oldest);
      }
      return result;
    })
    .finally(() => {
      benchmarkInFlight.delete(key);
    });
  benchmarkInFlight.set(key, promise);
  return promise;
}

export function runPqcVerifyDemoOffThread(
  params: Parameters<typeof import("./pqc-lab.js").runPqcVerifyDemo>[0],
): Promise<PqcVerifyDemoResult> {
  return getDefaultPool().runVerify(params);
}

export async function stopPqcWorkerPool(): Promise<void> {
  const pool = defaultPool;
  defaultPool = null;
  benchmarkInFlight.clear();
  if (pool) await pool.stop();
}

export function clearPqcBenchmarkCacheForTests(): void {
  benchmarkCache.clear();
  benchmarkInFlight.clear();
}
