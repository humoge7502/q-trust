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

  it("acknowledges a duplicate when the commit succeeded before its acknowledgement was lost", async () => {
    const org = await onboard("qt100-ack-lost@example.com");
    const auditBefore = tenantStore.getAuditLogs(org.id, 500).totalEntries;
    const event = signedInternalEvent(org.id);
    const realFlush = tenantStore.flush.bind(tenantStore);
    let loseAcknowledgement = true;
    const flushSpy = vi.spyOn(tenantStore, "flush").mockImplementation(async () => {
      await realFlush();
      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        throw new Error("connection lost after commit");
      }
    });

    let first;
    try {
      first = await server.inject({
        method: "POST",
        url: "/v1/billing/webhook",
        headers: event.headers,
        payload: event.raw,
      });
    } finally {
      flushSpy.mockRestore();
    }
    expect(first.statusCode).toBe(503);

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

  it("applies one transition and acknowledges the duplicate for concurrent deliveries", async () => {
    const org = await onboard("qt100-concurrent@example.com");
    const auditBefore = tenantStore.getAuditLogs(org.id, 500).totalEntries;
    const event = signedInternalEvent(org.id);
    const originalLookup = tenantStore.findProcessedBillingWebhookEvent.bind(tenantStore);
    const lookupSpy = vi
      .spyOn(tenantStore, "findProcessedBillingWebhookEvent")
      .mockImplementation(async (eventKey) => {
        // Snapshot the lookup result before the delay so both concurrent
        // requests observe "not processed" without the fix.
        const result = await originalLookup(eventKey);
        await new Promise((resolve) => setTimeout(resolve, 25));
        return result;
      });
    const deliver = () =>
      server.inject({
        method: "POST",
        url: "/v1/billing/webhook",
        headers: event.headers,
        payload: event.raw,
      });

    const deliveries = (async () => {
      try {
        return await Promise.all([deliver(), deliver()]);
      } finally {
        lookupSpy.mockRestore();
      }
    })();
    const [first, second] = await deliveries;
    const responses = [first.json(), second.json()];

    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(responses.filter((body) => body.duplicate === true)).toHaveLength(1);
    expect(responses.filter((body) => body.subscription !== undefined)).toHaveLength(1);
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("pro");
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore + 1);
  });
});
