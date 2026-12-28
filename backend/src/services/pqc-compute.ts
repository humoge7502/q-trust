/**
 * QT-61: bounded worker-thread execution for CPU-heavy PQC lab and embedded
 * planner computations.
 *
 * The benchmark/verify primitives are synchronous WASM/JS work. Running them
 * on the HTTP event loop lets a small number of callers stall every request;
 * this pool runs them in a bounded set of worker threads and caches the static
 * default benchmark report.
 */
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type {
  PqcBenchmarkReport,
  PqcLabAlgorithm,
  PqcVerifyDemoResult,
} from "./pqc-lab.js";
import type { PlannerPayload } from "./planner-embedded.js";

export class PqcComputeBusyError extends Error {
  readonly code = "pqc_compute_busy";
  readonly retryAfterSeconds = 1;
  constructor(message = "PQC compute workers are busy; retry later") {
    super(message);
    this.name = "PqcComputeBusyError";
  }
}

export class PqcComputeTimeoutError extends Error {
  readonly code = "pqc_compute_timeout";
  constructor(message = "PQC compute timed out") {
    super(message);
    this.name = "PqcComputeTimeoutError";
  }
}

type ComputeRequest =
  | { task: "pqc-benchmark"; message?: string }
  | {
      task: "pqc-verify";
      params: { algorithm: PqcLabAlgorithm; message?: string; tamperTest?: boolean };
    }
  | { task: "plan-embed" | "plan-rl"; payload: PlannerPayload }
  | {
      task: "plan-objective";
      payload: PlannerPayload & { beam_width?: number; daily_rate?: number };
    };

type WorkerRequest = ComputeRequest & { id: number };
type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { name: string; message: string } };

interface PoolWorker {
  worker: Worker;
  current: QueuedTask | null;
}

interface QueuedTask {
  request: WorkerRequest;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface PqcComputePoolOptions {
  maxWorkers?: number;
  maxQueue?: number;
  timeoutMs?: number;
}

const IS_TS_SOURCE = import.meta.url.endsWith(".ts");
const WORKER_URL = new URL(
  IS_TS_SOURCE ? "./compute-worker.ts" : "./compute-worker.js",
  import.meta.url,
);
const WORKER_OPTIONS = IS_TS_SOURCE ? { execArgv: ["--import", "tsx"] } : {};

export class PqcComputePool {
  private readonly maxWorkers: number;
  private readonly maxQueue: number;
  private readonly timeoutMs: number;
  private readonly workers = new Set<PoolWorker>();
  private readonly idle: PoolWorker[] = [];
  private readonly queue: QueuedTask[] = [];
  private nextId = 1;
  private closed = false;

