import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * QT-56 review regressions (no Postgres, no network):
 *  - a retryable failure no longer ends the whole outbox cycle;
 *  - the dead-letter gauge reloads the persisted count without a new dead letter;
 *  - cancellation stops claiming further rows and aborts the in-flight attempt;
 *  - POST /v1/webhooks/subscribe requires a non-empty signing secret everywhere.
 */

const gauge = vi.hoisted(() => ({ counts: [] as number[] }));
vi.mock("../src/plugins/metrics.js", () => ({
  setWebhookDeadLetterCount: (count: number) => {
    gauge.counts.push(count);
  },
}));

import {
  buildDeliveryBody,
  enqueueWebhook,
  processOutboxOnce,
  type OutboxDb,
} from "../src/services/webhook.js";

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

function fakeOutboxDb(): OutboxDb & { rows: Map<string, Row>; now: number; claims: number } {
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
  return state as unknown as OutboxDb & { rows: Map<string, Row>; now: number; claims: number };
}

describe("QT-56 review — outbox cycle", () => {
  beforeEach(() => {
    gauge.counts.length = 0;
  });

  it("continues with unrelated due rows after a retryable failure", async () => {
    const db = fakeOutboxDb();
    const failingBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "retry-row" },
    });
    const healthyBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "healthy-row" },
    });
    await enqueueWebhook("https://example.com/hook", failingBody, TEST_SECRET, db);
    await enqueueWebhook("https://example.com/hook", healthyBody, TEST_SECRET, db);

    const deliver = vi.fn(async (_url: string, body: string) =>
      (JSON.parse(body) as { id: string }).id !== "retry-row",
    );
    expect(await processOutboxOnce(db, deliver)).toBe(1);
    // The failed row was rescheduled for its backoff and the healthy row was
    // still claimed and delivered in the SAME cycle.
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(db.rows.get("retry-row")).toMatchObject({
      status: "pending",
      attempts: 1,
      lease_owner: null,
      lease_expires_at: null,
    });
    expect(db.rows.has("healthy-row")).toBe(false);
  });

  it("reloads the dead-letter gauge from persisted rows with no new dead letter", async () => {
    const db = fakeOutboxDb();
    for (const id of ["dead-1", "dead-2"]) {
      db.rows.set(id, {
        id,
        url: "https://example.com/hook",
        secret_enc: "",
        body: buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: id } }),
        attempts: 8,
        status: "dead",
        next_attempt_at: 0,
        last_error: "delivery failed",
        lease_owner: null,
        lease_expires_at: null,
        created_at: db.now,
      });
    }
    const deliver = vi.fn(async () => true);
    expect(await processOutboxOnce(db, deliver)).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
    expect(gauge.counts.at(-1)).toBe(2);
  });

  it("claims nothing once the cancellation signal is already aborted", async () => {
    const db = fakeOutboxDb();
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "pre-abort" } });
    await enqueueWebhook("https://example.com/hook", body, TEST_SECRET, db);
    const controller = new AbortController();
    controller.abort();
    const deliver = vi.fn(async () => true);
    expect(await processOutboxOnce(db, deliver, controller.signal)).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
    expect(db.claims).toBe(0);
    expect(db.rows.get("pre-abort")).toMatchObject({ status: "pending", lease_owner: null });
  });

  it("aborts the active attempt and stops claiming further rows when cancelled", async () => {
    const db = fakeOutboxDb();
    const firstBody = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "abort-1" } });
    const secondBody = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "abort-2" } });
    await enqueueWebhook("https://example.com/hook", firstBody, TEST_SECRET, db);
    await enqueueWebhook("https://example.com/hook", secondBody, TEST_SECRET, db);

    const controller = new AbortController();
    let attemptSignal: AbortSignal | undefined;
    const deliver = vi.fn(
      (_url: string, _body: string, _secret?: string, signal?: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          attemptSignal = signal;
          signal?.addEventListener("abort", () => resolve(false), { once: true });
        }),
    );
    const cycle = processOutboxOnce(db, deliver, controller.signal);
    while (attemptSignal === undefined) await new Promise((resolve) => setTimeout(resolve, 1));
    // Abort while the first attempt is in flight, as stopOutboxWorker does.
    controller.abort();
    expect(await cycle).toBe(0);
    expect(attemptSignal?.aborted).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(1);
    // The second due row was never claimed.
    expect(db.claims).toBe(1);
    expect(db.rows.get("abort-2")).toMatchObject({
      status: "pending",
      attempts: 0,
      lease_owner: null,
    });
    expect(db.rows.get("abort-1")).toMatchObject({
      status: "pending",
      attempts: 1,
      lease_owner: null,
      lease_expires_at: null,
    });
  });
});

describe("QT-56 review — subscription secret is mandatory in every environment", () => {
  it("rejects an omitted or blank secret outside production with an actionable error", async () => {
    const prevKeys = process.env.QTRUST_API_KEYS;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.QTRUST_API_KEYS = "webhook-operator-key";
    delete process.env.NODE_ENV;
    try {
      const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");
      const { default: Fastify } = await import("fastify");
      const app = Fastify({ logger: false });
      await app.register(registerWebhookRoutes, null);
      const address = `0x${"1".repeat(40)}`;
      const headers = { "x-api-key": "webhook-operator-key" };
      try {
        const omitted = await app.inject({
          method: "POST",
          url: "/v1/webhooks/subscribe",
          headers,
          payload: { address, url: "https://example.com/hook" },
        });
        expect(omitted.statusCode).toBe(400);
        expect(omitted.json()).toMatchObject({ code: "secret_required" });
        expect(omitted.json().error).toMatch(/secret/i);
        expect(omitted.json().error).toMatch(/required/i);

        const blank = await app.inject({
          method: "POST",
          url: "/v1/webhooks/subscribe",
          headers,
          payload: { address, url: "https://example.com/hook", secret: "   " },
        });
        expect(blank.statusCode).toBe(400);
        expect(blank.json()).toMatchObject({ code: "secret_required" });

        const accepted = await app.inject({
          method: "POST",
          url: "/v1/webhooks/subscribe",
          headers,
          payload: { address, url: "https://example.com/hook", secret: TEST_SECRET },
        });
        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toMatchObject({ subscribed: true });
      } finally {
        await app.close();
      }
    } finally {
      if (prevKeys === undefined) delete process.env.QTRUST_API_KEYS;
      else process.env.QTRUST_API_KEYS = prevKeys;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
