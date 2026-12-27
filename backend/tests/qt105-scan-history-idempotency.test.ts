import { afterAll, describe, expect, it } from "vitest";
import { createScanHistoryStore } from "../src/services/scan-history-store.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";

const entry = (hash: string, count: number, timestamp = "2026-10-05T09:00:00.000Z") => ({
  targetHash: hash,
  type: "source",
  timestamp,
  count,
});

describe("QT-105 scan-history operation idempotency (memory backend)", () => {
  it("records one row per operation id", async () => {
    const store = createScanHistoryStore("");
    const id = "op-1";

    expect(await store.append(entry("a", 3), { operationId: id })).toBe(true);
    // A retry of the same operation must be a no-op, not a second row.
    expect(await store.append(entry("a", 3), { operationId: id })).toBe(false);

    expect(await store.stats()).toEqual({ totalScans: 1, totalFindings: 3 });
    expect((await store.list()).map((e) => e.targetHash)).toEqual(["a"]);
  });

  it("keeps distinct operation ids as separate rows", async () => {
    const store = createScanHistoryStore("");
    await store.append(entry("a", 2), { operationId: "op-a" });
    await store.append(entry("b", 5), { operationId: "op-b" });

    expect(await store.stats()).toEqual({ totalScans: 2, totalFindings: 7 });
  });

  it("collapses the double-writer case where both layers share one id", async () => {
    const store = createScanHistoryStore("");
    // The hosted proxy writes a row for the scan it forwarded, and the
    // operator-side instance of this same backend writes one for the scan it
    // ran. Both carry the id generated for the inbound request.
    const shared = "inbound-request-id";
    const proxyWrite = await store.append(entry("target", 4), { operationId: shared });
    const originWrite = await store.append(entry("target", 4), { operationId: shared });

    expect(proxyWrite).toBe(true);
    expect(originWrite).toBe(false);
    expect(await store.stats()).toEqual({ totalScans: 1, totalFindings: 4 });
  });

  it("still records every entry when no operation id is supplied", async () => {
    const store = createScanHistoryStore("");
    expect(await store.append(entry("a", 1))).toBe(true);
    expect(await store.append(entry("b", 2))).toBe(true);
    expect(await store.stats()).toEqual({ totalScans: 2, totalFindings: 3 });
  });

  it("bounds the dedupe memory alongside the retained rows", async () => {
    const store = createScanHistoryStore("");
    // The dedupe set is capped at the row cap, so the oldest id is forgotten
    // and its row has already been evicted too.
    for (let i = 0; i < 10_050; i += 1) {
      await store.append(entry(`h-${i}`, 1), { operationId: `op-${i}` });
    }
    expect((await store.list()).length).toBe(10_000);
    // Replaying the most recent operation is still deduped.
    expect(await store.append(entry("h-10049", 1), { operationId: "op-10049" })).toBe(false);
  });
});

describe.skipIf(!PG_TEST_URL)("QT-105 scan-history idempotency (Postgres)", () => {
  const table = `scan_history_qt105_${process.pid}`;

  afterAll(async () => {
    const pg = await import("pg");
    const pool = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.end();
  });

  it("adds the operation_id column and collapses duplicate ids across instances", async () => {
    const a = createScanHistoryStore(PG_TEST_URL, table);
    const b = createScanHistoryStore(PG_TEST_URL, table);
    expect(a.mode).toBe("postgres");

    // Distinct operations are both recorded.
    expect(await a.append(entry("pg-a", 2), { operationId: "op-a" })).toBe(true);
    expect(await b.append(entry("pg-b", 3), { operationId: "op-b" })).toBe(true);

    // The same operation id from a different instance must not add a row:
    // this is the double-writer case (proxy row + operator-side row).
    expect(await b.append(entry("pg-a", 2), { operationId: "op-a" })).toBe(false);

    expect(await a.stats()).toEqual({ totalScans: 2, totalFindings: 5 });

    // Operations without an id stay unaffected by the partial unique index.
    expect(await a.append(entry("pg-c", 1))).toBe(true);
    expect(await a.append(entry("pg-d", 1))).toBe(true);
    expect(await a.stats()).toEqual({ totalScans: 4, totalFindings: 7 });
  });
});
