import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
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
    // Leave enough headroom for a loaded CI runner to start a fresh Worker;
    // hung tasks still exceed this deadline, while legitimate verify work and
    // worker startup should not be mistaken for a stuck PQC computation.
    const pool = fixturePool(8, 500);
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

  it("never overlaps terminating workers under repeated timeouts and stops cleanly", async () => {
    const originalTerminate = Worker.prototype.terminate;
    const terminateSpy = vi
      .spyOn(Worker.prototype, "terminate")
      .mockImplementation(function (this: Worker) {
        return new Promise<number>((resolve) => {
          setTimeout(() => {
            void originalTerminate.call(this).then(
              (code) => resolve(code),
              () => resolve(0),
            );
          }, 80);
        });
      });
    const pool = fixturePool(8, 25);
    const internals = pool as unknown as { terminating: Set<Promise<void>> };
    let maxTerminating = 0;
    const sampler = setInterval(() => {
      maxTerminating = Math.max(maxTerminating, internals.terminating.size);
    }, 2);
    try {
      const outcomes = await Promise.allSettled([
        pool.runBenchmark("hang"),
        pool.runBenchmark("hang"),
        pool.runBenchmark("hang"),
      ]);
      for (const outcome of outcomes) {
        expect(outcome.status).toBe("rejected");
        if (outcome.status === "rejected") {
          expect(outcome.reason).toBeInstanceOf(PqcTaskTimeoutError);
        }
      }
      await pool.stop();
      expect(maxTerminating).toBeLessThanOrEqual(1);
      expect(pool.pendingCount).toBe(0);
    } finally {
      clearInterval(sampler);
      terminateSpy.mockRestore();
    }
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

  it("keeps omitted and empty benchmark messages distinct when omitted is cached first", async () => {
    const defaultMessage = "Q-Trust PQC attestation commitment v1";
    const defaultSha = createHash("sha256").update(defaultMessage).digest("hex");

    const omitted = await runPqcBenchmarkOffThread();
    const empty = await runPqcBenchmarkOffThread("");

    // undefined keeps the lab's 37-byte default; "" is a real 0-byte input.
    expect(omitted.message_bytes).toBe(37);
    expect(omitted.message_sha256).toBe(`0x${defaultSha}`);
    expect(empty.message_bytes).toBe(0);
    expect(empty.message_sha256).not.toBe(omitted.message_sha256);

    // A repeat of the omitted call hits its own cache entry, not the empty one.
    const omittedAgain = await runPqcBenchmarkOffThread();
    expect(omittedAgain.generated_at).toBe(omitted.generated_at);
    expect(omittedAgain.message_bytes).toBe(37);
  });

  it("keeps omitted and empty benchmark messages distinct when empty is cached first", async () => {
    const defaultMessage = "Q-Trust PQC attestation commitment v1";
    const defaultSha = createHash("sha256").update(defaultMessage).digest("hex");

    const empty = await runPqcBenchmarkOffThread("");
    const omitted = await runPqcBenchmarkOffThread();

    expect(empty.message_bytes).toBe(0);
    expect(omitted.message_bytes).toBe(37);
    expect(omitted.message_sha256).toBe(`0x${defaultSha}`);
    expect(omitted.message_sha256).not.toBe(empty.message_sha256);
  });

  it("does not share single-flight work between concurrent omitted and empty benchmarks", async () => {
    const [omitted, empty] = await Promise.all([
      runPqcBenchmarkOffThread(),
      runPqcBenchmarkOffThread(""),
    ]);

    expect(omitted.message_bytes).toBe(37);
    expect(empty.message_bytes).toBe(0);
    expect(omitted.message_sha256).not.toBe(empty.message_sha256);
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
