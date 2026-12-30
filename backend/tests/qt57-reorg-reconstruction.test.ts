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
      // QT-102 confirmation depth lands with the integration; these QT-57/QT-58
      // suites assert on the raw head, so index up to it directly.
      QTRUST_INDEXER_CONFIRMATION_DEPTH: "0",
      QTRUST_INDEXER_POLL_MS: "50",
      QTRUST_INDEXER_REORG_DEPTH: "12",
      QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS: "1000",
      QTRUST_ASSET_REGISTRY_ADDRESS: "0x1111111111111111111111111111111111111111",
      QTRUST_VENDOR_REGISTRY_ADDRESS: "0x2222222222222222222222222222222222222222",
      QTRUST_MIGRATION_REGISTRY_ADDRESS: "0x3333333333333333333333333333333333333333",
      QTRUST_AUDIT_REGISTRY_ADDRESS: "0x4444444444444444444444444444444444444444",
    };
    db = new Pool({ connectionString: PG_URL });
    indexer = await import("../src/services/indexer.js");
    // The integrated indexer treats the schema as owner-applied: initSchema()
    // only probes it and never runs DDL. Provision the frozen baseline plus
    // the migrations this stack needs (all idempotent), the way the versioned
    // runner does; the upgrade case below drops and re-applies 019 itself.
    await db.query(
      await readFile(new URL("../src/db/schema.sql", import.meta.url), "utf-8"),
    );
    for (const migration of [
      "009_indexer_readiness.sql",
      "017_indexer_leader_leases.sql",
      "018_indexer_dead_letters.sql",
      "019_indexer_reorg_reconstruction.sql",
    ]) {
      await db.query(
        await readFile(
          new URL(`../src/db/migrations/${migration}`, import.meta.url),
          "utf-8",
        ),
      );
    }
    await indexer.initSchema();
    await db.query(
      "TRUNCATE assets, attestations, migrations, audits, processed_blocks, indexer_state, " +
        "indexer_events, indexer_dead_letters, indexer_leader_lease",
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

  /** Wait until the failed indexer start has actually released the leader lock. */
  async function waitForLeaderLockRelease(timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const client = await db.connect();
      try {
        const res = await client.query(
          "SELECT pg_try_advisory_lock(7326010::bigint) AS locked",
        );
        if (res.rows[0]?.locked === true) {
          await client.query("SELECT pg_advisory_unlock(7326010::bigint)");
          return;
        }
      } finally {
        client.release();
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error("indexer leader lock was not released");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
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

    // Let the in-flight poll finish its cursor fan-out before teardown: a
    // still-running loop can otherwise write the remaining indexer_state keys
    // after the next test's TRUNCATE and make its cursor assertions flaky.
    await waitFor(async () => {
      const res = await db.query(
        "SELECT COUNT(*)::int AS n FROM indexer_state WHERE block = 201",
      );
      return res.rows[0].n === 8 ? true : null;
    });
  });

  it("leaves pre-migration rows unknown, fails closed on reorg, and stays disabled across an immediate retry", async () => {
    await db.query(
      "TRUNCATE assets, attestations, migrations, audits, processed_blocks, indexer_state",
    );
    for (const table of ["assets", "attestations", "migrations", "audits"]) {
      await db.query(`ALTER TABLE ${table} DROP COLUMN IF EXISTS created_block_number`);
    }

    // Build the pre-upgrade read model literally: the old indexer registered
    // the asset at block 100, then applied its update at block 200, so the
    // row's block_number (last update) no longer reveals the creation block.
    await db.query(
      `INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index)
       VALUES ('0xlegacyasset', $1, '0xlegacy-registration-hash', 'ipfs://legacy-registration', 1700000100, 1700000100, TRUE, '0xtx100-1', 100, 1)`,
      [ORG_ADDRESS],
    );
    await db.query(
      `UPDATE assets SET cbom_hash = '0xlegacy-update-hash', metadata_uri = 'ipfs://legacy-update',
         timestamp = 1700000200, last_updated = 1700000200, tx_hash = '0xtx200-1',
         block_number = 200, log_index = 1
       WHERE asset_id = '0xlegacyasset'`,
    );
    await db.query(
      "INSERT INTO processed_blocks (block_number, block_hash) VALUES (200, '0xlegacyhash')",
    );
    await db.query(
      await readFile(
        new URL("../src/db/migrations/019_indexer_reorg_reconstruction.sql", import.meta.url),
        "utf-8",
      ),
    );

    const upgraded = await db.query(
      "SELECT block_number, created_block_number FROM assets WHERE asset_id = '0xlegacyasset'",
    );
    expect(upgraded.rows[0]).toMatchObject({
      block_number: "200",
      created_block_number: null,
    });

    hoisted.head = 200n;
    hoisted.blockHashes.set("200", "0xcanonical200");
    hoisted.logsByEvent = {};
    await indexer.startIndexer();

    expect(indexer.getIndexerStatus().running).toBe(false);
    const untouched = await db.query(
      "SELECT block_number, metadata_uri, created_block_number FROM assets WHERE asset_id = '0xlegacyasset'",
    );
    expect(untouched.rows[0]).toMatchObject({
      block_number: "200",
      metadata_uri: "ipfs://legacy-update",
      created_block_number: null,
    });
    const processed = await db.query(
      "SELECT COUNT(*)::int AS n FROM processed_blocks WHERE block_number >= 200",
    );
    expect(processed.rows[0].n).toBe(1);

    // Retry immediately, well inside the reorg-check interval. The failed
    // start must have released the leader lock so this attempt really reaches
    // reorg validation; the explicit start must re-check before any polling.
    await waitForLeaderLockRelease();
    await indexer.startIndexer();

    expect(indexer.getIndexerStatus()).toMatchObject({ running: false, leader: false });
    const stillUntouched = await db.query(
      "SELECT block_number, metadata_uri, created_block_number FROM assets WHERE asset_id = '0xlegacyasset'",
    );
    expect(stillUntouched.rows[0]).toMatchObject({
      block_number: "200",
      metadata_uri: "ipfs://legacy-update",
      created_block_number: null,
    });
    const stillProcessed = await db.query(
      "SELECT block_number, block_hash FROM processed_blocks WHERE block_number = 200",
    );
    expect(stillProcessed.rows[0]).toMatchObject({
      block_number: "200",
      block_hash: "0xlegacyhash",
    });
    const cursors = await db.query("SELECT COUNT(*)::int AS n FROM indexer_state");
    expect(cursors.rows[0].n).toBe(0);
  });
});
