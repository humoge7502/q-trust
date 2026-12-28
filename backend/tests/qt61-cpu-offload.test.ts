import { afterAll, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.QTRUST_COMPUTE_WORKERS = "2";
process.env.QTRUST_COMPUTE_MAX_QUEUE = "8";
process.env.QTRUST_COMPUTE_TIMEOUT_MS = "10000";

const { tenantStore } = await import("../src/services/tenant-store.js");
const tenantOrg = tenantStore.createOrganization("QT-61 Quota Tenant");
process.env.QTRUST_API_KEYS =
  `qt61-operator-key-0123456789abcdef,qt61-tenant-key-0123456789=did:qtrust:org:${tenantOrg.id}`;

const { default: Fastify } = await import("fastify");
const { registerReadRoutes } = await import("../src/routes/read.js");
const {
  PqcComputeBusyError,
  PqcComputePool,
  pqcComputePool,
  runPqcBenchmarkCompute,
  runPqcVerifyCompute,
} = await import("../src/services/pqc-compute.js");
const { hashPasswordAsync, verifyPasswordAsync } = await import("../src/services/enterprise-auth.js");
const { keyFingerprint, keyFingerprintAsync } = await import("../src/services/operator-sessions.js");

const API_KEY = "qt61-operator-key-0123456789abcdef";
const TENANT_KEY = "qt61-tenant-key-0123456789";
const authHeaders = { "x-api-key": API_KEY };

const app = Fastify({ logger: false });
await app.register(registerReadRoutes);
await app.ready();

afterAll(async () => {
  await app.close();
  await pqcComputePool.close();
});

describe("QT-61 CPU offload", () => {
  it("requires an API key for both PQC compute routes", async () => {
    const benchmark = await app.inject({ method: "GET", url: "/v1/pqc/benchmark" });
    expect(benchmark.statusCode).toBe(401);

    const verify = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      payload: { algorithm: "ML-KEM-768", tamperTest: true },
    });
    expect(verify.statusCode).toBe(401);

    const authorized = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      headers: authHeaders,
      payload: { algorithm: "ML-KEM-768" },
    });
    expect(authorized.statusCode).toBe(200);
    expect(authorized.json().authentic_verified).toBe(true);
  });

  it("enforces the org ai_queries quota on PQC compute", async () => {
    const { consumeMeteredUsage } = await import("../src/services/billing.js");
    for (let i = 0; i < 1000; i += 1) {
      if (!consumeMeteredUsage(tenantOrg.id, "ai_queries", 1).allowed) break;
    }
    const res = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      headers: { "x-api-key": TENANT_KEY },
      payload: { algorithm: "ML-KEM-768" },
    });
    expect(res.statusCode).toBe(402);
    expect(res.json().code).toBe("quota_exceeded");
  });

  it("returns retryable 503 when a compute worker is saturated", async () => {
    const spy = vi
      .spyOn(pqcComputePool, "runVerify")
      .mockRejectedValueOnce(new PqcComputeBusyError());
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/pqc/verify",
        headers: authHeaders,
        payload: { algorithm: "ML-KEM-768" },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe("pqc_compute_busy");
      expect(res.headers["retry-after"]).toBe("1");
    } finally {
      spy.mockRestore();
    }
  });

  it("maps compute-busy planner failures to 503 without hiding the code", async () => {
    const { plannerErrorResponse } = await import("../src/services/planner-embedded.js");
    const mapped = plannerErrorResponse(new PqcComputeBusyError());
    expect(mapped.status).toBe(503);
    expect(mapped.body).toMatchObject({ code: "pqc_compute_busy" });
  });

  it("caches the static default benchmark but computes custom messages in workers", async () => {
    const first = await app.inject({
      method: "GET",
      url: "/v1/pqc/benchmark",
      headers: authHeaders,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().results).toHaveLength(9);
    const second = await app.inject({
      method: "GET",
      url: "/v1/pqc/benchmark",
      headers: authHeaders,
    });
    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);

    const custom = await app.inject({
      method: "GET",
      url: "/v1/pqc/benchmark?message=qt61-custom-message",
      headers: authHeaders,
    });
    expect(custom.statusCode).toBe(200);
    expect(custom.json().message_bytes).toBe("qt61-custom-message".length);
  });

  it("bounds the worker queue and rejects excess work with a retryable busy error", async () => {
    const pool = new PqcComputePool({ maxWorkers: 1, maxQueue: 1, timeoutMs: 10_000 });
    try {
      const first = pool.runBenchmark("qt61-one");
      const second = pool.runBenchmark("qt61-two");
      const third = pool.runBenchmark("qt61-three");
      await expect(third).rejects.toBeInstanceOf(PqcComputeBusyError);
      const [a, b] = await Promise.all([first, second]);
      expect(a.results).toHaveLength(9);
      expect(b.results).toHaveLength(9);
    } finally {
      await pool.close();
    }
  });

  it("keeps the event loop responsive while representative compute runs concurrently", async () => {
    let turns = 0;
    let stop = false;
    const tick = () => {
      if (stop) return;
      turns += 1;
      setImmediate(tick);
    };
    setImmediate(tick);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        runPqcVerifyCompute({
          algorithm: "SLH-DSA-SHA2-128f",
          message: `qt61-concurrency-${i}`,
          tamperTest: true,
        }),
      ),
    );
    stop = true;
    expect(results.every((r) => r.authentic_verified && !r.tampered_verified)).toBe(true);
    expect(turns).toBeGreaterThan(1);

    const benchmark = await runPqcBenchmarkCompute();
    expect(benchmark.results).toHaveLength(9);
  });

  it("uses async scrypt and async operator-key fingerprinting", async () => {
    const hash = await hashPasswordAsync("StrongPass!2026");
    expect(hash).toMatch(/^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
    expect(await verifyPasswordAsync("StrongPass!2026", hash)).toBe(true);
    expect(await verifyPasswordAsync("wrong-password", hash)).toBe(false);
    const key = "qt61-shared-secret-value";
    expect(await keyFingerprintAsync(key)).toBe(keyFingerprint(key));
  });

  it("exports the default event-loop lag metric", async () => {
    const { registerMetrics } = await import("../src/plugins/metrics.js");
    const metricsApp = Fastify({ logger: false });
    registerMetrics(metricsApp);
    await metricsApp.ready();
    try {
      const res = await metricsApp.inject({
        method: "GET",
        url: "/metrics",
        headers: authHeaders,
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("nodejs_eventloop_lag_seconds");
    } finally {
      await metricsApp.close();
    }
  });
});
