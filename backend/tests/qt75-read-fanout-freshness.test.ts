import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({
  readContract: vi.fn(),
  getBlockNumber: vi.fn(),
}));

const idx = vi.hoisted(() => ({
  queryAssets: vi.fn(),
  queryAttestations: vi.fn(),
  queryMigrations: vi.fn(),
  querySummary: vi.fn(),
  getIndexerStatus: vi.fn(),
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
    },
  };
});

vi.mock("../src/services/indexer.js", () => ({
  pool: null,
  queryAssets: idx.queryAssets,
  queryAttestations: idx.queryAttestations,
  queryMigrations: idx.queryMigrations,
  querySummary: idx.querySummary,
  getIndexerStatus: idx.getIndexerStatus,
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

function assetId(index: number): `0x${string}` {
  return `0x${index.toString(16).padStart(64, "0")}`;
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

describe("QT-75 bounded RPC reads and freshness metadata", () => {
  beforeEach(() => {
    rpc.readContract.mockReset();
    rpc.getBlockNumber.mockReset().mockResolvedValue(777n);
    idx.queryAssets.mockReset().mockResolvedValue(null);
    idx.queryAttestations.mockReset().mockResolvedValue(null);
    idx.queryMigrations.mockReset().mockResolvedValue(null);
    idx.querySummary.mockReset().mockResolvedValue(null);
    idx.getIndexerStatus.mockReset().mockReturnValue({
      running: true,
      leader: true,
      cursorBlock: "900",
      lagBlocks: 4,
    });
  });

  it("caps asset RPC fan-out and reports partial results with chain-head freshness", async () => {
    const ids = Array.from({ length: 24 }, (_, index) => assetId(index + 1));
    const failedId = ids[5];
    let inFlight = 0;
    let maxInFlight = 0;

    rpc.readContract.mockImplementation(
      async (call: { functionName: string; args?: readonly unknown[] }) => {
        if (call.functionName === "getAssetsByOrg") return ids;
        if (call.functionName === "getAsset") {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await delay(5);
            if (String(call.args?.[0]).toLowerCase() === failedId.toLowerCase()) {
              throw new Error("rpc failure");
            }
            return {
              orgDid: ORG,
              cbomHash: `0x${"bb".repeat(32)}`,
              metadataURI: "",
              timestamp: 1n,
              lastUpdated: 2n,
              active: true,
            };
          } finally {
            inFlight -= 1;
          }
        }
        throw new Error(`unexpected RPC call: ${call.functionName}`);
      },
    );

    const page = await getAssetsByOrg(ORG, 0, 50);

    expect(page.items).toHaveLength(23);
    expect(page.total).toBe(24);
    expect(page).toMatchObject({
      source: "rpc",
      as_of_block: "777",
      indexer_lag: null,
      partial: true,
    });
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
  });

  it("reports indexer cursor and lag for indexed assets and org summary", async () => {
    idx.queryAssets.mockResolvedValue({
      rows: [
        {
          asset_id: assetId(1),
          org_did: ORG,
          cbom_hash: `0x${"bb".repeat(32)}`,
          metadata_uri: "",
          timestamp: 1,
          last_updated: 2,
          active: true,
        },
      ],
      total: 1,
    });
    idx.querySummary.mockResolvedValue({
      asset_count: 1,
      migration_counts: { total: 0, verified: 0, unverified: 0 },
      latest_audit: null,
    });

    const page = await getAssetsByOrg(ORG, 0, 50);
    expect(page).toMatchObject({
      total: 1,
      source: "indexer",
      as_of_block: "900",
      indexer_lag: 4,
      partial: false,
    });

    const summary = await getOrgSummary(ORG);
    expect(summary).toMatchObject({
      source: "indexer",
      as_of_block: "900",
      indexer_lag: 4,
      partial: false,
      asset_count: 1,
    });
    expect(rpc.readContract).not.toHaveBeenCalled();
  });

  it("bounds migration-detail fan-out and marks missing RPC reads as partial", async () => {
    const ids = Array.from({ length: 18 }, (_, index) => assetId(100 + index));
    const failedId = ids[2];
    let inFlight = 0;
    let maxInFlight = 0;

    rpc.readContract.mockImplementation(
      async (call: { functionName: string; args?: readonly unknown[] }) => {
        if (call.functionName === "getMigrationsByOrg") return ids;
        if (call.functionName === "getMigration") {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await delay(5);
            if (String(call.args?.[0]).toLowerCase() === failedId.toLowerCase()) {
              throw new Error("rpc failure");
            }
            return migrationResult(true);
          } finally {
            inFlight -= 1;
          }
        }
        throw new Error(`unexpected RPC call: ${call.functionName}`);
      },
    );

    const page = await getMigrationsByOrg(ORG, 0, 50);

    expect(page.items).toHaveLength(17);
    expect(page.items.every((item) => item.verified)).toBe(true);
    expect(page).toMatchObject({
      total: 18,
      source: "rpc",
      as_of_block: "777",
      indexer_lag: null,
      partial: true,
    });
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
  });

  it("keeps the migration progress RPC fallback bounded and reports its freshness", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => assetId(200 + index));
    let inFlight = 0;
    let maxInFlight = 0;

    rpc.readContract.mockImplementation(
      async (call: { functionName: string; args?: readonly unknown[] }) => {
        if (call.functionName === "getMigrationsByOrg") return ids;
        if (call.functionName === "getMigration") {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await delay(4);
            if (String(call.args?.[0]) === ids[0]) throw new Error("rpc failure");
            return migrationResult(true);
          } finally {
            inFlight -= 1;
          }
        }
        throw new Error(`unexpected RPC call: ${call.functionName}`);
      },
    );

    const progress = await getMigrationProgress(ORG);

    expect(progress.total_migrations).toBe(12);
    expect(progress.verified_migrations).toBe(11);
    expect(progress.unverified_migrations).toBe(1);
    expect(progress).toMatchObject({
      source: "rpc",
      as_of_block: "777",
      indexer_lag: null,
      partial: true,
    });
    expect(maxInFlight).toBeLessThanOrEqual(RPC_READ_CONCURRENCY);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(inFlight).toBe(0);
  });
});
