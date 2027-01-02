import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  createProviderCheckoutSession,
  resetBillingWebhookReplayCache,
  verifyStripeWebhookSignature,
  signBillingWebhookPayload,
} from "../src/services/billing.js";
import { tenantStore } from "../src/services/tenant-store.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const WEBHOOK_SECRET = ["stripe", "webhook", "secret", "test", "0123456789"].join("-");
const INTERNAL_WEBHOOK_SECRET = ["internal", "billing", "webhook", "secret", "test", "0123456789"].join("-");

function stripeSignature(raw: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

describe("F-12 billing provider adapter", () => {
  let server: FastifyInstance;
  const originalEnv = process.env;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    process.env = originalEnv;
  });

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      QTRUST_SERVERLESS: "1",
      QTRUST_STANDALONE: "0",
      QTRUST_RATE_LIMIT_MAX: "0",
      QTRUST_BILLING_WEBHOOK_SECRET: INTERNAL_WEBHOOK_SECRET,
      QTRUST_STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    delete process.env.QTRUST_BILLING_PROVIDER;
    delete process.env.QTRUST_BILLING_PROVIDER_KEY;
    delete process.env.QTRUST_BILLING_PRICING_APPROVED;
    resetBillingWebhookReplayCache();
    tenantStore.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = originalEnv;
  });

  async function onboard(email: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Provider Co",
        ownerEmail: email,
        ownerName: "Owner",
        password: "StrongPass!2026",
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; organization: { id: string } };
  }

  it("verifies Stripe signatures, rejects tampering and stale timestamps", () => {
    const raw = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const now = Math.floor(Date.now() / 1000);
    expect(verifyStripeWebhookSignature(raw, stripeSignature(raw, WEBHOOK_SECRET, now), WEBHOOK_SECRET, 300, now)).toBe(true);
    expect(verifyStripeWebhookSignature(raw + " ", stripeSignature(raw, WEBHOOK_SECRET, now), WEBHOOK_SECRET, 300, now)).toBe(false);
    expect(verifyStripeWebhookSignature(raw, stripeSignature(raw, "wrong-secret", now), WEBHOOK_SECRET, 300, now)).toBe(false);
    expect(verifyStripeWebhookSignature(raw, stripeSignature(raw, WEBHOOK_SECRET, now - 3600), WEBHOOK_SECRET, 300, now)).toBe(false);
    expect(verifyStripeWebhookSignature(raw, "garbage", WEBHOOK_SECRET, 300, now)).toBe(false);
  });

  it("keeps paid checkout pending and non-purchasable without provider + pricing approval", async () => {
    const { accessToken } = await onboard("no-provider@example.com");
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "pro", billingCycle: "monthly" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("pending_payment");
    expect(body.providerConfigured).toBe(false);
    expect(body.purchasable).toBe(false);
    expect(body.checkoutUrl).toBeUndefined();
    expect(body.subscription.planTier).toBe("free");
  });

  it("creates a Stripe Checkout Session when configured + approved, still activating only via webhook", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = "sk_test_dummy";
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";

    let captured: { url: string; body: string; auth: string | null } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        captured = {
          url: String(url),
          body: String(init?.body ?? ""),
          auth: new Headers(init?.headers).get("authorization"),
        };
        return new Response(
          JSON.stringify({ id: "cs_test_123", url: "https://checkout.stripe.test/cs_test_123" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { accessToken, organization } = await onboard("provider@example.com");
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "pro", billingCycle: "monthly" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.purchasable).toBe(true);
    expect(body.provider).toBe("stripe");
    expect(body.providerSessionId).toBe("cs_test_123");
    expect(body.checkoutUrl).toBe("https://checkout.stripe.test/cs_test_123");
    expect(body.status).toBe("pending_payment");
    // Still not activated until the verified webhook arrives.
    expect(tenantStore.getSubscription(organization.id)?.planTier).toBe("free");

    expect(captured).not.toBeNull();
    const params = new URLSearchParams(captured!.body);
    expect(captured!.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(captured!.auth).toBe("Bearer sk_test_dummy");
    expect(params.get("mode")).toBe("subscription");
    expect(params.get("client_reference_id")).toBe(organization.id);
    expect(params.get("metadata[orgId]")).toBe(organization.id);
    expect(params.get("metadata[planTier]")).toBe("pro");
    expect(params.get("line_items[0][price_data][unit_amount]")).toBe("29900");
    expect(params.get("line_items[0][price_data][recurring][interval]")).toBe("month");
  });

  it("surfaces provider failure as 502 without activating anything", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = "sk_test_dummy";
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    const { accessToken, organization } = await onboard("provider-fail@example.com");
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "enterprise", billingCycle: "annual" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ code: "billing_provider_unavailable" });
    expect(tenantStore.getSubscription(organization.id)?.planTier).toBe("free");
  });

  it("unit: maps annual checkout amount and accepts injected fetchImpl", async () => {
    let body = "";
    const session = await createProviderCheckoutSession({
      orgId: "org-unit",
      targetPlan: "pro",
      billingCycle: "annual",
      env: {
        QTRUST_BILLING_PROVIDER: "stripe",
        QTRUST_BILLING_PROVIDER_KEY: "sk_test_unit",
        QTRUST_BILLING_PRICING_APPROVED: "1",
      },
      fetchImpl: (async (_url: unknown, init?: { body?: unknown }) => {
        body = String(init?.body ?? "");
        return new Response(
          JSON.stringify({ id: "cs_unit", url: "https://checkout.stripe.test/cs_unit" }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });
    expect(session).toMatchObject({
      provider: "stripe",
      providerSessionId: "cs_unit",
      checkoutUrl: "https://checkout.stripe.test/cs_unit",
    });
    const params = new URLSearchParams(body);
    expect(params.get("line_items[0][price_data][unit_amount]")).toBe("299000");
    expect(params.get("line_items[0][price_data][recurring][interval]")).toBe("year");
  });

  it("activates a paid plan from a verified Stripe webhook and rejects replays", async () => {
    const { organization } = await onboard("stripe-hook@example.com");
    const event = {
      id: "evt_test_checkout_done",
      created: Math.floor(Date.now() / 1000),
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_123",
          customer: "cus_test_1",
          subscription: "sub_test_1",
          payment_status: "paid",
          metadata: { orgId: organization.id, planTier: "pro" },
        },
      },
    };
    const raw = JSON.stringify(event);
    const sig = stripeSignature(raw, WEBHOOK_SECRET);

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": sig },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.planTier).toBe("pro");
    expect(tenantStore.getSubscription(organization.id)?.status).toBe("active");
    expect(tenantStore.getSubscription(organization.id)?.providerCustomerId).toBe("cus_test_1");

    // Same event id is a replay → 2xx so the provider stops retrying.
    const replay = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": sig },
      payload: raw,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ received: true, duplicate: true });

    // Another signed event: subscription deleted downgrades to free/canceled.
    resetBillingWebhookReplayCache();
    const delRaw = JSON.stringify({
      id: "evt_test_deleted",
      created: Math.floor(Date.now() / 1000),
      type: "customer.subscription.deleted",
      data: {
        object: { id: "sub_test_1", customer: "cus_test_1", metadata: { orgId: organization.id } },
      },
    });
    const delSig = stripeSignature(delRaw, WEBHOOK_SECRET);
    const del = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": delSig },
      payload: delRaw,
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().subscription.planTier).toBe("free");
    expect(del.json().subscription.status).toBe("canceled");

    // Bad signature never mutates state.
    const bad = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=deadbeef" },
      payload: JSON.stringify({ id: "evt_bad", type: "checkout.session.completed", data: {} }),
    });
    expect(bad.statusCode).toBe(401);
  });

  it("falls back to resolving org by stored provider customer id", async () => {
    const { organization } = await onboard("stripe-customer@example.com");
    tenantStore.upsertSubscription(organization.id, {
      planTier: "pro",
      status: "active",
      providerCustomerId: "cus_known_42",
    });
    const raw = JSON.stringify({
      id: "evt_invoice_failed",
      type: "invoice.payment_failed",
      data: { object: { id: "in_1", customer: "cus_known_42" } },
    });
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(raw, WEBHOOK_SECRET),
      },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.status).toBe("past_due");
  });

  it("internal HMAC webhook path still works and still rejects malformed internal events", async () => {
    const { organization } = await onboard("internal-hook@example.com");
    const raw = JSON.stringify({ type: "subscription.updated", orgId: organization.id, planTier: "pro" });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signBillingWebhookPayload(raw, ts);
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${sig}`,
        "x-qtrust-billing-timestamp": String(ts),
      },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.planTier).toBe("pro");

    resetBillingWebhookReplayCache();
    const malformedRaw = JSON.stringify({ type: "bogus.event", orgId: organization.id });
    const malformedTs = Math.floor(Date.now() / 1000);
    const malformedSig = signBillingWebhookPayload(malformedRaw, malformedTs);
    const malformed = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${malformedSig}`,
        "x-qtrust-billing-timestamp": String(malformedTs),
      },
      payload: malformedRaw,
    });
    expect(malformed.statusCode).toBe(400);
  });
});
