import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Composed at runtime so secret scanners never see credential-shaped literals.
const FAKE_DEPLOYER = ["qt82", "fake", "deployer", "value", "7c1d"].join("-");
const FAKE_DB = ["postgres", "qt82", "fake", "db"].join("://");

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  children: [] as Array<Record<string, unknown>>,
}));

vi.mock("node:child_process", async () => {
  const { EventEmitter } = await import("node:events");
  mocks.spawn.mockImplementation((cmd: string, args: string[], options?: Record<string, unknown>) => {
    const child = new EventEmitter() as any;
    child.spawnCmd = cmd;
    child.spawnArgs = args;
    child.spawnOptions = options ?? {};
    const stdout = new EventEmitter() as any;
    stdout.setEncoding = vi.fn();
    const stderr = new EventEmitter() as any;
    stderr.setEncoding = vi.fn();
    const stdin = new EventEmitter() as any;
    stdin.write = vi.fn();
    stdin.end = vi.fn();
    child.stdout = stdout;
    child.stderr = stderr;
    child.stdin = stdin;
    child.killed = false;
    child.exitCode = null;
    child.kill = vi.fn(() => true);
    mocks.children.push(child as Record<string, unknown>);
    return child;
  });
  return { spawn: mocks.spawn };
});

process.env.NODE_ENV = "test";
process.env.QTRUST_GPU_ENABLED = "true";

const { runAssurance, AssuranceUnavailableError } = await import("../src/services/assurance.js");
const { registerGPURoutes } = await import("../src/services/gpu-service.js");
const { pythonPoolStats, resetPythonLimiterForTests } = await import(
  "../src/services/python-limiter.js"
);

const ENV_KEYS = [
  "QTRUST_INSPECTOR_PYTHON",
  "QTRUST_INSPECTOR_PATH",
  "QTRUST_DEPLOYER_PRIVATE_KEY",
  "DATABASE_URL",
  "QTRUST_PYTHON_MAX_CONCURRENCY",
  "QTRUST_PYTHON_MAX_QUEUE",
  "QTRUST_PYTHON_QUEUE_MAX_WAIT_MS",
  "QTRUST_GPU_DAEMON",
  "QTRUST_GPU_ENABLED",
  "QTRUST_API_KEYS",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  mocks.children.length = 0;
  resetPythonLimiterForTests();
});

