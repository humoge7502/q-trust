import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("pg", () => {
  class Pool {
    query = query;
    connect = vi.fn().mockResolvedValue({ query, release: vi.fn() });
    end = vi.fn().mockResolvedValue(undefined);
    // Real pg.Pool is an EventEmitter; indexer.ts registers pool?.on("error").
    on = vi.fn();
    removeListener = vi.fn();
  }
  return { default: { Pool } };
});

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({ getBlockNumber: vi.fn(async () => 99n) }),
}));

const ORG = "0xE610569aE0352DC3262419bb051a86145f52875c" as const;

describe("getMigrationProgress read model", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QTRUST_PG_URL: "postgres://test",
      QTRUST_ASSET_REGISTRY_ADDRESS: "0x1111111111111111111111111111111111111111",
      QTRUST_VENDOR_REGISTRY_ADDRESS: "0x2222222222222222222222222222222222222222",
      QTRUST_MIGRATION_REGISTRY_ADDRESS: "0x3333333333333333333333333333333333333333",
      QTRUST_AUDIT_REGISTRY_ADDRESS: "0x4444444444444444444444444444444444444444",
      QTRUST_INDEXER_CONFIRMATION_DEPTH: "0",
    };
    query.mockReset();
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("AS has_gap")) {
        return { rows: [{ has_gap: false }], rowCount: 1 };
      }
      if (String(sql).includes("FROM indexer_state")) {
        const { CHAIN_ID } = await import("../src/config.js");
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
      return {
        rows: [
          {
            total_migrations: 1,
            verified_migrations: 0,
            asset_count: 3,
            attestation_count: 2,
          },
        ],
      };
    });
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it("matches org and vendor addresses case-insensitively and counts all assets", async () => {
    const { getMigrationProgress } = await import("../src/services/verify.js");

    const progress = await getMigrationProgress(ORG);

    expect(progress).toMatchObject({
      total_migrations: 1,
      verified_migrations: 0,
      unverified_migrations: 1,
      asset_count: 3,
      attestation_count: 2,
    });

    const progressCall = query.mock.calls.find(([sql]) =>
      String(sql).includes("COUNT(DISTINCT m.migration_id)"),
    );
    expect(progressCall).toBeDefined();
    const [sql, params] = progressCall!;
    expect(String(sql)).toContain("lower(m.org_did) = $1");
    expect(String(sql)).toContain("lower(a.org_did) = $1");
    expect(String(sql)).toContain("lower(att.vendor_did) = $1");
    expect(params).toEqual([ORG.toLowerCase()]);
  });
});
