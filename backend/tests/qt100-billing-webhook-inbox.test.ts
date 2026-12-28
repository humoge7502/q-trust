import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";

import {
  acquireBillingWebhookProcessingLock,
  resetBillingWebhookReplayCache,
} from "../src/services/billing.js";
import {
  TenantStore,
  tenantStore,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const WEBHOOK_SECRET = ["qt100", "billing", "webhook", "fixture"].join("-");

function stripeSignature(
  raw: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

describe("QT-100 durable billing webhook inbox", () => {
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
    process.env = { ...originalEnv };
    process.env.QTRUST_SERVERLESS = "1";
    process.env.QTRUST_STANDALONE = "0";
    process.env.QTRUST_RATE_LIMIT_MAX = "0";
    process.env.QTRUST_BILLING_WEBHOOK_SECRET = WEBHOOK_SECRET;
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    resetBillingWebhookReplayCache();
    tenantStore.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function onboard(email: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "QT100 Billing Co",
        ownerEmail: email,
        ownerName: "Owner",
        password: ["Strong", "Pass!", "2026"].join(""),
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; organization: { id: string } };
  }

  async function sendStripeEvent(orgId: string, eventId: string, signature = "") {
    const raw = JSON.stringify({
      id: eventId,
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000) - 60,
      data: {
        object: {
          id: "cs_qt100",
          customer: "cus_qt100",
          subscription: "sub_qt100",
          metadata: { orgId, planTier: "pro" },
        },
      },
    });
    return server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "stripe-signature": signature || stripeSignature(raw, WEBHOOK_SECRET),
      },
      payload: raw,
    });
  }

  it("acknowledges a processed duplicate with 200 and no repeated audit side effect", async () => {
    const { organization } = await onboard("qt100-duplicate@example.com");
    const first = await sendStripeEvent(organization.id, "evt_qt100_duplicate");
    expect(first.statusCode).toBe(200);
    expect(first.json().subscription).toMatchObject({ planTier: "pro", status: "active" });

    const auditBefore = tenantStore
      .getAuditLogs(organization.id)
      .entries.filter((entry) => entry.action === "billing.subscription.updated").length;
    expect(auditBefore).toBe(1);

    // Clear the short-TTL replay cache to prove durability comes from the inbox.
    resetBillingWebhookReplayCache();
    const duplicate = await sendStripeEvent(organization.id, "evt_qt100_duplicate");
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json()).toMatchObject({ received: true, duplicate: true });
    expect(tenantStore.getBillingWebhookEvent("stripe:evt_qt100_duplicate")).toMatchObject({
      provider: "stripe",
      eventType: "checkout.session.completed",
      orgId: organization.id,
    });
    expect(
      tenantStore
        .getAuditLogs(organization.id)
        .entries.filter((entry) => entry.action === "billing.subscription.updated").length,
    ).toBe(auditBefore);
  });

  it("does not acknowledge a failed commit and allows the retry to succeed", async () => {
    const { organization } = await onboard("qt100-retry@example.com");
    const flushSpy = vi.spyOn(tenantStore, "flush");
    flushSpy
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValue(undefined);

    const failed = await sendStripeEvent(organization.id, "evt_qt100_retry");
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toMatchObject({ code: "billing_webhook_persist_failed" });
    expect(tenantStore.getBillingWebhookEvent("stripe:evt_qt100_retry")).toBeNull();

    const retry = await sendStripeEvent(organization.id, "evt_qt100_retry");
    expect(retry.statusCode).toBe(200);
    expect(retry.json().subscription).toMatchObject({ planTier: "pro", status: "active" });
    expect(tenantStore.getBillingWebhookEvent("stripe:evt_qt100_retry")).not.toBeNull();
  });

  it("finds a processed event in normalized storage when local memory is stale", async () => {
    const key = "stripe:evt_qt100_remote";
    const pool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM billing_webhook_events")) {
          return {
            rows: [
              {
                event_key: key,
                provider: "stripe",
                event_type: "checkout.session.completed",
                org_id: "org-qt100",
                received_at: "2026-12-28T18:00:00.000Z",
                processed_at: "2026-12-28T18:00:01.000Z",
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
      connect: vi.fn(),
    } as unknown as TenantPersistencePool;
    const replica = new TenantStore({ pool });

    expect(replica.getBillingWebhookEvent(key)).toBeNull();
    const durable = await replica.findBillingWebhookEvent(key);
    expect(durable).toMatchObject({
      key,
      provider: "stripe",
      eventType: "checkout.session.completed",
      orgId: "org-qt100",
    });
    expect(replica.getBillingWebhookEvent(key)?.key).toBe(key);
  });

  it("serializes in-flight duplicate processing and releases the lock on completion", async () => {
    const key = "stripe:evt_qt100_lock";
    const first = await acquireBillingWebhookProcessingLock(key);
    expect(first).not.toBeNull();
    expect(await acquireBillingWebhookProcessingLock(key)).toBeNull();
    await first!();
    const next = await acquireBillingWebhookProcessingLock(key);
    expect(next).not.toBeNull();
    await next!();
  });
});