afterEach(() => {
  for (const child of mocks.children) {
    // Release any fake child that is still open (including after a failed
    // assertion) so pending timers/slots cannot leak into the next test.
    (child as { emit?: (event: string, code: number) => void }).emit?.("close", 0);
  }
  resetPythonLimiterForTests();
  for (const key of ENV_KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("QT-82 subprocess safety", () => {
  it("assurance timeout SIGKILLs the child and holds the worker slot until 'close'", async () => {
    process.env.QTRUST_INSPECTOR_PYTHON = "python-qt82-test";
    process.env.QTRUST_INSPECTOR_PATH = "/opt/qtrust/inspector";
    process.env.QTRUST_DEPLOYER_PRIVATE_KEY = FAKE_DEPLOYER;
    process.env.DATABASE_URL = FAKE_DB;
    process.env.QTRUST_PYTHON_MAX_CONCURRENCY = "1";
    process.env.QTRUST_PYTHON_MAX_QUEUE = "4";

    const promise = runAssurance({ findings: [] }, "qt82-assurance-script.py", 20);
    let settled = false;
    promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await waitFor(() => mocks.children.some((c) => (c.spawnArgs as string[])[0] === "qt82-assurance-script.py"));
    const child = mocks.children.find(
      (c) => (c.spawnArgs as string[])[0] === "qt82-assurance-script.py",
    ) as any;
    const env = child.spawnOptions.env as NodeJS.ProcessEnv;
    expect(env.QTRUST_INSPECTOR_PATH).toBe("/opt/qtrust/inspector");
    expect(env.QTRUST_DEPLOYER_PRIVATE_KEY).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.PYTHONIOENCODING).toBe("utf-8");
    expect(pythonPoolStats().active).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 70));
    // Timeout fired: SIGKILL requested, but the promise must not settle and
    // the slot must not be released while the process has not closed.
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(settled).toBe(false);
    expect(pythonPoolStats().active).toBe(1);

    child.emit("close", null, "SIGKILL");
    await expect(promise).rejects.toBeInstanceOf(AssuranceUnavailableError);
    await expect(promise).rejects.toThrow("assurance evaluation timed out");
    expect(pythonPoolStats().active).toBe(0);
  });

  it("GPU daemon requests respect the Python worker pool and the daemon env is allowlisted", async () => {
    process.env.QTRUST_GPU_ENABLED = "true";
    delete process.env.QTRUST_API_KEYS;
    process.env.QTRUST_GPU_DAEMON = "true";
    process.env.QTRUST_PYTHON_MAX_CONCURRENCY = "1";
    process.env.QTRUST_PYTHON_MAX_QUEUE = "8";
    process.env.QTRUST_PYTHON_QUEUE_MAX_WAIT_MS = "5000";
    process.env.QTRUST_DEPLOYER_PRIVATE_KEY = FAKE_DEPLOYER;
    process.env.DATABASE_URL = FAKE_DB;

    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerGPURoutes);
    await app.ready();

    const request = () =>
      app.inject({
        method: "POST",
        url: "/v1/gpu/anomaly/score",
        payload: { cbom: { assets: [] } },
      });

    const first = request();
    await waitFor(() => mocks.children.some((c) => (c.spawnArgs as string[])[1] === "daemon"));
    const daemon = mocks.children.find((c) => (c.spawnArgs as string[])[1] === "daemon") as any;
    const env = daemon.spawnOptions.env as NodeJS.ProcessEnv;
    expect(env.QTRUST_DEPLOYER_PRIVATE_KEY).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.PYTHONIOENCODING).toBe("utf-8");

    await waitFor(() => daemon.stdin.write.mock.calls.length >= 1);
    expect(daemon.stdin.write).toHaveBeenCalledTimes(1);

    const second = request();
    await new Promise((resolve) => setTimeout(resolve, 60));
    // max concurrency is 1: the second daemon request must wait for the first
    // to complete instead of being written to the daemon immediately.
    expect(daemon.stdin.write).toHaveBeenCalledTimes(1);
    expect(
      mocks.children.filter((c) => (c.spawnArgs as string[])[1] === "daemon").length,
    ).toBe(1);

    const firstLine = JSON.parse(daemon.stdin.write.mock.calls[0][0] as string);
    daemon.stdout.emit(
      "data",
      Buffer.from(
        JSON.stringify({ id: firstLine.id, code: 0, result: { score: 0.1, is_anomalous: false } }) + "\n",
      ),
    );
    const firstRes = await first;
    expect(firstRes.statusCode).toBe(200);

    await waitFor(() => daemon.stdin.write.mock.calls.length === 2);
    const secondLine = JSON.parse(daemon.stdin.write.mock.calls[1][0] as string);
    daemon.stdout.emit(
      "data",
      Buffer.from(
        JSON.stringify({ id: secondLine.id, code: 0, result: { score: 0.2, is_anomalous: false } }) + "\n",
      ),
    );
    const secondRes = await second;
    expect(secondRes.statusCode).toBe(200);

    daemon.emit("close", 0);
    await app.close();
  });

  it("GPU daemon timeout holds every slot until close and settles other pending requests", async () => {
    process.env.QTRUST_GPU_ENABLED = "true";
    delete process.env.QTRUST_API_KEYS;
    process.env.QTRUST_GPU_DAEMON = "true";
    process.env.QTRUST_PYTHON_MAX_CONCURRENCY = "2";
    process.env.QTRUST_PYTHON_MAX_QUEUE = "8";
    process.env.QTRUST_PYTHON_QUEUE_MAX_WAIT_MS = "5000";

    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerGPURoutes);
    await app.ready();

    const originalSetTimeout = globalThis.setTimeout;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: any[]) => void,
      ms?: number,
      ...args: any[]
    ) => originalSetTimeout(fn, ms === 15_000 ? 40 : ms, ...args)) as any);

    let anomalySettled = false;
    let quantumSettled = false;
    const anomaly = app.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      payload: { cbom: { assets: [] } },
    });
    const quantum = app.inject({ method: "GET", url: "/v1/gpu/quantum/estimate/512" });
    anomaly.then(
      () => (anomalySettled = true),
      () => (anomalySettled = true),
    );
    quantum.then(
      () => (quantumSettled = true),
      () => (quantumSettled = true),
    );

    try {
      await waitFor(() => mocks.children.some((c) => (c.spawnArgs as string[])[1] === "daemon"));
      const daemon = mocks.children.find((c) => (c.spawnArgs as string[])[1] === "daemon") as any;
      await waitFor(() => daemon.stdin.write.mock.calls.length === 2);
      expect(pythonPoolStats().active).toBe(2);

      const lines = daemon.stdin.write.mock.calls.map((call: any[]) => JSON.parse(call[0] as string));
      const quantumLine = lines.find((line: any) => line.cmd === "quantum-estimate");
      expect(quantumLine).toBeTruthy();

      // The 15s quantum request times out while the 60s anomaly request is
      // still outstanding. The daemon is SIGKILLed, but neither slot may be
      // released until the child's close event settles all pending work.
      await waitFor(() => daemon.kill.mock.calls.length >= 1);
      expect(daemon.kill).toHaveBeenCalledWith("SIGKILL");
      expect(anomalySettled).toBe(false);
      expect(quantumSettled).toBe(false);
      expect(pythonPoolStats().active).toBe(2);

      // A late response for the already-timed-out request must not settle it
      // before the process closes.
      daemon.stdout.emit(
        "data",
        Buffer.from(JSON.stringify({ id: quantumLine.id, code: 0, result: { ok: true } }) + "\n"),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(quantumSettled).toBe(false);
      expect(pythonPoolStats().active).toBe(2);

      daemon.emit("close", null, "SIGKILL");
      const [anomalyRes, quantumRes] = await Promise.all([anomaly, quantum]);
      expect(anomalyRes.statusCode).toBe(502);
      expect(anomalyRes.json().error).toBe("anomaly_scoring_failed");
      expect(quantumRes.statusCode).toBe(502);
      expect(quantumRes.json().error).toBe("quantum_estimation_failed");
      expect(pythonPoolStats().active).toBe(0);
    } finally {
      timeoutSpy.mockRestore();
      for (const child of mocks.children) {
        (child as { emit?: (event: string, code: number | null, signal: string) => void }).emit?.(
          "close",
          null,
          "SIGKILL",
        );
      }
      await Promise.allSettled([anomaly, quantum]);
      await app.close();
    }
  });

  it("GPU one-shot timeout holds the slot until close and ignores partial output", async () => {
    process.env.QTRUST_GPU_ENABLED = "true";
    delete process.env.QTRUST_API_KEYS;
    process.env.QTRUST_GPU_DAEMON = "false";
    process.env.QTRUST_PYTHON_MAX_CONCURRENCY = "1";
    process.env.QTRUST_PYTHON_MAX_QUEUE = "8";
    process.env.QTRUST_PYTHON_QUEUE_MAX_WAIT_MS = "5000";

    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerGPURoutes);
    await app.ready();

    const originalSetTimeout = globalThis.setTimeout;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: any[]) => void,
      ms?: number,
      ...args: any[]
    ) => originalSetTimeout(fn, ms === 60_000 ? 30 : ms, ...args)) as any);

    let settled = false;
    const request = app.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      payload: { cbom: { assets: [] } },
    });
    request.then(
      () => (settled = true),
      () => (settled = true),
    );

    try {
      await waitFor(() => mocks.children.some((c) => (c.spawnArgs as string[])[1] === "anomaly"));
      const child = mocks.children.find((c) => (c.spawnArgs as string[])[1] === "anomaly") as any;
      await waitFor(() => child.kill.mock.calls.length >= 1);
      expect(child.kill).toHaveBeenCalledWith("SIGKILL");
      expect(settled).toBe(false);
      expect(pythonPoolStats().active).toBe(1);

      // Partial output arriving after SIGKILL must not complete the request;
      // only close can release the worker slot.
      child.stdout.emit("data", Buffer.from('{"partial":true'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      expect(pythonPoolStats().active).toBe(1);

      child.emit("close", null, "SIGKILL");
      const response = await request;
      expect(response.statusCode).toBe(502);
      expect(response.json().error).toBe("anomaly_scoring_failed");
      expect(pythonPoolStats().active).toBe(0);
    } finally {
      timeoutSpy.mockRestore();
      for (const child of mocks.children) {
        (child as { emit?: (event: string, code: number | null, signal: string) => void }).emit?.(
          "close",
          null,
          "SIGKILL",
        );
      }
      await Promise.allSettled([request]);
      await app.close();
    }
  });

  it("GPU daemon oversized output terminates the child and bounds the buffer", async () => {
    process.env.QTRUST_GPU_ENABLED = "true";
    delete process.env.QTRUST_API_KEYS;
    process.env.QTRUST_GPU_DAEMON = "true";
    process.env.QTRUST_PYTHON_MAX_CONCURRENCY = "1";
    process.env.QTRUST_PYTHON_MAX_QUEUE = "8";
    process.env.QTRUST_PYTHON_QUEUE_MAX_WAIT_MS = "5000";

    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerGPURoutes);
    await app.ready();

    let settled = false;
    const request = app.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      payload: { cbom: { assets: [] } },
    });
    request.then(
      () => (settled = true),
      () => (settled = true),
    );

    try {
      await waitFor(() => mocks.children.some((c) => (c.spawnArgs as string[])[1] === "daemon"));
      const daemon = mocks.children.find((c) => (c.spawnArgs as string[])[1] === "daemon") as any;
      await waitFor(() => daemon.stdin.write.mock.calls.length === 1);

      // More than 1 MiB with no newline must not be buffered indefinitely.
      daemon.stdout.emit("data", Buffer.alloc(1024 * 1024 + 1, 0x61));
      await waitFor(() => daemon.kill.mock.calls.length >= 1);
      expect(daemon.kill).toHaveBeenCalledWith("SIGKILL");
      expect(settled).toBe(false);
      expect(pythonPoolStats().active).toBe(1);

      daemon.emit("close", null, "SIGKILL");
      const response = await request;
      expect(response.statusCode).toBe(502);
      expect(response.json().error).toBe("anomaly_scoring_failed");
      expect(pythonPoolStats().active).toBe(0);
    } finally {
      for (const child of mocks.children) {
        (child as { emit?: (event: string, code: number | null, signal: string) => void }).emit?.(
          "close",
          null,
          "SIGKILL",
        );
      }
      await Promise.allSettled([request]);
      await app.close();
    }
  });
});
