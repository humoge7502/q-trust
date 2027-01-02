import { afterEach, describe, expect, it } from "vitest";
import { createHash, createHmac } from "node:crypto";
import {
  fingerprintCacheKeysForTests,
  keyFingerprint,
  keyFingerprintAsync,
} from "../src/services/operator-sessions.js";
import { enterpriseConfigIssues } from "../src/services/enterprise-config.js";
import { hashScanTarget } from "../src/services/scan-history-store.js";
import { tenantStore } from "../src/services/tenant-store.js";

const saved: Record<string, string | undefined> = {};
function setEnv(name: string, value: string | undefined) {
  if (!(name in saved)) saved[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    delete saved[name];
  }
});

describe("QT-90 credential caches do not retain plaintext", () => {
  it("keys the fingerprint memo by a digest, not by the credential", async () => {
    const secret = "qt90-operator-secret-value-42";
    const expectedKey = createHash("sha256").update(secret, "utf8").digest("hex");
    expect(keyFingerprint(secret)).toBe(await keyFingerprintAsync(secret));
    const keys = fingerprintCacheKeysForTests();
    expect(keys).toContain(expectedKey);
    expect(keys.some((k) => k.includes(secret))).toBe(false);
  });
});

describe("QT-90 purpose-scoped peppers survive unrelated rotation", () => {
  it("rotating QTRUST_JWT_SECRET does not invalidate tenant API keys", () => {
    setEnv("NODE_ENV", "test");
    setEnv("QTRUST_TENANT_KEY_PEPPER", "tenant-pepper-independent-0123456789");
    setEnv("QTRUST_JWT_SECRET", "j".repeat(40));
    const org = tenantStore.createOrganization("QT90 Rotation Org");
    const minted = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "qt90",
      scopes: ["scan:read"],
      createdBy: "test",
    });
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)).not.toBeNull();

    // Rotate only the JWT secret; the tenant key digest must still resolve.
    setEnv("QTRUST_JWT_SECRET", "k".repeat(40));
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)).not.toBeNull();
    tenantStore.reset();
  });

  it("rotating QTRUST_JWT_SECRET does not change scan-target labels", () => {
    setEnv("NODE_ENV", "test");
    setEnv("QTRUST_SCAN_TARGET_PEPPER", "scan-pepper-independent-0123456789");
    setEnv("QTRUST_JWT_SECRET", "j".repeat(40));
    const before = hashScanTarget("/repo/example");
    setEnv("QTRUST_JWT_SECRET", "k".repeat(40));
    expect(hashScanTarget("/repo/example")).toBe(before);
  });
});

describe("QT-90 production configuration compatibility", () => {
  it("accepts a pre-existing deployment without the new peppers, but rejects explicit short values", () => {
    const legacy = {
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: "j".repeat(40),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
      QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
    } as NodeJS.ProcessEnv;
    expect(enterpriseConfigIssues(legacy)).toEqual([]);

    const misconfigured = enterpriseConfigIssues({
      ...legacy,
      QTRUST_TENANT_KEY_PEPPER: "too-short",
      QTRUST_SCAN_TARGET_PEPPER: "also-short",
    } as NodeJS.ProcessEnv);
    expect(misconfigured).toEqual([
      expect.stringContaining("QTRUST_TENANT_KEY_PEPPER"),
      expect.stringContaining("QTRUST_SCAN_TARGET_PEPPER"),
    ]);
  });
});

