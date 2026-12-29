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

  const stripeWebhook = env.QTRUST_STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  if (stripeWebhook.length > 0 && stripeWebhook.length < 16) {
    issues.push("QTRUST_STRIPE_WEBHOOK_SECRET must be at least 16 characters when configured");
  }
  if (webhook.length >= 16 && stripeWebhook.length > 0 && webhook === stripeWebhook) {
    issues.push(
      "QTRUST_STRIPE_WEBHOOK_SECRET must be different from QTRUST_BILLING_WEBHOOK_SECRET",
    );
  }
  if (
    env.QTRUST_BILLING_PROVIDER?.trim().toLowerCase() === "stripe" &&
    stripeWebhook.length < 16
  ) {
    issues.push(
      "QTRUST_STRIPE_WEBHOOK_SECRET must be set to at least 16 characters when QTRUST_BILLING_PROVIDER=stripe",
    );
  }

  return issues;
}

export function assertEnterpriseConfig(env: NodeJS.ProcessEnv = process.env): void {
  const issues = enterpriseConfigIssues(env);
  if (issues.length > 0) {
    throw new Error(`Enterprise SaaS configuration invalid:\n - ${issues.join("\n - ")}`);
  }
}
