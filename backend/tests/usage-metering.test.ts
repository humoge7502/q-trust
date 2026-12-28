import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * D-05 — plan usage metering on scan, AI and report routes.
 *
 * Org-bound credentials (minted tenant API keys and enterprise JWTs) consume
 * the plan quota before the route does work; calls beyond the free limit get
 * HTTP 402 `quota_exceeded`. Operator/unbound credentials stay unmetered.
 */

const TEST_DIR = mkdtempSync(path.join(tmpdir(), "qtrust-metering-"));
const OPERATOR_KEY = "metering-test-operator-key-4b7e2a91";

let registerScannerRoutes: typeof import("../src/routes/scanner.js").registerScannerRoutes;
let registerDependencyRoutes: typeof import("../src/routes/dependencies.js").registerDependencyRoutes;
let registerAiMigrationRoutes: typeof import("../src/routes/ai-migration.js").registerAiMigrationRoutes;
let registerBillingRoutes: typeof import("../src/routes/billing.js").registerBillingRoutes;
let registerAssuranceRoutes: typeof import("../src/routes/assurance.js").registerAssuranceRoutes;
let registerGPURoutes: typeof import("../src/services/gpu-service.js").registerGPURoutes;
let onboardEnterpriseCustomer: typeof import("../src/services/billing.js").onboardEnterpriseCustomer;
let tenantStore: typeof import("../src/services/tenant-store.js").tenantStore;

beforeAll(async () => {
  process.env.QTRUST_EVIDENCE_DB_PATH = path.join(TEST_DIR, "chain.jsonl");
  ({ registerScannerRoutes } = await import("../src/routes/scanner.js"));
  ({ registerDependencyRoutes } = await import("../src/routes/dependencies.js"));
  ({ registerAiMigrationRoutes } = await import("../src/routes/ai-migration.js"));
  ({ registerBillingRoutes } = await import("../src/routes/billing.js"));
  ({ registerAssuranceRoutes } = await import("../src/routes/assurance.js"));
  ({ registerGPURoutes } = await import("../src/services/gpu-service.js"));
  ({ onboardEnterpriseCustomer } = await import("../src/services/billing.js"));
  ({ tenantStore } = await import("../src/services/tenant-store.js"));
});

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
});

