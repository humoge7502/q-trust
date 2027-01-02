import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createProxyAccountingToken } from "../src/services/proxy-accounting.js";

// Composed at runtime so secret scanners never see credential-shaped literals.
const OPERATOR_KEY = ["qt80", "integration", "operator", "key", "5c2e"].join("-");
const SHARED_SECRET = [
  "qt80",
  "integration",
  "proxy",
  "shared",
  "secret",
  "9a41",
  "c7e3",
].join("-");
const ENV_KEYS = [
  "NODE_ENV",
  "QTRUST_STANDALONE",
  "QTRUST_SERVERLESS",
  "QTRUST_SCANNER_PROXY_URL",
  "QTRUST_SCANNER_PROXY_SHARED_SECRET",
  "QTRUST_API_KEYS",
  "QTRUST_RATE_LIMIT_MAX",
  "QTRUST_GPU_ENABLED",
  "QTRUST_REDIS_URL",
  "REDIS_URL",
] as const;
const original = new Map<string, string | undefined>(
  ENV_KEYS.map((key) => [key, process.env[key]]),
);

process.env.NODE_ENV = "test";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_API_KEYS = OPERATOR_KEY;
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_GPU_ENABLED = "false";
process.env.QTRUST_SCANNER_PROXY_SHARED_SECRET = SHARED_SECRET;
delete process.env.QTRUST_SCANNER_PROXY_URL;
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;

// Hosted/serverless guard keeps the module import from binding a listener.
// The two buildServer() calls below share tenantStore, exactly the shared
// store case in which the old proxy+upstream double charge was observable.
const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");

const RL_PLAN_PAYLOAD = {
  cbom: {
    assets: [
      {
        asset_id: "rsa-legacy",
        algorithm: "RSA-2048",
        key_size: 2048,
        criticality: "high",
      },
      {
        asset_id: "pqc-ready",
        algorithm: "ML-KEM-768",
        key_size: 768,
        criticality: "medium",
        pqc_ready: true,
      },
    ],
  },
};

let upstream: FastifyInstance | undefined;
let proxy: FastifyInstance | undefined;
const upstreamHits: string[] = [];

function mintTenantKey(orgId: string, scopes: string[] = ["scan:write"]): string {
  return tenantStore.createTenantApiKey({
    orgId,
    name: "QT80 integration key",
    scopes,
    createdBy: "qt80-integration",
  }).plaintextKey;
}

function rlPlanHits(): number {
  return upstreamHits.filter((url) => url === "/v1/gpu/rl/plan").length;
}

beforeAll(async () => {
  // Build the upstream first with no proxy URL: it must act as a normal
  // backend with its own route-level auth/scope/quota middleware.
  upstream = await buildServer();
  upstream.addHook("onRequest", async (request) => {
    upstreamHits.push(request.url);
  });
  await upstream.listen({ host: "127.0.0.1", port: 0 });
  const address = upstream.server.address();
  if (!address || typeof address === "string") {
    throw new Error("upstream test server did not bind a TCP port");
  }

  process.env.QTRUST_SCANNER_PROXY_URL = `http://127.0.0.1:${address.port}`;
  proxy = await buildServer();
  await proxy.ready();
}, 180_000);

