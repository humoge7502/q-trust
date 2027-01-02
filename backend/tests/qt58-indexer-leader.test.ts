import pg from "pg";
import { readFile } from "node:fs/promises";
import { afterAll, describe, expect, it, vi } from "vitest";

const rpcState = vi.hoisted(() => ({ head: 100n }));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    getBlockNumber: vi.fn(async () => rpcState.head),
    getLogs: vi.fn(async () => []),
    getBlock: vi.fn(async () => ({ hash: "0xcanonical" })),
    watchEvent: vi.fn(),
  }),
  getWalletClient: vi.fn(),
}));

vi.mock("../src/services/webhook.js", () => ({
  fanOut: vi.fn().mockResolvedValue(undefined),
}));

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";

/**
 * QT-58 multi-replica test. Two independently loaded copies of the indexer
 * module each own their own pg.Pool and in-memory registry state, so this
 * exercises the real database lease that coordinates separate processes.
 */
describe.skipIf(!PG_TEST_URL)("QT-58 indexer leader lease (PostgreSQL, multi-replica)", () => {
  const databaseName = `qt58_${process.pid}_${Date.now()}`;
  const savedEnv = { ...process.env };
  let adminPool: pg.Pool;
  let databasePool: pg.Pool;
  let databaseUrl = "";
  const loaded: Array<typeof import("../src/services/indexer.js")> = [];

  async function loadReplica() {
    vi.resetModules();
    Object.assign(process.env, {
      NODE_ENV: "test",
      QTRUST_PG_URL: databaseUrl,
      QTRUST_INDEXER_FROM_BLOCK: "100",
      QTRUST_INDEXER_POLL_MS: "250",
      QTRUST_INDEXER_CONFIRMATION_DEPTH: "0",
      // Keep the lease comfortably above scheduler/GC pauses under Vitest's
      // four worker processes. This test verifies failover, not sub-second TTLs.
      QTRUST_INDEXER_LEASE_TTL_MS: "5000",
      QTRUST_INDEXER_HEARTBEAT_MS: "1000",
      QTRUST_INDEXER_FOLLOWER_RETRY_MS: "100",
      QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS: "600000",
    });
    delete process.env.DATABASE_URL;
    const mod = await import("../src/services/indexer.js");
    loaded.push(mod);
    return mod;
  }

  async function leaseActive(): Promise<boolean> {
    const res = await databasePool.query(
      "SELECT (expires_at > now()) AS active FROM indexer_leader_lease WHERE lease_name='primary'",
    );
    return res.rows[0]?.active === true;
  }

  async function persistedLeaseEpoch(): Promise<string> {
    const res = await databasePool.query(
      "SELECT lease_epoch::text AS lease_epoch FROM indexer_leader_lease WHERE lease_name='primary'",
    );
    return String(res.rows[0]?.lease_epoch);
  }

  afterAll(async () => {
    await Promise.all(
      loaded.map((mod) =>
        mod.stopIndexer().catch(() => undefined),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    for (const mod of loaded) {
      if (mod.pool) await mod.pool.end().catch(() => undefined);
    }
    await databasePool?.end().catch(() => undefined);
    if (adminPool) {
      await adminPool
        .query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
        .catch(() => undefined);
      await adminPool.end().catch(() => undefined);
    }
    process.env = savedEnv;
  });

  it("fails over after the leader disconnects and elects one writer for concurrent starts", async () => {
    const adminUrl = new URL(PG_TEST_URL);
    adminUrl.pathname = "/postgres";
    adminPool = new pg.Pool({ connectionString: adminUrl.toString() });
    // Teardown drops the disposable database with FORCE. Idle clients can emit
    // FATAL 57P01 while the pool is being closed; handle it in the fixture so
    // Vitest does not report an all-green test run as an unhandled process error.
    adminPool.on("error", () => undefined);
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(PG_TEST_URL);
    testUrl.pathname = `/${databaseName}`;
    databaseUrl = testUrl.toString();
    databasePool = new pg.Pool({ connectionString: databaseUrl });
    databasePool.on("error", () => undefined);

    // QT-58 review: schema is owner-applied; the runtime never executes DDL.
    await databasePool.query(
      await readFile(new URL("../src/db/schema.sql", import.meta.url), "utf-8"),
    );
    // QT-58 integration: the merged indexer requires every migration-owned
    // column (009 readiness, 017 lease, 019 reorg reconstruction) as well.
    for (const name of [
      "009_indexer_readiness.sql",
      "017_indexer_leader_leases.sql",
      "018_indexer_dead_letters.sql",
      "019_indexer_reorg_reconstruction.sql",
    ]) {
      await databasePool.query(
        await readFile(new URL(`../src/db/migrations/${name}`, import.meta.url), "utf-8"),
      );
    }

    const leaderA = await loadReplica();
    await leaderA.startIndexer();
    expect(leaderA.getIndexerStatus()).toMatchObject({ running: true, leader: true });
    expect(leaderA.getIndexerStatus().leaseEpoch).toBe("1");
    const initialEpoch = await persistedLeaseEpoch();
    expect(initialEpoch).toBe("1");

    const followerB = await loadReplica();
    await followerB.startIndexer();
    expect(followerB.getIndexerStatus()).toMatchObject({ running: true, leader: false });
    expect((await databasePool.query("SELECT lease_epoch FROM indexer_leader_lease")).rows).toHaveLength(1);
    expect(await persistedLeaseEpoch()).toBe(initialEpoch);

    // Simulate a killed leader: its pool drops every connection, including the
    // heartbeat, while the process may still believe it is the leader.
    await leaderA.pool!.end();
    await vi.waitFor(() => expect(leaderA.getIndexerStatus().leader).toBe(false), {
      timeout: 15000,
      interval: 50,
    });
    await leaderA.stopIndexer();
    await vi.waitFor(() => expect(followerB.getIndexerStatus().leader).toBe(true), {
      timeout: 15000,
      interval: 50,
    });
    const takeoverEpoch = followerB.getIndexerStatus().leaseEpoch;
    expect(takeoverEpoch).not.toBeNull();
    expect(Number(takeoverEpoch)).toBeGreaterThan(Number(initialEpoch));
    expect(await persistedLeaseEpoch()).toBe(String(takeoverEpoch));

    // The new leader resumes the cursor as chain head advances.
    rpcState.head = 101n;
    await vi.waitFor(
      async () => {
        const cursor = await databasePool.query(
          "SELECT MIN(block)::text AS min_block FROM indexer_state",
        );
        expect(cursor.rows[0]?.min_block).toBe("102");
      },
      { timeout: 8000, interval: 50 },
    );

    // A new replica joining while B owns the lease remains a follower.
    const epochBeforeFollower = await persistedLeaseEpoch();
    const followerC = await loadReplica();
    await followerC.startIndexer();
    expect(followerC.getIndexerStatus()).toMatchObject({ running: true, leader: false });
    expect(await persistedLeaseEpoch()).toBe(epochBeforeFollower);

    await Promise.all([followerC.stopIndexer(), followerB.stopIndexer()]);
    await vi.waitFor(async () => expect(await leaseActive()).toBe(false), {
      timeout: 5000,
      interval: 25,
    });

    // Two replicas starting together race for the same lease row; exactly one
    // wins, so there is only one writer.
    const epochBeforeRace = Number(await persistedLeaseEpoch());
    const replicaD = await loadReplica();
    const replicaE = await loadReplica();
    await Promise.all([replicaD.startIndexer(), replicaE.startIndexer()]);
    const leaders = [replicaD, replicaE].filter(
      (replica) => replica.getIndexerStatus().leader,
    );
    expect(leaders).toHaveLength(1);
    expect(Number(leaders[0]!.getIndexerStatus().leaseEpoch)).toBeGreaterThan(epochBeforeRace);
  }, 120_000);
});
