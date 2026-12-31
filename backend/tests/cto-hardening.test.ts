import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { signBillingWebhookPayload, resetBillingWebhookReplayCache } from "../src/services/billing.js";
import { auditEventFor } from "../src/plugins/audit.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_BILLING_WEBHOOK_SECRET = "cto-test-webhook-secret-0123456789";

describe("CTO-F — billing webhook signs raw bytes + replay protection", () => {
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
        organizationName: "CTO Webhook Co",
        ownerEmail: email,
        ownerName: "Owner",
        password: "StrongPass!2026",
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json().organization;
  }

  it("verifies the HMAC over the exact raw body (non-canonical whitespace)", async () => {
    resetBillingWebhookReplayCache();
    const org = await onboard("rawbody@example.com");
    // Deliberately non-canonical JSON (spaces + newline). A re-serialized check
    // would reject this; a raw-body check accepts it.
    const raw =
      `{\n  "type": "subscription.updated",\n  "orgId": "${org.id}",\n` +
      `  "planTier": "pro"\n}`;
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
  });

  it("acknowledges a replayed identical webhook with 200 and no duplicate side effect", async () => {
    resetBillingWebhookReplayCache();
    const org = await onboard("replay@example.com");
    const raw = JSON.stringify({
      type: "subscription.updated",
      orgId: org.id,
      planTier: "pro",
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signBillingWebhookPayload(raw, ts);
    const first = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${sig}`,
        "x-qtrust-billing-timestamp": String(ts),
      },
      payload: raw,
    });
    expect(first.statusCode).toBe(200);
    const { tenantStore } = await import("../src/services/tenant-store.js");
    const auditCountAfterFirst = tenantStore.getAuditLogs(org.id, 500).totalEntries;
    const second = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "content-type": "application/json",
        "x-qtrust-billing-signature": `sha256=${sig}`,
        "x-qtrust-billing-timestamp": String(ts),
      },
      payload: raw,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ received: true, duplicate: true });
    expect(tenantStore.getAuditLogs(org.id, 500).totalEntries).toBe(auditCountAfterFirst);
  });

  it("rejects a stale timestamp when the provider sends one", async () => {
    resetBillingWebhookReplayCache();
    const org = await onboard("stale@example.com");
    const raw = JSON.stringify({ type: "subscription.updated", orgId: org.id, planTier: "pro" });
    const ts = Math.floor(Date.now() / 1000) - 3600;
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
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("billing_webhook_stale");
  });
});

describe("CTO-G — audit events label enterprise JWT callers truthfully", () => {
  it("records enterprise-jwt auth with org, subject and role", () => {
    const fakeRequest = {
      operatorAuth: undefined,
      enterpriseUser: {
        iss: "qtrust-enterprise",
        sub: "user-123",
        email: "ciso@example.com",
        orgId: "org-abc",
        role: "owner",
        iat: 1,
        exp: 2,
      },
      method: "POST",
      routeOptions: { url: "/v1/enterprise/projects" },
      url: "/v1/enterprise/projects",
      headers: {},
      ip: "10.0.0.5",
      id: "req-1",
    } as unknown as Parameters<typeof auditEventFor>[0];
    const fakeReply = { statusCode: 201, elapsedTime: 12.4 } as unknown as Parameters<
      typeof auditEventFor
    >[1];
    const event = auditEventFor(fakeRequest, fakeReply);
    expect(event).not.toBeNull();
    expect(event!.auth).toBe("enterprise-jwt");
    expect(event!.org).toBe("org-abc");
    expect(event!.userSub).toBe("user-123");
    expect(event!.role).toBe("owner");
  });
});
