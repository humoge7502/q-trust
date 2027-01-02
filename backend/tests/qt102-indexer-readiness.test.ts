import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";

const hoisted = vi.hoisted(() => ({
  query: vi.fn(),
  readContract: vi.fn(),
  getBlockNumber: vi.fn(),
}));

vi.mock("pg", () => {
  class Pool {
    query = hoisted.query;
    connect = vi.fn();
    end = vi.fn();
    // indexer.ts registers an error listener on the pool.
    on = vi.fn();
    removeListener = vi.fn();
  }
  return { default: { Pool } };
});

vi.mock("../src/config.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    publicClient: {
      readContract: hoisted.readContract,
      getBlockNumber: hoisted.getBlockNumber,
    },
    CONTRACTS: {
      ...(actual.CONTRACTS as Record<string, unknown>),
      assetRegistry: `0x${"11".repeat(20)}`,
      vendorRegistry: `0x${"22".repeat(20)}`,
      migrationRegistry: `0x${"33".repeat(20)}`,
      auditRegistry: `0x${"44".repeat(20)}`,
    },
  };
});

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    getBlockNumber: hoisted.getBlockNumber,
    readContract: hoisted.readContract,
  }),
}));

const ORG: Address = `0x${"aa".repeat(20)}`;
const ASSET_A = `0x${"a1".repeat(32)}`;
const ASSET_B = `0x${"b2".repeat(32)}`;
const MIGRATION_A = `0x${"c3".repeat(32)}`;
const MIGRATION_B = `0x${"d4".repeat(32)}`;
const ATTESTATION_A = `0x${"e5".repeat(32)}`;
const ATTESTATION_B = `0x${"f6".repeat(32)}`;

type ContractCall = { functionName?: string; args?: readonly unknown[] };

function asset(id: string) {
  return {
    assetId: id,
    orgDid: ORG,
    cbomHash: `0x${"ab".repeat(32)}`,
    metadataURI: "ipfs://asset",
    timestamp: 1_700_000_000n,
    lastUpdated: 1_700_000_001n,
    active: true,
  };
}

function migration(id: string, verified: boolean) {
  return {
    assetId: ASSET_A,
    orgDid: ORG,
    fromAlgorithm: "RSA-2048",
    toAlgorithm: "ML-KEM-768",
    evidenceHash: `0x${"cd".repeat(32)}`,
    evidenceURI: "ipfs://migration",
    timestamp: 1_700_000_000n,
    verified,
    _id: id,
  };
}

function attestation(vendorDid: Address) {
  return {
    vendorDid,
    productId: "product",
    version: "1.0.0",
    algorithm: "ML-KEM-768",
    supported: true,
    evidenceURI: "ipfs://attestation",
    timestamp: 1_700_000_000n,
    revoked: false,
  };
}

function noCursor() {
  hoisted.query.mockImplementation(async (sql: string) => {
    if (String(sql).includes("FROM indexer_state")) {
      return { rows: [], rowCount: 0 };
    }
    throw new Error(`unexpected query: ${sql}`);
  });
}

