import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  createSecurityEventSink,
  createSecurityEventStore,
  type SecurityEventRecord,
} from "../src/services/security-events.js";

/**
 * QT-91 review: exercise the durable security-event sink against a real
 * Postgres instance. Gated on QTRUST_TEST_PG_URL so the default unit suite
 * stays database-free; run with a disposable database in CI/local validation.
 */
const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const { Pool } = pg;
const suffix = `${process.pid}_${Date.now()}`;
const eventsTable = `security_events_pg_${suffix}`;
const retentionTable = `security_events_ret_${suffix}`;
const sinkTable = `security_events_sink_${suffix}`;

const record = (id: string, over: Partial<SecurityEventRecord> = {}): SecurityEventRecord => ({
  id,
  category: "credential_rejected",
  severity: "warning",
  method: "POST",
  route: "/v1/verify",
  status: 401,
  auth: "rejected",
  ip: "198.51.100.7",
  requestId: `req-${id}`,
  timestamp: "2026-01-01T00:00:00.000Z",
  ...over,
});

afterAll(async () => {
  delete process.env.QTRUST_TEST_PG_URL;
  if (!PG_TEST_URL) return;
  const pool = new Pool({ connectionString: PG_TEST_URL });
  try {
    await pool.query(`DROP TABLE IF EXISTS ${eventsTable}`);
    await pool.query(`DROP TABLE IF EXISTS ${retentionTable}`);
    await pool.query(`DROP TABLE IF EXISTS ${sinkTable}`);
  } finally {
    await pool.end();
  }
});

describe.skipIf(!PG_TEST_URL)("QT-91 security events (real Postgres)", () => {
  it("persists events and reopens a fresh pool after close", async () => {
    const store = createSecurityEventStore(PG_TEST_URL, eventsTable);
    expect(store.mode).toBe("postgres");
    await store.append(
      record("pg-a", { timestamp: "2026-01-01T00:00:00.000Z", org: "did:qtrust:org:acme" }),
    );
    await store.append(record("pg-b", { timestamp: "2026-01-01T00:01:00.000Z" }));

    expect(await store.count()).toBe(2);
    const listed = await store.list();
    expect(listed.map((e) => e.id)).toEqual(["pg-a", "pg-b"]);
    expect(listed[0]?.org).toBe("did:qtrust:org:acme");
    await store.close();

    // The close ended the dedicated pool; a new store instance must see the
    // committed rows (and lazily obtain a fresh pool).
    const reopened = createSecurityEventStore(PG_TEST_URL, eventsTable);
    expect(await reopened.count()).toBe(2);
    await reopened.close();
  });

  it("prunes retention deterministically by (created_at, id)", async () => {
    const store = createSecurityEventStore(PG_TEST_URL, retentionTable, {
      maxEvents: 3,
      pruneEvery: 1,
    });
    // Same timestamp exercises the id tie-breaker; insertion order differs from
    // the final deterministic order.
    for (const id of ["c", "a", "e", "b", "d"]) await store.append(record(id));

    expect(await store.count()).toBe(3);
    expect((await store.list()).map((e) => e.id)).toEqual(["c", "d", "e"]);
    await store.close();
  });

  it("drains the bounded sink and closes its Postgres pool", async () => {
    const store = createSecurityEventStore(PG_TEST_URL, sinkTable, {
      maxEvents: 10,
      pruneEvery: 2,
    });
    const sink = createSecurityEventSink(store, { maxPending: 10 });
    const records = Array.from({ length: 5 }, (_, i) =>
      record(`sink-${i}`, { timestamp: `2026-01-01T00:0${i}:00.000Z` }),
    );
    for (const entry of records) expect(sink.submit(entry)).toBe(true);
    await sink.close();
    expect(sink.stats()).toMatchObject({ pending: 0, dropped: 0, written: 5, failed: 0 });

    const reader = createSecurityEventStore(PG_TEST_URL, sinkTable);
    expect(await reader.count()).toBe(5);
    expect((await reader.list()).map((e) => e.id)).toEqual(records.map((e) => e.id));
    await reader.close();
  });
});
