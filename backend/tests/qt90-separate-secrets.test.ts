import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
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
