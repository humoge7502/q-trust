import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const OPERATOR_KEY = ["qt81", "compute", "operator", "key"].join("-");
let registerReadRoutes: typeof import("../src/routes/read.js").registerReadRoutes;
let registerScannerRoutes: typeof import("../src/routes/scanner.js").registerScannerRoutes;
let registerAiMigrationRoutes: typeof import("../src/routes/ai-migration.js").registerAiMigrationRoutes;
let registerAssuranceRoutes: typeof import("../src/routes/assurance.js").registerAssuranceRoutes;
let registerCertifyRoutes: typeof import("../src/routes/certify.js").registerCertifyRoutes;
let tenantStore: typeof import("../src/services/tenant-store.js").tenantStore;

beforeAll(async () => {
  ({ registerReadRoutes } = await import("../src/routes/read.js"));
  ({ registerScannerRoutes } = await import("../src/routes/scanner.js"));
  ({ registerAiMigrationRoutes } = await import("../src/routes/ai-migration.js"));
  ({ registerAssuranceRoutes } = await import("../src/routes/assurance.js"));
  ({ registerCertifyRoutes } = await import("../src/routes/certify.js"));
  ({ tenantStore } = await import("../src/services/tenant-store.js"));
});

const originalEnv = process.env;

function operatorHeaders(): Record<string, string> {
  return { "x-api-key": OPERATOR_KEY };
}

describe("QT-81 compute route policy, quotas and validation", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      QTRUST_API_KEYS: OPERATOR_KEY,
      QTRUST_RATE_LIMIT_MAX: "0",
    };
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    tenantStore.reset();

    app = Fastify({ logger: false });
    await app.register(registerReadRoutes);
    await app.register(registerScannerRoutes);
    await app.register(registerAiMigrationRoutes);
    await app.register(registerAssuranceRoutes);
    await app.register(registerCertifyRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    tenantStore.reset();
    process.env = originalEnv;
  });

  function mintTenantKey(): { orgId: string; key: string } {
    const org = tenantStore.createOrganization("QT-81 quota org");
    const key = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "QT-81 key",
      scopes: ["projects:read"],
      createdBy: "qt81-test",
    }).plaintextKey;
    return { orgId: org.id, key };
  }

  const anonymousCases: Array<[string, string, Record<string, unknown>]> = [
    ["AI recommendations", "/v1/ai/recommendations", { assets: [{ name: "a", algorithm: "RSA" }] }],
    ["AI migration assist", "/v1/ai/migrate/assist", { code: "x", language: "typescript" }],
    ["migration advice", "/v1/advise", { assets: [{}] }],
    ["planner", "/v1/plans", { cbom: { assets: [{}] } }],
    ["compliance evaluate", "/v1/compliance/evaluate", { findings: [{}], framework: "NIST" }],
    ["compliance full report", "/v1/compliance/full-report", { findings: [{}] }],
  ];

  it.each(anonymousCases)(
    "requires an API key for anonymous %s",
    async (_name, url, payload) => {
      const res = await app.inject({ method: "POST", url, payload });
      expect(res.statusCode).toBe(401);
    },
  );

  it("requires an API key for both PQC lab compute endpoints", async () => {
    const bench = await app.inject({ method: "GET", url: "/v1/pqc/benchmark" });
    const verify = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      payload: { algorithm: "ML-DSA-65", message: "hello" },
    });
    expect(bench.statusCode).toBe(401);
    expect(verify.statusCode).toBe(401);
  });

  it.each([
    ["AI recommendations", "/v1/ai/recommendations", { assets: [{ name: "a", algorithm: "RSA" }] }, "ai_queries", 50],
    ["AI migration assist", "/v1/ai/migrate/assist", { code: "x", language: "typescript" }, "ai_queries", 50],
    ["migration advice", "/v1/advise", { assets: [{}] }, "ai_queries", 50],
    ["planner", "/v1/plans", { cbom: { assets: [{}] } }, "reports", 5],
    ["compliance evaluate", "/v1/compliance/evaluate", { findings: [{}], framework: "NIST" }, "reports", 5],
    ["compliance full report", "/v1/compliance/full-report", { findings: [{}] }, "reports", 5],
    ["assurance report", "/v1/assurance/report", { findings: [{}] }, "reports", 5],
  ])(
    "enforces the tenant %s quota on the %s route",
    async (_name, url, payload, metric, limit) => {
      const { orgId, key } = mintTenantKey();
      tenantStore.recordUsage(orgId, metric as "ai_queries" | "reports", limit as number);

      const res = await app.inject({
        method: "POST",
        url,
        headers: { "x-api-key": key },
        payload,
      });
      expect(res.statusCode).toBe(402);
      expect(res.json()).toMatchObject({
        code: "quota_exceeded",
        quota: { resource: metric, used: limit, limit, allowed: false },
      });
    },
  );

  it("enforces the tenant ai_queries quota on both PQC lab routes", async () => {
    const { orgId, key } = mintTenantKey();
    tenantStore.recordUsage(orgId, "ai_queries", 50);
    const headers = { "x-api-key": key };
    const bench = await app.inject({
      method: "GET",
      url: "/v1/pqc/benchmark",
      headers,
    });
    expect(bench.statusCode).toBe(402);
    const verify = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      headers,
      payload: { algorithm: "ML-DSA-65", message: "hello" },
    });
    expect(verify.statusCode).toBe(402);
  });

  it("rejects unknown compliance frameworks instead of treating them as NIST", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/compliance/evaluate",
      headers: operatorHeaders(),
      payload: { findings: [], framework: "ISO-27001" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_framework" });
  });

  it("normalizes valid lower-case compliance frameworks", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/compliance/evaluate",
      headers: operatorHeaders(),
      payload: { findings: [], framework: "cnsa" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ framework: "CNSA", total: 0 });
  });

  it.each([
    ["planner", "/v1/plans", true],
    ["PQC verify", "/v1/pqc/verify", true],
    ["assurance report", "/v1/assurance/report", true],
    ["certification issue", "/v1/certify", true],
    ["certification verify", "/v1/certify/verify", false],
  ])("returns 400 on a missing body for %s", async (_name, url, needsKey) => {
    const res = await app.inject({
      method: "POST",
      url,
      headers: needsKey ? operatorHeaders() : {},
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects findings arrays beyond the shared compute bound", async () => {
    const findings = Array.from({ length: 2001 }, () => ({}));
    const res = await app.inject({
      method: "POST",
      url: "/v1/compliance/evaluate",
      headers: operatorHeaders(),
      payload: { findings, framework: "NIST" },
    });
    expect(res.statusCode).toBe(400);
    const risk = await app.inject({
      method: "POST",
      url: "/v1/risk/score",
      headers: operatorHeaders(),
      payload: { findings },
    });
    expect(risk.statusCode).toBe(400);
  });

  it("rejects an invalid PQC algorithm through the request schema", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      headers: operatorHeaders(),
      payload: { algorithm: "not-a-pqc-algorithm", message: "hello" },
    });
    expect(res.statusCode).toBe(400);
  });
});
