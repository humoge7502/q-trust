import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  PqcQueueFullError,
  PqcTaskTimeoutError,
  PqcWorkerPool,
  clearPqcBenchmarkCacheForTests,
  runPqcBenchmarkOffThread,
  runPqcVerifyDemoOffThread,
  stopPqcWorkerPool,
} from "../src/services/pqc-worker-pool.js";

const fixtureUrl = pathToFileURL(
  path.join(process.cwd(), "tests", "fixtures", "pqc-worker-fixture.mjs"),
);

type FixtureResult = { worker: { isMainThread: boolean; threadId: number } };

function fixturePool(maxQueue = 8, taskTimeoutMs?: number): PqcWorkerPool {
  return new PqcWorkerPool({
    moduleUrl: fixtureUrl,
    execArgv: [],
    maxQueue,
    ...(taskTimeoutMs !== undefined ? { taskTimeoutMs } : {}),
  });
}

describe("QT-61 PQC worker offload", () => {
  afterEach(async () => {
    await stopPqcWorkerPool();
    clearPqcBenchmarkCacheForTests();
  });

  it("rejects work once the bounded queue is full", async () => {
    const pool = fixturePool(1);
    const first = pool.runBenchmark("first");
    const second = pool.runBenchmark("second");
    await expect(pool.runBenchmark("third")).rejects.toBeInstanceOf(PqcQueueFullError);
    expect(pool.pendingCount).toBe(2);

    const [r1, r2] = await Promise.all([first, second]);
    expect((r1 as unknown as { worker: { isMainThread: boolean } }).worker.isMainThread).toBe(
      false,
    );
    expect((r2 as unknown as { worker: { isMainThread: boolean } }).worker.isMainThread).toBe(
      false,
    );
    await pool.stop();
  });

  it("keeps the main event loop responsive while a worker task is running", async () => {
    const pool = fixturePool();
    let settled = false;
    const task = pool.runBenchmark("slow").then((result) => {
      settled = true;
      return result;
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);

    const timerStarted = performance.now();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
    // The fixture occupies the worker for 250ms. A main thread blocked by the
    // same work would delay this 10ms timer by roughly the remaining 190ms.
    expect(performance.now() - timerStarted).toBeLessThan(150);
    expect(settled).toBe(false);

    const result = await task;
    expect((result as unknown as { worker: { isMainThread: boolean } }).worker.isMainThread).toBe(
      false,
    );
    await pool.stop();
  });

  it("times out a hung task, recycles its worker, and serves queued calls behind it", async () => {
    const pool = fixturePool(8, 120);
    const warmup = await pool.runVerify({
      algorithm: "ML-DSA-65",
      message: "warmup",
      tamperTest: false,
    });
    const warmupResult = warmup as unknown as FixtureResult;
    expect(warmupResult.worker.isMainThread).toBe(false);

    const hung = pool.runBenchmark("hang");
    const queued = pool.runVerify({
      algorithm: "ML-KEM-768",
      message: "queued",
      tamperTest: false,
    });
    expect(pool.pendingCount).toBe(2);

    const outcomes = await Promise.allSettled([hung, queued]);
    expect(outcomes[0].status).toBe("rejected");
    if (outcomes[0].status === "rejected") {
      expect(outcomes[0].reason).toBeInstanceOf(PqcTaskTimeoutError);
      const timeout = outcomes[0].reason as PqcTaskTimeoutError;
      expect(timeout.code).toBe("pqc_compute_timeout");
      expect(timeout.timeoutMs).toBe(120);
    }
    expect(outcomes[1].status).toBe("fulfilled");
    if (outcomes[1].status === "fulfilled") {
      const queuedResult = outcomes[1].value as unknown as FixtureResult;
      expect(queuedResult.worker.isMainThread).toBe(false);
      expect(queuedResult.worker.threadId).not.toBe(warmupResult.worker.threadId);
    }
    expect(pool.pendingCount).toBe(0);

    const after = await pool.runVerify({
      algorithm: "Ed25519",
      message: "after",
      tamperTest: false,
    });
    expect((after as unknown as FixtureResult).worker.isMainThread).toBe(false);
    await pool.stop();
  });

  it("keeps draining the queue after repeated hung workers", async () => {
    const pool = fixturePool(8, 80);
    const baseline = (await pool.runVerify({
      algorithm: "ML-KEM-768",
      message: "baseline",
      tamperTest: false,
    })) as unknown as FixtureResult;

    const hung = [
      pool.runBenchmark("hang"),
      pool.runBenchmark("hang"),
      pool.runBenchmark("hang"),
    ];
    const queued = pool.runVerify({
      algorithm: "ML-DSA-65",
      message: "survivor",
      tamperTest: false,
    });
    const outcomes = await Promise.allSettled([...hung, queued]);

    for (const outcome of outcomes.slice(0, 3)) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toBeInstanceOf(PqcTaskTimeoutError);
      }
    }
    expect(outcomes[3].status).toBe("fulfilled");
    if (outcomes[3].status === "fulfilled") {
      const result = outcomes[3].value as unknown as FixtureResult;
      expect(result.worker.isMainThread).toBe(false);
      expect(result.worker.threadId).not.toBe(baseline.worker.threadId);
    }
    expect(pool.pendingCount).toBe(0);
    await pool.stop();
  });

  it("rejects active and queued work and terminates a hung worker on stop", async () => {
    const pool = fixturePool(8, 60_000);
    const hung = pool.runBenchmark("hang");
    const queued = pool.runVerify({
      algorithm: "ML-KEM-768",
      message: "queued",
      tamperTest: false,
    });
    const settled = Promise.allSettled([hung, queued]);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(pool.pendingCount).toBe(2);

    const started = performance.now();
    await pool.stop();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(pool.pendingCount).toBe(0);

    const outcomes = await settled;
    for (const outcome of outcomes) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toBeInstanceOf(Error);
        expect((outcome.reason as Error).message).toBe("PQC worker pool stopped");
      }
    }

    const reused = await pool.runVerify({
      algorithm: "Ed25519",
      message: "reused",
      tamperTest: false,
    });
    expect((reused as unknown as FixtureResult).worker.isMainThread).toBe(false);
    await pool.stop();
  });

  it("loads the real PQC module in a worker and caches benchmark results", async () => {
    const verify = await runPqcVerifyDemoOffThread({
      algorithm: "ML-DSA-65",
      message: "qt61-worker",
      tamperTest: false,
    });
    expect(verify.authentic_verified).toBe(true);

    const first = await runPqcBenchmarkOffThread("qt61-cache-key");
    const second = await runPqcBenchmarkOffThread("qt61-cache-key");
    expect(first.results.length).toBeGreaterThan(0);
    expect(second.generated_at).toBe(first.generated_at);
  });

  it("runs concurrent representative PQC verifications and a benchmark", async () => {
    const algorithms = ["ML-KEM-768", "ML-DSA-65", "SLH-DSA-SHA2-128f", "Ed25519"] as const;
    const [benchmark, ...verifications] = await Promise.all([
      runPqcBenchmarkOffThread("qt61-concurrent-batch"),
      ...algorithms.map((algorithm) =>
        runPqcVerifyDemoOffThread({
          algorithm,
          message: "qt61-concurrent-batch",
          tamperTest: false,
        }),
      ),
    ]);

    expect(benchmark.results).toHaveLength(9);
    expect(verifications.every((result) => result.authentic_verified)).toBe(true);
    expect(verifications.map((result) => result.algorithm)).toEqual(algorithms);
  });
});
