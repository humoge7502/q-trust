import { afterEach, describe, expect, it } from "vitest";
import { createHash, createHmac } from "node:crypto";
import {
  fingerprintCacheKeysForTests,
  keyFingerprint,
  keyFingerprintAsync,
} from "../src/services/operator-sessions.js";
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

describe("QT-90 pepper migration from the JWT fallback", () => {
  it("verifies and lazily rehashes a pre-existing tenant key, then supports previous-pepper rotation", () => {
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

    // Upgrade: production now requires a dedicated pepper; the old JWT-derived
    // digest must still resolve during transition and be upgraded in place.
    setEnv("NODE_ENV", "production");
    setEnv("QTRUST_TENANT_KEY_PEPPER", dedicatedPepper);
    tenantStore.reset();
    tenantStore.importState(legacySnapshot);
    expect(tenantStore.lookupTenantApiKey(minted.plaintextKey)?.id).toBe(minted.record.id);
    const upgraded = tenantStore
      .exportState()
      .apiKeys.find((key) => key.id === minted.record.id);
    expect(upgraded?.keyHash).toBe(
      createHmac("sha256", dedicatedPepper).update(minted.plaintextKey).digest("hex"),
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
      createHmac("sha256", rotatedPepper).update(minted.plaintextKey).digest("hex"),
    );
    tenantStore.reset();
  });

  it("preserves scan-target label continuity when the dedicated pepper is initialized to the old effective value", () => {
    setEnv("NODE_ENV", "test");
    setEnv("QTRUST_SCAN_TARGET_PEPPER", undefined);
    setEnv("QTRUST_JWT_SECRET", "qt90-legacy-scan-jwt-pepper-0123456789");
    const legacyLabel = hashScanTarget("/repo/example");

    setEnv("QTRUST_SCAN_TARGET_PEPPER", "qt90-legacy-scan-jwt-pepper-0123456789");
    setEnv("QTRUST_JWT_SECRET", "qt90-rotated-jwt-secret-0123456789");
    expect(hashScanTarget("/repo/example")).toBe(legacyLabel);
  });
});
