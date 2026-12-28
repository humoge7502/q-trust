import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  PqcQueueFullError,
  PqcWorkerPool,
  clearPqcBenchmarkCacheForTests,
  runPqcBenchmarkOffThread,
  runPqcVerifyDemoOffThread,
  stopPqcWorkerPool,
} from "../src/services/pqc-worker-pool.js";

const fixtureUrl = pathToFileURL(
  path.join(process.cwd(), "tests", "fixtures", "pqc-worker-fixture.mjs"),
);

function fixturePool(maxQueue = 8): PqcWorkerPool {
  return new PqcWorkerPool({ moduleUrl: fixtureUrl, execArgv: [], maxQueue });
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