describe("D-05 usage metering", () => {
  const originalEnv = process.env;
  let app: FastifyInstance;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = "test";
    process.env.QTRUST_API_KEYS = OPERATOR_KEY;
    process.env.QTRUST_RATE_LIMIT_MAX = "0";
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    tenantStore.reset();

    app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    await app.register(registerDependencyRoutes);
    await app.register(registerAiMigrationRoutes);
    await app.register(registerBillingRoutes);
    await app.register(registerAssuranceRoutes);
    await app.register(registerGPURoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    tenantStore.reset();
    process.env = originalEnv;
  });

  function mintKey(orgId: string): string {
    return tenantStore.createTenantApiKey({
      orgId,
      name: "Metering test key",
      scopes: ["scan:write"],
      createdBy: "metering-test",
    }).plaintextKey;
  }

  it("meters scan routes for tenant keys and denies calls beyond the free scan quota", async () => {
    const org = tenantStore.createOrganization("Metered Scans");
    const key = mintKey(org.id);
    // Free plan allows 25 scans/month; 24 already used leaves one.
    tenantStore.recordUsage(org.id, "scans", 24);

    const allowed = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      headers: { "x-api-key": key },
      payload: { code: "const key = crypto.generateKeyPairSync('rsa');" },
    });
    expect(allowed.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(25);

    const denied = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      headers: { "x-api-key": key },
      payload: { code: "const key = crypto.generateKeyPairSync('rsa');" },
    });
    expect(denied.statusCode).toBe(402);
    expect(denied.json()).toMatchObject({
      code: "quota_exceeded",
      quota: { allowed: false, resource: "scans", used: 25, limit: 25, planTier: "free" },
    });
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(25);

    const dependencyDenied = await app.inject({
      method: "POST",
      url: "/v1/scan/dependencies",
      headers: { "x-api-key": key },
      payload: { files: [{ filename: "package.json", content: "{}" }] },
    });
    expect(dependencyDenied.statusCode).toBe(402);
    expect(dependencyDenied.json()).toMatchObject({ code: "quota_exceeded" });
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(25);
  });

  it("meters the authenticated AI routes against the ai_queries quota", async () => {
    const org = tenantStore.createOrganization("Metered AI");
    const key = mintKey(org.id);
    tenantStore.recordUsage(org.id, "ai_queries", 50);

    const classify = await app.inject({
      method: "POST",
      url: "/v1/ai/codebert/classify",
      headers: { "x-api-key": key },
      payload: { code: "rsa.GenerateKey(2048)" },
    });
    expect(classify.statusCode).toBe(402);
    expect(classify.json()).toMatchObject({
      code: "quota_exceeded",
      quota: { resource: "ai_queries", used: 50, limit: 50 },
    });

    const dependencies = await app.inject({
      method: "POST",
      url: "/v1/ai/dependencies/analyze",
      headers: { "x-api-key": key },
      payload: { files: [{ filename: "package.json", content: "{}" }] },
    });
    expect(dependencies.statusCode).toBe(402);
    expect(dependencies.json()).toMatchObject({ code: "quota_exceeded" });
    expect(tenantStore.getMonthlyUsage(org.id).ai_queries).toBe(50);
  });

  it("meters GPU compute and assurance report routes for tenant keys", async () => {
    const org = tenantStore.createOrganization("Metered Compute");
    const key = mintKey(org.id);
    tenantStore.recordUsage(org.id, "scans", 25);
    tenantStore.recordUsage(org.id, "reports", 5);

    const gpu = await app.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      headers: { "x-api-key": key },
      payload: { cbom: { assets: [] } },
    });
    expect(gpu.statusCode).toBe(402);
    expect(gpu.json()).toMatchObject({
      code: "quota_exceeded",
      quota: { resource: "scans", used: 25, limit: 25 },
    });

    const assurance = await app.inject({
      method: "POST",
      url: "/v1/assurance/report",
      headers: { "x-api-key": key },
      payload: { findings: [] },
    });
    expect(assurance.statusCode).toBe(402);
    expect(assurance.json()).toMatchObject({
      code: "quota_exceeded",
      quota: { resource: "reports", used: 5, limit: 5 },
    });
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(25);
    expect(tenantStore.getMonthlyUsage(org.id).reports).toBe(5);
  });

  it("meters enterprise reports for JWT callers exactly once per request", async () => {
    const onboarded = await onboardEnterpriseCustomer({
      organizationName: "Metered Reports",
      ownerEmail: "reports@metered.example",
      ownerName: "Report Owner",
      password: "StrongPassword123!",
    });
    const orgId = onboarded.organization.id;
    const auth = { authorization: `Bearer ${onboarded.accessToken}` };
    // Free plan allows 5 reports/month; 4 already used leaves one.
    tenantStore.recordUsage(orgId, "reports", 4);

    const allowed = await app.inject({
      method: "GET",
      url: "/v1/billing/enterprise-report",
      headers: auth,
    });
    expect(allowed.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(orgId).reports).toBe(5);

    const denied = await app.inject({
      method: "GET",
      url: "/v1/billing/enterprise-report",
      headers: auth,
    });
    expect(denied.statusCode).toBe(402);
    expect(denied.json()).toMatchObject({
      code: "quota_exceeded",
      quota: { resource: "reports", used: 5, limit: 5 },
    });
    expect(tenantStore.getMonthlyUsage(orgId).reports).toBe(5);
  });

  it("does not meter unbound operator keys or dev-open requests", async () => {
    const org = tenantStore.createOrganization("Unmetered Org");

    const operator = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      headers: { "x-api-key": OPERATOR_KEY },
      payload: { code: "const x = 1;" },
    });
    expect(operator.statusCode).toBe(200);

    process.env.QTRUST_API_KEYS = "";
    const devOpen = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      payload: { code: "const x = 1;" },
    });
    expect(devOpen.statusCode).toBe(200);

    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(0);
  });
});
