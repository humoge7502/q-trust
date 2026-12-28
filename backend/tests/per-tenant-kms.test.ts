import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { tenantStore } from "../src/services/tenant-store.js";
import { kmsManager } from "../src/services/kms-provider.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

/**
 * F-11 — per-tenant KMS rings. Each org signs/verifies/rotates under its own
 * derived key versions (`qtrust-kms-org-<orgId>-v<n>`); another tenant's
 * ring (or the legacy global ring) must never validate for-org.
 */
describe("per-tenant KMS (F-11)", () => {
  // Unique per run: the service persists key metadata to a machine-temp state
  // file, so fixed org ids would inherit versions/statuses from prior runs.
  const run = `${Date.now().toString(36)}`;
  const ORG_A = `org-kms-a1-${run}`;
  const ORG_B = `org-kms-b2-${run}`;

  it("derives distinct org rings and isolates verification per tenant", async () => {
    const sigA = await kmsManager.signHybridForOrg(ORG_A, "payload-A");
    const sigB = await kmsManager.signHybridForOrg(ORG_B, "payload-A");
    expect(sigA.keyId).toBe(`qtrust-kms-org-${ORG_A}-v1`);
    expect(sigB.keyId).toBe(`qtrust-kms-org-${ORG_B}-v1`);
    expect(sigA.ed25519PublicKeyHex).not.toBe(sigB.ed25519PublicKeyHex);
    expect(sigA.mlDsa65PublicKeyHex).not.toBe(sigB.mlDsa65PublicKeyHex);

    expect((await kmsManager.verifyHybridForOrg(ORG_A, "payload-A", sigA)).valid).toBe(true);
    // Cross-tenant: B's ring must reject A's signature even though the
    // payload and cryptography are perfectly valid.
    expect((await kmsManager.verifyHybridForOrg(ORG_B, "payload-A", sigA)).valid).toBe(false);
    expect((await kmsManager.verifyHybridForOrg(ORG_A, "payload-A", sigB)).valid).toBe(false);
    // Legacy global verification stays sound for org envelopes (keyId-routed).
    expect((await kmsManager.verifyHybrid("payload-A", sigA)).valid).toBe(true);
  });

  it("rejects global-ring signatures in per-tenant verification", async () => {
    const global = await kmsManager.signHybrid("payload-G");
    expect(global.keyId).toMatch(/^qtrust-kms-v\d+$/);
    expect((await kmsManager.verifyHybridForOrg(ORG_A, "payload-G", global)).valid).toBe(false);
  });

  it("rotates only the owning tenant's ring; old envelopes/signatures survive", async () => {
    const before = await kmsManager.signHybridForOrg(ORG_A, "payload-R");
    const ciphertext = await kmsManager.encryptForOrg(ORG_A, "org-secret");
    const rotated = await kmsManager.rotateKeyForOrg(ORG_A);
    expect(rotated.keyId).toBe(`qtrust-kms-org-${ORG_A}-v2`);
    expect(rotated.orgId).toBe(ORG_A);

    const after = await kmsManager.signHybridForOrg(ORG_A, "payload-R");
    expect(after.keyId).toBe(rotated.keyId);
    expect((await kmsManager.verifyHybridForOrg(ORG_A, "payload-R", before)).valid).toBe(true);
    expect((await kmsManager.verifyHybridForOrg(ORG_A, "payload-R", after)).valid).toBe(true);
    expect(await kmsManager.decryptEnvelope(ciphertext)).toBe("org-secret");

    // B's ring is untouched by A's rotation.
    const listB = await kmsManager.listKeysForOrg(ORG_B);
    expect(listB.every((k) => k.keyId.startsWith(`qtrust-kms-org-${ORG_B}-`))).toBe(true);
    expect(listB.find((k) => k.status === "active")?.keyId).toBe(`qtrust-kms-org-${ORG_B}-v1`);
  });

  it("refuses malformed organisation ids instead of deriving ambiguous keys", async () => {
    await expect(kmsManager.signHybridForOrg("../escape", "x")).rejects.toThrow();
    await expect(kmsManager.listKeysForOrg("a/b")).rejects.toThrow();
  });
});

describe("per-tenant KMS routes", () => {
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

  async function onboard(email: string, orgName: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: orgName,
        ownerEmail: email,
        ownerName: "Owner",
        password: "StrongPassword123!",
        planTier: "free",
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; organization: { id: string } };
  }

  it("signs under the caller's ring, verifies cross-tenant as invalid, rotates org-only", async () => {
    const a = await onboard("kms-a@tenant.example", "KMS Tenant A");
    const b = await onboard("kms-b@tenant.example", "KMS Tenant B");
    const payload = JSON.stringify({ org: "A" });

    const signRes = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/sign",
      headers: { authorization: `Bearer ${a.accessToken}` },
      payload: { payload },
    });
    expect(signRes.statusCode).toBe(200);
    const signature = signRes.json().signature;
    expect(signature.keyId).toBe(`qtrust-kms-org-${a.organization.id}-v1`);

    const verifyA = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/verify",
      headers: { authorization: `Bearer ${a.accessToken}` },
      payload: { payload, signature },
    });
    expect(verifyA.json().valid).toBe(true);

    const verifyB = await server.inject({
      method: "POST",
      url: "/v1/enterprise/kms/verify",
      headers: { authorization: `Bearer ${b.accessToken}` },
      payload: { payload, signature },
    });
    expect(verifyB.statusCode).toBe(200);
    expect(verifyB.json().valid).toBe(false);

    const statusB = await server.inject({
      method: "GET",
      url: "/v1/enterprise/kms/status",
      headers: { authorization: `Bearer ${b.accessToken}` },
    });
    expect(statusB.statusCode).toBe(200);
    const keysB = statusB.json().keys as Array<{ keyId: string }>;
    expect(keysB.every((k) => k.keyId.startsWith(`qtrust-kms-org-${b.organization.id}-`))).toBe(true);
    expect(keysB.some((k) => k.keyId === signature.keyId)).toBe(false);
  });
});
