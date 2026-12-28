import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_BILLING_WEBHOOK_SECRET = "qt100-test-webhook-secret-0123456789";

const { signBillingWebhookPayload } = await import("../src/services/billing.js");
const { tenantStore } = await import("../src/services/tenant-store.js");

describe("QT-100 durable billing webhook inbox (routes)", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  async function onboard(email: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "QT100 Webhook Co",
        ownerEmail: email,
        ownerName: "Owner",
        password: "StrongPass!2026",
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json().organization as { id: string };
  }

  function signedInternalEvent(orgId: string) {
    const raw = JSON.stringify({
      type: "subscription.updated",
      orgId,
      planTier: "pro",
    });
    return {
      raw,
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${signBillingWebhookPayload(raw)}`,
        "x-qtrust-billing-event-id": `evt_qt100_${orgId}`,
      },
    };
  }

  it("returns 503 when persistence fails and retries the saved transition exactly once", async () => {
    const org = await onboard("qt100-retry@example.com");
    const auditBefore = tenantStore.getAuditLogs(org.id, 500).totalEntries;
    const event = signedInternalEvent(org.id);
    const flushSpy = vi
      .spyOn(tenantStore, "flush")
      .mockRejectedValue(new Error("postgres unavailable"));

    const failed = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: event.headers,
      payload: event.raw,
    });
    expect(failed.statusCode).toBe(503);
    expect(failed.json().code).toBe("billing_webhook_retry");
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("pro");
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore + 1);

    flushSpy.mockRestore();
    const retried = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: event.headers,
      payload: event.raw,
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ received: true, duplicate: true });
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("pro");
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore + 1);
  });

  it("fails closed before processing when the durable inbox lookup is unavailable", async () => {
    const org = await onboard("qt100-lookup@example.com");
    const auditBefore = tenantStore.getAuditLogs(org.id, 500).totalEntries;
    const event = signedInternalEvent(org.id);
    const lookupSpy = vi
      .spyOn(tenantStore, "findProcessedBillingWebhookEvent")
      .mockRejectedValue(new Error("postgres unavailable"));

    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: event.headers,
      payload: event.raw,
    });
    lookupSpy.mockRestore();
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("billing_webhook_retry");
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("free");
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore);
  });
});