  constructor(options: PqcComputePoolOptions = {}) {
    this.maxWorkers =
      options.maxWorkers ?? Math.max(1, Math.min(2, availableParallelism()));
    this.maxQueue = options.maxQueue ?? 32;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private spawnWorker(): PoolWorker {
    const worker = new Worker(WORKER_URL, WORKER_OPTIONS);
    const pooled: PoolWorker = { worker, current: null };
    this.workers.add(pooled);
    worker.on("message", (message: WorkerResponse) => {
      const current = pooled.current;
      if (!current || message.id !== current.request.id) return;
      pooled.current = null;
      if (current.timer) clearTimeout(current.timer);
      if (message.ok) current.resolve(message.result);
      else {
        const error = new Error(message.error.message);
        error.name = message.error.name;
        current.reject(error);
      }
      if (!this.closed) {
        worker.unref();
        this.idle.push(pooled);
        this.dispatch();
      }
    });
    worker.on("error", (err) => this.failWorker(pooled, err));
    worker.on("exit", (code) => {
      if (!this.closed) {
        this.failWorker(pooled, new Error(`PQC compute worker exited with code ${code}`));
      }
    });
    worker.unref();
    return pooled;
  }

  private failWorker(pooled: PoolWorker, err: unknown): void {
    const current = pooled.current;
    pooled.current = null;
    if (current) {
      if (current.timer) clearTimeout(current.timer);
      current.reject(err);
    }
    this.workers.delete(pooled);
    const idleIndex = this.idle.indexOf(pooled);
    if (idleIndex >= 0) this.idle.splice(idleIndex, 1);
    if (!this.closed) this.dispatch();
  }

  private dispatch(): void {
    while (this.queue.length > 0) {
      let pooled = this.idle.pop();
      if (!pooled) {
        if (this.workers.size >= this.maxWorkers) return;
        pooled = this.spawnWorker();
      }
      const task = this.queue.shift();
      if (!task) return;
      pooled.current = task;
      pooled.worker.ref();
      task.timer = setTimeout(() => {
        if (pooled.current !== task) return;
        pooled.current = null;
        this.workers.delete(pooled);
        const idleIndex = this.idle.indexOf(pooled);
        if (idleIndex >= 0) this.idle.splice(idleIndex, 1);
        task.reject(new PqcComputeTimeoutError());
        void pooled.worker.terminate();
        this.dispatch();
      }, this.timeoutMs);
      task.timer.unref?.();
      try {
        pooled.worker.postMessage(task.request);
      } catch (err) {
        if (task.timer) clearTimeout(task.timer);
        pooled.current = null;
        task.reject(err);
        this.failWorker(pooled, err);
      }
    }
  }

  private runInternal(request: ComputeRequest): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new PqcComputeBusyError("PQC compute pool is shut down"));
    }
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(new PqcComputeBusyError());
    }
    return new Promise((resolve, reject) => {
      this.queue.push({
        request: { ...request, id: this.nextId++ },
        resolve,
        reject,
      });
      this.dispatch();
    });
  }

  runBenchmark(message?: string): Promise<PqcBenchmarkReport> {
    return this.runInternal({ task: "pqc-benchmark", message }) as Promise<PqcBenchmarkReport>;
  }

  runVerify(params: {
    algorithm: PqcLabAlgorithm;
    message?: string;
    tamperTest?: boolean;
  }): Promise<PqcVerifyDemoResult> {
    return this.runInternal({ task: "pqc-verify", params }) as Promise<PqcVerifyDemoResult>;
  }

  runPlanEmbedded(payload: PlannerPayload): Promise<Record<string, unknown>> {
    return this.runInternal({ task: "plan-embed", payload }) as Promise<Record<string, unknown>>;
  }

  runRlPlanEmbedded(payload: PlannerPayload): Promise<Record<string, unknown>> {
    return this.runInternal({ task: "plan-rl", payload }) as Promise<Record<string, unknown>>;
  }

  runPlanObjectiveEmbedded(
    payload: PlannerPayload & { beam_width?: number; daily_rate?: number },
  ): Promise<Record<string, unknown>> {
    return this.runInternal({ task: "plan-objective", payload }) as Promise<
      Record<string, unknown>
    >;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const task of this.queue.splice(0)) {
      if (task.timer) clearTimeout(task.timer);
      task.reject(new PqcComputeBusyError("PQC compute pool is shut down"));
    }
    const workers = [...this.workers];
    for (const pooled of workers) {
      const current = pooled.current;
      pooled.current = null;
      if (current) {
        if (current.timer) clearTimeout(current.timer);
        current.reject(new PqcComputeBusyError("PQC compute pool is shut down"));
      }
    }
    this.workers.clear();
    this.idle.length = 0;
    await Promise.all(workers.map((pooled) => pooled.worker.terminate()));
  }
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) return fallback;
  return value;
}

export const pqcComputePool = new PqcComputePool({
  maxWorkers: envInt("QTRUST_COMPUTE_WORKERS", Math.max(1, Math.min(2, availableParallelism())), 1, 16),
  maxQueue: envInt("QTRUST_COMPUTE_MAX_QUEUE", 32, 1, 10_000),
  timeoutMs: envInt("QTRUST_COMPUTE_TIMEOUT_MS", 30_000, 1_000, 600_000),
});

let staticBenchmark: PqcBenchmarkReport | null = null;

export async function runPqcBenchmarkCompute(message?: string): Promise<PqcBenchmarkReport> {
  if (message === undefined && staticBenchmark) return staticBenchmark;
  const report = await pqcComputePool.runBenchmark(message);
  if (message === undefined) staticBenchmark = report;
  return report;
}

export async function runPqcVerifyCompute(params: {
  algorithm: PqcLabAlgorithm;
  message?: string;
  tamperTest?: boolean;
}): Promise<PqcVerifyDemoResult> {
  return pqcComputePool.runVerify(params);
}

export async function runPlanEmbeddedCompute(
  payload: PlannerPayload,
): Promise<Record<string, unknown>> {
  return pqcComputePool.runPlanEmbedded(payload);
}

export async function runRlPlanEmbeddedCompute(
  payload: PlannerPayload,
): Promise<Record<string, unknown>> {
  return pqcComputePool.runRlPlanEmbedded(payload);
}

export async function runPlanObjectiveEmbeddedCompute(
  payload: PlannerPayload & { beam_width?: number; daily_rate?: number },
): Promise<Record<string, unknown>> {
  return pqcComputePool.runPlanObjectiveEmbedded(payload);
}
