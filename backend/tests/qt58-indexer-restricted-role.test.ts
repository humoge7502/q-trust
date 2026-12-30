import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";

const rpcState = vi.hoisted(() => ({
  head: 100n,
  logsByEvent: {} as Record<string, unknown[]>,
  blockHashes: new Map<string, string>(),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    getBlockNumber: vi.fn(async () => rpcState.head),
    getLogs: vi.fn(async ({ event }: { event?: { name?: string } }) =>
      rpcState.logsByEvent[event?.name ?? ""] ?? [],
    ),
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber?: bigint }) => ({
      hash:
        rpcState.blockHashes.get(String(blockNumber)) ??
        `0xcanonical${String(blockNumber)}`,
    })),
    watchEvent: vi.fn(),
  }),
  getWalletClient: vi.fn(),
}));

vi.mock("../src/services/webhook.js", () => ({
  fanOut: vi.fn().mockResolvedValue(undefined),
}));

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const runId = `${process.pid}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
const databaseName = `qt58role_${runId}`;
const roleName = `qt58app_${runId}`;
const rolePassword = randomBytes(16).toString("hex");

function assetLog(
  blockNumber: bigint,
  blockHash: string,
  cbomHash: string,
  metadataURI: string,
) {
  return {
    blockNumber,
    logIndex: 0,
    transactionHash: `0xtx${blockHash}`,
    blockHash,
    args: {
      assetId: "0xasset100",
      orgDid: "0xorg100",
      cbomHash,
      metadataURI,
      timestamp: 1700000100,
    },
  };
}

/**
 * QT-58 review: migrations are applied by the owner/service role, while the
 * indexer replica connects as a restricted DML-only role without schema CREATE.
 * This test also exercises takeover across a reorg-like canonical hash change.
 */
describe.skipIf(!PG_TEST_URL)(
  "QT-58 restricted-role indexer migrations and reorg takeover (PostgreSQL)",
  () => {
    const savedEnv = { ...process.env };
    const loaded: Array<typeof import("../src/services/indexer.js")> = [];
    let adminPool: pg.Pool | null = null;
    let databasePool: pg.Pool | null = null;
    let runtimePool: pg.Pool | null = null;
    let restrictedUrl = "";

    async function loadReplica(overrides: NodeJS.ProcessEnv = {}) {
      vi.resetModules();
      Object.assign(process.env, {
        NODE_ENV: "test",
        QTRUST_PG_URL: restrictedUrl,
        QTRUST_ASSET_REGISTRY_ADDRESS: "0x1111111111111111111111111111111111111111",
        QTRUST_VENDOR_REGISTRY_ADDRESS: "0x2222222222222222222222222222222222222222",
        QTRUST_MIGRATION_REGISTRY_ADDRESS: "0x3333333333333333333333333333333333333333",
        QTRUST_AUDIT_REGISTRY_ADDRESS: "0x4444444444444444444444444444444444444444",
        QTRUST_INDEXER_FROM_BLOCK: "100",
        QTRUST_INDEXER_POLL_MS: "120",
        QTRUST_INDEXER_CONFIRMATION_DEPTH: "0",
        // Keep the lease comfortably above scheduler/GC pauses under Vitest's
        // four worker processes. This test verifies failover, not sub-second TTLs.
        QTRUST_INDEXER_LEASE_TTL_MS: "5000",
        QTRUST_INDEXER_HEARTBEAT_MS: "1000",
        QTRUST_INDEXER_FOLLOWER_RETRY_MS: "100",
        QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS: "70",
        ...overrides,
      });
      delete process.env.DATABASE_URL;
      const mod = await import("../src/services/indexer.js");
      loaded.push(mod);
      return mod;
    }

    async function persistedLeaseEpoch(): Promise<string> {
      const res = await databasePool!.query(
        "SELECT lease_epoch::text AS lease_epoch FROM indexer_leader_lease WHERE lease_name = 'primary'",
      );
      return String(res.rows[0]?.lease_epoch);
    }

    afterAll(async () => {
      await Promise.all(
        loaded.map((mod) => mod.stopIndexer().catch(() => undefined)),
      );
      await new Promise((resolve) => setImmediate(resolve));
      for (const mod of loaded) {
        if (mod.pool) await mod.pool.end().catch(() => undefined);
      }
      await runtimePool?.end().catch(() => undefined);
      await databasePool?.end().catch(() => undefined);
      if (adminPool) {
        await adminPool
          .query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
          .catch(() => undefined);
        await adminPool
          .query(`DROP ROLE IF EXISTS "${roleName}"`)
          .catch(() => undefined);
        await adminPool.end().catch(() => undefined);
      }
      process.env = savedEnv;
    });

    it("applies 017 owner-side and runs fenced reorg takeover under a restricted role", async () => {
      const adminUrl = new URL(PG_TEST_URL);
      adminUrl.pathname = "/postgres";
      adminPool = new pg.Pool({ connectionString: adminUrl.toString() });
      adminPool.on("error", () => undefined);
      await adminPool.query(`CREATE DATABASE "${databaseName}"`);

      const testUrl = new URL(PG_TEST_URL);
      testUrl.pathname = `/${databaseName}`;
      databasePool = new pg.Pool({ connectionString: testUrl.toString() });
      databasePool.on("error", () => undefined);

      // Existing deployment: frozen baseline + pre-existing processed blocks.
      await databasePool.query(
        await readFile(new URL("../src/db/schema.sql", import.meta.url), "utf-8"),
      );
      await databasePool.query(
        "INSERT INTO processed_blocks (block_number, block_hash) VALUES " +
          "(50, '0xcanonical50'), (60, '0xcanonical60')",
      );
      await databasePool.query(
        "CREATE INDEX idx_processed_blocks_number ON processed_blocks (block_number)",
      );

      // Match the QT-85 runner: strip outer BEGIN/COMMIT lines and wrap each
      // migration in the runner's own transaction. The merged indexer's
      // runtime probes require all three additive migrations; applying the
      // set twice proves the existing-volume upgrade is idempotent and
      // preserves pre-existing rows.
      const migrationNames = [
        "009_indexer_readiness.sql",
        "017_indexer_leader_leases.sql",
        "018_indexer_dead_letters.sql",
        "019_indexer_reorg_reconstruction.sql",
      ];
      const applyMigrationSet = async () => {
        const client = await databasePool!.connect();
        try {
          for (const name of migrationNames) {
            const raw = await readFile(
              new URL(`../src/db/migrations/${name}`, import.meta.url),
              "utf-8",
            );
            const stripped = raw
              .replace(/^[ \t]*(?:BEGIN|COMMIT)[ \t]*;[ \t]*$/gim, "")
              .trim();
            expect(stripped).not.toMatch(/^[ \t]*(?:BEGIN|COMMIT)[ \t]*;/im);
            await client.query("BEGIN");
            await client.query(stripped);
            await client.query("COMMIT");
          }
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      };
      await applyMigrationSet();
      await applyMigrationSet();

      const existing = await databasePool.query(
        "SELECT block_number::text AS block_number, block_hash FROM processed_blocks ORDER BY block_number",
      );
      expect(existing.rows).toEqual([
        { block_number: "50", block_hash: "0xcanonical50" },
        { block_number: "60", block_hash: "0xcanonical60" },
      ]);
      const duplicateIndex = await databasePool.query(
        "SELECT to_regclass('public.idx_processed_blocks_number') AS idx",
      );
      expect(duplicateIndex.rows[0]?.idx).toBeNull();
      const leaseColumns = await databasePool.query(
        "SELECT column_name FROM information_schema.columns " +
          "WHERE table_schema = 'public' AND table_name = 'indexer_leader_lease' " +
          "ORDER BY ordinal_position",
      );
      expect(leaseColumns.rows.map((row) => row.column_name)).toEqual([
        "lease_name",
        "holder_id",
        "lease_epoch",
        "expires_at",
        "updated_at",
      ]);

      await databasePool.query(
        `CREATE ROLE "${roleName}" LOGIN PASSWORD '${rolePassword}' ` +
          "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS",
      );
      await databasePool.query(`REVOKE CREATE ON SCHEMA public FROM "${roleName}"`);
      await databasePool.query(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
      await databasePool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`,
      );
      await databasePool.query(
        `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"`,
      );

      const role = await databasePool.query(
        "SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls " +
          "FROM pg_roles WHERE rolname = $1",
        [roleName],
      );
      expect(role.rows[0]).toEqual({
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
      });
      const canCreate = await databasePool.query(
        "SELECT has_schema_privilege($1, 'public', 'CREATE') AS allowed",
        [roleName],
      );
      expect(canCreate.rows[0]?.allowed).toBe(false);

      const runtimeUrl = new URL(testUrl);
      runtimeUrl.username = roleName;
      runtimeUrl.password = rolePassword;
      restrictedUrl = runtimeUrl.toString();
      runtimePool = new pg.Pool({ connectionString: restrictedUrl });
      // DROP DATABASE ... WITH (FORCE) during teardown can otherwise surface
      // an unhandled idle-client 57P01 from this fixture pool.
      runtimePool.on("error", () => undefined);
      const currentUser = await runtimePool.query("SELECT current_user AS role");
      expect(currentUser.rows[0]?.role).toBe(roleName);

      await expect(
        runtimePool.query("CREATE TABLE qt58_runtime_ddl_forbidden (id INTEGER)"),
      ).rejects.toThrow(/permission denied/i);

      // The runtime role can perform DML on both migration-owned tables.
      await runtimePool.query(
        "INSERT INTO processed_blocks (block_number, block_hash) VALUES (77, '0x77')",
      );
      await runtimePool.query(
        "UPDATE processed_blocks SET block_hash = '0x77b' WHERE block_number = 77",
      );
      expect(
        (await runtimePool.query(
          "SELECT block_hash FROM processed_blocks WHERE block_number = 77",
        )).rows[0]?.block_hash,
      ).toBe("0x77b");
      await runtimePool.query("DELETE FROM processed_blocks WHERE block_number = 77");
      await runtimePool.query(
        "INSERT INTO indexer_leader_lease (lease_name, holder_id, lease_epoch, expires_at) " +
          "VALUES ('dml-probe', 'probe', 1, now() + interval '1 minute')",
      );
      await runtimePool.query(
        "UPDATE indexer_leader_lease SET holder_id = 'probe2' WHERE lease_name = 'dml-probe'",
      );
      expect(
        (await runtimePool.query(
          "SELECT holder_id FROM indexer_leader_lease WHERE lease_name = 'dml-probe'",
        )).rows[0]?.holder_id,
      ).toBe("probe2");
      await runtimePool.query(
        "DELETE FROM indexer_leader_lease WHERE lease_name = 'dml-probe'",
      );

      rpcState.head = 100n;
      rpcState.blockHashes.clear();
      rpcState.blockHashes.set("50", "0xcanonical50");
      rpcState.blockHashes.set("60", "0xcanonical60");
      rpcState.blockHashes.set("100", "0xhash100");
      rpcState.logsByEvent = {
        CBOMRegistered: [assetLog(100n, "0xhash100", "0xoldcbom", "ipfs://old")],
      };

      const leaderA = await loadReplica();
      await leaderA.startIndexer();
      expect(leaderA.getIndexerStatus()).toMatchObject({
        running: true,
        leader: true,
        leaseEpoch: "1",
      });
      const initialEpoch = await persistedLeaseEpoch();
      expect(initialEpoch).toBe("1");
      await vi.waitFor(
        async () => {
          const asset = await databasePool!.query(
            "SELECT cbom_hash FROM assets WHERE asset_id = '0xasset100'",
          );
          expect(asset.rows[0]?.cbom_hash).toBe("0xoldcbom");
          const processed = await databasePool!.query(
            "SELECT block_hash FROM processed_blocks WHERE block_number = 100",
          );
          expect(processed.rows[0]?.block_hash).toBe("0xhash100");
          const cursor = await databasePool!.query(
            "SELECT MIN(block)::text AS min_block FROM indexer_state",
          );
          expect(cursor.rows[0]?.min_block).toBe("101");
        },
        { timeout: 10000, interval: 50 },
      );

      const followerB = await loadReplica();
      await followerB.startIndexer();
      expect(followerB.getIndexerStatus()).toMatchObject({
        running: true,
        leader: false,
      });

      // Simulate a killed leader: only its database connections disappear.
      await leaderA.pool!.end();
      await vi.waitFor(
        () => expect(leaderA.getIndexerStatus().leader).toBe(false),
        { timeout: 15000, interval: 50 },
      );
      await vi.waitFor(
        () => expect(followerB.getIndexerStatus().leader).toBe(true),
        { timeout: 15000, interval: 50 },
      );
      const takeoverEpoch = followerB.getIndexerStatus().leaseEpoch;
      expect(takeoverEpoch).not.toBeNull();
      expect(Number(takeoverEpoch)).toBeGreaterThan(Number(initialEpoch));
      expect(await persistedLeaseEpoch()).toBe(String(takeoverEpoch));
      // The simulated crash closed leaderA's pool. Stop its local retry loop
      // now that takeover is proven so it does not log pool-end errors during
      // the follower's remaining reorg assertions.
      await leaderA.stopIndexer();

      // The new leader must handle a reorg that is only visible after takeover.
      rpcState.blockHashes.set("100", "0xreorg100");
      rpcState.logsByEvent = {
        CBOMRegistered: [
          assetLog(100n, "0xreorg100", "0xnewcbom", "ipfs://new"),
        ],
      };
      await vi.waitFor(
        async () => {
          const asset = await databasePool!.query(
            "SELECT cbom_hash, metadata_uri FROM assets WHERE asset_id = '0xasset100'",
          );
          expect(asset.rows[0]).toEqual({
            cbom_hash: "0xnewcbom",
            metadata_uri: "ipfs://new",
          });
          const processed = await databasePool!.query(
            "SELECT block_hash FROM processed_blocks WHERE block_number = 100",
          );
          expect(processed.rows[0]?.block_hash).toBe("0xreorg100");
          const cursor = await databasePool!.query(
            "SELECT MIN(block)::text AS min_block FROM indexer_state",
          );
          expect(cursor.rows[0]?.min_block).toBe("101");
        },
        { timeout: 10000, interval: 50 },
      );
      const unaffected = await databasePool.query(
        "SELECT block_number::text AS block_number, block_hash FROM processed_blocks " +
          "WHERE block_number IN (50, 60) ORDER BY block_number",
      );
      expect(unaffected.rows).toEqual([
        { block_number: "50", block_hash: "0xcanonical50" },
        { block_number: "60", block_hash: "0xcanonical60" },
      ]);
      const lease = await databasePool.query(
        "SELECT lease_epoch::text AS lease_epoch FROM indexer_leader_lease WHERE lease_name = 'primary'",
      );
      const finalEpoch = followerB.getIndexerStatus().leaseEpoch;
      expect(finalEpoch).not.toBeNull();
      expect(Number(finalEpoch)).toBeGreaterThan(Number(initialEpoch));
      expect(lease.rows[0]?.lease_epoch).toBe(String(finalEpoch));
    }, 120_000);
  },
);
