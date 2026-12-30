/**
 * QT-76: validate runtime configuration before the server serves traffic.
 *
 * Enterprise secrets are validated by enterpriseConfigIssues(); this module
 * covers the remaining deployment-shaping knobs (limits, indexer block,
 * billing provider, RPC URLs, port) whose malformed values previously failed
 * only when a request or background worker touched them.
 */

function integerIssue(
  env: NodeJS.ProcessEnv,
  issues: string[],
  name: string,
  min: number,
  max: number,
): void {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return;
  if (!/^\d+$/.test(raw.trim())) {
    issues.push(`${name} must be an integer between ${min} and ${max}`);
    return;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    issues.push(`${name} must be an integer between ${min} and ${max}`);
  }
}

function validateUrl(name: string, value: string, production: boolean, issues: string[]): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    issues.push(`${name} must contain valid http(s) URLs`);
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    issues.push(`${name} must contain valid http(s) URLs`);
    return;
  }
  if (production && parsed.protocol !== "https:") {
    issues.push(`${name} must use https:// in production`);
  }
}

function validateRpcUrl(
  value: string,
  name: string,
  production: boolean,
  issues: string[],
): void {
  validateUrl(name, value, production, issues);
}

export function runtimeConfigIssues(env: NodeJS.ProcessEnv = process.env): string[] {
  const issues: string[] = [];
  const production = env.NODE_ENV === "production";

  integerIssue(env, issues, "PORT", 1, 65535);
  integerIssue(env, issues, "QTRUST_RATE_LIMIT_MAX", 0, 1_000_000);
  integerIssue(env, issues, "QTRUST_INDEXER_FROM_BLOCK", 0, Number.MAX_SAFE_INTEGER);
  integerIssue(env, issues, "QTRUST_INDEXER_REORG_DEPTH", 1, 100_000);
  integerIssue(env, issues, "QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS", 1, 86_400_000);
  integerIssue(env, issues, "QTRUST_INDEXER_POLL_MS", 1, 86_400_000);
  integerIssue(env, issues, "QTRUST_INDEXER_LEASE_TTL_MS", 500, 300_000);
  integerIssue(env, issues, "QTRUST_INDEXER_HEARTBEAT_MS", 50, 100_000);
  integerIssue(env, issues, "QTRUST_INDEXER_FOLLOWER_RETRY_MS", 25, 60_000);

  const provider = env.QTRUST_BILLING_PROVIDER?.trim().toLowerCase();
  if (provider && provider !== "stripe") {
    issues.push("QTRUST_BILLING_PROVIDER must be 'stripe' when set");
  }

  const mainnet = env.QTRUST_USE_MAINNET;
  if (mainnet !== undefined && mainnet !== "true" && mainnet !== "false") {
    issues.push("QTRUST_USE_MAINNET must be 'true' or 'false' when set");
  }

  for (const name of ["QTRUST_BASE_SEPOLIA_RPC", "QTRUST_BASE_MAINNET_RPC"] as const) {
    const value = env[name]?.trim();
    if (value) validateRpcUrl(value, name, production, issues);
  }
  const pooled = env.QTRUST_RPC_URLS ?? "";
  for (const entry of pooled.split(",").map((value) => value.trim()).filter(Boolean)) {
    validateRpcUrl(entry, "QTRUST_RPC_URLS", production, issues);
  }

  // QT-86: recovery/verification tokens are bearer secrets delivered in the
  // webhook body; never allow cleartext transport in production.
  const emailWebhook = env.QTRUST_EMAIL_WEBHOOK_URL?.trim();
  if (emailWebhook) {
    validateUrl("QTRUST_EMAIL_WEBHOOK_URL", emailWebhook, production, issues);
  }

  return issues;
}

export function assertRuntimeConfig(env: NodeJS.ProcessEnv = process.env): void {
  const issues = runtimeConfigIssues(env);
  if (issues.length > 0) {
    throw new Error(`Runtime configuration invalid:\n - ${issues.join("\n - ")}`);
  }
}
