import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  DELIVERY_TTL_MS,
  buildDeliveryBody,
  enqueueWebhook,
  listDeadLetters,
  processOutboxOnce,
  refreshDeliveryBody,
  signWebhookBody,
  type OutboxDb,
} from "../src/services/webhook.js";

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

function fakeDb(): OutboxDb & { rows: Map<string, Row>; now: number } {
  const state = {
    rows: new Map<string, Row>(),
    now: 1_000_000,
    async query(sql: string, params: unknown[] = []) {
      const p = params;
      if (/\b(?:CREATE|ALTER)\s+(?:TABLE|INDEX)\b/i.test(sql)) {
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
        const worker = String(p[0]);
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
          row.lease_owner = worker;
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
        return { rows: [{ count: [...state.rows.values()].filter((row) => row.status === "dead").length }] };
      }
      if (sql.includes("SELECT id, url, attempts, last_error, created_at")) {
        return {
          rows: [...state.rows.values()]
            .filter((row) => row.status === "dead")
            .sort((a, b) => b.created_at - a.created_at)
            .slice(0, Number(p[0]))
            .map((row) => ({
              id: row.id,
              url: row.url,
              attempts: row.attempts,
              last_error: row.last_error,
              created_at: new Date(row.created_at).toISOString(),
            })),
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
  return state as unknown as OutboxDb & { rows: Map<string, Row>; now: number };
}

describe("QT-56 webhook outbox leases, freshness and dead letters", () => {
  async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    throw new Error("condition not met");
  }

  it("claims pending and expired-lease rows but not an active lease", async () => {
    const db = fakeDb();
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "e1" } });
    await enqueueWebhook("https://example.com/hook", body, "secret-one-1234", db);
    db.rows.get("e1")!.status = "processing";
    db.rows.get("e1")!.lease_owner = "dead-worker";
    db.rows.get("e1")!.lease_expires_at = db.now - 1;
    db.rows.set("e2", {
      id: "e2",
      url: "https://example.com/hook",
      secret_enc: db.rows.get("e1")!.secret_enc,
      body,
      attempts: 0,
      status: "processing",
      next_attempt_at: 0,
      last_error: null,
      lease_owner: "live-worker",
      lease_expires_at: db.now + 60_000,
      created_at: db.now,
    });
    const deliver = vi.fn(async () => true);
    expect(await processOutboxOnce(db, deliver)).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(db.rows.has("e1")).toBe(false);
    expect(db.rows.get("e2")?.status).toBe("processing");
  });

  it("fails closed when the lease migration is missing and never emits runtime DDL", async () => {
    const queries: string[] = [];
    const db: OutboxDb = {
      async query(sql: string) {
        queries.push(sql);
        if (/\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX)\b/i.test(sql)) {
          throw new Error("runtime outbox DDL is forbidden");
        }
        if (sql.includes("lease_owner") || sql.includes("lease_expires_at")) {
          const err = new Error('column "lease_owner" of relation "webhook_outbox" does not exist') as Error & {
            code?: string;
          };
          err.code = "42703";
          throw err;
        }
        return { rows: [] };
      },
    };
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "missing" } });
    await expect(
      enqueueWebhook("https://example.com/hook", body, "secret-one-1234", db),
    ).rejects.toMatchObject({ code: "42703" });
    await expect(processOutboxOnce(db, vi.fn(async () => true))).rejects.toMatchObject({
      code: "42703",
    });
    expect(queries).toHaveLength(2);
    expect(queries.some((sql) => /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX)\b/i.test(sql))).toBe(false);
  });

  it("prevents concurrent workers from claiming and delivering the same lease", async () => {
    const db = fakeDb();
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "race" } });
    await enqueueWebhook("https://example.com/hook", body, "secret-one-1234", db);
    let release!: () => void;
    const gate = new Promise<boolean>((resolve) => {
      release = () => resolve(true);
    });
    const deliver = vi.fn(() => gate);
    const first = processOutboxOnce(db, deliver);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = processOutboxOnce(db, deliver);
    expect(await second).toBe(0);
    release();
    expect(await first).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("claims per delivery and fences an expired in-flight lease across workers", async () => {
    const db = fakeDb();
    const firstBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "lease-1" },
    });
    const secondBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "lease-2" },
    });
    await enqueueWebhook("https://example.com/hook", firstBody, "secret-one-1234", db);
    await enqueueWebhook("https://example.com/hook", secondBody, "secret-one-1234", db);

    let releaseFirst!: (value: boolean) => void;
    const firstGate = new Promise<boolean>((resolve) => {
      releaseFirst = resolve;
    });
    let releaseSecond!: (value: boolean) => void;
    const secondGate = new Promise<boolean>((resolve) => {
      releaseSecond = resolve;
    });
    const deliverFirst = vi.fn(async (_url: string, body: string) =>
      (JSON.parse(body) as { id: string }).id === "lease-1" ? firstGate : true,
    );
    const deliverSecond = vi.fn(async () => secondGate);

    const first = processOutboxOnce(db, deliverFirst);
    await waitFor(
      () =>
        db.rows.get("lease-1")?.status === "processing" &&
        db.rows.get("lease-1")?.lease_owner !== null &&
        deliverFirst.mock.calls.length === 1,
    );
    const firstToken = db.rows.get("lease-1")!.lease_owner;
    // The second row is not claimed until the first delivery has completed.
    expect(db.rows.get("lease-2")).toMatchObject({ status: "pending", lease_owner: null });

    db.now += 60_000; // expire the first worker's lease while delivery is in flight
    const second = processOutboxOnce(db, deliverSecond);
    await waitFor(
      () =>
        db.rows.get("lease-1")?.lease_owner !== firstToken &&
        db.rows.get("lease-1")?.lease_owner !== null &&
        deliverSecond.mock.calls.length === 1,
    );
    const secondToken = db.rows.get("lease-1")!.lease_owner;

    // The stale worker finishing successfully must not delete the new claim;
    // it still proceeds to deliver the next row with a fresh lease.
    releaseFirst(true);
    expect(await first).toBe(1);
    expect(db.rows.has("lease-2")).toBe(false);
    expect(db.rows.get("lease-1")?.lease_owner).toBe(secondToken);

    releaseSecond(true);
    expect(await second).toBe(1);
    expect(db.rows.has("lease-1")).toBe(false);
    expect(deliverSecond).toHaveBeenCalledTimes(1);
  });

  it("refreshes the timestamp per attempt while keeping the id and signature valid", async () => {
    const stored = JSON.stringify({
      id: "event-1",
      timestamp: 1,
      expires_at: 2,
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "event-1" },
    });
    const refreshed = refreshDeliveryBody(stored, 5_000_000);
    expect(refreshed).not.toBeNull();
    const parsed = JSON.parse(refreshed!) as { id: string; timestamp: number; expires_at: number };
    expect(parsed).toMatchObject({
      id: "event-1",
      timestamp: 5_000_000,
      expires_at: 5_000_000 + DELIVERY_TTL_MS,
    });
    expect(refreshDeliveryBody("not-json", 5_000_000)).toBeNull();
    const secret = "secret-one-1234";
    expect(signWebhookBody(refreshed!, secret)).not.toBe(signWebhookBody(stored, secret));

    const db = fakeDb();
    db.rows.set("event-1", {
      id: "event-1",
      url: "https://example.com/hook",
      secret_enc: "",
      body: stored,
      attempts: 0,
      status: "pending",
      next_attempt_at: 0,
      last_error: null,
      lease_owner: null,
      lease_expires_at: null,
      created_at: db.now,
    });
    // Keep the row valid but simulate an older timestamp in the stored body.
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "fresh" } });
    await enqueueWebhook("https://example.com/hook", body, secret, db);
    const delivered: string[] = [];
    await processOutboxOnce(db, async (_url, sent) => {
      delivered.push(sent);
      return true;
    });
    expect(JSON.parse(delivered[0]!).id).toBe("fresh");
    expect(JSON.parse(delivered[0]!).timestamp).toBeGreaterThan(0);
  });

  it("refuses unsigned deliveries and exposes dead letters without secrets or bodies", async () => {
    const db = fakeDb();
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "unsigned" } });
    expect(await enqueueWebhook("https://example.com/hook", body, undefined, db)).toBe(false);

    db.rows.set("unsigned", {
      id: "unsigned",
      url: "https://example.com/hook",
      secret_enc: "",
      body,
      attempts: 0,
      status: "pending",
      next_attempt_at: 0,
      last_error: null,
      lease_owner: null,
      lease_expires_at: null,
      created_at: db.now,
    });
    const deliver = vi.fn(async () => true);
    expect(await processOutboxOnce(db, deliver)).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
    const dead = await listDeadLetters(db);
    expect(dead).toEqual([
      expect.objectContaining({
        id: "unsigned",
        attempts: 1,
        lastError: "missing signing secret",
      }),
    ]);
    expect(JSON.stringify(dead)).not.toContain("payload");
  });
});

describe("QT-56 outbox deployment wiring", () => {
  it("leaves migration 015 to the versioned migration runner and documents it for existing databases", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const compose = readFileSync(path.join(root, "docker-compose.yml"), "utf8");
    // 015 must not be pre-applied by initdb: a fresh volume would otherwise
    // differ from the frozen legacy baseline (extra webhook outbox columns and
    // indexes) and #377 adoption would refuse to start the API. The versioned
    // migration runner adopts the baseline and then applies 015.
    expect(compose).not.toContain(
      "015_webhook_outbox_leases.sql:/docker-entrypoint-initdb.d",
    );
    expect(compose).toContain("dist/db/migrate.js");
    const guide = readFileSync(
      path.join(root, "docs", "production", "DEPLOYMENT_GUIDE.md"),
      "utf8",
    );
    expect(guide).toContain("015_webhook_outbox_leases.sql");
    expect(guide).toMatch(/existing database/i);
    expect(guide).toMatch(/migration runner/i);
  });
});
