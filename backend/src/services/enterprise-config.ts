/**
 * Fail-closed security configuration for the enterprise SaaS layer.
 *
 * Deployments must inject real secrets and get fail-closed shared-state
 * behaviour by default. The development fallbacks in enterprise-auth /
 * billing / kms-provider / tenant-store / auth are reachable only when the
 * process explicitly opts into disposable local development with
 * ``QTRUST_LOCAL_DEV=1``. A non-production NODE_ENV is not an opt-in, and
 * NODE_ENV=production can never opt in.
 */
import { createHash } from "node:crypto";

/** Explicit opt-in for a disposable local process. */
export const LOCAL_DEV_ENV = "QTRUST_LOCAL_DEV";

/** Public placeholders used only by explicit local development. */
export const DEV_JWT_SECRET = "qtrust-enterprise-dev-jwt-secret-change-in-prod-v1";
export const DEV_BILLING_WEBHOOK_SECRET = "qtrust-dev-billing-webhook-secret";
export const DEV_TENANT_KEY_PEPPER = "qtrust-tenant-key-pepper-dev-only";
export const DEV_SCAN_TARGET_PEPPER = "qtrust-scan-target-pepper-dev-only";
export const DEV_KMS_MASTER_KEY = createHash("sha256")
  .update("qtrust-enterprise-kms-dev-v1")
  .digest("hex");

export function isExplicitLocalDevelopment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.NODE_ENV !== "production" && env[LOCAL_DEV_ENV] === "1";
}

/**
 * True unless the process explicitly opted into local development. This is
 * the condition for requiring real secrets and for failing closed on shared
 * state/revocation/session backends; a bare NODE_ENV=staging/test/development
 * does not make a deployment local.
 */
export function isStrictSecurityMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return !isExplicitLocalDevelopment(env);
}

export function enterpriseConfigIssues(env: NodeJS.ProcessEnv = process.env): string[] {
  if (isExplicitLocalDevelopment(env)) return [];
  const issues: string[] = [];

  const jwt = env.QTRUST_JWT_SECRET?.trim() ?? "";
  if (jwt.length < 32) {
    issues.push(
      `QTRUST_JWT_SECRET must be set to at least 32 characters outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
    );
  } else if (jwt === DEV_JWT_SECRET) {
    issues.push("QTRUST_JWT_SECRET must not use the known development placeholder");
  }

  const kms = env.QTRUST_KMS_MASTER_KEY?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(kms)) {
    issues.push(
      `QTRUST_KMS_MASTER_KEY must be set to a 64-character hex (32-byte) key outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
    );
  } else if (kms.toLowerCase() === DEV_KMS_MASTER_KEY) {
    issues.push("QTRUST_KMS_MASTER_KEY must not use the known development seed");
  }

  const webhook = env.QTRUST_BILLING_WEBHOOK_SECRET?.trim() ?? "";
  if (webhook.length < 16) {
    issues.push(
      `QTRUST_BILLING_WEBHOOK_SECRET must be set to at least 16 characters outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
    );
  } else if (webhook === DEV_BILLING_WEBHOOK_SECRET) {
    issues.push("QTRUST_BILLING_WEBHOOK_SECRET must not use the known development placeholder");
  }

  // QT-90 + QT-63: purpose-scoped peppers are separate from the JWT secret so
  // rotating one credential class does not invalidate another. They remain
  // optional for upgrading existing deployments: when absent, both stores fall
  // back to the previous effective pepper (QTRUST_JWT_SECRET), preserving
  // pre-existing tenant-key digests and scan-target labels. A value that is
  // explicitly set but too short is a misconfiguration and fails closed; known
  // development placeholders are only permitted under explicit local dev.
  const tenantPepper = env.QTRUST_TENANT_KEY_PEPPER?.trim() ?? "";
  if (tenantPepper.length > 0 && tenantPepper.length < 16) {
    issues.push("QTRUST_TENANT_KEY_PEPPER must be at least 16 characters when set");
  } else if (tenantPepper === DEV_TENANT_KEY_PEPPER) {
    issues.push("QTRUST_TENANT_KEY_PEPPER must not use the known development placeholder");
  }
  const scanPepper = env.QTRUST_SCAN_TARGET_PEPPER?.trim() ?? "";
  if (scanPepper.length > 0 && scanPepper.length < 16) {
    issues.push("QTRUST_SCAN_TARGET_PEPPER must be at least 16 characters when set");
  } else if (scanPepper === DEV_SCAN_TARGET_PEPPER) {
    issues.push("QTRUST_SCAN_TARGET_PEPPER must not use the known development placeholder");
  }
  for (const previous of (env.QTRUST_TENANT_KEY_PEPPER_PREVIOUS ?? "").split(",")) {
    const trimmed = previous.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length < 16) {
      issues.push("QTRUST_TENANT_KEY_PEPPER_PREVIOUS entries must be at least 16 characters when set");
    } else if (trimmed === DEV_TENANT_KEY_PEPPER) {
      issues.push("QTRUST_TENANT_KEY_PEPPER_PREVIOUS must not use the known development placeholder");
    }
  }

  // QT-90: purpose-scoped peppers are separate from the JWT secret so that
  // rotating one credential class does not invalidate another. They are
  // optional on upgrade: when absent, the stores fall back to the previous
  // effective pepper (QTRUST_JWT_SECRET), preserving pre-existing tenant-key
  // digests and scan-target labels. A value that is explicitly set but too
  // short is a misconfiguration and still fails closed.
  const tenantPepper = env.QTRUST_TENANT_KEY_PEPPER?.trim() ?? "";
  if (tenantPepper.length > 0 && tenantPepper.length < 16) {
    issues.push("QTRUST_TENANT_KEY_PEPPER must be at least 16 characters when set in production");
  }
  const scanPepper = env.QTRUST_SCAN_TARGET_PEPPER?.trim() ?? "";
  if (scanPepper.length > 0 && scanPepper.length < 16) {
    issues.push("QTRUST_SCAN_TARGET_PEPPER must be at least 16 characters when set in production");
  }

  return issues;
}

export function assertEnterpriseConfig(env: NodeJS.ProcessEnv = process.env): void {
  const issues = enterpriseConfigIssues(env);
  if (issues.length > 0) {
    throw new Error(`Enterprise SaaS configuration invalid:\n - ${issues.join("\n - ")}`);
  }
}
