import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Composed at runtime so secret scanners never see credential-shaped literals.
const OPERATOR_KEY = ["qt80", "operator", "key", "test", "6d1f"].join("-");
const SHARED_SECRET = ["qt80", "proxy", "shared", "secret", "test", "4f9c", "2a7b"].join("-");
const PROXY_URL = "https://scanner-hosted.test.invalid";
const ENV_KEYS = [
  "NODE_ENV",
  "QTRUST_STANDALONE",
  "QTRUST_SERVERLESS",
  "QTRUST_SCANNER_PROXY_URL",
  "QTRUST_SCANNER_PROXY_SHARED_SECRET",
  "QTRUST_API_KEYS",
  "QTRUST_RATE_LIMIT_MAX",
  "QTRUST_REDIS_URL",
  "REDIS_URL",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

const fetchMock = vi.fn();
let server: FastifyInstance | undefined;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

// Hosted-proxy mode must be set before server.ts is imported: the module
// computes IS_SERVERLESS at import time and would otherwise bind a port.
process.env.NODE_ENV = "test";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_SCANNER_PROXY_URL = PROXY_URL;
process.env.QTRUST_SCANNER_PROXY_SHARED_SECRET = SHARED_SECRET;
process.env.QTRUST_API_KEYS = OPERATOR_KEY;
process.env.QTRUST_RATE_LIMIT_MAX = "0";
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;

// Keep the heavy module import outside the hook so the full-suite load cannot
// turn module loading into a beforeAll timeout.
const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchMock);
  server = await buildServer();
  await server.ready();
}, 180_000);

afterAll(async () => {
  if (server) await server.close();
  tenantStore.reset();
  vi.unstubAllGlobals();
  for (const key of ENV_KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  tenantStore.reset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse({ findings: [] }));
});

describe("QT-80 hosted scanner proxy", () => {
  it("rejects unauthenticated and tenant-scoped scan requests before calling upstream", async () => {
    const payload = { directory: "/tmp/qt80-project" };

    const unauth = await server!.inject({
      method: "POST",
      url: "/v1/scan/source",
      payload,
    });
    expect(unauth.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();

    const org = tenantStore.createOrganization("QT80 scan org");
    const key = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "QT80 scan key",
      scopes: ["scan:write"],
      createdBy: "qt80-test",
    }).plaintextKey;

    const tenant = await server!.inject({
      method: "POST",
      url: "/v1/scan/source",
      headers: { "x-api-key": key },
      payload,
    });
    expect(tenant.statusCode).toBe(403);
    expect(String(tenant.json().error)).toMatch(/scoped to one organisation|operator/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(0);
  });

  it("enforces tenant-key scopes before forwarding a proxied GPU request", async () => {
    const org = tenantStore.createOrganization("QT80 scoped org");
    const readOnlyKey = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "QT80 projects read key",
      scopes: ["projects:read"],
      createdBy: "qt80-test",
    }).plaintextKey;

    const denied = await server!.inject({
      method: "GET",
      url: "/v1/gpu/status",
      headers: { "x-api-key": readOnlyKey },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({
      code: "insufficient_scope",
      required_scope: "scan:write",
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const allowedKey = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "QT80 scan key",
      scopes: ["scan:write"],
      createdBy: "qt80-test",
    }).plaintextKey;
    const allowed = await server!.inject({
      method: "GET",
      url: "/v1/gpu/status",
      headers: { "x-api-key": allowedKey },
    });
    expect(allowed.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("forwards allowlisted auth headers and the original JSON body for operator requests", async () => {
    const payload = { directory: "/tmp/qt80-project" };
    const res = await server!.inject({
      method: "POST",
      url: "/v1/scan/source",
      headers: {
        "x-api-key": OPERATOR_KEY,
        authorization: "Bearer upstream-jwt",
        "x-qtrust-session": "session-token",
        "x-qtrust-api-key": "legacy-key",
        "x-qtrust-proxy-accounting": "forged.client.token",
        cookie: "qt80-cookie-must-not-be-forwarded",
      },
      payload,
    });
    expect(res.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PROXY_URL}/v1/scan/source`);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(OPERATOR_KEY);
    expect(headers.authorization).toBe("Bearer upstream-jwt");
    expect(headers["x-qtrust-session"]).toBe("session-token");
    expect(headers["x-qtrust-api-key"]).toBe("legacy-key");
    expect(headers["x-qtrust-proxy-accounting"]).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(init.body).toBe(JSON.stringify(payload));
  });

  it("does not consume quota locally, forwards a signed accounting token, and propagates upstream denial", async () => {
    const org = tenantStore.createOrganization("QT80 GPU org");
    const key = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "QT80 GPU key",
      scopes: ["scan:write"],
      createdBy: "qt80-test",
    }).plaintextKey;
    // Free plan allows 25 scans/month; 24 already used leaves one.
    tenantStore.recordUsage(org.id, "scans", 24);

    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/v1/gpu/status")
        ? jsonResponse({ available: false, device_name: null, memory_total_gb: null, models_loaded: [] })
        : jsonResponse({ score: 0.1, is_anomalous: false }),
    );

    const allowed = await server!.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      headers: { "x-api-key": key },
      payload: { cbom: { assets: [] } },
    });
    expect(allowed.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The upstream route is the sole quota authority. The proxy must not
    // charge locally, or a shared store would charge one request twice.
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(24);
    const forwardedHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(forwardedHeaders["x-qtrust-proxy-accounting"]).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "Monthly scan quota exceeded for the current plan.",
          code: "quota_exceeded",
          quota: { allowed: false, resource: "scans", used: 25, limit: 25, planTier: "free" },
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      ),
    );
    const upstreamDenied = await server!.inject({
      method: "POST",
      url: "/v1/gpu/anomaly/score",
      headers: { "x-api-key": key },
      payload: { cbom: { assets: [] } },
    });
    expect(upstreamDenied.statusCode).toBe(402);
    expect(upstreamDenied.json().code).toBe("quota_exceeded");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tenantStore.getMonthlyUsage(org.id).scans).toBe(24);

    const status = await server!.inject({
      method: "GET",
      url: "/v1/gpu/status",
      headers: { "x-api-key": key },
    });
    expect(status.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not forward unregistered /v1/scan paths", async () => {
    const res = await server!.inject({
      method: "GET",
      url: "/v1/scan/not-a-real-route",
      headers: { "x-api-key": OPERATOR_KEY },
    });
    expect(res.statusCode).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects oversized proxied bodies with 413 before upstream", async () => {
    const res = await server!.inject({
      method: "POST",
      url: "/v1/scan/source",
      headers: { "x-api-key": OPERATOR_KEY },
      payload: { directory: "/tmp/" + "a".repeat(1024 * 1024) },
    });
    expect(res.statusCode).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
