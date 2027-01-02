import { describe, expect, it } from "vitest";
import {
  TenantPersistenceConflictError,
  TenantStore,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
} from "../src/services/tenant-store.js";

/**
 * QT-48 — bounded persistence against a real PostgreSQL schema.
 *
 * The unit suite pins the dirty-state machine with an in-memory fake. This
 * suite runs the same code path through a live Postgres connection so the
 * guarantees the reviewer asked for are proven end-to-end:
 *   - concurrent flush + mutation: a mutation made while a flush is in flight
 *     is persisted by the next flush instead of being lost;
 *   - failed COMMIT: the store restores `dirty` and a retry persists cleanly;
 *   - two replicas: a stale replica cannot clobber newer state, and
 *     rehydrating recovers.
 *
 * Runs only when QTRUST_TEST_PG_URL points at a disposable database.
 */

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";

let schemaCounter = 0;

interface ScratchSchema {
  pool: import("pg").Pool;
  name: string;
  dispose(): Promise<void>;
}

async function createScratchSchema(pgModule: typeof import("pg")): Promise<ScratchSchema> {
  const stamp = `${process.pid}_${Date.now()}_${schemaCounter++}`;
  const name = `qt48_pg_${stamp}`;
  const bootstrap = new pgModule.default.Pool({ connectionString: PG_TEST_URL });
  bootstrap.on("error", () => undefined);
  await bootstrap.query(`CREATE SCHEMA ${name}`);
  await bootstrap.query(
    `CREATE TABLE ${name}.tenant_state_snapshots (` +
      "scope TEXT PRIMARY KEY, state JSONB NOT NULL, " +
      "updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), version BIGINT NOT NULL DEFAULT 0)",
  );
  await bootstrap.end();
  const pool = new pgModule.default.Pool({
    connectionString: PG_TEST_URL,
    options: `-c search_path=${name}`,
    max: 4,
  });
  pool.on("error", () => undefined);
  return {
    pool,
    name,
    dispose: async () => {
      await pool.end();
      const cleanup = new pgModule.default.Pool({ connectionString: PG_TEST_URL });
      cleanup.on("error", () => undefined);
      await cleanup.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
      await cleanup.end();
    },
  };
}

function asPersistencePool(pool: import("pg").Pool): TenantPersistencePool {
  return pool as unknown as TenantPersistencePool;
}

interface SnapshotRow {
  state: { orgs?: Array<{ name: string }> };
  version: string;
}

async function readSnapshot(pool: import("pg").Pool): Promise<SnapshotRow | null> {
  const res = await pool.query(
    "SELECT state, version FROM tenant_state_snapshots WHERE scope = 'singleton'",
  );
  return res.rowCount ? (res.rows[0] as SnapshotRow) : null;
}

describe.skipIf(!PG_TEST_URL)("QT-48 bounded persistence (PostgreSQL)", () => {
  it("keeps a mutation made during an in-flight flush dirty and persists it next flush", async () => {
    const pg = await import("pg");
    const scratch = await createScratchSchema(pg);
    try {
      const store = new TenantStore({ pool: asPersistencePool(scratch.pool) });
      expect(await store.hydrateFromPostgres()).toBe(false);
      expect(store.hasUnsavedChanges()).toBe(false);

      store.createOrganization("Org A");
      expect(store.hasUnsavedChanges()).toBe(true);

      // Start the flush; the snapshot is captured synchronously, then the
      // transaction awaits the pool. The second mutation lands while that
      // flush is still in flight.
      const flushing = store.flush();
      store.createOrganization("Org B");
      await flushing;

      const first = await readSnapshot(scratch.pool);
      expect(first?.version).toBe("1");
      expect(first?.state.orgs?.map((org) => org.name)).toEqual(["Org A"]);
      expect(store.hasUnsavedChanges()).toBe(true);

      // The next flush persists the mutation that raced the in-flight write.
      await store.flush();
      const second = await readSnapshot(scratch.pool);
      expect(second?.version).toBe("2");
      expect(second?.state.orgs?.map((org) => org.name)).toEqual(["Org A", "Org B"]);
      expect(store.hasUnsavedChanges()).toBe(false);
      expect(store.persistenceMetrics().durableWrites).toBe(2);

      // Clean flushes stay free: no serialization, no new row version.
      await store.flush();
      expect((await readSnapshot(scratch.pool))?.version).toBe("2");
      expect(store.persistenceMetrics().stateSerializations).toBe(2);
    } finally {
      await scratch.dispose();
    }
  });

  it("restores dirty after a failed COMMIT and persists on retry", async () => {
    const pg = await import("pg");
    const scratch = await createScratchSchema(pg);
    try {
      let failNextCommit = true;
      const flakyPool: TenantPersistencePool = {
        query: (text, params) => scratch.pool.query(text, params) as unknown as Promise<TenantPersistenceResult>,
        connect: async (): Promise<TenantPersistenceClient> => {
          const client = await scratch.pool.connect();
          return {
            query: async (text, params) => {
              if (text.trim().toUpperCase() === "COMMIT" && failNextCommit) {
                failNextCommit = false;
                throw new Error("simulated commit failure: connection reset");
              }
              return (await client.query(text, params)) as unknown as TenantPersistenceResult;
            },
            release: () => client.release(),
          };
        },
      };

      const store = new TenantStore({ pool: flakyPool });
      expect(await store.hydrateFromPostgres()).toBe(false);

      store.createOrganization("Org Retry");
      await expect(store.flush()).rejects.toThrow(/simulated commit failure/);
      expect(store.hasUnsavedChanges()).toBe(true);
      // The transaction rolled back: nothing durable yet.
      expect(await readSnapshot(scratch.pool)).toBeNull();

      await store.flush();
      expect(store.hasUnsavedChanges()).toBe(false);
      const row = await readSnapshot(scratch.pool);
      expect(row?.version).toBe("1");
      expect(row?.state.orgs?.map((org) => org.name)).toEqual(["Org Retry"]);
    } finally {
      await scratch.dispose();
    }
  });

  it("rejects a stale replica's flush and lets it recover by rehydrating", async () => {
    const pg = await import("pg");
    const scratch = await createScratchSchema(pg);
    try {
      const replicaA = new TenantStore({ pool: asPersistencePool(scratch.pool) });
      const replicaB = new TenantStore({ pool: asPersistencePool(scratch.pool) });
      expect(await replicaA.hydrateFromPostgres()).toBe(false);
      expect(await replicaB.hydrateFromPostgres()).toBe(false);

      replicaA.createOrganization("Org A1");
      await replicaA.flush();

      // Replica B still thinks the snapshot is at version 0 and must not
      // overwrite A's commit.
      replicaB.createOrganization("Org B1");
      await expect(replicaB.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
      expect(replicaB.hasUnsavedChanges()).toBe(true);
      expect((await readSnapshot(scratch.pool))?.state.orgs?.map((o) => o.name)).toEqual(["Org A1"]);

      // Rehydrating picks up the newer snapshot and the retry succeeds.
      expect(await replicaB.hydrateFromPostgres()).toBe(true);
      expect(replicaB.hasUnsavedChanges()).toBe(false);
      replicaB.createOrganization("Org B2");
      await replicaB.flush();
      const row = await readSnapshot(scratch.pool);
      expect(row?.version).toBe("2");
      expect(row?.state.orgs?.map((o) => o.name).sort()).toEqual(["Org A1", "Org B2"]);
    } finally {
      await scratch.dispose();
    }
  });
});
