import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const INTERNAL_SECRET = ["qt65", "internal", "webhook", "secret", "0123456789"].join("-");
const STRIPE_SECRET = ["qt65", "stripe", "webhook", "secret", "0123456789"].join("-");
const PROVIDER_KEY = ["sk", "test", "qt65", "0123456789"].join("_");
process.env.QTRUST_BILLING_WEBHOOK_SECRET = INTERNAL_SECRET;
process.env.QTRUST_STRIPE_WEBHOOK_SECRET = STRIPE_SECRET;

const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");
const billing = await import("../src/services/billing.js");
const { enterpriseConfigIssues } = await import("../src/services/enterprise-config.js");

function stripeSignature(raw: string, secret: string, timestamp: number): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

describe("QT-65 Stripe subscription lifecycle", () => {
  let server: FastifyInstance;
  const originalEnv = process.env;

  beforeAll(async () => {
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
      QTRUST_BILLING_WEBHOOK_SECRET: INTERNAL_SECRET,
      QTRUST_STRIPE_WEBHOOK_SECRET: STRIPE_SECRET,
    };
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    delete process.env.QTRUST_BILLING_PROVIDER;
    delete process.env.QTRUST_BILLING_PROVIDER_KEY;
    delete process.env.QTRUST_BILLING_PRICING_APPROVED;
    delete process.env.QTRUST_BILLING_API_BASE;
    billing.resetBillingWebhookReplayCache();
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
        organizationName: "QT65 Lifecycle Co",
        ownerEmail: email,
        ownerName: "Owner",
        password: "StrongPass!2026",
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; organization: { id: string } };
  }

  it("maps every Stripe subscription status explicitly and fails closed on unknown values", () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const cases: Array<[string, string, string]> = [
      ["active", "active", "pro"],
      ["trialing", "trialing", "pro"],
      ["past_due", "past_due", "pro"],
      ["unpaid", "unpaid", "pro"],
      ["incomplete", "incomplete", "pro"],
      ["paused", "paused", "pro"],
      ["canceled", "canceled", "free"],
      ["incomplete_expired", "canceled", "free"],
      ["unexpected_provider_state", "incomplete", "pro"],
    ];
    for (const [providerStatus, expectedStatus, expectedPlan] of cases) {
      const org = tenantStore.createOrganization(`QT65 ${providerStatus}`);
      tenantStore.upsertSubscription(org.id, {
        planTier: "pro",
        status: "active",
        providerSubscriptionId: "sub_status_map",
      });
      const result = billing.processStripeBillingEvent({
        id: `evt_status_${providerStatus}`,
        created: nowSeconds,
        type: "customer.subscription.updated",
        data: {
          object: {
            metadata: { orgId: org.id, planTier: "pro" },
            status: providerStatus,
            subscription: "sub_status_map",
            customer: "cus_status_map",
          },
        },
      });
      expect(result.handled).toBe(true);
      expect(result.subscription).toMatchObject({
        status: expectedStatus,
        planTier: expectedPlan,
      });
    }
  });

  it("activates a paid checkout only when payment_status is paid", () => {
    const org = tenantStore.createOrganization("QT65 Paid Checkout");
    const event = (paymentStatus?: string) => ({
      id: `evt_checkout_${paymentStatus ?? "missing"}`,
      created: Math.floor(Date.now() / 1000),
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_qt65",
          customer: "cus_qt65",
          subscription: "sub_qt65",
          metadata: { orgId: org.id, planTier: "pro" },
          ...(paymentStatus ? { payment_status: paymentStatus } : {}),
        },
      },
    });

    const unpaid = billing.processStripeBillingEvent(event("unpaid"));
    expect(unpaid.handled).toBe(false);
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("free");

    const missing = billing.processStripeBillingEvent(event());
    expect(missing.handled).toBe(false);
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("free");

    const paid = billing.processStripeBillingEvent(event("paid"));
    expect(paid.handled).toBe(true);
    expect(paid.subscription).toMatchObject({
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_qt65",
    });
  });

  it("rejects stale provider events and persists newer periods and payment failures", () => {
    const org = tenantStore.createOrganization("QT65 Event Order");
    const nowSeconds = Math.floor(Date.now() / 1000);
    const start = nowSeconds - 30 * 86_400;
    const initialEnd = nowSeconds + 5 * 86_400;
    tenantStore.upsertSubscription(org.id, {
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_order",
      currentPeriodStart: new Date(start * 1000).toISOString(),
      currentPeriodEnd: new Date(initialEnd * 1000).toISOString(),
    });

    const newerSeconds = nowSeconds + 10;
    const newerStart = nowSeconds - 86_400;
    const newerEnd = nowSeconds + 365 * 86_400;
    const newer = billing.processStripeBillingEvent({
      id: "evt_newer_renewal",
      created: newerSeconds,
      type: "customer.subscription.updated",
      data: {
        object: {
          metadata: { orgId: org.id, planTier: "pro" },
          status: "active",
          subscription: "sub_order",
          customer: "cus_order",
          current_period_start: newerStart,
          current_period_end: newerEnd,
          items: { data: [{ price: { recurring: { interval: "year" } } }] },
        },
      },
    });
    expect(newer.subscription).toMatchObject({
      status: "active",
      billingCycle: "annual",
      currentPeriodStart: new Date(newerStart * 1000).toISOString(),
      currentPeriodEnd: new Date(newerEnd * 1000).toISOString(),
      lastProviderEventAt: new Date(newerSeconds * 1000).toISOString(),
    });

    const stale = billing.processStripeBillingEvent({
      id: "evt_stale_paused",
      created: nowSeconds - 5,
      type: "customer.subscription.updated",
      data: {
        object: {
          metadata: { orgId: org.id, planTier: "pro" },
          status: "paused",
          subscription: "sub_order",
          customer: "cus_order",
          current_period_start: nowSeconds - 100,
          current_period_end: nowSeconds + 100,
        },
      },
    });
    expect(stale.subscription).toMatchObject({
      status: "active",
      billingCycle: "annual",
      currentPeriodEnd: new Date(newerEnd * 1000).toISOString(),
      lastProviderEventAt: new Date(newerSeconds * 1000).toISOString(),
    });

    const failed = billing.processStripeBillingEvent({
      id: "evt_newer_payment_failed",
      created: newerSeconds + 1,
      type: "invoice.payment_failed",
      data: {
        object: {
          metadata: { orgId: org.id },
          customer: "cus_order",
          subscription: "sub_order",
          current_period_start: newerStart,
          current_period_end: newerEnd,
        },
      },
    });
    expect(failed.subscription).toMatchObject({
      planTier: "pro",
      status: "past_due",
      currentPeriodStart: new Date(newerStart * 1000).toISOString(),
      currentPeriodEnd: new Date(newerEnd * 1000).toISOString(),
      lastProviderEventAt: new Date((newerSeconds + 1) * 1000).toISOString(),
    });
  });

  it("requires a timestamp bound to the internal webhook HMAC", async () => {
    const { organization } = await onboard("qt65-internal@example.com");
    const raw = JSON.stringify({
      type: "subscription.updated",
      orgId: organization.id,
      planTier: "pro",
    });
    const ts = Math.floor(Date.now() / 1000);
    const validSig = billing.signBillingWebhookPayload(raw, ts);

    const missingTimestamp = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${validSig}`,
      },
      payload: raw,
    });
    expect(missingTimestamp.statusCode).toBe(401);
    expect(missingTimestamp.json().code).toBe("billing_webhook_timestamp_required");

    const staleTs = ts - 3600;
    const staleSig = billing.signBillingWebhookPayload(raw, staleTs);
    const stale = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${staleSig}`,
        "x-qtrust-billing-timestamp": String(staleTs),
      },
      payload: raw,
    });
    expect(stale.statusCode).toBe(401);
    expect(stale.json().code).toBe("billing_webhook_stale");

    const wrongSecret = createHmac("sha256", STRIPE_SECRET)
      .update(`${ts}.${raw}`)
      .digest("hex");
    const wrong = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${wrongSecret}`,
        "x-qtrust-billing-timestamp": String(ts),
      },
      payload: raw,
    });
    expect(wrong.statusCode).toBe(401);

    const tamperedTimestamp = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${validSig}`,
        "x-qtrust-billing-timestamp": String(ts + 1),
      },
      payload: raw,
    });
    expect(tamperedTimestamp.statusCode).toBe(401);

    const ok = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${validSig}`,
        "x-qtrust-billing-timestamp": String(ts),
      },
      payload: raw,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().subscription).toMatchObject({
      planTier: "pro",
      lastProviderEventAt: new Date(ts * 1000).toISOString(),
    });
  });

  it("cancels the live provider subscription before a free downgrade", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = PROVIDER_KEY;
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";
    process.env.QTRUST_BILLING_API_BASE = "https://stripe.qt65.test";
    let captured: { url: string; method: string; auth: string | null } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        captured = {
          url: String(url),
          method: String(init?.method ?? ""),
          auth: new Headers(init?.headers).get("authorization"),
        };
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const { accessToken, organization } = await onboard("qt65-downgrade@example.com");
    tenantStore.upsertSubscription(organization.id, {
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_live_cancel_1",
    });

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "free", billingCycle: "monthly" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("completed");
    expect(captured).toEqual({
      url: "https://stripe.qt65.test/v1/subscriptions/sub_live_cancel_1",
      method: "DELETE",
      auth: `Bearer ${PROVIDER_KEY}`,
    });
    expect(tenantStore.getSubscription(organization.id)).toMatchObject({
      planTier: "free",
      providerSubscriptionId: "sub_live_cancel_1",
    });
  });

  it("keeps the paid plan when provider cancellation fails", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = PROVIDER_KEY;
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";
    process.env.QTRUST_BILLING_API_BASE = "https://stripe.qt65.test";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("failure", { status: 500 })));
    const { accessToken, organization } = await onboard("qt65-cancel-fail@example.com");
    tenantStore.upsertSubscription(organization.id, {
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_live_cancel_2",
    });

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "free", billingCycle: "monthly" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe("billing_provider_cancel_failed");
    expect(tenantStore.getSubscription(organization.id)).toMatchObject({
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_live_cancel_2",
    });
  });

  it("treats a same-plan checkout as an idempotent completed replay", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = PROVIDER_KEY;
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { accessToken, organization } = await onboard("qt65-same-plan@example.com");
    tenantStore.upsertSubscription(organization.id, {
      planTier: "pro",
      status: "active",
      billingCycle: "monthly",
      providerSubscriptionId: "sub_live_same_plan",
    });

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "pro", billingCycle: "monthly" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "completed",
      planTier: "pro",
      billingCycle: "monthly",
      subscription: { providerSubscriptionId: "sub_live_same_plan" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects paid-to-paid plan or cycle changes while a provider subscription is active", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = PROVIDER_KEY;
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";
    const newFetch = () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    const cases = [
      {
        email: "qt65-upgrade@example.com",
        fromPlan: "pro" as const,
        toPlan: "enterprise" as const,
        fromCycle: "monthly" as const,
        toCycle: "monthly" as const,
      },
      {
        email: "qt65-downgrade-paid@example.com",
        fromPlan: "enterprise" as const,
        toPlan: "pro" as const,
        fromCycle: "monthly" as const,
        toCycle: "monthly" as const,
      },
      {
        email: "qt65-cycle-change@example.com",
        fromPlan: "pro" as const,
        toPlan: "pro" as const,
        fromCycle: "monthly" as const,
        toCycle: "annual" as const,
      },
    ];
    for (const item of cases) {
      const fetchMock = newFetch();
      const { accessToken, organization } = await onboard(item.email);
      tenantStore.upsertSubscription(organization.id, {
        planTier: item.fromPlan,
        status: "active",
        billingCycle: item.fromCycle,
        providerSubscriptionId: `sub_live_${item.email}`,
      });
      const res = await server.inject({
        method: "POST",
        url: "/v1/billing/checkout",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: { targetPlan: item.toPlan, billingCycle: item.toCycle },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("billing_provider_plan_change_unsupported");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(tenantStore.getSubscription(organization.id)).toMatchObject({
        planTier: item.fromPlan,
        billingCycle: item.fromCycle,
        providerSubscriptionId: `sub_live_${item.email}`,
      });
    }
  });

  it("requires distinct internal and Stripe webhook secrets in production", () => {
    expect(() =>
      billing.resolveStripeWebhookSecret({ NODE_ENV: "production" } as NodeJS.ProcessEnv),
    ).toThrow(/QTRUST_STRIPE_WEBHOOK_SECRET/);
    const same = "s".repeat(32);
    expect(() =>
      billing.resolveStripeWebhookSecret({
        NODE_ENV: "production",
        QTRUST_BILLING_WEBHOOK_SECRET: same,
        QTRUST_STRIPE_WEBHOOK_SECRET: same,
      } as NodeJS.ProcessEnv),
    ).toThrow(/different/);
    const issues = enterpriseConfigIssues({
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: "j".repeat(40),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
      QTRUST_BILLING_WEBHOOK_SECRET: "i".repeat(32),
      QTRUST_BILLING_PROVIDER: "stripe",
    } as NodeJS.ProcessEnv);
    expect(issues.some((issue) => issue.includes("QTRUST_STRIPE_WEBHOOK_SECRET"))).toBe(true);
  });
});
