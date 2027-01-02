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

  function signedInternalEvent(orgId: string, eventId = `evt_qt100_${orgId}`) {
    const raw = JSON.stringify({
      type: "subscription.updated",
      orgId,
      planTier: "pro",
    });
    const ts = Math.floor(Date.now() / 1000);
    return {
      raw,
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${signBillingWebhookPayload(raw, ts)}`,
        "x-qtrust-billing-timestamp": String(ts),
        "x-qtrust-billing-event-id": eventId,
      },
    };
  }

  it("returns 503 on persistence failure, rolls back the transition, and succeeds on provider retry", async () => {
    const org = await onboard("qt100-retry@example.com");
    const keptProject = tenantStore.createProject({
      orgId: org.id,
      name: "Unrelated local work",
      createdBy: "test",
    });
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
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("free");
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore);
    expect(tenantStore.listProjects(org.id).some((p) => p.id === keptProject.id)).toBe(true);

    flushSpy.mockRestore();
    const retried = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: event.headers,
      payload: event.raw,
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ received: true });
    expect(tenantStore.getSubscription(org.id)?.planTier).toBe("pro");
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore + 1);
    expect(tenantStore.listProjects(org.id).some((p) => p.id === keptProject.id)).toBe(true);

    const duplicate = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: event.headers,
      payload: event.raw,
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json()).toMatchObject({ received: true, duplicate: true });
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore + 1);
  });

  it("fails closed in production when no durable billing store is configured", async () => {
    const org = await onboard("qt100-no-durable@example.com");
    const auditBefore = tenantStore.getAuditLogs(org.id, 500).totalEntries;
    const event = signedInternalEvent(org.id);
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const res = await server.inject({
        method: "POST",
        url: "/v1/billing/webhook",
        headers: event.headers,
        payload: event.raw,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe("billing_webhook_durability_unavailable");
      expect(tenantStore.getSubscription(org.id)?.planTier).toBe("free");
      expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditBefore);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it("fails closed before acknowledging or processing when the durable inbox schema is missing", async () => {
    const processedOrg = await onboard("qt100-missing-schema-processed@example.com");
    const processedEvent = signedInternalEvent(processedOrg.id);
    const first = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: processedEvent.headers,
      payload: processedEvent.raw,
    });
    expect(first.statusCode).toBe(200);
    expect(
      tenantStore.isBillingWebhookProcessedInCache(`id:evt_qt100_${processedOrg.id}`),
    ).toBe(
      true,
    );
    const processedAudit = tenantStore.getAuditLogs(processedOrg.id, 500).totalEntries;

    const freshOrg = await onboard("qt100-missing-schema-fresh@example.com");
    const freshEvent = signedInternalEvent(freshOrg.id);
    const freshAudit = tenantStore.getAuditLogs(freshOrg.id, 500).totalEntries;

    const persistenceSpy = vi
      .spyOn(tenantStore, "persistenceEnabled")
      .mockReturnValue(true);
    const schemaSpy = vi
      .spyOn(tenantStore, "assertBillingWebhookInboxSchema")
      .mockRejectedValue(
        new Error(
          "billing_webhook_events is missing; apply migration 011_billing_webhook_inbox.sql",
        ),
      );
    try {
      const duplicate = await server.inject({
        method: "POST",
        url: "/v1/billing/webhook",
        headers: processedEvent.headers,
        payload: processedEvent.raw,
      });
      expect(duplicate.statusCode).toBe(503);
      expect(duplicate.json().code).toBe("billing_webhook_durability_unavailable");
      expect(duplicate.json().duplicate).toBeUndefined();
      expect(tenantStore.getSubscription(processedOrg.id)?.planTier).toBe("pro");
      expect(tenantStore.getAuditLogs(processedOrg.id, 500).totalEntries).toBe(processedAudit);

      const fresh = await server.inject({
        method: "POST",
        url: "/v1/billing/webhook",
        headers: freshEvent.headers,
        payload: freshEvent.raw,
      });
      expect(fresh.statusCode).toBe(503);
      expect(fresh.json().code).toBe("billing_webhook_durability_unavailable");
      expect(tenantStore.getSubscription(freshOrg.id)?.planTier).toBe("free");
      expect(tenantStore.getAuditLogs(freshOrg.id, 500).totalEntries).toBe(freshAudit);
    } finally {
      schemaSpy.mockRestore();
      persistenceSpy.mockRestore();
    }
  });

  it("bounds pending webhook work and returns a retryable 503 when saturated", async () => {
    const org = await onboard("qt100-capacity@example.com");
    const event = signedInternalEvent(org.id);
    const keys: string[] = [];
    for (let i = 0; i < 256; i += 1) {
      const key = `capacity-test-${org.id}-${i}`;
      keys.push(key);
      tenantStore.queueBillingWebhookEvent({
        eventKey: key,
        provider: "internal",
        eventType: "subscription.updated",
        orgId: null,
        processedAt: new Date().toISOString(),
      });
    }
    try {
      expect(() =>
        tenantStore.queueBillingWebhookEvent({
          eventKey: `capacity-test-overflow-${org.id}`,
          provider: "internal",
          eventType: "subscription.updated",
          orgId: null,
          processedAt: new Date().toISOString(),
        }),
      ).toThrow(/Too many uncommitted billing webhook events/);
      const res = await server.inject({
        method: "POST",
        url: "/v1/billing/webhook",
        headers: event.headers,
        payload: event.raw,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe("billing_webhook_busy");
      expect(tenantStore.getSubscription(org.id)?.planTier).toBe("free");
    } finally {
      for (const key of keys) tenantStore.discardPendingBillingWebhookEvent(key);
    }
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
    const realFlush = Object.getPrototypeOf(tenantStore).flush.bind(tenantStore);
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
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ received: true, duplicate: true });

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
