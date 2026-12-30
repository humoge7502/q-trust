import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const TEST_DIR = mkdtempSync(path.join(tmpdir(), "qtrust-qt60-"));
const ROUTES_FILE = path.join(TEST_DIR, "routes.jsonl");
process.env.QTRUST_EVIDENCE_DB_PATH = ROUTES_FILE;
process.env.QTRUST_API_KEYS =
  "qt60-operator,qt60-tenant-a=did:qtrust:org:qt60-a,qt60-tenant-b=did:qtrust:org:qt60-b";

const {
  createEvidenceStore,
  EvidencePayloadTooLargeError,
  clearChainVerifyCacheForTests,
  verifyChainCached,
} = await import("../src/services/evidence-store.js");
const { registerScannerRoutes } = await import("../src/routes/scanner.js");

const ENV_KEYS = [
  "QTRUST_EVIDENCE_MAX_BYTES",
  "QTRUST_EVIDENCE_ORG_QUOTA",
  "QTRUST_EVIDENCE_ORG_DAILY_QUOTA",
  "QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function freshStore(name: string) {
  process.env.QTRUST_EVIDENCE_DB_PATH = path.join(TEST_DIR, `${name}.jsonl`);
  return createEvidenceStore("");
}

function restoreLimits() {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  restoreLimits();
  process.env.QTRUST_EVIDENCE_DB_PATH = ROUTES_FILE;
  clearChainVerifyCacheForTests();
});

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
  restoreLimits();
});

describe("QT-60 evidence payload, quota, and verification bounds", () => {
  it("rejects serialized evidence payloads above 8 KiB before append", async () => {
    const store = freshStore("payload");
    const org = "did:qtrust:org:qt60-payload";
    await expect(
      store.append(
        {
          scanTarget: "oversize",
          riskSummary: { blob: "a".repeat(9_000) },
          timestamp: new Date().toISOString(),
        },
        { orgId: org },
      ),
    ).rejects.toBeInstanceOf(EvidencePayloadTooLargeError);
    expect(await store.count()).toBe(0);
    expect(await store.countForOrg(org)).toBe(0);
  });

  it("enforces a per-org total quota without blocking another tenant", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "2";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "100";
    const store = freshStore("org-quota");
    const orgA = "did:qtrust:org:qt60-a";
    const orgB = "did:qtrust:org:qt60-b";
    for (let i = 0; i < 2; i += 1) {
      await store.append(
        { scanTarget: `a-${i}`, timestamp: new Date().toISOString() },
        { orgId: orgA },
      );
    }
    await expect(
      store.append(
        { scanTarget: "a-3", timestamp: new Date().toISOString() },
        { orgId: orgA },
      ),
    ).rejects.toMatchObject({ scope: "org_total", limit: 2 });
    await store.append(
      { scanTarget: "b-1", timestamp: new Date().toISOString() },
      { orgId: orgB },
    );
    expect(await store.countForOrg(orgA)).toBe(2);
    expect(await store.countForOrg(orgB)).toBe(1);
    expect(await store.count()).toBe(3);
  });

  it("enforces a per-org daily append quota", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "1";
    const store = freshStore("daily-quota");
    const org = "did:qtrust:org:qt60-daily";
    await store.append(
      { scanTarget: "first", timestamp: new Date().toISOString() },
      { orgId: org },
    );
    await expect(
      store.append(
        { scanTarget: "second", timestamp: new Date().toISOString() },
        { orgId: org },
      ),
    ).rejects.toMatchObject({ scope: "org_daily", limit: 1 });
    expect(await store.countForOrg(org)).toBe(1);
  });

  it("verifies the chain in bounded batches and caches the result", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "100";
    const store = freshStore("batched");
    for (let i = 0; i < 5; i += 1) {
      await store.append({
        scanTarget: `batch-${i}`,
        timestamp: new Date().toISOString(),
      });
    }
    const verified = await store.verifyBatched({ batchSize: 2 });
    expect(verified).toMatchObject({
      valid: true,
      chainLength: 5,
      snapshotThroughIndex: 4,
      verifiedThroughIndex: 4,
    });
    expect(verified.head?.chainIndex).toBe(4);
    expect(await verifyChainCached(store)).toMatchObject({
      valid: true,
      chainLength: 5,
      snapshotThroughIndex: 4,
      verifiedThroughIndex: 4,
    });
  });

  it("returns 413/429 from the HTTP routes and isolates tenant quotas", async () => {
    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    try {
      const oversize = await app.inject({
        method: "POST",
        url: "/v1/evidence/create",
        headers: { "x-api-key": "qt60-operator" },
        payload: {
          scanResultHash: "a".repeat(64),
          scanTarget: "oversize",
          findingsCount: 1,
          riskSummary: { blob: "b".repeat(9_000) },
        },
      });
      expect(oversize.statusCode).toBe(413);
      expect(oversize.json().code).toBe("EVIDENCE_PAYLOAD_TOO_LARGE");

      const verifyOversize = await app.inject({
        method: "POST",
        url: "/v1/evidence/verify",
        payload: {
          ledger: {
            version: "1.1",
            data: { scanTarget: "x", riskSummary: { blob: "c".repeat(9_000) } },
            integrityHash: "0".repeat(64),
            previousHash: "0".repeat(64),
            chainIndex: 0,
          },
        },
      });
      expect(verifyOversize.statusCode).toBe(413);
      expect(verifyOversize.json().reason).toBe("payload_too_large");

      process.env.QTRUST_EVIDENCE_ORG_QUOTA = "1";
      process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "10";
      const first = await app.inject({
        method: "POST",
        url: "/v1/evidence/create",
        headers: { "x-api-key": "qt60-tenant-a" },
        payload: {
          scanResultHash: "d".repeat(64),
          scanTarget: "tenant-a",
          findingsCount: 1,
          riskSummary: {},
        },
      });
      expect(first.statusCode).toBe(200);
      const second = await app.inject({
        method: "POST",
        url: "/v1/evidence/create",
        headers: { "x-api-key": "qt60-tenant-a" },
        payload: {
          scanResultHash: "e".repeat(64),
          scanTarget: "tenant-a-2",
          findingsCount: 1,
          riskSummary: {},
        },
      });
      expect(second.statusCode).toBe(429);
      expect(second.json()).toMatchObject({
        code: "EVIDENCE_QUOTA_EXCEEDED",
        scope: "org_total",
        limit: 1,
      });
      const otherTenant = await app.inject({
        method: "POST",
        url: "/v1/evidence/create",
        headers: { "x-api-key": "qt60-tenant-b" },
        payload: {
          scanResultHash: "f".repeat(64),
          scanTarget: "tenant-b",
          findingsCount: 1,
          riskSummary: {},
        },
      });
      expect(otherTenant.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