describe("QT-102 indexer readiness and RPC read completeness", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QTRUST_PG_URL: "postgres://test",
      QTRUST_ASSET_REGISTRY_ADDRESS: `0x${"11".repeat(20)}`,
      QTRUST_VENDOR_REGISTRY_ADDRESS: `0x${"22".repeat(20)}`,
      QTRUST_MIGRATION_REGISTRY_ADDRESS: `0x${"33".repeat(20)}`,
      QTRUST_AUDIT_REGISTRY_ADDRESS: `0x${"44".repeat(20)}`,
      QTRUST_INDEXER_CONFIRMATION_DEPTH: "0",
    };
    hoisted.query.mockReset();
    hoisted.readContract.mockReset();
    hoisted.getBlockNumber.mockReset().mockResolvedValue(99n);
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it("requires every stream, the selected chain, completed scan and a fresh cursor against head", async () => {
    const { getIndexerReadiness, isIndexerReadable, INDEXER_STREAM_KEYS } = await import(
      "../src/services/indexer.js"
    );
    const { CHAIN_ID } = await import("../src/config.js");
    type StateRow = { key: string; block: string; chain_id: number; scan_complete: boolean };
    const rows: StateRow[] = INDEXER_STREAM_KEYS.assets.map((key) => ({
      key,
      block: "101",
      chain_id: CHAIN_ID,
      scan_complete: true,
    }));
    hoisted.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (!String(sql).includes("FROM indexer_state")) throw new Error(`unexpected query: ${sql}`);
      const keys = Array.isArray(params?.[0]) ? (params[0] as string[]) : [];
      const matched = rows.filter((row) => keys.includes(row.key));
      return { rows: matched.map((row) => ({ ...row })), rowCount: matched.length };
    });
    hoisted.getBlockNumber.mockResolvedValue(100n);

    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(true);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toEqual({
      complete: true,
      fresh: true,
      stale: false,
      observedCursor: "101",
      currentHead: "100",
      lagBlocks: 0,
      reason: "fresh",
    });
    expect(hoisted.getBlockNumber).toHaveBeenLastCalledWith({ cacheTime: 0 });

    // Only one stream cursor present: the others are unavailable/behind.
    rows.splice(1);
    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(false);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: false,
      fresh: false,
      stale: true,
      reason: "incomplete_streams",
    });

    // A cursor from another chain is not authoritative.
    rows.splice(0, rows.length, ...INDEXER_STREAM_KEYS.assets.map((key) => ({
      key, block: "101", chain_id: CHAIN_ID + 1, scan_complete: true,
    })));
    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(false);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: false,
      fresh: false,
      stale: true,
      observedCursor: "101",
      reason: "wrong_chain",
    });

    // Initial catch-up incomplete.
    rows.forEach((row) => { row.chain_id = CHAIN_ID; row.scan_complete = false; });
    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(false);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: false,
      stale: true,
      observedCursor: "101",
      reason: "scan_incomplete",
    });

    // Required streams disagree on the unified cursor.
    rows.forEach((row, index) => { row.scan_complete = true; row.block = String(101 + index); });
    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(false);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: false,
      fresh: false,
      stale: true,
      observedCursor: null,
      reason: "cursor_mismatch",
    });

    // Complete cursors ahead of the observed head (e.g. a lagging endpoint or
    // reorg) must not be presented as fresh either.
    rows.forEach((row) => { row.block = "102"; });
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: true,
      fresh: false,
      stale: true,
      observedCursor: "102",
      currentHead: "100",
      reason: "cursor_ahead_of_head",
    });

    hoisted.query.mockRejectedValue(new Error('relation "indexer_state" does not exist'));
    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(false);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: false,
      fresh: false,
      stale: true,
      observedCursor: null,
      currentHead: null,
      reason: "unavailable",
    });
  });

  it("marks complete cursors stale when head advanced after an outage and falls back to RPC", async () => {
    const { getIndexerReadiness, INDEXER_STREAM_KEYS } = await import(
      "../src/services/indexer.js"
    );
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.getBlockNumber.mockResolvedValue(105n);
    hoisted.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (!String(sql).includes("FROM indexer_state")) {
        throw new Error(`unexpected query: ${sql}`);
      }
      const keys = Array.isArray(params?.[0]) ? (params[0] as string[]) : [];
      return {
        rows: keys.map((key) => ({
          key,
          block: "101",
          chain_id: CHAIN_ID,
          scan_complete: true,
        })),
        rowCount: keys.length,
      };
    });

    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toEqual({
      complete: true,
      fresh: false,
      stale: true,
      observedCursor: "101",
      currentHead: "105",
      lagBlocks: 5,
      reason: "stale",
    });

    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAssetsByOrg") return [ASSET_A];
      if (call.functionName === "getAsset") return asset(String(call.args?.[0]));
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });
    const { getAssetsByOrg } = await import("../src/services/verify.js");
    const page = await getAssetsByOrg(ORG, 0, 50);

    expect(page.items.map((item) => item.asset_id)).toEqual([ASSET_A]);
    expect(hoisted.readContract).toHaveBeenCalled();
    // The stale indexed rows were never queried; every SQL call was the
    // readiness probe that rejected them.
    expect(
      hoisted.query.mock.calls.every(([sql]) => String(sql).includes("FROM indexer_state")),
    ).toBe(true);
  });

  it("recovers freshness after the indexer catches up to the current head", async () => {
    const { getIndexerReadiness, INDEXER_STREAM_KEYS } = await import(
      "../src/services/indexer.js"
    );
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.getBlockNumber.mockResolvedValue(105n);
    let cursor = "101";
    hoisted.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      const text = String(sql);
      if (text.includes("FROM indexer_state")) {
        const keys = Array.isArray(params?.[0]) ? (params[0] as string[]) : [];
        return {
          rows: keys.map((key) => ({
            key,
            block: cursor,
            chain_id: CHAIN_ID,
            scan_complete: true,
          })),
          rowCount: keys.length,
        };
      }
      if (text.includes("AS has_gap")) {
        return { rows: [{ has_gap: false }], rowCount: 1 };
      }
      if (text.includes("COUNT(*)::int AS count FROM assets")) {
        return { rows: [{ count: 1 }], rowCount: 1 };
      }
      if (text.includes("FROM assets")) {
        return {
          rows: [
            {
              asset_id: ASSET_A,
              org_did: ORG,
              cbom_hash: `0x${"ab".repeat(32)}`,
              metadata_uri: "ipfs://indexed",
              timestamp: 1_700_000_000,
              last_updated: 1_700_000_001,
              active: true,
            },
          ],
          rowCount: 1,
        };
      }
      throw new Error(`unexpected query: ${text}`);
    });

    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: true,
      fresh: false,
      stale: true,
      observedCursor: "101",
      currentHead: "105",
      reason: "stale",
    });

    // A caught-up indexer stores the next block to scan: head (105) + 1.
    cursor = "106";
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toEqual({
      complete: true,
      fresh: true,
      stale: false,
      observedCursor: "106",
      currentHead: "105",
      lagBlocks: 0,
      reason: "fresh",
    });

    const { getAssetsByOrg } = await import("../src/services/verify.js");
    const page = await getAssetsByOrg(ORG, 0, 50);
    expect(page.items.map((item) => item.asset_id)).toEqual([ASSET_A]);
    expect(hoisted.readContract).not.toHaveBeenCalled();
  });

  it("treats a confirmed cursor as fresh at safeHead + 1 instead of raw head + 1", async () => {
    process.env.QTRUST_INDEXER_CONFIRMATION_DEPTH = "3";
    hoisted.getBlockNumber.mockResolvedValue(105n);
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (!String(sql).includes("FROM indexer_state")) {
        throw new Error(`unexpected query: ${sql}`);
      }
      const keys = Array.isArray(params?.[0]) ? (params[0] as string[]) : [];
      return {
        rows: keys.map((key) => ({
          key,
          block: "103",
          chain_id: CHAIN_ID,
          scan_complete: true,
        })),
        rowCount: keys.length,
      };
    });
    const { getIndexerReadiness, isIndexerReadable, INDEXER_STREAM_KEYS } = await import(
      "../src/services/indexer.js"
    );
    expect(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)).toBe(true);
    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toMatchObject({
      complete: true,
      fresh: true,
      stale: false,
      observedCursor: "103",
      currentHead: "105",
      lagBlocks: 0,
      reason: "fresh",
    });
  });

  it("treats an unavailable chain head as stale and falls back to RPC", async () => {
    const { getIndexerReadiness, INDEXER_STREAM_KEYS } = await import(
      "../src/services/indexer.js"
    );
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.getBlockNumber.mockRejectedValue(new Error("RPC head timeout"));
    hoisted.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (!String(sql).includes("FROM indexer_state")) {
        throw new Error(`unexpected query: ${sql}`);
      }
      const keys = Array.isArray(params?.[0]) ? (params[0] as string[]) : [];
      return {
        rows: keys.map((key) => ({
          key,
          block: "101",
          chain_id: CHAIN_ID,
          scan_complete: true,
        })),
        rowCount: keys.length,
      };
    });

    expect(await getIndexerReadiness(INDEXER_STREAM_KEYS.assets)).toEqual({
      complete: true,
      fresh: false,
      stale: true,
      observedCursor: "101",
      currentHead: null,
      lagBlocks: null,
      reason: "head_unavailable",
    });

    // Without a head there is no block to pin RPC reads to: the fallback must
    // fail closed rather than return an unpinned answer.
    {
      const { getAssetsByOrg } = await import("../src/services/verify.js");
      await expect(getAssetsByOrg(ORG, 0, 50)).rejects.toMatchObject({
        statusCode: 503,
        code: "chain_read_unavailable",
      });
    }

    // Once a head is available the fallback is pinned to it and succeeds.
    hoisted.getBlockNumber.mockResolvedValue(99n);
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAssetsByOrg") return [ASSET_A];
      if (call.functionName === "getAsset") return asset(String(call.args?.[0]));
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });
    const { getAssetsByOrg } = await import("../src/services/verify.js");
    const page = await getAssetsByOrg(ORG, 0, 50);
    expect(page.items.map((item) => item.asset_id)).toEqual([ASSET_A]);
    expect(hoisted.readContract).toHaveBeenCalled();
  });

  it("falls back to RPC when the schema exists but no cursor has been persisted", async () => {
    noCursor();
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAssetsByOrg") return [ASSET_A, ASSET_B];
      if (call.functionName === "getAsset") {
        return asset(String(call.args?.[0]));
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const { getAssetsByOrg } = await import("../src/services/verify.js");
    const page = await getAssetsByOrg(ORG, 0, 50);

    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.asset_id)).toEqual([ASSET_A, ASSET_B]);
    expect(
      hoisted.query.mock.calls.every(([sql]) => String(sql).includes("FROM indexer_state")),
    ).toBe(true);
  });

  it("falls back to RPC when schema bootstrap/readiness fails", async () => {
    hoisted.query.mockRejectedValue(new Error('relation "indexer_state" does not exist'));
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getMigrationsByOrg") return [MIGRATION_A, MIGRATION_B];
      if (call.functionName === "getMigration") {
        return migration(String(call.args?.[0]), call.args?.[0] === MIGRATION_A);
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const { getMigrationProgress } = await import("../src/services/verify.js");
    const progress = await getMigrationProgress(ORG);

    expect(progress).toMatchObject({
      total_migrations: 2,
      verified_migrations: 1,
      unverified_migrations: 1,
    });
  });

  it("falls back when readiness passes but the indexed data query fails", async () => {
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("FROM indexer_state")) {
        const keys = Array.isArray(params?.[0]) ? (params[0] as string[]) : [];
        return {
          rows: keys.map((key) => ({
            key,
            block: "100",
            chain_id: CHAIN_ID,
            scan_complete: true,
          })),
          rowCount: keys.length,
        };
      }
      if (String(sql).includes("AS has_gap")) {
        return { rows: [{ has_gap: false }], rowCount: 1 };
      }
      if (String(sql).includes("FROM attestations")) {
        throw new Error("connection terminated unexpectedly");
      }
      throw new Error(`unexpected query: ${sql}`);
    });
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAttestationsByVendor") return [ATTESTATION_A];
      if (call.functionName === "getAttestation") return attestation(ORG);
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const { getVendorAttestations } = await import("../src/services/verify.js");
    const page = await getVendorAttestations(ORG, 0, 50);

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      attestation_id: ATTESTATION_A,
      supported: true,
    });
    expect(
      hoisted.query.mock.calls.some(([sql]) => String(sql).includes("FROM attestations")),
    ).toBe(true);
  });

  it("fails the whole asset page when one RPC lookup fails instead of dropping it", async () => {
    noCursor();
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAssetsByOrg") return [ASSET_A, ASSET_B];
      if (call.functionName === "getAsset") {
        if (call.args?.[0] === ASSET_B) throw new Error("RPC timeout");
        return asset(String(call.args?.[0]));
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const { getAssetsByOrg } = await import("../src/services/verify.js");
    await expect(getAssetsByOrg(ORG, 0, 50)).rejects.toMatchObject({
      statusCode: 503,
      code: "chain_read_unavailable",
    });
  });

  it("fails the whole vendor attestation page when one RPC lookup fails", async () => {
    noCursor();
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAttestationsByVendor") {
        return [ATTESTATION_A, ATTESTATION_B];
      }
      if (call.functionName === "getAttestation") {
        if (call.args?.[0] === ATTESTATION_B) throw new Error("RPC timeout");
        return attestation(ORG);
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const { getVendorAttestations } = await import("../src/services/verify.js");
    await expect(getVendorAttestations(ORG, 0, 50)).rejects.toMatchObject({
      statusCode: 503,
      code: "chain_read_unavailable",
    });
  });

  it("rejects malformed migration IDs as 400 without calling RPC", async () => {
    noCursor();
    const Fastify = (await import("fastify")).default;
    const { registerReadRoutes } = await import("../src/routes/read.js");
    const app = Fastify({ logger: false });
    await app.register(registerReadRoutes);
    try {
      const res = await app.inject({ method: "GET", url: "/v1/migrations/bad" });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "Failed to load migration" });
      expect(hoisted.readContract).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("does not undercount migration progress when one RPC lookup fails", async () => {
    noCursor();
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getMigrationsByOrg") return [MIGRATION_A, MIGRATION_B];
      if (call.functionName === "getMigration") {
        if (call.args?.[0] === MIGRATION_B) throw new Error("RPC timeout");
        return migration(String(call.args?.[0]), true);
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const { getMigrationProgress } = await import("../src/services/verify.js");
    await expect(getMigrationProgress(ORG)).rejects.toMatchObject({
      statusCode: 503,
      code: "chain_read_unavailable",
    });
  });

  it.each([
    ["asset lookup", `/v1/assets/${ASSET_A}`],
    ["organization assets", `/v1/orgs/${ORG}/assets`],
    ["organization migrations", `/v1/orgs/${ORG}/migrations`],
    ["organization summary", `/v1/orgs/${ORG}/summary`],
    ["organization audit", `/v1/orgs/${ORG}/audit`],
    ["migration lookup", `/v1/migrations/${ASSET_A}`],
    ["vendor attestations", `/v1/vendors/${ORG}/attestations`],
    ["legacy asset lookup", `/assets/${ASSET_A}`],
    ["legacy migration progress", `/migration/progress/${ORG}`],
  ])("returns a typed 503 when both PostgreSQL and RPC are unavailable (%s)", async (_name, url) => {
    hoisted.query.mockRejectedValue(new Error("PostgreSQL unavailable"));
    hoisted.readContract.mockRejectedValue(new Error("RPC unavailable"));

    const Fastify = (await import("fastify")).default;
    const { registerReadRoutes } = await import("../src/routes/read.js");
    const app = Fastify({ logger: false });
    await app.register(registerReadRoutes);
    try {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ code: "chain_read_unavailable" });
    } finally {
      await app.close();
    }
  });

  it("serializes explicit pinned freshness metadata on org read routes", async () => {
    noCursor();
    hoisted.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.functionName === "getAssetsByOrg") return [ASSET_A];
      if (call.functionName === "getAsset") return asset(String(call.args?.[0]));
      if (call.functionName === "getMigrationsByOrg") return [MIGRATION_A];
      if (call.functionName === "getMigration") return migration(String(call.args?.[0]), true);
      if (call.functionName === "getLatestAudit") return [true, 1, 1_700_000_000n];
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const Fastify = (await import("fastify")).default;
    const { registerReadRoutes } = await import("../src/routes/read.js");
    const app = Fastify({ logger: false });
    await app.register(registerReadRoutes);
    try {
      const assetsRes = await app.inject({ method: "GET", url: `/v1/orgs/${ORG}/assets` });
      expect(assetsRes.statusCode).toBe(200);
      const assetsBody = assetsRes.json();
      expect(assetsBody).toMatchObject({
        org: ORG,
        source: "rpc",
        observedHead: "99",
        snapshotBlock: "99",
        snapshotVerified: true,
        indexerReadiness: null,
      });
      expect(assetsBody).not.toHaveProperty("partial");
      expect(assetsBody).not.toHaveProperty("as_of_block");

      const summaryRes = await app.inject({ method: "GET", url: `/v1/orgs/${ORG}/summary` });
      expect(summaryRes.statusCode).toBe(200);
      expect(summaryRes.json()).toMatchObject({
        org: ORG,
        source: "rpc",
        observedHead: "99",
        snapshotBlock: "99",
        snapshotVerified: true,
        indexerReadiness: null,
        asset_count: 1,
        migration_counts: { total: 1, verified: 1, unverified: 0 },
        latest_audit: { exists: true },
      });
    } finally {
      await app.close();
    }
  });
});
