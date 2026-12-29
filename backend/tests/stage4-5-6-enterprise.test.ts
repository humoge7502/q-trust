import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { tenantStore } from "../src/services/tenant-store.js";
import { signBillingWebhookPayload } from "../src/services/billing.js";
import { kmsManager } from "../src/services/kms-provider.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

describe("Stages 4, 5 & 6 — Multi-Tenant Enterprise SaaS, Security & Billing", () => {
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

  it("enforces strict tenant isolation and RBAC across two organizations", async () => {
    // Onboard Org A (owner)
    const orgARes = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Alpha Bank",
        ownerEmail: "owner@alpha.example",
        ownerName: "Alice Owner",
        password: "StrongPassword123!",
        planTier: "free",
        initialProjectName: "Alpha Core Banking",
      },
    });
    expect(orgARes.statusCode).toBe(201);
    const orgA = orgARes.json();
    const tokenA = orgA.accessToken as string;
    const projectAId = orgA.starterProject.id as string;

    // Onboard Org B (owner)
    const orgBRes = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Beta Health",
        ownerEmail: "owner@beta.example",
        ownerName: "Bob Owner",
        password: "StrongPassword123!",
        planTier: "free",
      },
    });
    expect(orgBRes.statusCode).toBe(201);
    const tokenB = orgBRes.json().accessToken as string;

    // Cross-tenant read must return 404 (isolated)
    const crossRead = await server.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectAId}`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(crossRead.statusCode).toBe(404);

    // Add an auditor member to Org A
    const addAuditor = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        email: "auditor@alpha.example",
        fullName: "Eve Auditor",
        role: "auditor",
      },
    });
    expect(addAuditor.statusCode).toBe(202);
    const acceptAuditor = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: {
        token: addAuditor.json().token,
        password: "StrongPassword123!",
      },
    });
    expect(acceptAuditor.statusCode).toBe(201);

    // Log in as auditor
    const auditorLogin = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: "auditor@alpha.example", password: "StrongPassword123!" },
    });
    expect(auditorLogin.statusCode).toBe(200);
    const auditorToken = auditorLogin.json().accessToken as string;

    // Auditor can read projects & audit logs
    const auditorRead = await server.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(auditorRead.statusCode).toBe(200);

    // Auditor is blocked (403) from creating projects or rotating KMS keys
    const auditorWrite = await server.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${auditorToken}` },
      payload: { name: "Unauthorized Project" },
    });
    expect(auditorWrite.statusCode).toBe(403);
    expect(auditorWrite.json().code).toBe("rbac_forbidden");

    const auditorRotate = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/rotate",
      headers: { authorization: `Bearer ${auditorToken}` },
    });
    expect(auditorRotate.statusCode).toBe(403);
  });

  it("performs Hybrid Ed25519 + ML-DSA-65 signing, fail-closed verification, and zero-downtime key rotation", async () => {
    const onboard = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Quantum Vault Corp",
        ownerEmail: "ciso@qvault.example",
        ownerName: "CISO Admin",
        password: "StrongPassword123!",
        planTier: "free",
      },
    });
    const token = onboard.json().accessToken as string;

    // Envelope encryption survives key rotation
    const ciphertext = kmsManager.encryptEnvelope("top-secret-pqc-key-material");
    const rotateRes = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/rotate",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(rotateRes.statusCode).toBe(200);
    expect(kmsManager.decryptEnvelope(ciphertext)).toBe("top-secret-pqc-key-material");

    // Hybrid PQC sign + verify
    const payload = JSON.stringify({ org: "Quantum Vault Corp", readiness: 94 });
    const signRes = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/sign",
      headers: { authorization: `Bearer ${token}` },
      payload: { payload },
    });
    expect(signRes.statusCode).toBe(200);
    const signature = signRes.json().signature;
    expect(signature.scheme).toBe("Hybrid-Ed25519-MLDSA65");

    const verifyAnonymous = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/verify",
      payload: { payload, signature },
    });
    expect(verifyAnonymous.statusCode).toBe(401);

    const verifyOk = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/verify",
      headers: { authorization: `Bearer ${token}` },
      payload: { payload, signature },
    });
    expect(verifyOk.statusCode).toBe(200);
    expect(verifyOk.json().valid).toBe(true);

    // Tampered payload fails closed
    const verifyTampered = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/verify",
      headers: { authorization: `Bearer ${token}` },
      payload: { payload: `${payload} tampered`, signature },
    });
    expect(verifyTampered.statusCode).toBe(200);
    expect(verifyTampered.json().valid).toBe(false);
  });

  it("enforces SaaS quotas, verifies HMAC billing webhooks, and produces executive reports with verified audit chains", async () => {
    const onboard = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Startup Labs",
        ownerEmail: "founder@startup.example",
        ownerName: "Sam Founder",
        password: "StrongPassword123!",
        planTier: "free",
      },
    });
    const { accessToken: token, organization, starterProject } = onboard.json();

    // Free plan allows max 2 projects (1 starter already exists -> 2nd succeeds, 3rd returns 402)
    const p2 = await server.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${token}` },
      payload: { name: "Second Project" },
    });
    expect(p2.statusCode).toBe(201);

    const p3 = await server.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${token}` },
      payload: { name: "Third Project Over Quota" },
    });
    expect(p3.statusCode).toBe(402);
    expect(p3.json().code).toBe("quota_exceeded");

    // Upgrade via signed billing webhook
    const webhookBody = {
      type: "subscription.updated",
      orgId: organization.id,
      planTier: "pro",
      providerSubscriptionId: "sub_live_12345",
    };
    const badWebhook = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "x-qtrust-billing-signature": "sha256=deadbeef" },
      payload: webhookBody,
    });
    expect(badWebhook.statusCode).toBe(401);

    const validSig = signBillingWebhookPayload(JSON.stringify(webhookBody));
    const goodWebhook = await server.inject({
      method: "POST",
      url: "/v1/billing/webhook",
      headers: { "x-qtrust-billing-signature": `sha256=${validSig}` },
      payload: webhookBody,
    });
    expect(goodWebhook.statusCode).toBe(200);
    expect(goodWebhook.json().subscription.planTier).toBe("pro");

    // Add crypto assets & generate executive report
    await server.inject({
      method: "POST",
      url: `/v1/enterprise/projects/${starterProject.id}/assets`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: "Auth JWT Signing Key",
        algorithm: "RSA-2048",
        criticality: "Critical",
        internetFacing: true,
        dataShelfLifeYears: 10,
      },
    });

    const reportRes = await server.inject({
      method: "GET",
      url: "/v1/billing/enterprise-report",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(reportRes.statusCode).toBe(200);
    const report = reportRes.json();
    expect(report.organization.planTier).toBe("pro");
    expect(report.executiveSummary.totalCryptoAssets).toBe(1);
    expect(report.governance.auditChainVerified).toBe(true);
  });
});
