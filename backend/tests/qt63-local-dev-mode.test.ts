import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEV_BILLING_WEBHOOK_SECRET,
  DEV_JWT_SECRET,
  DEV_KMS_MASTER_KEY,
  DEV_SCAN_TARGET_PEPPER,
  DEV_TENANT_KEY_PEPPER,
  assertEnterpriseConfig,
  enterpriseConfigIssues,
  isExplicitLocalDevelopment,
  isStrictSecurityMode,
  LOCAL_DEV_ENV,
} from "../src/services/enterprise-config.js";
import { resolveBillingWebhookSecret } from "../src/services/billing.js";
import { signAccessToken } from "../src/services/enterprise-auth.js";
import { createSession } from "../src/services/operator-sessions.js";
import { TenantStore } from "../src/services/tenant-store.js";
import { hashScanTarget } from "../src/services/scan-history-store.js";

const originalEnv = { ...process.env };

function withEnv(overrides: Record<string, string | undefined>): void {
  process.env = { ...originalEnv };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const STRICT_STAGING = {
  NODE_ENV: "staging",
  [LOCAL_DEV_ENV]: undefined,
  QTRUST_JWT_SECRET: undefined,
  QTRUST_KMS_MASTER_KEY: undefined,
  QTRUST_BILLING_WEBHOOK_SECRET: undefined,
  QTRUST_TENANT_KEY_PEPPER: undefined,
  QTRUST_SCAN_TARGET_PEPPER: undefined,
  QTRUST_TENANT_KEY_PEPPER_PREVIOUS: undefined,
} as const;

afterEach(() => {
  process.env = { ...originalEnv };
  vi.resetModules();
});

describe("QT-63 explicit local-development mode", () => {
  it("does not treat a non-production NODE_ENV as an implicit local opt-in", () => {
    for (const nodeEnv of [undefined, "development", "test", "staging"]) {
      const env = { NODE_ENV: nodeEnv } as NodeJS.ProcessEnv;
      expect(isExplicitLocalDevelopment(env)).toBe(false);
      expect(isStrictSecurityMode(env)).toBe(true);
    }
    expect(
      isExplicitLocalDevelopment({ NODE_ENV: "test", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      isExplicitLocalDevelopment({ NODE_ENV: "production", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      isStrictSecurityMode({ NODE_ENV: "production", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toBe(true);
  });

  it("requires real secrets in strict mode and exempts only explicit local dev", () => {
    expect(enterpriseConfigIssues({ NODE_ENV: "staging" } as NodeJS.ProcessEnv)).toHaveLength(3);
    expect(enterpriseConfigIssues({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toHaveLength(3);
    expect(enterpriseConfigIssues({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toHaveLength(3);
    expect(
      enterpriseConfigIssues({ NODE_ENV: "test", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toEqual([]);
    expect(
      enterpriseConfigIssues({ NODE_ENV: "production", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toHaveLength(3);
  });

  it("keeps absent purpose peppers compatible via the legacy JWT fallback, but fails closed on explicit short or placeholder values", () => {
    const production = {
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: "j".repeat(40),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
      QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
    } as NodeJS.ProcessEnv;
    // Existing deployments without the dedicated purpose peppers keep booting.
    expect(enterpriseConfigIssues(production)).toEqual([]);
    expect(enterpriseConfigIssues({ ...production, NODE_ENV: "staging" })).toEqual([]);

    // Explicitly configured but too-short values are misconfiguration.
    expect(
      enterpriseConfigIssues({
        ...production,
        QTRUST_TENANT_KEY_PEPPER: "too-short",
        QTRUST_SCAN_TARGET_PEPPER: "also-short",
      } as NodeJS.ProcessEnv),
    ).toEqual([
      expect.stringContaining("QTRUST_TENANT_KEY_PEPPER must be at least 16 characters"),
      expect.stringContaining("QTRUST_SCAN_TARGET_PEPPER must be at least 16 characters"),
    ]);

    // Known development placeholders are never accepted outside explicit local dev.
    expect(
      enterpriseConfigIssues({
        ...production,
        QTRUST_TENANT_KEY_PEPPER: DEV_TENANT_KEY_PEPPER,
        QTRUST_SCAN_TARGET_PEPPER: DEV_SCAN_TARGET_PEPPER,
      } as NodeJS.ProcessEnv),
    ).toEqual([
      expect.stringContaining(
        "QTRUST_TENANT_KEY_PEPPER must not use the known development placeholder",
      ),
      expect.stringContaining(
        "QTRUST_SCAN_TARGET_PEPPER must not use the known development placeholder",
      ),
    ]);
  });

  it("rejects every known development secret outside local development", () => {
    const issues = enterpriseConfigIssues({
      NODE_ENV: "staging",
      QTRUST_JWT_SECRET: DEV_JWT_SECRET,
      QTRUST_KMS_MASTER_KEY: DEV_KMS_MASTER_KEY,
      QTRUST_BILLING_WEBHOOK_SECRET: DEV_BILLING_WEBHOOK_SECRET,
      QTRUST_TENANT_KEY_PEPPER: DEV_TENANT_KEY_PEPPER,
      QTRUST_SCAN_TARGET_PEPPER: DEV_SCAN_TARGET_PEPPER,
    } as NodeJS.ProcessEnv);

    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining("QTRUST_JWT_SECRET must not use the known development placeholder"),
        expect.stringContaining("QTRUST_KMS_MASTER_KEY must not use the known development seed"),
        expect.stringContaining(
          "QTRUST_BILLING_WEBHOOK_SECRET must not use the known development placeholder",
        ),
        expect.stringContaining(
          "QTRUST_TENANT_KEY_PEPPER must not use the known development placeholder",
        ),
        expect.stringContaining(
          "QTRUST_SCAN_TARGET_PEPPER must not use the known development placeholder",
        ),
      ]),
    );
    expect(() => assertEnterpriseConfig({ NODE_ENV: "staging" } as NodeJS.ProcessEnv)).toThrow(
      /Enterprise SaaS configuration invalid/,
    );
  });

  it("refuses to sign enterprise JWTs without explicit local development", () => {
    withEnv(STRICT_STAGING);
    expect(() =>
      signAccessToken({ userId: "u1", email: "u@example.com", orgId: "org-1", role: "owner" }),
    ).toThrow(/QTRUST_JWT_SECRET/);

    withEnv({ ...STRICT_STAGING, QTRUST_JWT_SECRET: DEV_JWT_SECRET });
    expect(() =>
      signAccessToken({ userId: "u1", email: "u@example.com", orgId: "org-1", role: "owner" }),
    ).toThrow(/known development placeholder/);

    withEnv({ NODE_ENV: "test", [LOCAL_DEV_ENV]: "1", QTRUST_JWT_SECRET: undefined });
    expect(
      signAccessToken({ userId: "u1", email: "u@example.com", orgId: "org-1", role: "owner" }).token,
    ).toContain(".");
  });

  it("requires a real billing webhook secret outside local development", () => {
    expect(() =>
      resolveBillingWebhookSecret({ NODE_ENV: "staging" } as NodeJS.ProcessEnv),
    ).toThrow(/QTRUST_BILLING_WEBHOOK_SECRET/);
    expect(
      resolveBillingWebhookSecret({
        NODE_ENV: "test",
        [LOCAL_DEV_ENV]: "1",
      } as NodeJS.ProcessEnv),
    ).toBe(DEV_BILLING_WEBHOOK_SECRET);
    expect(() =>
      resolveBillingWebhookSecret({
        NODE_ENV: "staging",
        QTRUST_BILLING_WEBHOOK_SECRET: DEV_BILLING_WEBHOOK_SECRET,
      } as NodeJS.ProcessEnv),
    ).toThrow(/known development placeholder/);
    expect(
      resolveBillingWebhookSecret({
        NODE_ENV: "staging",
        QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
      } as NodeJS.ProcessEnv),
    ).toBe("b".repeat(32));
  });

  it("refuses to construct the KMS outside local development without a real master key", async () => {
    withEnv(STRICT_STAGING);
    vi.resetModules();
    await expect(import("../src/services/kms-provider.js")).rejects.toThrow(
      /QTRUST_KMS_MASTER_KEY/,
    );

    withEnv({
      ...STRICT_STAGING,
      QTRUST_KMS_MASTER_KEY: DEV_KMS_MASTER_KEY,
    });
    vi.resetModules();
    await expect(import("../src/services/kms-provider.js")).rejects.toThrow(
      /known development seed/,
    );
  });

  it("keeps the explicit local-development KMS fallback and accepts a real strict-mode key", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qtrust-qt63-kms-"));
    try {
      withEnv({
        NODE_ENV: "test",
        [LOCAL_DEV_ENV]: "1",
        QTRUST_KMS_MASTER_KEY: undefined,
        QTRUST_KMS_STATE_PATH: path.join(dir, "dev-state.json"),
      });
      vi.resetModules();
      const dev = await import("../src/services/kms-provider.js");
      expect((await dev.kmsManager.listKeys()).length).toBeGreaterThan(0);

      withEnv({
        ...STRICT_STAGING,
        QTRUST_KMS_MASTER_KEY: "a".repeat(64),
        QTRUST_KMS_STATE_PATH: path.join(dir, "strict-state.json"),
      });
      vi.resetModules();
      const strict = await import("../src/services/kms-provider.js");
      expect((await strict.kmsManager.listKeys()).length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses tenant API-key derivation outside local development without key material", () => {
    withEnv(STRICT_STAGING);
    const store = new TenantStore();
    const params = { orgId: "org-1", name: "qt63", scopes: [], createdBy: "u1" };
    expect(() => store.createTenantApiKey(params)).toThrow(/QTRUST_TENANT_KEY_PEPPER/);

    withEnv(STRICT_STAGING);
    process.env.QTRUST_TENANT_KEY_PEPPER = DEV_TENANT_KEY_PEPPER;
    expect(() => store.createTenantApiKey(params)).toThrow(/known development placeholder/);

    // Pre-existing strict/production deployments without the dedicated pepper
    // keep deriving digests with the legacy effective JWT pepper.
    const legacyJwt = "qt63-legacy-tenant-jwt-pepper-0123456789";
    withEnv({
      ...STRICT_STAGING,
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: legacyJwt,
    });
    const legacyKey = store.createTenantApiKey({ ...params, name: "qt63-legacy" });
    expect(legacyKey.record.keyHash).toBe(
      // API keys are 256-bit random secrets, not user passwords; the expected
      // digest is the same keyed HMAC-SHA256 used by the store.
      // codeql[js/insufficient-password-hash]
      createHmac("sha256", process.env.QTRUST_JWT_SECRET!)
        .update(legacyKey.plaintextKey)
        .digest("hex"),
    );

    // An explicit short purpose pepper fails closed instead of silently
    // falling back to the legacy JWT secret.
    withEnv({
      ...STRICT_STAGING,
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: legacyJwt,
      QTRUST_TENANT_KEY_PEPPER: "too-short",
    });
    expect(() => store.createTenantApiKey({ ...params, name: "qt63-short" })).toThrow(
      /at least 16 characters/,
    );

    // The known dev JWT placeholder is not a valid legacy fallback in strict mode.
    withEnv({
      ...STRICT_STAGING,
      NODE_ENV: "production",
      QTRUST_JWT_SECRET: DEV_JWT_SECRET,
    });
    expect(() => store.createTenantApiKey({ ...params, name: "qt63-dev-jwt" })).toThrow(
      /known development placeholder/,
    );

    withEnv({
      NODE_ENV: "test",
      [LOCAL_DEV_ENV]: "1",
      QTRUST_TENANT_KEY_PEPPER: undefined,
      QTRUST_JWT_SECRET: undefined,
    });
    expect(store.createTenantApiKey(params).plaintextKey).toMatch(/^qt_ent_/);
  });

  it("refuses shared operator sessions outside local development when Redis is absent", async () => {
    withEnv({
      ...STRICT_STAGING,
      QTRUST_REDIS_URL: undefined,
      REDIS_URL: undefined,
    });
    expect(await createSession("qt63-strict-session")).toBeNull();

    withEnv({
      NODE_ENV: "test",
      [LOCAL_DEV_ENV]: "1",
      QTRUST_REDIS_URL: undefined,
      REDIS_URL: undefined,
    });
    expect(await createSession("qt63-local-session")).not.toBeNull();
  });

  it("accepts absent scan-target pepper via the legacy fallback and keeps the dev fallback local-only", () => {
    withEnv(STRICT_STAGING);
    expect(() => hashScanTarget("/repo/example")).toThrow(/QTRUST_SCAN_TARGET_PEPPER/);

    withEnv({ ...STRICT_STAGING, QTRUST_SCAN_TARGET_PEPPER: DEV_SCAN_TARGET_PEPPER });
    expect(() => hashScanTarget("/repo/example")).toThrow(/known development placeholder/);

    // Legacy fallback: strict staging keeps the historical JWT-derived labels.
    const legacyJwt = "qt63-legacy-scan-jwt-pepper-0123456789";
    withEnv({ ...STRICT_STAGING, QTRUST_JWT_SECRET: legacyJwt });
    const legacyLabel = hashScanTarget("/repo/example");
    expect(legacyLabel).toBe(
      // API keys are 256-bit random secrets, not user passwords; the expected
      // scan-target label is the same keyed HMAC-SHA256 used by the store.
      // codeql[js/insufficient-password-hash]
      createHmac("sha256", process.env.QTRUST_JWT_SECRET!)
        .update("/repo/example")
        .digest("hex")
        .slice(0, 16),
    );

    // Compatible cutover: pin the dedicated pepper to the previous effective
    // value before rotating the JWT secret; labels stay continuous.
    withEnv({
      ...STRICT_STAGING,
      QTRUST_JWT_SECRET: "qt63-rotated-scan-jwt-0123456789",
      QTRUST_SCAN_TARGET_PEPPER: legacyJwt,
    });
    expect(hashScanTarget("/repo/example")).toBe(legacyLabel);

    // Explicit short value fails closed instead of falling back.
    withEnv({
      ...STRICT_STAGING,
      QTRUST_JWT_SECRET: legacyJwt,
      QTRUST_SCAN_TARGET_PEPPER: "too-short",
    });
    expect(() => hashScanTarget("/repo/example")).toThrow(/at least 16 characters/);

    // Legitimately configured scan pepper outside local dev still works.
    withEnv({ ...STRICT_STAGING, QTRUST_SCAN_TARGET_PEPPER: "scan-pepper-real-0123456789" });
    expect(hashScanTarget("/repo/example")).toMatch(/^[0-9a-f]{16}$/);

    withEnv({
      NODE_ENV: "test",
      [LOCAL_DEV_ENV]: "1",
      QTRUST_SCAN_TARGET_PEPPER: undefined,
      QTRUST_JWT_SECRET: undefined,
    });
    expect(hashScanTarget("/repo/example")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("starts strict staging without Redis (shared sessions fail closed) and explicit local demo without secrets", async () => {
    const kmsDir = mkdtempSync(path.join(tmpdir(), "qtrust-qt63-kms-"));
    try {
    withEnv({
      ...STRICT_STAGING,
      NODE_ENV: "staging",
      [LOCAL_DEV_ENV]: undefined,
      QTRUST_JWT_SECRET: "j".repeat(32),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
      QTRUST_KMS_STATE_PATH: path.join(kmsDir, "strict-state.json"),
      QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
      QTRUST_TENANT_KEY_PEPPER: "t".repeat(32),
      QTRUST_SCAN_TARGET_PEPPER: "s".repeat(32),
      QTRUST_REDIS_URL: undefined,
      REDIS_URL: undefined,
      QTRUST_STANDALONE: "0",
      QTRUST_SERVERLESS: "1",
      QTRUST_RATE_LIMIT_MAX: "0",
      QTRUST_CORS_ORIGINS: "https://app.example",
    });
    vi.resetModules();
    const strictServer = await import("../src/server.js");
    const strictApp = await strictServer.buildServer();
    try {
      const res = await strictApp.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
      expect(await createSession("qt63-strict-server-session")).toBeNull();
    } finally {
      await strictApp.close();
    }

    // Combined mode: strict staging without Redis AND without the optional
    // purpose peppers (legacy JWT-derived effective pepper fallback).
    withEnv({
      ...STRICT_STAGING,
      NODE_ENV: "staging",
      QTRUST_JWT_SECRET: "j".repeat(32),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
      QTRUST_KMS_STATE_PATH: path.join(kmsDir, "strict-legacy-state.json"),
      QTRUST_BILLING_WEBHOOK_SECRET: "b".repeat(32),
      QTRUST_TENANT_KEY_PEPPER: undefined,
      QTRUST_SCAN_TARGET_PEPPER: undefined,
      QTRUST_TENANT_KEY_PEPPER_PREVIOUS: undefined,
      QTRUST_REDIS_URL: undefined,
      REDIS_URL: undefined,
      QTRUST_STANDALONE: "0",
      QTRUST_SERVERLESS: "1",
      QTRUST_RATE_LIMIT_MAX: "0",
      QTRUST_CORS_ORIGINS: "https://app.example",
    });
    expect(() => assertEnterpriseConfig()).not.toThrow();
    expect(hashScanTarget("/repo/example")).toBe(
      createHmac("sha256", "j".repeat(32)).update("/repo/example").digest("hex").slice(0, 16),
    );
    expect(await createSession("qt63-strict-legacy-server-session")).toBeNull();
    vi.resetModules();
    const legacyServer = await import("../src/server.js");
    const legacyApp = await legacyServer.buildServer();
    try {
      const res = await legacyApp.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
    } finally {
      await legacyApp.close();
    }

    withEnv({
      NODE_ENV: "test",
      [LOCAL_DEV_ENV]: "1",
      QTRUST_JWT_SECRET: undefined,
      QTRUST_KMS_MASTER_KEY: undefined,
      QTRUST_BILLING_WEBHOOK_SECRET: undefined,
      QTRUST_TENANT_KEY_PEPPER: undefined,
      QTRUST_SCAN_TARGET_PEPPER: undefined,
      QTRUST_REDIS_URL: undefined,
      REDIS_URL: undefined,
      QTRUST_STANDALONE: "0",
      QTRUST_SERVERLESS: "1",
      QTRUST_RATE_LIMIT_MAX: "0",
      QTRUST_CORS_ORIGINS: undefined,
      QTRUST_KMS_STATE_PATH: path.join(kmsDir, "local-state.json"),
    });
    vi.resetModules();
    const localServer = await import("../src/server.js");
    const localApp = await localServer.buildServer();
    try {
      const res = await localApp.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
    } finally {
      await localApp.close();
    }
    } finally {
      rmSync(kmsDir, { recursive: true, force: true });
    }
  });
});
