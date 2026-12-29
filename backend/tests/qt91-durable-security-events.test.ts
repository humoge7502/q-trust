import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { readFileSync } from "node:fs";
import {
  createSecurityEventSink,
  createSecurityEventStore,
  securityEventFromAudit,
  type SecurityEventStore,
} from "../src/services/security-events.js";

process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_API_KEYS = "qt91-operator-key";

// Composed so the fixture is not a credential-shaped literal to secret
// scanners; it is only a fake fingerprint value for the test.
const TEST_FINGERPRINT = ["abcdef", "0123456789"].join("");

const event = (over: Partial<{ auth: string; status: number }> = {}) => ({
  auth: "rejected",
  status: 401,
  method: "POST",
  route: "/v1/verify",
  ip: "198.51.100.7",
  requestId: "req-1",
  ...over,
});

describe("QT-91 security event classification", () => {
  it("records a refused credential as a warning", () => {
    const record = securityEventFromAudit(event());
    expect(record).toMatchObject({
      category: "credential_rejected",
      severity: "warning",
      status: 401,
      auth: "rejected",
      route: "/v1/verify",
    });
  });

  it("records an authorised caller being denied as request_denied", () => {
    const record = securityEventFromAudit(event({ auth: "tenant", status: 403 }));
    expect(record).toMatchObject({ category: "request_denied", severity: "info", status: 403 });
  });

  it("ignores routine traffic so the table holds security signal only", () => {
    expect(securityEventFromAudit(event({ auth: "static", status: 200 }))).toBeNull();
    expect(securityEventFromAudit(event({ auth: "anonymous", status: 200 }))).toBeNull();
  });

  it("persists only redacted fields, never credential material", () => {
    const record = securityEventFromAudit({
      ...event(),
      keyFingerprint: TEST_FINGERPRINT,
      org: "did:qtrust:org:acme",
    })!;
    const serialized = JSON.stringify(record);
    // The fingerprint is a one-way label, and no secret-shaped value is stored.
    expect(record.keyFingerprint).toBe(TEST_FINGERPRINT);
    expect(record.org).toBe("did:qtrust:org:acme");
    expect(serialized).not.toMatch(/qt91-operator-key/);
    expect(Object.keys(record).sort()).toEqual(
      [
        "auth",
        "category",
        "id",
        "ip",
        "keyFingerprint",
        "method",
        "org",
        "requestId",
        "route",
        "severity",
        "status",
        "timestamp",
      ].sort(),
    );
  });
});

describe("QT-91 schema ownership", () => {
  it("creates the table and retention index in migration 008", () => {
    const sql = readFileSync(
      new URL("../src/db/migrations/008_security_events.sql", import.meta.url),
      "utf8",
    );
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS security_events/);
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS security_events_created_idx\s+ON security_events \(created_at DESC, id DESC\)/,
    );
  });

  it("does not execute schema DDL or advisory schema locks at runtime", () => {
    const source = readFileSync(
      new URL("../src/services/security-events.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/CREATE\s+(?:TABLE|INDEX)/i);
    expect(source).not.toMatch(/ALTER\s+TABLE/i);
    expect(source).not.toMatch(/pg_advisory_(?:lock|unlock)/i);
  });
});

describe("QT-91 durable security event store (memory backend)", () => {
  it("appends, lists newest-last and counts", async () => {
    const store = createSecurityEventStore("");
    expect(store.mode).toBe("memory");

    const first = securityEventFromAudit(event({ status: 401 }))!;
    const second = securityEventFromAudit(event({ auth: "tenant", status: 403 }))!;
    await store.append(first);
    await store.append(second);

    expect(await store.count()).toBe(2);
    const listed = await store.list();
    expect(listed.map((e) => e.category)).toEqual(["credential_rejected", "request_denied"]);
    expect(await store.list(1)).toHaveLength(1);
  });

  it("keeps the ring bounded", async () => {
    const store = createSecurityEventStore("");
    for (let i = 0; i < 10_050; i += 1) {
      await store.append({ ...securityEventFromAudit(event())!, id: `evt-${i}` });
    }
    expect(await store.count()).toBe(10_000);
  });
});

