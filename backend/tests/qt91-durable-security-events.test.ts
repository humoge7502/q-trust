import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createSecurityEventStore, securityEventFromAudit } from "../src/services/security-events.js";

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
    const { securityEventStore } = await import("../src/services/security-events.js");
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

    const after = await securityEventStore.count();
    expect(after).toBeGreaterThan(before);
    const recent = await securityEventStore.list(1);
    expect(recent[0]).toMatchObject({ category: "credential_rejected", auth: "rejected" });
    // The rejected value itself is never persisted.
    expect(JSON.stringify(recent[0])).not.toContain("definitely-not-a-valid-key");
  });
});
