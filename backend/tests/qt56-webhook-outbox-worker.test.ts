import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * QT-56 review regressions for the outbox WORKER lifecycle (no Postgres, no
 * network): shutdown cancels the in-flight attempt and stops claiming, a
 * delivery that lands during shutdown cannot restart the worker, the deadline
 * prevents a late DNS answer from creating a request, and an abort destroys an
 * active request.
 */

const hoisted = vi.hoisted(() => {
  interface QueryResult {
    rows: Record<string, unknown>[];
    rowCount?: number | null;
  }
  type QueryImpl = (sql: string, params?: unknown[]) => Promise<QueryResult>;
  const state = {
    queryImpl: null as QueryImpl | null,
    queries: [] as string[],
    lookups: [] as string[],
    lookupResult: null as null | Promise<Array<{ address: string; family: number }>>,
  };
  const httpsRequest = vi.fn();
  return { state, httpsRequest };
});

vi.mock("../src/services/indexer.js", () => ({
  pool: {
    query: (sql: string, params?: unknown[]) => {
      hoisted.state.queries.push(sql);
      if (!hoisted.state.queryImpl) return Promise.resolve({ rows: [] });
      return hoisted.state.queryImpl(sql, params);
    },
  },
}));

vi.mock("node:dns", () => ({
  promises: {
    lookup: (hostname: string) => {
      hoisted.state.lookups.push(hostname);
      if (hoisted.state.lookupResult) return hoisted.state.lookupResult;
      return Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
    },
  },
}));

vi.mock("node:https", () => ({ request: hoisted.httpsRequest }));

const TEST_SECRET = "tenant-test-secret-01";

interface Row {
  id: string;
  url: string;
  secret_enc: string;
  body: string;
  attempts: number;
  status: string;
  next_attempt_at: number;
  last_error: string | null;
  lease_owner: string | null;
  lease_expires_at: number | null;
  created_at: number;
}

interface FakeDb {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
  rows: Map<string, Row>;
  claims: number;
}

