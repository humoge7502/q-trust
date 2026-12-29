import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const OPERATOR_KEY = ["qt61", "route", "timeout", "key"].join("-");
let registerReadRoutes: typeof import("../src/routes/read.js").registerReadRoutes;
let stopPqcWorkerPool: typeof import("../src/services/pqc-worker-pool.js").stopPqcWorkerPool;
let clearPqcBenchmarkCacheForTests: typeof import("../src/services/pqc-worker-pool.js").clearPqcBenchmarkCacheForTests;

describe("QT-61 PQC compute route deadline", () => {
  let app: FastifyInstance;
  const originalEnv = process.env;

  beforeEach(async () => {
    ({ registerReadRoutes } = await import("../src/routes/read.js"));
    ({ stopPqcWorkerPool, clearPqcBenchmarkCacheForTests } = await import(
      "../src/services/pqc-worker-pool.js"
    ));
    await stopPqcWorkerPool();
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      QTRUST_API_KEYS: OPERATOR_KEY,
      QTRUST_RATE_LIMIT_MAX: "0",
      QTRUST_PQC_TASK_TIMEOUT_MS: "1",
    };
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    app = Fastify({ logger: false });
    await app.register(registerReadRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await stopPqcWorkerPool();
    clearPqcBenchmarkCacheForTests();
    process.env = originalEnv;
  });

  it("returns 504 pqc_compute_timeout for both PQC routes when the worker misses its deadline", async () => {
    const headers = { "x-api-key": OPERATOR_KEY };
    const benchmark = await app.inject({
      method: "GET",
      url: "/v1/pqc/benchmark",
      headers,
    });
    expect(benchmark.statusCode).toBe(504);
    expect(benchmark.json()).toMatchObject({ code: "pqc_compute_timeout" });

    const verify = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      headers,
      payload: { algorithm: "ML-DSA-65", message: "deadline", tamperTest: false },
    });
    expect(verify.statusCode).toBe(504);
    expect(verify.json()).toMatchObject({ code: "pqc_compute_timeout" });
  });
});
