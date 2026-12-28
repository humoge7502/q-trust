import { afterEach, describe, expect, it, vi } from "vitest";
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
    expect(enterpriseConfigIssues({ NODE_ENV: "staging" } as NodeJS.ProcessEnv)).toHaveLength(5);
    expect(enterpriseConfigIssues({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toHaveLength(5);
    expect(enterpriseConfigIssues({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toHaveLength(5);
    expect(
      enterpriseConfigIssues({ NODE_ENV: "test", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toEqual([]);
    expect(
      enterpriseConfigIssues({ NODE_ENV: "production", [LOCAL_DEV_ENV]: "1" } as NodeJS.ProcessEnv),
    ).toHaveLength(5);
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
      expect(dev.kmsManager.listKeys().length).toBeGreaterThan(0);

      withEnv({
        ...STRICT_STAGING,
        QTRUST_KMS_MASTER_KEY: "a".repeat(64),
        QTRUST_KMS_STATE_PATH: path.join(dir, "strict-state.json"),
      });
      vi.resetModules();
      const strict = await import("../src/services/kms-provider.js");
      expect(strict.kmsManager.listKeys().length).toBeGreaterThan(0);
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

  it("requires a dedicated scan-target pepper outside local dev and keeps the dev fallback local-only", () => {
    withEnv(STRICT_STAGING);
    expect(() => hashScanTarget("/repo/example")).toThrow(/QTRUST_SCAN_TARGET_PEPPER/);

    withEnv({ ...STRICT_STAGING, QTRUST_SCAN_TARGET_PEPPER: DEV_SCAN_TARGET_PEPPER });
    expect(() => hashScanTarget("/repo/example")).toThrow(/known development placeholder/);

    withEnv({
      NODE_ENV: "test",
      [LOCAL_DEV_ENV]: "1",
      QTRUST_SCAN_TARGET_PEPPER: undefined,
      QTRUST_JWT_SECRET: undefined,
    });
    expect(hashScanTarget("/repo/example")).toMatch(/^[0-9a-f]{16}$/);

    withEnv({ ...STRICT_STAGING, QTRUST_SCAN_TARGET_PEPPER: "scan-pepper-real-0123456789" });
    expect(hashScanTarget("/repo/example")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("starts strict staging without Redis (shared sessions fail closed) and explicit local demo without secrets", async () => {
    withEnv({
      ...STRICT_STAGING,
      NODE_ENV: "staging",
      [LOCAL_DEV_ENV]: undefined,
      QTRUST_JWT_SECRET: "j".repeat(32),
      QTRUST_KMS_MASTER_KEY: "a".repeat(64),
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
  });
});