function fakeOutboxDb(): FakeDb {
  const state = {
    rows: new Map<string, Row>(),
    now: 1_000_000,
    claims: 0,
    async query(sql: string, params: unknown[] = []) {
      const p = params;
      if (/\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX)\b/i.test(sql)) {
        throw new Error("runtime outbox DDL is forbidden");
      }
      if (sql.includes("INSERT INTO webhook_outbox")) {
        const [id, url, secretEnc, body] = p as [string, string, string, string];
        if (state.rows.has(id)) return { rows: [], rowCount: 0 };
        state.rows.set(id, {
          id,
          url,
          secret_enc: secretEnc,
          body,
          attempts: 0,
          status: "pending",
          next_attempt_at: state.now - 1,
          last_error: null,
          lease_owner: null,
          lease_expires_at: null,
          created_at: state.now,
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("WITH due AS")) {
        state.claims += 1;
        const claimToken = String(p[0]);
        const leaseMs = Number(p[1]);
        const due = [...state.rows.values()]
          .filter(
            (row) =>
              (row.status === "pending" && row.next_attempt_at <= state.now) ||
              (row.status === "processing" &&
                row.lease_expires_at !== null &&
                row.lease_expires_at <= state.now),
          )
          .sort((a, b) => a.created_at - b.created_at)
          .slice(0, 1);
        for (const row of due) {
          row.status = "processing";
          row.lease_owner = claimToken;
          row.lease_expires_at = state.now + leaseMs;
        }
        return {
          rows: due.map((row) => ({
            id: row.id,
            url: row.url,
            secret_enc: row.secret_enc,
            body: row.body,
            attempts: row.attempts,
          })),
        };
      }
      if (sql.includes("COUNT(*)::int AS count") && sql.includes("status = 'dead'")) {
        return {
          rows: [{ count: [...state.rows.values()].filter((row) => row.status === "dead").length }],
        };
      }
      if (sql.includes("DELETE FROM webhook_outbox")) {
        const row = state.rows.get(String(p[0]));
        if (!row || row.lease_owner !== String(p[1])) return { rows: [], rowCount: 0 };
        state.rows.delete(row.id);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET status = 'dead'")) {
        const row = state.rows.get(String(p[0]));
        if (!row || row.lease_owner !== String(p[2])) return { rows: [], rowCount: 0 };
        row.status = "dead";
        row.attempts += 1;
        row.last_error = String(p[1]);
        row.lease_owner = null;
        row.lease_expires_at = null;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("attempts = attempts + 1")) {
        const row = state.rows.get(String(p[0]));
        if (!row || row.lease_owner !== String(p[3])) return { rows: [], rowCount: 0 };
        row.status = "pending";
        row.attempts += 1;
        row.next_attempt_at = state.now + Number(p[1]);
        row.last_error = String(p[2]);
        row.lease_owner = null;
        row.lease_expires_at = null;
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
  return state as unknown as FakeDb;
}

async function loadWebhook(): Promise<typeof import("../src/services/webhook.js")> {
  vi.resetModules();
  return await import("../src/services/webhook.js");
}

describe("QT-56 review — outbox worker shutdown", () => {
  beforeEach(() => {
    hoisted.state.queries.length = 0;
    hoisted.state.lookups.length = 0;
    hoisted.state.lookupResult = null;
    hoisted.state.queryImpl = null;
    hoisted.httpsRequest.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("aborts the active attempt, releases the lease, and blocks a delivery that starts during shutdown", async () => {
    // DNS never answers: the active attempt can only end through cancellation.
    hoisted.state.lookupResult = new Promise(() => {});
    const db = fakeOutboxDb();
    hoisted.state.queryImpl = (sql, params) => db.query(sql, params);
    const webhook = await loadWebhook();
    const body = webhook.buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "during-run" },
    });
    await webhook.enqueueWebhook("https://example.com/hook", body, TEST_SECRET, db);

    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    webhook.startOutboxWorker();
    for (let i = 0; i < 500 && hoisted.state.lookups.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(hoisted.state.lookups).toEqual(["example.com"]);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(db.rows.get("during-run")).toMatchObject({ status: "processing", attempts: 0 });

    await webhook.stopOutboxWorker();
    // The in-flight row was released (rescheduled) while the pool is still open.
    expect(db.rows.get("during-run")).toMatchObject({
      status: "pending",
      attempts: 1,
      lease_owner: null,
      lease_expires_at: null,
    });

    // An indexer fanOut reaching deliverWebhook during shutdown must not
    // restart the interval or start a cycle.
    const claimsAfterStop = db.claims;
    const queued = await webhook.deliverWebhook(
      "https://example.com/hook",
      { type: "assets", orgDid: "0xorg", payload: { eventId: "late-delivery" } },
      TEST_SECRET,
    );
    expect(queued).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(db.claims).toBe(claimsAfterStop);
    expect(db.rows.get("late-delivery")).toMatchObject({
      status: "pending",
      attempts: 0,
      lease_owner: null,
    });
  });

  it("never starts an interval or claims work after stopOutboxWorker", async () => {
    const db = fakeOutboxDb();
    hoisted.state.queryImpl = (sql, params) => db.query(sql, params);
    const webhook = await loadWebhook();
    await webhook.stopOutboxWorker();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    webhook.startOutboxWorker();
    await webhook.deliverWebhook(
      "https://example.com/hook",
      { type: "assets", orgDid: "0xorg", payload: { eventId: "late-2" } },
      TEST_SECRET,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(db.claims).toBe(0);
    expect(db.rows.get("late-2")).toMatchObject({ status: "pending", lease_owner: null });
  });

  it("cancels the attempt at the deadline so a late DNS answer never creates a request", async () => {
    vi.useFakeTimers();
    try {
      let resolveLookup!: (value: Array<{ address: string; family: number }>) => void;
      hoisted.state.lookupResult = new Promise((resolve) => {
        resolveLookup = resolve;
      });
      const db = fakeOutboxDb();
      const webhook = await loadWebhook();
      const body = webhook.buildDeliveryBody({
        type: "assets",
        orgDid: "0xorg",
        payload: { eventId: "deadline-row" },
      });
      await webhook.enqueueWebhook("https://example.com/hook", body, TEST_SECRET, db);

      const cycle = webhook.processOutboxOnce(db);
      for (let i = 0; i < 50 && hoisted.state.lookups.length === 0; i += 1) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(hoisted.state.lookups).toEqual(["example.com"]);
      expect(db.rows.get("deadline-row")).toMatchObject({ status: "processing" });

      await vi.advanceTimersByTimeAsync(20_000);
      expect(await cycle).toBe(0);
      expect(db.rows.get("deadline-row")).toMatchObject({
        status: "pending",
        attempts: 1,
        lease_owner: null,
        lease_expires_at: null,
      });

      // The lookup answers after the deadline: the cancelled attempt must not
      // open a request (it would duplicate the retry).
      resolveLookup([{ address: "93.184.216.34", family: 4 }]);
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(hoisted.httpsRequest).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("destroys an active request when the attempt is cancelled", async () => {
    const fakeReq = Object.assign(new EventEmitter(), { destroy: vi.fn(), end: vi.fn() });
    hoisted.httpsRequest.mockReturnValue(fakeReq);
    const db = fakeOutboxDb();
    const webhook = await loadWebhook();
    const body = webhook.buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "active-request" },
    });
    await webhook.enqueueWebhook("https://example.com/hook", body, TEST_SECRET, db);

    const controller = new AbortController();
    const cycle = webhook.processOutboxOnce(db, undefined, controller.signal);
    for (let i = 0; i < 500 && hoisted.httpsRequest.mock.calls.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(hoisted.httpsRequest).toHaveBeenCalledTimes(1);
    expect(fakeReq.end).toHaveBeenCalledTimes(1);

    controller.abort();
    expect(await cycle).toBe(0);
    expect(fakeReq.destroy).toHaveBeenCalledTimes(1);
    expect(db.rows.get("active-request")).toMatchObject({
      status: "pending",
      attempts: 1,
      lease_owner: null,
    });
  });
});
