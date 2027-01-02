import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const rpc = vi.hoisted(() => ({
  readContract: vi.fn(),
  getBlockNumber: vi.fn(),
}));

const idx = vi.hoisted(() => ({
  pool: { query: vi.fn() },
  queryAssets: vi.fn(),
  queryAttestations: vi.fn(),
  queryMigrations: vi.fn(),
  querySummary: vi.fn(),
  getIndexerReadiness: vi.fn(),
  isIndexerReadable: vi.fn(),
}));

vi.mock("../src/config.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    publicClient: {
      readContract: rpc.readContract,
      getBlockNumber: rpc.getBlockNumber,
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
    readContract: rpc.readContract,
    getBlockNumber: rpc.getBlockNumber,
  }),
}));

vi.mock("../src/services/indexer.js", () => ({
  pool: idx.pool,
  INDEXER_STREAM_KEYS: {
    assets: ["assets", "assets.updated", "assets.retired"],
    attestations: ["attestations", "attestations.revoked"],
    migrations: ["migrations", "migrations.verified"],
    audits: ["audits"],
    summary: [
      "assets",
      "assets.updated",
      "assets.retired",
      "migrations",
      "migrations.verified",
      "audits",
    ],
  },
  getIndexerReadiness: idx.getIndexerReadiness,
  isIndexerReadable: idx.isIndexerReadable,
  queryAssets: idx.queryAssets,
  queryAttestations: idx.queryAttestations,
  queryMigrations: idx.queryMigrations,
  querySummary: idx.querySummary,
}));

const {
  RPC_READ_CONCURRENCY,
  getAssetsByOrg,
  getMigrationProgress,
  getMigrationsByOrg,
  getOrgSummary,
} = await import("../src/services/verify.js");

const ORG = `0x${"aa".repeat(20)}` as const;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const FRESH_READINESS = {
  complete: true,
  fresh: true,
  stale: false,
  observedCursor: "901",
  currentHead: "900",
  lagBlocks: 0,
  reason: "fresh",
} as const;

const STALE_READINESS = {
  complete: true,
  fresh: false,
  stale: true,
  observedCursor: "101",
  currentHead: "105",
  lagBlocks: 5,
  reason: "stale",
} as const;

type ContractCall = { functionName?: string; args?: readonly unknown[]; blockNumber?: bigint };

function assetId(index: number): `0x${string}` {
  return `0x${index.toString(16).padStart(64, "0")}`;
}

function assetRecord() {
  return {
    orgDid: ORG,
    cbomHash: `0x${"bb".repeat(32)}`,
    metadataURI: "",
    timestamp: 1n,
    lastUpdated: 2n,
    active: true,
  };
}

function migrationResult(verified: boolean) {
  return {
    assetId: assetId(900),
    orgDid: ORG,
    fromAlgorithm: "RSA-2048",
    toAlgorithm: "ML-KEM-768",
    evidenceHash: `0x${"cd".repeat(32)}`,
    evidenceURI: "",
    timestamp: 1n,
    verified,
  };
}

function indexedAssetRow() {
  return {
    asset_id: assetId(1),
    org_did: ORG,
    cbom_hash: `0x${"bb".repeat(32)}`,
    metadata_uri: "",
    timestamp: 1,
    last_updated: 2,
    active: true,
  };
}

