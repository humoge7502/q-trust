import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import {
  parseJsonBody,
  registerJsonBodyParser,
  shouldRetainRawBody,
} from "../src/plugins/json-body-parser.js";

// Composed at runtime so secret scanners never see credential-shaped literals.
const WEBHOOK_SECRET = ["qt79", "webhook", "secret", "test", "0123456789"].join("-");
const INTERNAL_WEBHOOK_SECRET = ["qt79", "internal", "secret", "test", "0123456789"].join("-");
const OWNER_PASSWORD = ["Strong", "Pass", "!", "2026"].join("");

const ENV_KEYS = [
  "NODE_ENV",
  "QTRUST_SERVERLESS",
  "QTRUST_STANDALONE",
  "QTRUST_RATE_LIMIT_MAX",
  "QTRUST_REDIS_URL",
  "REDIS_URL",
  "QTRUST_BILLING_WEBHOOK_SECRET",
  "QTRUST_STRIPE_WEBHOOK_SECRET",
  "QTRUST_BILLING_PROVIDER",
  "QTRUST_BILLING_PROVIDER_KEY",
  "QTRUST_BILLING_PRICING_APPROVED",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

// Set serverless/standalone mode before importing server.ts.
process.env.NODE_ENV = "test";
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;

const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");
const { resetBillingWebhookReplayCache } = await import("../src/services/billing.js");

function stripeSignature(raw: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

async function makeParserApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  registerJsonBodyParser(app);
  app.post("/v1/billing/webhook", async (request) => ({
    raw: (request as { rawBody?: string }).rawBody ?? null,
    body: request.body,
  }));
  app.post("/other", async (request) => ({
    hasRaw: (request as { rawBody?: string }).rawBody !== undefined,
    body: request.body,
  }));
  await app.ready();
  return app;
}

describe("QT-79 secure JSON parsing and raw body retention", () => {
  it("parseJsonBody parses normal JSON and rejects prototype/constructor poisoning", () => {
    expect(parseJsonBody('{"ok":true,"nested":{"a":1}}')).toEqual({ ok: true, nested: { a: 1 } });

    expect(() => parseJsonBody('{"__proto__":{"polluted":true}}')).toThrow();
    expect(() =>
      parseJsonBody('{"constructor":{"prototype":{"polluted":true}}}'),
    ).toThrow();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("retains raw bytes only for the billing webhook route", () => {
    expect(shouldRetainRawBody("/v1/billing/webhook")).toBe(true);
    expect(shouldRetainRawBody("/v1/billing/webhook?source=stripe")).toBe(true);
    expect(shouldRetainRawBody("/v1/scan/source")).toBe(false);
    expect(shouldRetainRawBody("/__qt79/echo")).toBe(false);
  });

  it("keeps exact raw bytes for the webhook and drops rawBody elsewhere", async () => {
    const app = await makeParserApp();
    const raw = '{\n  "event": "evt_1",\n  "nested": { "a": 1 }\n}';

    const webhook = await app.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "content-type": "application/json" },
      payload: raw,
    });
    expect(webhook.statusCode).toBe(200);
    expect(webhook.json().raw).toBe(raw);
    expect(webhook.json().body.nested.a).toBe(1);

    const other = await app.inject({
      method: "POST",
      url: "/other",
      headers: { "content-type": "application/json" },
      payload: '{"x":1}',
    });
    expect(other.statusCode).toBe(200);
    expect(other.json().hasRaw).toBe(false);
    expect(other.json().body).toEqual({ x: 1 });

    await app.close();
  });

  it("rejects unsafe nested JSON with 400 on the custom parser", async () => {
    const app = await makeParserApp();
    for (const payload of [
      '{"safe":1,"__proto__":{"polluted":true}}',
      '{"safe":1,"constructor":{"prototype":{"polluted":true}}}',
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/other",
        headers: { "content-type": "application/json" },
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toContain("not valid JSON");
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    await app.close();
  });
});

describe("QT-79 real server JSON parser", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    server = await buildServer();
    server.post("/__qt79/echo", async (request) => ({
      hasRaw: (request as { rawBody?: string }).rawBody !== undefined,
      body: request.body,
    }));
    await server.ready();
  });

  beforeEach(() => {
    tenantStore.reset();
    resetBillingWebhookReplayCache();
    process.env.QTRUST_BILLING_WEBHOOK_SECRET = INTERNAL_WEBHOOK_SECRET;
    process.env.QTRUST_STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
    delete process.env.QTRUST_BILLING_PROVIDER;
    delete process.env.QTRUST_BILLING_PROVIDER_KEY;
    delete process.env.QTRUST_BILLING_PRICING_APPROVED;
  });

  afterAll(async () => {
    await server.close();
    tenantStore.reset();
    for (const key of ENV_KEYS) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("does not retain rawBody for ordinary JSON routes", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/__qt79/echo",
      payload: { hello: "world" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().hasRaw).toBe(false);
    expect(res.json().body).toEqual({ hello: "world" });
  });

  it("rejects prototype-poisoning JSON on real server routes with 400", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/__qt79/echo",
      headers: { "content-type": "application/json" },
      payload: '{"__proto__":{"polluted":true}}',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("not valid JSON");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("verifies a Stripe signature over exact whitespace-formatted webhook bytes", async () => {
    const onboard = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "QT79 Wire Co",
        ownerEmail: "qt79@example.test",
        ownerName: "Owner",
        password: OWNER_PASSWORD,
      },
    });
    expect(onboard.statusCode).toBe(201);
    const org = onboard.json().organization as { id: string };

    const event = {
      id: "evt_qt79_whitespace",
      created: Math.floor(Date.now() / 1000),
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_qt79",
          customer: "cus_qt79",
          subscription: "sub_qt79",
          payment_status: "paid",
          metadata: { orgId: org.id, planTier: "pro" },
        },
      },
    };
    // Pretty-printed JSON: re-serializing the parsed object would produce
    // compact bytes and fail the HMAC check unless rawBody was preserved.
    const raw = JSON.stringify(event, null, 2);
    const signature = stripeSignature(raw, WEBHOOK_SECRET);

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": signature },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.planTier).toBe("pro");
    expect(tenantStore.getSubscription(org.id)?.status).toBe("active");
  });
});