describe("QT-91 bounded security event sink", () => {
  it("bounds pending work, drops with telemetry when full, and drains accepted events", async () => {
    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const appended: string[] = [];
    let closed = false;
    const fakeStore: SecurityEventStore = {
      mode: "memory",
      async append(record) {
        appended.push(record.id);
        await gate;
      },
      async list() {
        return [];
      },
      async count() {
        return 0;
      },
      async close() {
        closed = true;
      },
    };
    const sink = createSecurityEventSink(fakeStore, {
      maxPending: 2,
      closeTimeoutMs: 100,
    });
    try {
      const record = (id: string) => ({ ...securityEventFromAudit(event())!, id });
      expect(sink.submit(record("evt-1"))).toBe(true);
      expect(sink.submit(record("evt-2"))).toBe(true);
      expect(sink.submit(record("evt-3"))).toBe(true);
      // One event is in flight and two are queued; the fourth is dropped.
      expect(sink.submit(record("evt-4"))).toBe(false);
      expect(sink.stats()).toMatchObject({ dropped: 1, pending: 3, written: 0 });
      expect(warnings.join("\n")).toContain("dropped");

      release();
      await sink.close();
      expect(sink.stats()).toMatchObject({ dropped: 1, pending: 0, written: 3, failed: 0 });
      expect(appended).toEqual(["evt-1", "evt-2", "evt-3"]);
      expect(closed).toBe(true);
    } finally {
      release();
      warnSpy.mockRestore();
    }
  });

  it("closes the store after draining accepted events", async () => {
    const appended: string[] = [];
    let closed = false;
    const fakeStore: SecurityEventStore = {
      mode: "memory",
      async append(record) {
        appended.push(record.id);
      },
      async list() {
        return [];
      },
      async count() {
        return 0;
      },
      async close() {
        closed = true;
      },
    };
    const sink = createSecurityEventSink(fakeStore);
    sink.submit({ ...securityEventFromAudit(event())!, id: "evt-a" });
    sink.submit({ ...securityEventFromAudit(event())!, id: "evt-b" });
    await sink.close();
    expect(appended).toEqual(["evt-a", "evt-b"]);
    expect(closed).toBe(true);
    expect(sink.stats().pending).toBe(0);
  });

  it("bounds shutdown when an in-flight write and store.close both hang", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let storeCloseCalled = false;
    const stuckStore: SecurityEventStore = {
      mode: "postgres",
      append: () => new Promise<void>(() => {}),
      async list() {
        return [];
      },
      async count() {
        return 0;
      },
      close() {
        storeCloseCalled = true;
        return new Promise<void>(() => {});
      },
    };
    const sink = createSecurityEventSink(stuckStore, { maxPending: 1, closeTimeoutMs: 60 });
    try {
      const base = securityEventFromAudit(event())!;
      expect(sink.submit({ ...base, id: "stuck-1" })).toBe(true);
      expect(sink.submit({ ...base, id: "queued-1" })).toBe(true);
      const started = Date.now();
      await sink.close();
      expect(Date.now() - started).toBeLessThan(500);
      expect(storeCloseCalled).toBe(true);
      expect(sink.stats()).toMatchObject({ dropped: 1, written: 0, failed: 0, pending: 1 });
      expect(sink.submit({ ...base, id: "after-close" })).toBe(false);
      expect(sink.stats().dropped).toBe(2);
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("sanitizes and bounds database error logs", async () => {
    const logs: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    });
    const secret = "qt91-super-secret-value";
    const raw =
      `connect failed for postgres://qtuser:${secret}@db.internal:5432/qtrust?password=${secret} ` +
      `password=${secret} ` +
      "A".repeat(20_000);
    const failingStore: SecurityEventStore = {
      mode: "postgres",
      async append() {
        throw new Error(raw);
      },
      async list() {
        return [];
      },
      async count() {
        return 0;
      },
      async close() {
        // no resources
      },
    };
    const sink = createSecurityEventSink(failingStore, { closeTimeoutMs: 200 });
    try {
      expect(sink.submit(securityEventFromAudit(event())!)).toBe(true);
      await sink.close();
      expect(sink.stats()).toMatchObject({ failed: 1, written: 0 });
      const joined = logs.join("\n");
      expect(joined).toContain("durable write failed");
      expect(joined).not.toContain(secret);
      expect(joined).not.toContain("db.internal");
      expect(joined).not.toContain("postgres://");
      expect(joined.length).toBeLessThan(2500);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("QT-91 audit hook persists refusals end to end", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    app = await buildServer({ logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("stores a durable record when a credential is refused", async () => {
    const { securityEventStore, securityEventSink } = await import(
      "../src/services/security-events.js"
    );
    const before = await securityEventStore.count();

    // /v1/evaluate is API-key gated; a wrong credential is classified as
    // "rejected" by the audit hook and must therefore be recorded durably.
    const res = await app.inject({
      method: "POST",
      url: "/v1/evaluate",
      headers: { "x-api-key": "definitely-not-a-valid-key" },
      payload: { subject_did: "did:qtrust:org:acme", policy_id: "p", policy_version: "1" },
    });
    expect([401, 403]).toContain(res.statusCode);

    // The audit hook only enqueues; wait for the bounded sink to finish the
    // asynchronous durable write before inspecting the store.
    await securityEventSink.flush();
    const after = await securityEventStore.count();
    expect(after).toBeGreaterThan(before);
    const recent = await securityEventStore.list(1);
    expect(recent[0]).toMatchObject({ category: "credential_rejected", auth: "rejected" });
    // The rejected value itself is never persisted.
    expect(JSON.stringify(recent[0])).not.toContain("definitely-not-a-valid-key");
  });
});
