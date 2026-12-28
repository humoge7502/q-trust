/**
 * Fail-closed production configuration checks for the enterprise SaaS layer.
 *
 * Production deployments must inject real secrets via the environment; the
 * development fallbacks in enterprise-auth / billing / kms-provider must never
 * be reachable when NODE_ENV=production.
 */
export function enterpriseConfigIssues(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_ENV !== "production") return [];
  const issues: string[] = [];

  const jwt = env.QTRUST_JWT_SECRET?.trim() ?? "";
  if (jwt.length < 32) {
    issues.push("QTRUST_JWT_SECRET must be set to at least 32 characters in production");
  }

  const kms = env.QTRUST_KMS_MASTER_KEY?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(kms)) {
    issues.push("QTRUST_KMS_MASTER_KEY must be set to a 64-character hex (32-byte) key in production");
  }

  const webhook = env.QTRUST_BILLING_WEBHOOK_SECRET?.trim() ?? "";
  if (webhook.length < 16) {
    issues.push("QTRUST_BILLING_WEBHOOK_SECRET must be set to at least 16 characters in production");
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
