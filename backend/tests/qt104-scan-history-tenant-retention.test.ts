import { afterAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createScanHistoryStore, scanHistoryStore } from "../src/services/scan-history-store.js";
import { registerScannerRoutes } from "../src/routes/scanner.js";
import { tenantStore } from "../src/services/tenant-store.js";

process.env.QTRUST_API_KEYS = "qt104-operator-key";

const entry = (hash: string, timestamp: string, count: number) => ({
  targetHash: hash,
  type: "source",
  timestamp,
  count,
});

describe("QT-104 scan-history tenant isolation and retention", () => {
  let app: FastifyInstance;

  async function bootstrap() {
    app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    await app.ready();
  }

  beforeEach(async () => {
    if (app) await app.close();
    await bootstrap();
  });

  afterAll(async () => {
    if (app) await app.close();
    delete process.env.QTRUST_API_KEYS;
  });

  function mintTenantKey() {
    const org = tenantStore.createOrganization(`Qt104-${Date.now()}`);
    const minted = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "qt104",
      scopes: ["scan:read"],
      createdBy: "test",
    });
    return minted.plaintextKey;
  }

  it("serves the deployment-wide history to an operator key", async () => {
    await scanHistoryStore.append(entry("op-a", "2026-10-04T09:00:00.000Z", 3));
    const res = await app.inject({
      method: "GET",
      url: "/v1/stats",
      headers: { "x-api-key": "qt104-operator-key" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.scope).toBe("deployment");
    expect(body.retainedScans).toBeGreaterThanOrEqual(1);
    expect(body.scanHistory.map((e: { targetHash: string }) => e.targetHash)).toContain("op-a");
  });

  it("refuses an org-bound tenant key with 403 operator_only", async () => {
    const tenantKey = mintTenantKey();
    const res = await app.inject({
      method: "GET",
      url: "/v1/stats",
      headers: { "x-api-key": tenantKey },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "operator_only" });
  });

  it("rejects a missing credential", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/stats" });
    expect(res.statusCode).toBe(401);
  });

  it("labels the counters as a bounded rolling window, not lifetime totals", async () => {
    await scanHistoryStore.append(entry("win-a", "2026-10-04T10:00:00.000Z", 2));
    const res = await app.inject({
      method: "GET",
      url: "/v1/stats",
      headers: { "x-api-key": "qt104-operator-key" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totalScans).toBeUndefined();
    expect(body.totalFindings).toBeUndefined();
    expect(body.retention).toMatchObject({ maxEntries: 10_000, rollingWindow: true });
    expect(typeof body.retention.oldestEntryAt).toBe("string");
  });

  it("reports retention for the in-memory store, including the empty case", async () => {
    const store = createScanHistoryStore("");
    expect(await store.retention()).toEqual({
      maxEntries: 10_000,
      rollingWindow: true,
      oldestEntryAt: null,
    });
    await store.append(entry("m1", "2026-10-04T11:00:00.000Z", 1));
    expect(await store.retention()).toMatchObject({
      oldestEntryAt: "2026-10-04T11:00:00.000Z",
    });
  });
});
