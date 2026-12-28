import { describe, expect, it } from "vitest";
import {
  TenantPersistenceConflictError,
  TenantStore,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
} from "../src/services/tenant-store.js";

/**
 * D-02 — optimistic locking + advisory lock on the Postgres snapshot flush.
 *
 * A tiny in-memory fake of the snapshot and schema-probe statements that
 * `hydrateFromPostgres()` and `flush()` rely on keeps this deterministic and
 * off any ambient database.
 */

class FakeSnapshotDb implements TenantPersistencePool {
  row: { state: unknown; version: number } | null = null;
  queries: Array<{ text: string; params?: unknown[] }> = [];
  connectCalls = 0;
  releases = 0;

  private run(text: string, params?: unknown[]): TenantPersistenceResult {
    this.queries.push({ text, params });
    const upper = text.toUpperCase();
    if (upper === "BEGIN" || upper === "COMMIT" || upper === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
    if (text.includes("to_regclass")) {
      const table = typeof params?.[0] === "string" ? params[0] : "";
      const reg = table === "tenant_state_snapshots" ? "tenant_state_snapshots" : null;
      return { rows: [{ reg }], rowCount: 1 };
    }
    if (text.includes("information_schema.columns")) {
      return { rows: [{ ok: 1 }], rowCount: 1 };
    }
    if (upper.startsWith("CREATE TABLE") || upper.startsWith("ALTER TABLE")) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT state, version")) {
      return this.row
        ? { rows: [{ state: structuredClone(this.row.state), version: String(this.row.version) }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT version FROM tenant_state_snapshots")) {
      return this.row
        ? { rows: [{ version: String(this.row.version) }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (text.includes("UPDATE tenant_state_snapshots SET state")) {
      if (!this.row) return { rows: [], rowCount: 0 };
      this.row = { state: JSON.parse(String(params?.[0])), version: this.row.version + 1 };
      return { rows: [{ version: String(this.row.version) }], rowCount: 1 };
    }
    if (text.includes("INSERT INTO tenant_state_snapshots")) {
      if (this.row) throw new Error("duplicate key value violates unique constraint");
      this.row = { state: JSON.parse(String(params?.[0])), version: 1 };
      return { rows: [{ version: "1" }], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL: ${text}`);
  }

  async query(text: string, params?: unknown[]): Promise<TenantPersistenceResult> {
    return this.run(text, params);
  }

  async connect(): Promise<TenantPersistenceClient> {
    this.connectCalls += 1;
    return {
      query: async (text, params) => this.run(text, params),
      release: () => {
        this.releases += 1;
      },
    };
  }
}

function seededSnapshot(): unknown {
  const seed = new TenantStore();
  seed.createOrganization("Seed Org");
  return seed.exportState();
}

async function hydrated(db: FakeSnapshotDb, version: number): Promise<TenantStore> {
  db.row = { state: seededSnapshot(), version };
  const store = new TenantStore({ pool: db });
  expect(await store.hydrateFromPostgres()).toBe(true);
  return store;
}

describe("D-02 — TenantStore snapshot optimistic locking", () => {
  it("hydrates the row version and increments it on each successful flush", async () => {
    const db = new FakeSnapshotDb();
    const store = await hydrated(db, 3);

    store.createOrganization("First");
    await store.flush();
    expect(db.row?.version).toBe(4);

    // Unchanged state must not open a transaction or rewrite the row.
    const connectsBefore = db.connectCalls;
    const queriesBefore = db.queries.length;
    await store.flush();
    expect(db.connectCalls).toBe(connectsBefore);
    expect(db.queries.length).toBe(queriesBefore);
    expect(db.row?.version).toBe(4);

    store.createOrganization("Second");
    await store.flush();
    expect(db.row?.version).toBe(5);
  });

  it("acquires a transaction-scoped advisory lock before reading the version", async () => {
    const db = new FakeSnapshotDb();
    const store = await hydrated(db, 1);
    store.createOrganization("Locked Write");
    db.queries = [];

    await store.flush();

    const texts = db.queries.map((q) => q.text);
    const begin = texts.indexOf("BEGIN");
    const lock = texts.findIndex((t) => t.includes("pg_advisory_xact_lock"));
    const select = texts.findIndex((t) => t.includes("SELECT version FROM tenant_state_snapshots"));
    const commit = texts.indexOf("COMMIT");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(lock).toBeGreaterThan(begin);
    expect(select).toBeGreaterThan(lock);
    expect(commit).toBeGreaterThan(select);
    expect(db.releases).toBe(db.connectCalls);
  });

  it("rejects a stale writer instead of overwriting newer state", async () => {
    const db = new FakeSnapshotDb();
    const storeA = await hydrated(db, 1);
    const storeB = new TenantStore({ pool: db });
    expect(await storeB.hydrateFromPostgres()).toBe(true);

    const orgA = storeA.createOrganization("Writer A");
    await storeA.flush();
    expect(db.row?.version).toBe(2);
    const stateAfterA = JSON.stringify(db.row?.state);

    const orgB = storeB.createOrganization("Writer B");
    await expect(storeB.flush()).rejects.toMatchObject({
      name: "TenantPersistenceConflictError",
      code: "TENANT_PERSISTENCE_CONFLICT",
      expectedVersion: 1,
      actualVersion: 2,
    });
    // The newer snapshot is untouched and a ROLLBACK was issued.
    expect(JSON.stringify(db.row?.state)).toBe(stateAfterA);
    expect(db.row?.version).toBe(2);
    const persisted = db.row?.state as { orgs: Array<{ id: string }> };
    expect(persisted.orgs.map((o) => o.id)).toContain(orgA.id);
    expect(persisted.orgs.map((o) => o.id)).not.toContain(orgB.id);
    expect(db.queries.some((q) => q.text === "ROLLBACK")).toBe(true);
    expect(db.releases).toBe(db.connectCalls);
  });

  it("rejects a first flush that raced another instance's initial insert", async () => {
    const db = new FakeSnapshotDb();
    const store = new TenantStore({ pool: db });
    // No row yet: hydrate reports false and leaves the store at version 0.
    expect(await store.hydrateFromPostgres()).toBe(false);

    // Another instance writes the first snapshot in the meantime.
    const other = new TenantStore();
    const otherOrg = other.createOrganization("Winner");
    db.row = { state: other.exportState(), version: 1 };

    const mine = store.createOrganization("Loser");
    await expect(store.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
    expect(db.row?.version).toBe(1);
    const persisted = db.row?.state as { orgs: Array<{ id: string }> };
    expect(persisted.orgs.map((o) => o.id)).toContain(otherOrg.id);
    expect(persisted.orgs.map((o) => o.id)).not.toContain(mine.id);
  });

  it("creates version 1 on the first flush when no snapshot exists", async () => {
    const db = new FakeSnapshotDb();
    const store = new TenantStore({ pool: db });
    expect(await store.hydrateFromPostgres()).toBe(false);
    const org = store.createOrganization("Bootstrap");

    await store.flush();
    expect(db.row?.version).toBe(1);
    const persisted = db.row?.state as { orgs: Array<{ id: string }> };
    expect(persisted.orgs.map((o) => o.id)).toContain(org.id);

    // A second instance that hydrated the bootstrap row can advance it.
    const second = new TenantStore({ pool: db });
    expect(await second.hydrateFromPostgres()).toBe(true);
    second.createOrganization("Second");
    await second.flush();
    expect(db.row?.version).toBe(2);
  });
});
