import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";

import { resetBillingWebhookReplayCache } from "../src/services/billing.js";
import {
  BillingCheckoutPersistenceError,
  TenantStore,
  tenantStore,
} from "../src/services/tenant-store.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const WEBHOOK_SECRET = ["qt99", "billing", "webhook", "fixture"].join("-");

function stripeSignature(
  raw: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

describe("QT-99 idempotent checkout and provider reconciliation", () => {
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
      QTRUST_BILLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    process.env = originalEnv;
  });

  async function onboard(email: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "QT99 Billing Co",
        ownerEmail: email,
        ownerName: "Owner",
        password: ["Strong", "Pass!", "2026"].join(""),
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; organization: { id: string } };
  }

  it("reuses one durable checkout intent and provider session across repeated requests", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = ["sk", "test", "fixture"].join("_");
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";

    const providerCalls: Array<{ headers: Headers; body: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (!url.startsWith("https://api.stripe.com/")) {
          throw new Error(`Unexpected fetch: ${url}`);
        }
        providerCalls.push({
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        return new Response(
          JSON.stringify({
            id: "cs_qt99_duplicate",
            url: "https://checkout.stripe.test/cs_qt99_duplicate",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { accessToken, organization } = await onboard("qt99-repeat@example.com");
    const headers = { authorization: `Bearer ${accessToken}` };
    const payload = { targetPlan: "pro", billingCycle: "monthly" };

    const first = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers,
      payload,
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json();
    expect(firstBody.status).toBe("pending_payment");
    expect(firstBody.providerSessionId).toBe("cs_qt99_duplicate");
    expect(firstBody.checkoutUrl).toBe("https://checkout.stripe.test/cs_qt99_duplicate");
    expect(providerCalls).toHaveLength(1);
    expect(providerCalls[0].headers.get("idempotency-key")).toBe(firstBody.checkoutSessionId);

    const snapshot = JSON.parse(JSON.stringify(tenantStore.exportState()));
    const restored = new TenantStore();
    restored.importState(snapshot);
    expect(restored.getBillingCheckoutIntent(organization.id)).toMatchObject({
      checkoutSessionId: firstBody.checkoutSessionId,
      targetPlan: "pro",
      billingCycle: "monthly",
      providerSessionId: "cs_qt99_duplicate",
      checkoutUrl: "https://checkout.stripe.test/cs_qt99_duplicate",
    });

    const repeated = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers,
      payload,
    });
    expect(repeated.statusCode).toBe(200);
    const repeatedBody = repeated.json();
    expect(repeatedBody.checkoutSessionId).toBe(firstBody.checkoutSessionId);
    expect(repeatedBody.providerSessionId).toBe("cs_qt99_duplicate");
    expect(repeatedBody.checkoutUrl).toBe(firstBody.checkoutUrl);
    expect(repeatedBody.status).toBe("pending_payment");
    expect(providerCalls).toHaveLength(1);

    const baseCreated = Math.floor(Date.now() / 1000) - 600;
    const completedRaw = JSON.stringify({
      id: "evt_qt99_completed",
      type: "checkout.session.completed",
      created: baseCreated,
      data: {
        object: {
          id: "cs_qt99_duplicate",
          payment_status: "paid",
          customer: "cus_qt99_current",
          subscription: "sub_qt99_current",
          metadata: { orgId: organization.id, planTier: "pro" },
        },
      },
    });
    const completed = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(completedRaw, WEBHOOK_SECRET),
      },
      payload: completedRaw,
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().subscription).toMatchObject({
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_qt99_current",
    });
    expect(tenantStore.getBillingCheckoutIntent(organization.id)).toBeNull();

    const afterActivation = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers,
      payload,
    });
    expect(afterActivation.statusCode).toBe(200);
    const afterActivationBody = afterActivation.json();
    expect(afterActivationBody.status).toBe("completed");
    expect(afterActivationBody.reused).toBe(true);
    expect(afterActivationBody.checkoutSessionId).toBe("sub_qt99_current");
    expect(afterActivationBody.checkoutUrl).toBeUndefined();
    expect(providerCalls).toHaveLength(1);
  });

  it("rejects an older provider event and reconciles current subscription by provider id", async () => {
    const { organization } = await onboard("qt99-order@example.com");
    const baseCreated = Math.floor(Date.now() / 1000) - 600;

    const completedRaw = JSON.stringify({
      id: "evt_qt99_base",
      type: "checkout.session.completed",
      created: baseCreated,
      data: {
        object: {
          id: "cs_qt99_base",
          payment_status: "paid",
          customer: "cus_qt99_order",
          subscription: "sub_qt99_current",
          metadata: { orgId: organization.id, planTier: "pro" },
        },
      },
    });
    const completed = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(completedRaw, WEBHOOK_SECRET),
      },
      payload: completedRaw,
    });
    expect(completed.statusCode).toBe(200);
    const initialEventAt = tenantStore.getSubscription(organization.id)?.lastProviderEventAt;
    expect(initialEventAt).toBe(new Date(baseCreated * 1000).toISOString());

    const oldRaw = JSON.stringify({
      id: "evt_qt99_old_subscription",
      type: "customer.subscription.updated",
      created: baseCreated - 100,
      data: {
        object: {
          id: "sub_qt99_superseded",
          status: "active",
          metadata: { orgId: organization.id, planTier: "enterprise" },
        },
      },
    });
    const old = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(oldRaw, WEBHOOK_SECRET),
      },
      payload: oldRaw,
    });
    expect(old.statusCode).toBe(200);
    expect(old.json().subscription).toMatchObject({
      planTier: "pro",
      status: "active",
      providerSubscriptionId: "sub_qt99_current",
      lastProviderEventAt: initialEventAt,
    });

    const newerRaw = JSON.stringify({
      id: "evt_qt99_newer_provider_id",
      type: "customer.subscription.updated",
      created: baseCreated + 100,
      data: {
        // No metadata or customer: the provider subscription id must resolve
        // the organisation and reconcile the current subscription.
        object: { id: "sub_qt99_current", status: "past_due" },
      },
    });
    const newer = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(newerRaw, WEBHOOK_SECRET),
      },
      payload: newerRaw,
    });
    expect(newer.statusCode).toBe(200);
    expect(newer.json().subscription).toMatchObject({
      planTier: "pro",
      status: "past_due",
      providerSubscriptionId: "sub_qt99_current",
    });
    expect(tenantStore.getSubscription(organization.id)?.lastProviderEventAt).toBe(
      new Date((baseCreated + 100) * 1000).toISOString(),
    );
  });

  it("persists the provider session before returning success and reuses it after a flush failure", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = ["sk", "test", "fixture"].join("_");
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";

    const providerCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        providerCalls.push(String(input));
        return new Response(
          JSON.stringify({
            id: "cs_qt99_flush_retry",
            url: "https://checkout.stripe.test/cs_qt99_flush_retry",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { accessToken, organization } = await onboard("qt99-flush-retry@example.com");
    const headers = { authorization: `Bearer ${accessToken}` };
    const payload = { targetPlan: "pro", billingCycle: "monthly" };
    const flushSpy = vi.spyOn(tenantStore, "flush");
    flushSpy.mockResolvedValueOnce(undefined);
    flushSpy.mockRejectedValueOnce(new Error("database unavailable"));
    flushSpy.mockResolvedValue(undefined);

    const first = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers,
      payload,
    });
    expect(first.statusCode).toBe(503);
    expect(first.json()).toMatchObject({ code: "billing_state_unavailable" });
    expect(providerCalls).toHaveLength(1);
    expect(tenantStore.getBillingCheckoutIntent(organization.id)?.providerSessionId).toBe(
      "cs_qt99_flush_retry",
    );

    const retry = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers,
      payload,
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({
      status: "pending_payment",
      providerSessionId: "cs_qt99_flush_retry",
      checkoutUrl: "https://checkout.stripe.test/cs_qt99_flush_retry",
    });
    expect(providerCalls).toHaveLength(1);
  });

  it("fails closed before calling the provider when checkout persistence is unavailable", async () => {
    process.env.QTRUST_BILLING_PROVIDER = "stripe";
    process.env.QTRUST_BILLING_PROVIDER_KEY = ["sk", "test", "fixture"].join("_");
    process.env.QTRUST_BILLING_PRICING_APPROVED = "1";
    const providerCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        providerCalls.push(String(input));
        return new Response(
          JSON.stringify({
            id: "cs_qt99_missing_migration",
            url: "https://checkout.stripe.test/cs_qt99_missing_migration",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const { accessToken } = await onboard("qt99-missing-migration@example.com");
    vi.spyOn(tenantStore, "claimBillingCheckoutIntent").mockRejectedValueOnce(
      new BillingCheckoutPersistenceError("migration 013 checkout table is missing"),
    );

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { targetPlan: "pro", billingCycle: "monthly" },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: "billing_state_unavailable" });
    expect(providerCalls).toHaveLength(0);
  });

});
