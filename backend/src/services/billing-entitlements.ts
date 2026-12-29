import type { PlanTier, SubscriptionRecord } from "./tenant-store.js";

/**
 * Pure plan/quota entitlement rules shared by the billing service and the
 * authoritative tenant store (which re-checks seat quotas inside locked
 * invitation-acceptance transactions without importing the billing service).
 */

export interface PlanDefinition {
  tier: PlanTier;
  name: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number;
  limits: {
    maxProjects: number;
    maxAssetsPerOrg: number;
    maxSeats: number;
    monthlyScans: number;
    monthlyAiQueries: number;
    monthlyReports: number;
  };
  features: string[];
  /** True only when the tier can actually be bought right now (free = yes). */
  purchasable: boolean;
  purchaseNote: string;
}

export const PLAN_CATALOG: Record<PlanTier, PlanDefinition> = {
  free: {
    tier: "free",
    name: "Developer Free",
    monthlyPriceUsd: 0,
    annualPriceUsd: 0,
    limits: {
      maxProjects: 2,
      maxAssetsPerOrg: 50,
      maxSeats: 2,
      monthlyScans: 25,
      monthlyAiQueries: 50,
      monthlyReports: 5,
    },
    features: [
      "Dependency discovery (npm, PyPI, Go, Cargo, Maven)",
      "Cryptographic algorithm identification & NIST PQC mapping",
      "Post-quantum readiness scorecard",
      "Tamper-evident audit log",
    ],
    purchasable: true,
    purchaseNote: "Free tier — self-serve onboarding available immediately.",
  },
  pro: {
    tier: "pro",
    name: "Security Pro",
    monthlyPriceUsd: 299,
    annualPriceUsd: 2990,
    limits: {
      maxProjects: 25,
      maxAssetsPerOrg: 2500,
      maxSeats: 15,
      monthlyScans: 1000,
      monthlyAiQueries: 2500,
      monthlyReports: 100,
    },
    features: [
      "Everything in Developer Free",
      "CodeBERTa v4 AI vulnerability classification & code-level migration assist (ML-alone ~0.9047 F1)",
      "Role-Based Access Control (Owner, Admin, Security Engineer, Analyst, Auditor, Viewer)",
      "Per-tenant KMS key ring with Hybrid Ed25519 + ML-DSA-65 (FIPS 204) attestation signing",
      "Readiness & gap-analysis dashboards (NIST IR 8547, CNSA 2.0, NIST SP 800-131A, DORA heuristic mapping — not a legal compliance determination)",
    ],
    purchasable: false,
    purchaseNote:
      "Indicative price only — not purchasable. The published commercial offer is the assurance-led model on /pricing; paid subscription activation requires an owner-approved pricing decision and configured payment provider.",
  },
  enterprise: {
    tier: "enterprise",
    name: "Enterprise PQC",
    monthlyPriceUsd: 1499,
    annualPriceUsd: 14990,
    limits: {
      maxProjects: 500,
      maxAssetsPerOrg: 100000,
      maxSeats: 250,
      monthlyScans: 50000,
      monthlyAiQueries: 100000,
      monthlyReports: 5000,
    },
    features: [
      "Everything in Security Pro",
      "Per-tenant Postgres snapshot persistence when a database is configured (single-writer snapshot; per-table RLS CRUD is not yet the runtime path)",
      "Per-tenant versioned KMS key rotation (HSM/custom KMS integration not included)",
      "Executive readiness reports",
      "Scoped tenant API keys and org-scoped programmatic access via tenant keys or enterprise JWTs (refresh-token sessions, org-scoped relay/write routes)",
    ],
    purchasable: false,
    purchaseNote:
      "Indicative price only — not purchasable. The published commercial offer is the assurance-led model on /pricing; paid subscription activation requires an owner-approved pricing decision and configured payment provider.",
  },
};

export type EntitlementReason =
  | "active"
  | "trialing"
  | "past_due_grace"
  | "period_expired"
  | "period_not_started"
  | "invalid_period"
  | "inactive"
  | "canceled"
  | "no_subscription";

export interface SubscriptionEntitlement {
  planTier: PlanTier;
  reason: EntitlementReason;
  effectiveThrough: string | null;
}

export function billingGraceDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.QTRUST_BILLING_GRACE_DAYS);
  return Number.isFinite(raw) && raw >= 0 ? Math.min(365, Math.floor(raw)) : 7;
}

/**
 * QT-101: turn the stored provider subscription into an effective entitlement.
 * Active/trialing plans end at currentPeriodEnd; past_due gets an explicit
 * grace window after period end; canceled/expired subscriptions fall back to
 * free. A future or malformed period grants nothing, as does any provider
 * status other than active/trialing/past_due. Annual vs monthly is governed
 * by the stored period boundaries.
 */
export function effectiveSubscriptionEntitlement(
  subscription: SubscriptionRecord | null,
  now: number = Date.now(),
  graceDays: number = billingGraceDays(),
): SubscriptionEntitlement {
  if (!subscription) {
    return { planTier: "free", reason: "no_subscription", effectiveThrough: null };
  }
  if (subscription.status === "canceled") {
    return { planTier: "free", reason: "canceled", effectiveThrough: null };
  }
  if (
    subscription.status !== "active" &&
    subscription.status !== "trialing" &&
    subscription.status !== "past_due"
  ) {
    return { planTier: "free", reason: "inactive", effectiveThrough: null };
  }
  const periodStart = Date.parse(subscription.currentPeriodStart);
  const periodEnd = Date.parse(subscription.currentPeriodEnd);
  if (
    !Number.isFinite(periodStart) ||
    !Number.isFinite(periodEnd) ||
    periodEnd < periodStart
  ) {
    return { planTier: "free", reason: "invalid_period", effectiveThrough: null };
  }
  if (now < periodStart) {
    return { planTier: "free", reason: "period_not_started", effectiveThrough: null };
  }
  if (subscription.status === "past_due") {
    const graceThrough = periodEnd + graceDays * 86_400_000;
    if (now <= graceThrough) {
      return {
        planTier: subscription.planTier,
        reason: "past_due_grace",
        effectiveThrough: new Date(graceThrough).toISOString(),
      };
    }
    return {
      planTier: "free",
      reason: "period_expired",
      effectiveThrough: new Date(graceThrough).toISOString(),
    };
  }
  if (now > periodEnd) {
    return {
      planTier: "free",
      reason: "period_expired",
      effectiveThrough: subscription.currentPeriodEnd,
    };
  }
  return {
    planTier: subscription.planTier,
    reason: subscription.status === "trialing" ? "trialing" : "active",
    effectiveThrough: subscription.currentPeriodEnd,
  };
}

/** QT-86: effective seat quota (tier + limit) from a stored subscription. */
export function effectiveSeatQuota(
  subscription: SubscriptionRecord | null,
  now: number = Date.now(),
  graceDays: number = billingGraceDays(),
): { planTier: PlanTier; limit: number } {
  const planTier = effectiveSubscriptionEntitlement(subscription, now, graceDays).planTier;
  return { planTier, limit: PLAN_CATALOG[planTier].limits.maxSeats };
}
