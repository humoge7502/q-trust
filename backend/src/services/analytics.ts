/**
 * Launch checklist §3 — product analytics events.
 *
 * Privacy-safe by construction: each event declares an allowlist of scalar
 * properties; anything else (emails, source code, tokens, headers) is dropped
 * before a structured log line is emitted. No third-party analytics SDK or
 * network call is involved.
 */

export type AnalyticsEvent =
  | "signup_started"
  | "workspace_created"
  | "login_succeeded"
  | "login_failed"
  | "dependency_scan_completed"
  | "readiness_report_generated"
  | "migration_plan_exported"
  | "ai_assist_requested"
  | "checkout_started"
  | "checkout_pending"
  | "subscription_activated"
  | "audit_chain_verified"
  | "kms_sign_verified"
  | "quota_exceeded";

type Scalar = string | number | boolean | null;

const ALLOWED_PROPS: Record<AnalyticsEvent, ReadonlyArray<string>> = {
  signup_started: ["source"],
  workspace_created: ["plan_tier", "has_initial_project"],
  login_succeeded: ["role"],
  login_failed: ["reason"],
  dependency_scan_completed: [
    "ecosystems_count",
    "crypto_dep_count",
    "quantum_vulnerable_count",
    "duration_ms",
  ],
  readiness_report_generated: ["asset_count", "readiness_bucket", "horizon_years"],
  migration_plan_exported: ["format", "asset_count"],
  ai_assist_requested: ["language", "detector_engine", "inference_ran", "duration_ms"],
  checkout_started: ["target_plan", "billing_cycle", "provider_configured"],
  checkout_pending: ["target_plan", "billing_cycle", "provider_configured"],
  subscription_activated: ["plan_tier", "billing_cycle"],
  audit_chain_verified: ["verified", "entry_count"],
  kms_sign_verified: ["valid", "key_known"],
  quota_exceeded: ["resource", "plan_tier"],
};

export type AnalyticsProps = Record<string, unknown>;

/** Keep only allowlisted scalar properties; strings are length-capped. */
export function sanitizeAnalyticsProps(
  event: AnalyticsEvent,
  props: AnalyticsProps | undefined,
): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  const allowed = ALLOWED_PROPS[event] ?? [];
  for (const key of allowed) {
    const value = props?.[key];
    if (typeof value === "string") out[key] = value.slice(0, 120);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean" || value === null) out[key] = value;
  }
  return out;
}

export interface AnalyticsLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
}

/** Emit a structured, allowlisted analytics log line (no-op without logger). */
export function trackAnalytics(
  logger: AnalyticsLogger | undefined,
  event: AnalyticsEvent,
  props?: AnalyticsProps,
): void {
  if (!logger || typeof logger.info !== "function") return;
  logger.info({ analytics: { event, ...sanitizeAnalyticsProps(event, props) } }, "analytics.event");
}