describe("QT-90 pepper migration from the JWT fallback", () => {
  it("upgrades a pre-existing store without the new peppers, then supports rotation and explicit reissue", () => {
    const legacyJwt = "qt90-legacy-jwt-pepper-0123456789";
    const dedicatedPepper = "qt90-dedicated-tenant-pepper-0123456789";
    const rotatedPepper = "qt90-rotated-tenant-pepper-9876543210";
    setEnv("NODE_ENV", "test");
    setEnv("QTRUST_TENANT_KEY_PEPPER", undefined);
    setEnv("QTRUST_TENANT_KEY_PEPPER_PREVIOUS", undefined);
    setEnv("QTRUST_JWT_SECRET", legacyJwt);

    const org = tenantStore.createOrganization("QT90 Pre-existing Store Org");
    const minted = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "pre-existing",
      scopes: ["scan:read"],
      createdBy: "test",
    });
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)?.id).toBe(minted.record.id);
    const legacySnapshot = tenantStore.exportState();

    // Deploy the QT-90 build as an existing production deployment would: no
    // dedicated pepper yet. Production must not reject it or invalidate the
    // JWT-derived digest that is already in the store.
    setEnv("NODE_ENV", "production");
    tenantStore.reset();
    tenantStore.importState(legacySnapshot);
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)?.id).toBe(minted.record.id);
    const stillLegacy = tenantStore
      .exportState()
      .apiKeys.find((key) => key.id === minted.record.id);
    expect(stillLegacy?.keyHash).toBe(
      // API keys are 256-bit random secrets, not user passwords; the expected
      // digest is the same keyed HMAC-SHA256 used by the store.

      // codeql[js/insufficient-password-hash]
      createHmac("sha256", process.env.QTRUST_JWT_SECRET!)
        .update(minted.plaintextKey)
        .digest("hex"),
    );

    // Introduce the dedicated pepper: the old digest is accepted, then lazily
    // rehashed to the new pepper.
    setEnv("QTRUST_TENANT_KEY_PEPPER", dedicatedPepper);
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)?.id).toBe(minted.record.id);
    const upgraded = tenantStore
      .exportState()
      .apiKeys.find((key) => key.id === minted.record.id);
    expect(upgraded?.keyHash).toBe(
      // API keys are 256-bit random secrets, not user passwords; the expected
      // digest is the same keyed HMAC-SHA256 used by the store.

      // codeql[js/insufficient-password-hash]
      createHmac("sha256", process.env.QTRUST_TENANT_KEY_PEPPER!)
        .update(minted.plaintextKey)
        .digest("hex"),
    );

    // Rotation: keep the previous dedicated pepper via the transition variable
    // (and change the JWT secret so only that previous pepper can match).
    setEnv("QTRUST_TENANT_KEY_PEPPER", rotatedPepper);
    setEnv("QTRUST_TENANT_KEY_PEPPER_PREVIOUS", dedicatedPepper);
    setEnv("QTRUST_JWT_SECRET", "qt90-unrelated-new-jwt-0123456789");
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)?.id).toBe(minted.record.id);
    const rotated = tenantStore
      .exportState()
      .apiKeys.find((key) => key.id === minted.record.id);
    expect(rotated?.keyHash).toBe(
      // API keys are 256-bit random secrets, not user passwords; the expected
      // digest is the same keyed HMAC-SHA256 used by the store.

      // codeql[js/insufficient-password-hash]
      createHmac("sha256", process.env.QTRUST_TENANT_KEY_PEPPER!)
        .update(minted.plaintextKey)
        .digest("hex"),
    );

    // Explicit reissue path when the previous pepper was not preserved: the
    // old digest stops resolving and a newly issued key under the current
    // pepper works.
    setEnv("QTRUST_TENANT_KEY_PEPPER", "qt90-replacement-tenant-pepper-0123456789");
    setEnv("QTRUST_TENANT_KEY_PEPPER_PREVIOUS", undefined);
    setEnv("QTRUST_JWT_SECRET", "qt90-unrelated-newer-jwt-0123456789");
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)).toBeNull();
    const reissued = tenantStore.createTenantApiKey({
      orgId: org.id,
      name: "reissued",
      scopes: ["scan:read"],
      createdBy: "test",
    });
    expect(tenantStore.lookupTenantApiKey(reissued.plaintextKey)?.id).toBe(reissued.record.id);
    tenantStore.reset();
  });

  it("preserves scan-target labels across the transition and segments them only when explicitly rotated", () => {
    const legacyJwt = "qt90-legacy-scan-jwt-pepper-0123456789";
    setEnv("NODE_ENV", "test");
    setEnv("QTRUST_SCAN_TARGET_PEPPER", undefined);
    setEnv("QTRUST_JWT_SECRET", legacyJwt);
    const legacyLabel = hashScanTarget("/repo/example");

    // Existing production deployment without the dedicated pepper keeps the
    // previous effective pepper (JWT), and therefore the same label.
    setEnv("NODE_ENV", "production");
    expect(hashScanTarget("/repo/example")).toBe(legacyLabel);

    // Compatible cutover: initialize the dedicated pepper to the previous
    // effective value before rotating the JWT secret.
    setEnv("QTRUST_SCAN_TARGET_PEPPER", legacyJwt);
    setEnv("QTRUST_JWT_SECRET", "qt90-rotated-jwt-secret-0123456789");
    expect(hashScanTarget("/repo/example")).toBe(legacyLabel);

    // Rotating the scan pepper is explicit history segmentation: future
    // labels change, while already-stored labels remain.
    setEnv("QTRUST_SCAN_TARGET_PEPPER", "qt90-fresh-scan-pepper-0123456789");
    expect(hashScanTarget("/repo/example")).not.toBe(legacyLabel);
  });
});
