import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { ed25519 } from "@noble/curves/ed25519";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { createHash } from "node:crypto";
import { kmsManager } from "../src/services/kms-provider.js";
import {
  resolveBillingWebhookSecret,
  signBillingWebhookPayload,
} from "../src/services/billing.js";
import { enterpriseConfigIssues } from "../src/services/enterprise-config.js";
import { tenantStore } from "../src/services/tenant-store.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_BILLING_WEBHOOK_SECRET = "test-billing-webhook-secret-0123456789";

describe("Security hardening — billing plan activation & trusted keys", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    tenantStore.reset();
  });

  it("rejects paid self-serve onboarding tiers without a verified payment", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Free Rider Corp",
        ownerEmail: "free-rider@example.com",
        ownerName: "Free Rider",
        password: "StrongPassword123!",
        planTier: "enterprise",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("paid_plan_requires_billing");
    expect(tenantStore.getUserByEmail("free-rider@example.com")).toBeNull();

    // The same email can still onboard on the free tier.
    const free = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Free Rider Corp",
        ownerEmail: "free-rider@example.com",
        ownerName: "Free Rider",
        password: "StrongPassword123!",
        planTier: "free",
      },
    });
    expect(free.statusCode).toBe(201);
    expect(free.json().subscription.planTier).toBe("free");
  });

  it("never activates a paid plan from caller-supplied checkout flags", async () => {
    const onboard = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Checkout Guard LLC",
        ownerEmail: "owner@checkoutguard.example",
        ownerName: "Owner",
        password: "StrongPassword123!",
      },
    });
    expect(onboard.statusCode).toBe(201);
    const token = onboard.json().accessToken as string;

    const checkout = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        targetPlan: "enterprise",
        billingCycle: "annual",
        activateImmediately: true,
      },
    });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json().status).toBe("pending_payment");
    expect(checkout.json().planTier).toBe("enterprise");
    expect(checkout.json().subscription.planTier).toBe("free");

    const summary = await server.inject({
      method: "GET",
      url: "/v1/billing/subscription",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().subscription.planTier).toBe("free");
  });

  it("only upgrades a paid plan via a valid signed webhook", async () => {
    const onboard = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Webhook Only Co",
        ownerEmail: "owner@webhookonly.example",
        ownerName: "Owner",
        password: "StrongPassword123!",
      },
    });
    const { organization } = onboard.json();
    const body = {
      type: "subscription.updated" as const,
      orgId: organization.id as string,
      planTier: "pro" as const,
      providerSubscriptionId: "sub_verified_001",
    };
    const ts = Math.floor(Date.now() / 1000);
    const signature = signBillingWebhookPayload(JSON.stringify(body), ts);
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: {
        "x-qtrust-billing-signature": `sha256=${signature}`,
        "x-qtrust-billing-timestamp": String(ts),
      },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.planTier).toBe("pro");
  });

  it("rejects a forged hybrid signature whose keyId names a registered key but uses attacker keypairs", () => {
    const keyId = kmsManager.listKeys()[0].keyId;
    const payload = JSON.stringify({ org: "victim", readiness: 99 });
    const msg = Buffer.from(payload, "utf8");
    const edSeed = createHash("sha256").update("attacker-ed25519").digest();
    const mlSeed = createHash("sha256").update("attacker-mldsa65").digest();
    const edPublic = ed25519.getPublicKey(edSeed);
    const mlPair = ml_dsa65.keygen(mlSeed);
    const forged = {
      scheme: "Hybrid-Ed25519-MLDSA65" as const,
      keyId,
      payloadSha256: createHash("sha256").update(msg).digest("hex"),
      ed25519SignatureHex: Buffer.from(ed25519.sign(msg, edSeed)).toString("hex"),
      mlDsa65SignatureHex: Buffer.from(ml_dsa65.sign(msg, mlPair.secretKey)).toString("hex"),
      ed25519PublicKeyHex: Buffer.from(edPublic).toString("hex"),
      mlDsa65PublicKeyHex: Buffer.from(mlPair.publicKey).toString("hex"),
      signedAt: new Date().toISOString(),
    };
    const verdict = kmsManager.verifyHybrid(payload, forged);
    expect(verdict.valid).toBe(false);
  });

  it("rejects envelopes with an unknown keyId even when self-signed", () => {
    const payload = "unknown-key-payload";
    const msg = Buffer.from(payload, "utf8");
    const edSeed = createHash("sha256").update("self-ed25519").digest();
    const mlSeed = createHash("sha256").update("self-mldsa65").digest();
    const mlPair = ml_dsa65.keygen(mlSeed);
    const forged = {
      scheme: "Hybrid-Ed25519-MLDSA65" as const,
      keyId: "qtrust-kms-v999",
      payloadSha256: createHash("sha256").update(msg).digest("hex"),
      ed25519SignatureHex: Buffer.from(ed25519.sign(msg, edSeed)).toString("hex"),
      mlDsa65SignatureHex: Buffer.from(ml_dsa65.sign(msg, mlPair.secretKey)).toString("hex"),
      ed25519PublicKeyHex: Buffer.from(ed25519.getPublicKey(edSeed)).toString("hex"),
      mlDsa65PublicKeyHex: Buffer.from(mlPair.publicKey).toString("hex"),
      signedAt: new Date().toISOString(),
    };
    expect(kmsManager.verifyHybrid(payload, forged).valid).toBe(false);
  });

  it("still verifies a genuine hybrid signature after the key-binding checks", () => {
    const payload = "genuine-payload";
    const envelope = kmsManager.signHybrid(payload);
    expect(kmsManager.verifyHybrid(payload, envelope).valid).toBe(true);
  });

  it("fails closed on missing production billing webhook secret", () => {
    expect(() => resolveBillingWebhookSecret({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toThrow(
      /QTRUST_BILLING_WEBHOOK_SECRET/,
    );
    expect(
      resolveBillingWebhookSecret({
        NODE_ENV: "production",
        QTRUST_BILLING_WEBHOOK_SECRET: "a".repeat(32),
      } as NodeJS.ProcessEnv),
    ).toBe("a".repeat(32));
  });

  it("reports missing enterprise production secrets", () => {
    const issues = enterpriseConfigIssues({ NODE_ENV: "production" } as NodeJS.ProcessEnv);
    expect(issues.some((i) => i.includes("QTRUST_JWT_SECRET"))).toBe(true);
    expect(issues.some((i) => i.includes("QTRUST_KMS_MASTER_KEY"))).toBe(true);
    expect(issues.some((i) => i.includes("QTRUST_BILLING_WEBHOOK_SECRET"))).toBe(true);
    // QT-90 transition: existing deployments without the new purpose peppers
    // must keep booting via the legacy JWT-derived effective pepper.
    expect(issues.some((i) => i.includes("QTRUST_TENANT_KEY_PEPPER"))).toBe(false);
    expect(issues.some((i) => i.includes("QTRUST_SCAN_TARGET_PEPPER"))).toBe(false);

    expect(
      enterpriseConfigIssues({
        NODE_ENV: "production",
        QTRUST_JWT_SECRET: "j".repeat(40),
        QTRUST_KMS_MASTER_KEY: "a".repeat(64),
        QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
      } as NodeJS.ProcessEnv),
    ).toEqual([]);

    const ok = enterpriseConfigIssues({
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: "j".repeat(40),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
      QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
      QTRUST_TENANT_KEY_PEPPER: "c".repeat(32),
      QTRUST_SCAN_TARGET_PEPPER: "d".repeat(32),
    } as NodeJS.ProcessEnv);
    expect(ok).toEqual([]);
  });

  it("buildServer() itself fails closed in production when enterprise secrets are missing", async () => {
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      QTRUST_JWT_SECRET: process.env.QTRUST_JWT_SECRET,
      QTRUST_KMS_MASTER_KEY: process.env.QTRUST_KMS_MASTER_KEY,
      QTRUST_BILLING_WEBHOOK_SECRET: process.env.QTRUST_BILLING_WEBHOOK_SECRET,
    };
    process.env.NODE_ENV = "production";
    delete process.env.QTRUST_JWT_SECRET;
    delete process.env.QTRUST_KMS_MASTER_KEY;
    delete process.env.QTRUST_BILLING_WEBHOOK_SECRET;
    try {
      const { buildServer } = await import("../src/server.js");
      await expect(buildServer()).rejects.toThrow(/Enterprise SaaS configuration invalid/);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
