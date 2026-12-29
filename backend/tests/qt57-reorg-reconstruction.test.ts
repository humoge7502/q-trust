import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";

const PG_URL = process.env.QTRUST_TEST_POSTGRES_URL?.trim();
const describePostgres = PG_URL ? describe : describe.skip;

const ORG_ADDRESS = "0x1111111111111111111111111111111111111111";

const hoisted = vi.hoisted(() => ({
  head: 200n,
  blockHashes: new Map<string, string>(),
  logsByEvent: {} as Record<string, unknown[]>,
  fanOut: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    getBlockNumber: vi.fn(async () => hoisted.head),
    getLogs: vi.fn(async ({ event }: { event: { name: string } }) =>
      hoisted.logsByEvent[event.name] ?? [],
    ),
    getBlock: vi.fn(async (args: { blockNumber: bigint }) => ({
      hash: hoisted.blockHashes.get(String(args.blockNumber)) ?? "0xcanonical",
    })),
    watchEvent: vi.fn(),
  }),
  getWalletClient: vi.fn(),
}));

vi.mock("../src/services/webhook.js", () => ({
  fanOut: hoisted.fanOut,
}));

function log(block: number, logIndex: number, blockHash: string, args: Record<string, unknown>) {
  return {
    blockNumber: BigInt(block),
    logIndex,
    transactionHash: `0xtx${block}-${logIndex}`,
    blockHash,
    args,
  };
}

describePostgres("QT-57 canonical reorg reconstruction on real PostgreSQL", () => {
  const originalEnv = process.env;
  let db: Pool;
  let indexer: typeof import("../src/services/indexer.js");

  beforeAll(async () => {
    process.env = {
      ...originalEnv,
      QTRUST_PG_URL: PG_URL,
      QTRUST_INDEXER_FROM_BLOCK: "100",
      QTRUST_INDEXER_POLL_MS: "50",
      QTRUST_INDEXER_REORG_DEPTH: "12",
      QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS: "20",
      QTRUST_ASSET_REGISTRY_ADDRESS: "0x1111111111111111111111111111111111111111",
      QTRUST_VENDOR_REGISTRY_ADDRESS: "0x2222222222222222222222222222222222222222",
      QTRUST_MIGRATION_REGISTRY_ADDRESS: "0x3333333333333333333333333333333333333333",
      QTRUST_AUDIT_REGISTRY_ADDRESS: "0x4444444444444444444444444444444444444444",
    };
    db = new Pool({ connectionString: PG_URL });
    indexer = await import("../src/services/indexer.js");
    await indexer.initSchema();
    // QT-57 review: the created_block_number columns are migration-owned
    // (016), not part of schema.sql; apply it the way the versioned runner does.
    await db.query(
      await readFile(
        new URL("../src/db/migrations/016_indexer_reorg_reconstruction.sql", import.meta.url),
        "utf-8",
      ),
    );
    await db.query(
      "TRUNCATE assets, attestations, migrations, audits, processed_blocks, indexer_state",
    );
  });

  afterEach(() => {
    indexer?.stopIndexer();
    hoisted.blockHashes.clear();
    hoisted.logsByEvent = {};
    hoisted.head = 200n;
  });

  afterAll(async () => {
    indexer?.stopIndexer();
    process.env = originalEnv;
    await db?.end();
  });

  async function waitFor<T>(check: () => Promise<T | null | false>, timeoutMs = 8000): Promise<T> {
    const start = Date.now();
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for indexer state");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  it("retains ownership and replays a previously created asset after its update is orphaned", async () => {
    const originalHash = "0xhash200-original";
    const canonicalHash = "0xhash200-canonical";
    hoisted.blockHashes.set("100", "0xhash100");
    hoisted.blockHashes.set("200", originalHash);
    hoisted.logsByEvent = {
      CBOMRegistered: [
        log(100, 1, "0xhash100", {
          assetId: "0xasset1",
          orgDid: ORG_ADDRESS,
          cbomHash: "0xhash100",
          metadataURI: "ipfs://created",
          timestamp: 1700000000,
        }),
        log(100, 2, "0xhash100", {
          assetId: "0xasset2",
          orgDid: ORG_ADDRESS,
          cbomHash: "0xhash-asset2",
          metadataURI: "ipfs://asset2",
          timestamp: 1700000000,
        }),
      ],
      CBOMUpdated: [
        log(200, 1, originalHash, {
          assetId: "0xasset1",
          newCbomHash: "0xorphan-hash",
          newMetadataURI: "ipfs://orphan-update",
          timestamp: 1700000200,
        }),
      ],
    };

    await indexer.startIndexer();
    const initial = await waitFor(async () => {
      const res = await db.query(
        "SELECT org_did, metadata_uri, block_number, created_block_number FROM assets WHERE asset_id = '0xasset1'",
      );
      return res.rowCount === 1 && String(res.rows[0].block_number) === "200"
        ? res.rows[0]
        : null;
    });
    expect(initial).toMatchObject({
      org_did: ORG_ADDRESS,
      metadata_uri: "ipfs://orphan-update",
      created_block_number: "100",
    });

    // The update's block is now orphaned. Its canonical replacement carries a
    // different hash; the registration at block 100 is still canonical.
    hoisted.blockHashes.set("200", canonicalHash);
    hoisted.logsByEvent = {
      ...hoisted.logsByEvent,
      CBOMUpdated: [
        log(200, 1, canonicalHash, {
          assetId: "0xasset1",
          newCbomHash: "0xcanonical-hash",
          newMetadataURI: "ipfs://canonical-update",
          timestamp: 1700000300,
        }),
      ],
    };

    const reconstructed = await waitFor(async () => {
      const res = await db.query(
        "SELECT org_did, cbom_hash, metadata_uri, block_number, created_block_number FROM assets WHERE asset_id = '0xasset1'",
      );
      return res.rowCount === 1 &&
        res.rows[0].metadata_uri === "ipfs://canonical-update"
        ? res.rows[0]
        : null;
    });
    expect(reconstructed).toMatchObject({
      org_did: ORG_ADDRESS,
      cbom_hash: "0xcanonical-hash",
      metadata_uri: "ipfs://canonical-update",
      block_number: "200",
      created_block_number: "100",
    });

    const unaffected = await db.query(
      "SELECT org_did, block_number, created_block_number FROM assets WHERE asset_id = '0xasset2'",
    );
    expect(unaffected.rowCount).toBe(1);
    expect(unaffected.rows[0]).toMatchObject({
      org_did: ORG_ADDRESS,
      block_number: "100",
      created_block_number: "100",
    });
  });
});