describe("QT-75 bounded, pinned RPC reads and freshness metadata", () => {
  beforeEach(() => {
    rpc.readContract.mockReset();
    rpc.getBlockNumber.mockReset().mockResolvedValue(777n);
    idx.pool.query.mockReset();
    idx.queryAssets.mockReset().mockResolvedValue(null);
    idx.queryAttestations.mockReset().mockResolvedValue(null);
    idx.queryMigrations.mockReset().mockResolvedValue(null);
    idx.querySummary.mockReset().mockResolvedValue(null);
    idx.getIndexerReadiness.mockReset().mockResolvedValue(FRESH_READINESS);
    idx.isIndexerReadable.mockReset().mockResolvedValue(false);
  });

  it("pins every RPC asset read to the head observed before reads and labels a verified snapshot", async () => {
    const ids = Array.from({ length: 24 }, (_, index) => assetId(index + 1));
    let inFlight = 0;
    let maxInFlight = 0;
    const events: string[] = [];

    rpc.getBlockNumber.mockImplementation(async () => {
      events.push("getBlockNumber");
      return 777n;
    });
    rpc.readContract.mockImplementation(async (call: ContractCall) => {
      expect(call.blockNumber).toBe(777n);
      events.push(call.functionName ?? "unknown");
      if (call.functionName === "getAssetsByOrg") return ids;
      if (call.functionName === "getAsset") {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(3);
          return assetRecord();
        } finally {
          inFlight -= 1;
        }
      }
      throw new Error(`unexpected RPC call: ${call.functionName}`);
    });

    const page = await getAssetsByOrg(ORG, 0, 50);

    expect(page.items).toHaveLength(24);
    expect(page.total).toBe(24);
    expect(page).toMatchObject({
      source: "rpc",
      observedHead: "777",
      snapshotBlock: "777",
      snapshotVerified: true,
      indexerReadiness: null,
    });
    expect(page).not.toHaveProperty("partial");
    expect(page).not.toHaveProperty("as_of_block");
    expect(events[0]).toBe("getBlockNumber");
    expect(events.indexOf("getAsset")).toBeGreaterThan(events.indexOf("getBlockNumber"));
    expect(rpc.getBlockNumber).toHaveBeenCalledTimes(1);
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
  });

  it("fails the whole pinned asset page closed when one lookup rejects instead of returning a partial page", async () => {
    const ids = Array.from({ length: 18 }, (_, index) => assetId(index + 1));
    const failedId = ids[2];
    let inFlight = 0;
    let maxInFlight = 0;
    let allPinned = true;

    rpc.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.blockNumber !== 777n) allPinned = false;
      if (call.functionName === "getAssetsByOrg") return ids;
      if (call.functionName === "getAsset") {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(3);
          if (String(call.args?.[0]) === failedId) {
            throw new Error("provider cannot serve the pinned block");
          }
          return assetRecord();
        } finally {
          inFlight -= 1;
        }
      }
      throw new Error(`unexpected RPC call: ${call.functionName}`);
    });

    await expect(getAssetsByOrg(ORG, 0, 50)).rejects.toMatchObject({
      statusCode: 503,
      code: "chain_read_unavailable",
    });
    expect(allPinned).toBe(true);
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
    expect(rpc.getBlockNumber).toHaveBeenCalledTimes(1);
  });

  it("fails closed before any read when the chain head cannot be observed", async () => {
    rpc.getBlockNumber.mockRejectedValue(new Error("head timeout"));

    await expect(getAssetsByOrg(ORG, 0, 50)).rejects.toMatchObject({
      statusCode: 503,
      code: "chain_read_unavailable",
    });
    expect(rpc.readContract).not.toHaveBeenCalled();
  });

  it("bounds migration-progress fan-out and labels one pinned snapshot", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => assetId(200 + index));
    let inFlight = 0;
    let maxInFlight = 0;
    let allPinned = true;

    rpc.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.blockNumber !== 777n) allPinned = false;
      if (call.functionName === "getMigrationsByOrg") return ids;
      if (call.functionName === "getMigration") {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(3);
          return migrationResult(String(call.args?.[0]) !== ids[0]);
        } finally {
          inFlight -= 1;
        }
      }
      throw new Error(`unexpected RPC call: ${call.functionName}`);
    });

    const progress = await getMigrationProgress(ORG);

    expect(progress).toMatchObject({
      org_address: ORG,
      total_migrations: 12,
      verified_migrations: 11,
      unverified_migrations: 1,
      source: "rpc",
      observedHead: "777",
      snapshotBlock: "777",
      snapshotVerified: true,
      indexerReadiness: null,
    });
    expect(progress).not.toHaveProperty("partial");
    expect(allPinned).toBe(true);
    expect(rpc.getBlockNumber).toHaveBeenCalledTimes(1);
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
  });

  it("bounds migration-detail fan-out and fails closed on one failed lookup", async () => {
    const ids = Array.from({ length: 18 }, (_, index) => assetId(100 + index));
    const failedId = ids[2];
    let inFlight = 0;
    let maxInFlight = 0;
    let allPinned = true;

    rpc.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.blockNumber !== 777n) allPinned = false;
      if (call.functionName === "getMigrationsByOrg") return ids;
      if (call.functionName === "getMigration") {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await delay(3);
          if (String(call.args?.[0]) === failedId) throw new Error("rpc failure");
          return migrationResult(true);
        } finally {
          inFlight -= 1;
        }
      }
      throw new Error(`unexpected RPC call: ${call.functionName}`);
    });

    await expect(getMigrationsByOrg(ORG, 0, 50)).rejects.toMatchObject({
      statusCode: 503,
      code: "chain_read_unavailable",
    });
    expect(allPinned).toBe(true);
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
  });

  it("reports QT-102 indexer readiness metadata without claiming a chain snapshot", async () => {
    idx.queryAssets.mockResolvedValue({ rows: [indexedAssetRow()], total: 1 });
    idx.querySummary.mockResolvedValue({
      asset_count: 1,
      migration_counts: { total: 0, verified: 0, unverified: 0 },
      latest_audit: null,
    });

    const page = await getAssetsByOrg(ORG, 0, 50);
    expect(page).toMatchObject({
      total: 1,
      source: "indexer",
      observedHead: "900",
      snapshotBlock: null,
      snapshotVerified: false,
      indexerReadiness: FRESH_READINESS,
    });

    const summary = await getOrgSummary(ORG);
    expect(summary).toMatchObject({
      source: "indexer",
      observedHead: "900",
      snapshotBlock: null,
      snapshotVerified: false,
      indexerReadiness: FRESH_READINESS,
      asset_count: 1,
    });
    expect(rpc.readContract).not.toHaveBeenCalled();
    expect(rpc.getBlockNumber).not.toHaveBeenCalled();
  });

  it("rejects a stale indexer summary and serves an all-RPC summary pinned to one block", async () => {
    idx.querySummary.mockResolvedValue({
      asset_count: 99,
      migration_counts: { total: 99, verified: 99, unverified: 0 },
      latest_audit: null,
    });
    idx.queryAssets.mockResolvedValue({ rows: [indexedAssetRow()], total: 99 });
    idx.getIndexerReadiness.mockResolvedValue(STALE_READINESS);

    const assetA = assetId(1);
    const assetB = assetId(2);
    const migrations = Array.from({ length: 12 }, (_, index) => assetId(10 + index));
    let allPinned = true;
    let inFlight = 0;
    let maxInFlight = 0;

    rpc.readContract.mockImplementation(async (call: ContractCall) => {
      if (call.blockNumber !== 777n) allPinned = false;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await delay(10);
        if (call.functionName === "getAssetsByOrg") return [assetA, assetB];
        if (call.functionName === "getAsset") return assetRecord();
        if (call.functionName === "getMigrationsByOrg") return migrations;
        if (call.functionName === "getMigration") {
          return migrationResult(String(call.args?.[0]) !== migrations[0]);
        }
        if (call.functionName === "getLatestAudit") return [true, 1, 1_700_000_000n];
        throw new Error(`unexpected RPC call: ${call.functionName}`);
      } finally {
        inFlight -= 1;
      }
    });

    const summary = await getOrgSummary(ORG);

    expect(summary).toMatchObject({
      source: "rpc",
      observedHead: "777",
      snapshotBlock: "777",
      snapshotVerified: true,
      indexerReadiness: null,
      asset_count: 2,
      migration_counts: { total: 12, verified: 11, unverified: 1 },
      latest_audit: { exists: true },
    });
    expect(allPinned).toBe(true);
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
    expect(rpc.getBlockNumber).toHaveBeenCalledTimes(1);
    expect(idx.queryAssets).not.toHaveBeenCalled();
    expect(idx.queryMigrations).not.toHaveBeenCalled();
    expect(idx.queryAttestations).not.toHaveBeenCalled();
  });

  it("keeps OpenAPI, generated schema, and docs aligned with the freshness contract", () => {
    type Schema = {
      required?: string[];
      properties?: Record<string, unknown>;
      allOf?: Array<{ $ref?: string }>;
    };
    const spec = parse(
      readFileSync(fileURLToPath(new URL("../openapi.yaml", import.meta.url)), "utf8"),
    ) as {
      components: { schemas: Record<string, Schema> };
      paths: Record<
        string,
        {
          get: {
            responses: Record<
              string,
              { content: Record<string, { schema: { properties?: Record<string, unknown> } }> }
            >;
          };
        }
      >;
    };
    const schemas = spec.components.schemas;

    expect(schemas.ReadFreshness.required).toEqual(
      expect.arrayContaining([
        "source",
        "observedHead",
        "snapshotBlock",
        "snapshotVerified",
        "indexerReadiness",
      ]),
    );
    expect(Object.keys(schemas.ReadFreshness.properties ?? {})).toEqual(
      expect.arrayContaining([
        "source",
        "observedHead",
        "snapshotBlock",
        "snapshotVerified",
        "indexerReadiness",
      ]),
    );
    expect(schemas.IndexerReadiness.required).toEqual(
      expect.arrayContaining([
        "complete",
        "fresh",
        "stale",
        "observedCursor",
        "currentHead",
        "lagBlocks",
        "reason",
      ]),
    );
    for (const name of ["OrgSummary", "MigrationProgress", "Page"]) {
      expect(schemas[name].allOf).toEqual(
        expect.arrayContaining([{ $ref: "#/components/schemas/ReadFreshness" }]),
      );
    }
    const migrationsSchema =
      spec.paths["/v1/orgs/{did}/migrations"].get.responses["200"].content["application/json"]
        .schema;
    expect(migrationsSchema.properties?.migrations).toEqual({
      $ref: "#/components/schemas/Page",
    });

    const generated = readFileSync(
      fileURLToPath(new URL("../../frontend/src/lib/generated/api-schema.ts", import.meta.url)),
      "utf8",
    );
    expect(generated).toContain("ReadFreshness: {");
    expect(generated).toContain('OrgSummary: components["schemas"]["ReadFreshness"] & {');
    expect(generated).toContain('MigrationProgress: components["schemas"]["ReadFreshness"] & {');
    expect(generated).toContain('Page: components["schemas"]["ReadFreshness"] & {');
    expect(generated).toContain('migrations?: components["schemas"]["Page"];');

    const docs = readFileSync(
      fileURLToPath(new URL("../../docs/api.md", import.meta.url)),
      "utf8",
    );
    expect(docs).toContain("observedHead");
    expect(docs).toContain("snapshotBlock");
    expect(docs).toContain("indexerReadiness");
    expect(docs).toContain("chain_read_unavailable");
  });
});
