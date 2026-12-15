import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { auditEventFor, registerAuditLog } from "../src/plugins/audit.js";
import { keyFingerprint } from "../src/services/operator-sessions.js";
import { requireApiKey } from "../src/middleware/auth.js";

/**
 * Audit trail (bare Fastify app + server.inject, logger captured in memory).
 *
 * Pins what the trail records and, just as importantly, what it never does:
 * no key material, no query strings, no identifiers from the path.
 */

const OPERATOR_KEY = "audit-test-operator-key-1b7e5d30";
const TENANT_KEY = "audit-test-tenant-key-6a2f9c14";
const ORG = "0x3333333333333333333333333333333333333333";

function capture() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  return {
    stream,
    audits: () =>
      chunks
        .join("")
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            return parsed.audit === true ? [parsed] : [];
          } catch {
            return [];
          }
        }),
  };
}

async function appWith(stream: Writable): Promise<FastifyInstance> {
  const { default: Fastify } = await import("fastify");
  const app = Fastify({ logger: { level: "info", stream } });
  registerAuditLog(app);
  app.get("/v1/_open", async () => ({ ok: true }));
  app.get("/v1/_probe", { preHandler: requireApiKey }, async (request) => request.operatorAuth ?? null);
  app.get("/v1/_items/:id", { preHandler: requireApiKey }, async () => ({ ok: true }));
  app.post("/v1/_act", { preHandler: requireApiKey }, async () => ({ done: true }));
  app.post("/v1/_open-act", async () => ({ done: true }));
  await app.ready();
  return app;
}

// onResponse hooks run as the response finishes, a tick behind inject().
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 40));

describe("audit trail", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = "test";
    process.env.QTRUST_API_KEYS = `${OPERATOR_KEY}, ${TENANT_KEY}=${ORG}`;
    delete process.env.QTRUST_AUDIT_LOG;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("records an authenticated action by fingerprint and never by key", async () => {
    const log = capture();
    const app = await appWith(log.stream);

    const res = await app.inject({
      method: "GET",
      url: "/v1/_probe?token=query-secret-value",
      headers: { "x-api-key": OPERATOR_KEY },
    });
    expect(res.statusCode).toBe(200);
    await settle();

    const events = log.audits();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      method: "GET",
      route: "/v1/_probe",
      status: 200,
      auth: "static",
      keyFingerprint: keyFingerprint(OPERATOR_KEY),
    });
    expect(typeof events[0].requestId).toBe("string");
    expect(typeof events[0].durationMs).toBe("number");

    const line = JSON.stringify(events[0]);
    expect(line).not.toContain(OPERATOR_KEY);
    expect(line).not.toContain("query-secret-value");
  });

  it("records a refused credential as rejected, without the value that was tried", async () => {
    const log = capture();
    const app = await appWith(log.stream);

    const res = await app.inject({ method: "POST", url: "/v1/_act", headers: { "x-api-key": "guessed-credential-value" }, payload: {} });
    expect(res.statusCode).toBe(401);
    await settle();

    const events = log.audits();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ method: "POST", route: "/v1/_act", status: 401, auth: "rejected" });
    expect(events[0]).not.toHaveProperty("keyFingerprint");
    expect(JSON.stringify(events[0])).not.toContain("guessed-credential-value");
  });

  it("leaves unauthenticated reads out of the trail", async () => {
    const log = capture();
    const app = await appWith(log.stream);

    expect((await app.inject({ method: "GET", url: "/v1/_open" })).statusCode).toBe(200);
    await settle();
    expect(log.audits()).toEqual([]);
  });

  it("records an unauthenticated write as anonymous in dev-open mode", async () => {
    const log = capture();
    const app = await appWith(log.stream);
    process.env.QTRUST_API_KEYS = "";

    const res = await app.inject({ method: "POST", url: "/v1/_open-act", payload: {} });
    expect(res.statusCode).toBe(200);
    await settle();

    expect(log.audits()).toEqual([
      expect.objectContaining({ method: "POST", route: "/v1/_open-act", status: 200, auth: "anonymous" }),
    ]);
  });

  it("records the organisation of a tenant key and the route pattern, not the path", async () => {
    const log = capture();
    const app = await appWith(log.stream);

    await app.inject({ method: "GET", url: "/v1/_items/0xSECRET_ASSET_ID", headers: { "x-api-key": TENANT_KEY } });
    await settle();

    const events = log.audits();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      route: "/v1/_items/:id",
      status: 200,
      auth: "static",
      org: ORG,
      keyFingerprint: keyFingerprint(TENANT_KEY),
    });
    expect(JSON.stringify(events[0])).not.toContain("SECRET_ASSET_ID");
  });

  it("is turned off by QTRUST_AUDIT_LOG=0", async () => {
    // The switch is read when the plugin registers, which is server start.
    process.env.QTRUST_AUDIT_LOG = "0";
    const log = capture();
    const app = await appWith(log.stream);

    await app.inject({ method: "POST", url: "/v1/_act", headers: { "x-api-key": OPERATOR_KEY }, payload: {} });
    await settle();
    expect(log.audits()).toEqual([]);
  });

  it("treats a request without a matched route as its path minus the query", () => {
    const request = {
      method: "POST",
      url: "/v1/nowhere?x=1",
      id: "req-1",
      ip: "203.0.113.9",
      headers: {},
    } as unknown as Parameters<typeof auditEventFor>[0];
    const reply = { statusCode: 404, elapsedTime: 1.6 } as unknown as Parameters<typeof auditEventFor>[1];
    expect(auditEventFor(request, reply)).toEqual({
      audit: true,
      requestId: "req-1",
      method: "POST",
      route: "/v1/nowhere",
      status: 404,
      durationMs: 2,
      ip: "203.0.113.9",
      auth: "anonymous",
    });
  });
});