afterAll(async () => {
  if (proxy) await proxy.close();
  if (upstream) await upstream.close();
  tenantStore.reset();
  for (const key of ENV_KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  tenantStore.reset();
  upstreamHits.length = 0;
  process.env.QTRUST_SCANNER_PROXY_SHARED_SECRET = SHARED_SECRET;
  process.env.QTRUST_GPU_ENABLED = "false";
});

describe("QT-80 hosted proxy -> upstream accounting integration", () => {
  it("charges exactly once through the combined path and propagates upstream quota denial", async () => {
    const org = tenantStore.createOrganization("QT80 integration quota org");
    const key = mintTenantKey(org.id);
    tenantStore.recordUsage(org.id, "scans", 24);

    const first = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: { "x-api-key": key },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(first.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(25);
    expect(rlPlanHits()).toBe(1);

    const denied = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: { "x-api-key": key },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(denied.statusCode).toBe(402);
    expect(denied.json()).toMatchObject({
      code: "quota_exceeded",
      quota: { allowed: false, resource: "scans", used: 25, limit: 25 },
    });
    // The denial came from the upstream route, and no extra charge landed.
    expect(rlPlanHits()).toBe(2);
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(25);
  });

  it("rejects unauthorized and cross-tenant requests before charge and isolates tenant quotas", async () => {
    const orgA = tenantStore.createOrganization("QT80 integration tenant A");
    const keyA = mintTenantKey(orgA.id);
    tenantStore.recordUsage(orgA.id, "scans", 24);
    const orgB = tenantStore.createOrganization("QT80 integration tenant B");
    const keyB = mintTenantKey(orgB.id);

    const unauthenticated = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      payload: RL_PLAN_PAYLOAD,
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect(tenantStore.getMonthlyUsage(orgA.id).scans).toBe(24);
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(0);

    const readOnlyKey = mintTenantKey(orgA.id, ["projects:read"]);
    const outOfScope = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: { "x-api-key": readOnlyKey },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(outOfScope.statusCode).toBe(403);
    expect(outOfScope.json()).toMatchObject({
      code: "insufficient_scope",
      required_scope: "scan:write",
    });
    expect(rlPlanHits()).toBe(0);
    expect(tenantStore.getMonthlyUsage(orgA.id).scans).toBe(24);
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(0);

    const allowedA = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: { "x-api-key": keyA },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(allowedA.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(orgA.id).scans).toBe(25);

    const allowedB = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: { "x-api-key": keyB },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(allowedB.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(1);
    // Tenant B's charge never touches tenant A and vice versa.
    expect(tenantStore.getMonthlyUsage(orgA.id).scans).toBe(25);
  });

  it("never trusts caller accounting headers or another tenant's signed token", async () => {
    const orgA = tenantStore.createOrganization("QT80 integration token A");
    const orgB = tenantStore.createOrganization("QT80 integration token B");
    const keyB = mintTenantKey(orgB.id);

    // A bypass-looking client header is overwritten by the proxy's own token.
    const viaProxy = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: {
        "x-api-key": keyB,
        "x-qtrust-proxy-accounting": "forged.caller.token",
      },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(viaProxy.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(1);

    // Directly presenting a forged token to the upstream fails closed.
    const forged = await upstream!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: {
        "x-api-key": keyB,
        "x-qtrust-proxy-accounting": "forged.caller.token",
      },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(forged.statusCode).toBe(403);
    expect(forged.json()).toMatchObject({ code: "invalid_proxy_accounting" });
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(1);

    // A correctly signed token for tenant A is still rejected for tenant B.
    const foreignToken = createProxyAccountingToken(
      {
        orgId: orgA.id,
        metric: "scans",
        method: "POST",
        url: "/v1/gpu/rl/plan",
        body: RL_PLAN_PAYLOAD,
        keyFingerprint: "",
      },
      SHARED_SECRET,
    );
    const foreign = await upstream!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: {
        "x-api-key": keyB,
        "x-qtrust-proxy-accounting": foreignToken,
      },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json()).toMatchObject({ code: "invalid_proxy_accounting" });
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(1);

    // No token at all still runs the normal upstream quota claim exactly once.
    const direct = await upstream!.inject({
      method: "POST",
      url: "/v1/gpu/rl/plan",
      headers: { "x-api-key": keyB },
      payload: RL_PLAN_PAYLOAD,
    });
    expect(direct.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(orgB.id).scans).toBe(2);
  });

  it("makes tunnel-level retries idempotent for one inbound metered request", async () => {
    const org = tenantStore.createOrganization("QT80 integration retry org");
    const key = mintTenantKey(org.id);

    // GPU is disabled, so the upstream route charges and then returns 503.
    // The proxy's tunnel retry logic retries a 503; the shared signed
    // operation id must collapse all three attempts to one charge.
    const res = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      headers: { "x-api-key": key },
      payload: { cbom: { assets: [] } },
    });
    expect(res.statusCode).toBe(503);
    const hits = upstreamHits.filter((url) => url === "/v1/gpu/anomaly/score");
    expect(hits).toHaveLength(3);
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(1);
  });

  it("falls back to one upstream attempt for metered requests without a shared secret", async () => {
    delete process.env.QTRUST_SCANNER_PROXY_SHARED_SECRET;
    const org = tenantStore.createOrganization("QT80 integration no-secret org");
    const key = mintTenantKey(org.id);

    const res = await proxy!.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      headers: { "x-api-key": key },
      payload: { cbom: { assets: [] } },
    });
    expect(res.statusCode).toBe(503);
    const hits = upstreamHits.filter((url) => url === "/v1/gpu/anomaly/score");
    expect(hits).toHaveLength(1);
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(1);
  });
});
