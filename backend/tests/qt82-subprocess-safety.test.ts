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
});
