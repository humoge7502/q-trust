import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  currentPeriodKey,
  tenantStore,
  type PlanTier,
  type SubscriptionRecord,
  type UsageRecord,
} from "./tenant-store.js";
import { evaluatePostQuantumReadiness } from "./pqc-readiness.js";
import { hashPassword, signAccessToken } from "./enterprise-auth.js";

/**
 * Stage 6 — SaaS Commercialization Service.
 *
 * Implements:
 *  - Plan catalog & feature entitlements (Free, Pro, Enterprise)
 *  - Usage metering & quota enforcement
 *  - Self-serve customer onboarding (org + owner + starter project + subscription + JWT)
 *  - Billing checkout session creation & HMAC-SHA256 webhook verification
 *  - Executive Enterprise Report aggregating PQC readiness, migration progress,
 *    audit chain integrity, and subscription utilization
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
      "Tamper-evident audit log (30-day retention)",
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
      "Role-Based Access Control (Owner, Admin, Security Engineer, Auditor)",
      "Hybrid Ed25519 + ML-DSA-65 (FIPS 204) KMS attestation signing",
      "Readiness & gap-analysis dashboards (NIST IR 8547, CNSA 2.0, NIST SP 800-131A, DORA heuristic mapping — not a legal compliance determination)",
    ],
    purchasable: false,
    purchaseNote: "Not purchasable yet: no payment provider is integrated. Paid activation requires an owner-approved provider and a signed webhook.",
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
      "PostgreSQL snapshot persistence when a database is configured (normalized per-table RLS isolation planned)",
      "Durable versioned KMS key rotation (HSM/custom KMS integration planned)",
      "Executive readiness reports (SLA monitoring planned)",
      "Scoped automation API keys (webhook integrations available)",
    ],
    purchasable: false,
    purchaseNote: "Not purchasable yet: no payment provider is integrated, and persistence/SSO enterprise features are not complete.",
  },
};

export interface QuotaCheckResult {
  allowed: boolean;
  planTier: PlanTier;
  resource: string;
  used: number;
  limit: number;
  remaining: number;
}

export function checkResourceQuota(
  orgId: string,
  resource: "projects" | "assets" | "seats" | "scans" | "ai_queries" | "reports",
): QuotaCheckResult {
  const sub = tenantStore.getSubscription(orgId);
  const tier: PlanTier = sub?.planTier ?? "free";
  const limits = PLAN_CATALOG[tier].limits;
  const usage = tenantStore.getMonthlyUsage(orgId);

  let used = 0;
  let limit = 0;

  switch (resource) {
    case "projects":
      used = tenantStore.listProjects(orgId).length;
      limit = limits.maxProjects;
      break;
    case "assets":
      used = tenantStore.listAssets(orgId).length;
      limit = limits.maxAssetsPerOrg;
      break;
    case "seats":
      used = tenantStore.listOrgMembers(orgId).length;
      limit = limits.maxSeats;
      break;
    case "scans":
      used = usage.scans;
      limit = limits.monthlyScans;
      break;
    case "ai_queries":
      used = usage.ai_queries;
      limit = limits.monthlyAiQueries;
      break;
    case "reports":
      used = usage.reports;
      limit = limits.monthlyReports;
      break;
  }

  return {
    allowed: used < limit,
    planTier: tier,
    resource,
    used,
    limit,
    remaining: Math.max(0, limit - used),
  };
}

export function consumeMeteredUsage(
  orgId: string,
  metric: UsageRecord["metric"],
  quantity = 1,
): { allowed: boolean; quota?: QuotaCheckResult } {
  if (metric === "scans" || metric === "ai_queries" || metric === "reports") {
    const quota = checkResourceQuota(orgId, metric);
    if (!quota.allowed) {
      return { allowed: false, quota };
    }
  }
  tenantStore.recordUsage(orgId, metric, quantity);
  return { allowed: true };
}

export function getSubscriptionSummary(orgId: string): {
  subscription: SubscriptionRecord;
  plan: PlanDefinition;
  periodKey: string;
  usage: {
    projects: QuotaCheckResult;
    assets: QuotaCheckResult;
    seats: QuotaCheckResult;
    scans: QuotaCheckResult;
    ai_queries: QuotaCheckResult;
    reports: QuotaCheckResult;
  };
} | null {
  const subscription = tenantStore.getSubscription(orgId);
  if (!subscription) return null;
  return {
    subscription,
    plan: PLAN_CATALOG[subscription.planTier],
    periodKey: currentPeriodKey(),
    usage: {
      projects: checkResourceQuota(orgId, "projects"),
      assets: checkResourceQuota(orgId, "assets"),
      seats: checkResourceQuota(orgId, "seats"),
      scans: checkResourceQuota(orgId, "scans"),
      ai_queries: checkResourceQuota(orgId, "ai_queries"),
      reports: checkResourceQuota(orgId, "reports"),
    },
  };
}

/** Customer self-serve onboarding: creates Org, Owner User, Starter Project, Subscription, Audit Entry & JWT. */
export function onboardEnterpriseCustomer(params: {
  organizationName: string;
  ownerEmail: string;
  ownerName: string;
  password: string;
  planTier?: PlanTier;
  initialProjectName?: string;
}) {
  // Defense in depth: self-serve onboarding always starts on Free. Paid tiers
  // can only be activated by a verified billing webhook.
  const tier: PlanTier = "free";
  const org = tenantStore.createOrganization(params.organizationName, tier);
  const user = tenantStore.createUser({
    email: params.ownerEmail,
    fullName: params.ownerName,
    passwordHash: hashPassword(params.password),
  });
  tenantStore.addMembership(org.id, user.id, "owner");

  const starterProject = tenantStore.createProject({
    orgId: org.id,
    name: params.initialProjectName?.trim() || "Core Production Services",
    description: "Initial cryptographic asset inventory & post-quantum readiness workspace",
    environment: "production",
    crqcHorizonYears: 8,
    createdBy: user.id,
  });

  tenantStore.appendAuditLog({
    orgId: org.id,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "organization.onboarded",
    resourceType: "organization",
    resourceId: org.id,
    metadata: { planTier: tier, starterProjectId: starterProject.id },
  });

  const auth = signAccessToken({
    userId: user.id,
    email: user.email,
    orgId: org.id,
    role: "owner",
  });

  return {
    organization: org,
    user: { id: user.id, email: user.email, fullName: user.fullName, role: "owner" as const },
    starterProject,
    subscription: tenantStore.getSubscription(org.id),
    accessToken: auth.token,
    expiresAt: auth.expiresAt,
  };
}

/**
 * Create a checkout session for a plan change.
 *
 * Paid tiers NEVER activate from caller input: only a verified billing webhook
 * (`processBillingWebhookEvent`) may upgrade a subscription. Returns a pending
 * checkout handle until a real payment provider is wired (owner decision).
 */
export function createBillingCheckout(params: {
  orgId: string;
  targetPlan: PlanTier;
  billingCycle: "monthly" | "annual";
  actorUserId: string;
  actorEmail: string;
}) {
  const plan = PLAN_CATALOG[params.targetPlan];
  const sessionId = `cs_qtrust_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const amountUsd = params.billingCycle === "annual" ? plan.annualPriceUsd : plan.monthlyPriceUsd;

  // Only downgrading to the free tier may apply immediately. Paid upgrades
  // stay pending until a signed webhook confirms payment.
  const shouldActivate = params.targetPlan === "free";

  let subscription = tenantStore.getSubscription(params.orgId);
  if (shouldActivate) {
    const now = new Date();
    const durationDays = params.billingCycle === "annual" ? 365 : 30;
    subscription = tenantStore.upsertSubscription(params.orgId, {
      planTier: "free",
      status: "active",
      billingCycle: params.billingCycle,
      providerSubscriptionId: `sub_${sessionId}`,
      currentPeriodStart: now.toISOString(),
      currentPeriodEnd: new Date(now.getTime() + durationDays * 24 * 3600 * 1000).toISOString(),
    });
  }

  tenantStore.appendAuditLog({
    orgId: params.orgId,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: "billing.checkout_created",
    resourceType: "subscription",
    resourceId: subscription?.id ?? sessionId,
    metadata: {
      targetPlan: params.targetPlan,
      billingCycle: params.billingCycle,
      amountUsd,
      activated: shouldActivate,
    },
  });

  return {
    checkoutSessionId: sessionId,
    planTier: params.targetPlan,
    billingCycle: params.billingCycle,
    amountUsd,
    providerConfigured: Boolean(process.env.QTRUST_BILLING_PROVIDER_KEY),
    purchasable: plan.purchasable && Boolean(process.env.QTRUST_BILLING_PROVIDER_KEY),
    purchaseNote: plan.purchaseNote,
    status: shouldActivate ? "completed" : "pending_payment",
    subscription,
  };
}

export function resolveBillingWebhookSecret(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const secret = env.QTRUST_BILLING_WEBHOOK_SECRET?.trim();
  if (env.NODE_ENV === "production") {
    if (!secret || secret.length < 16) {
      throw new Error(
        "QTRUST_BILLING_WEBHOOK_SECRET (>= 16 chars) must be configured in production",
      );
    }
    return secret;
  }
  return secret && secret.length > 0 ? secret : "qtrust-dev-billing-webhook-secret";
}

function billingWebhookSecret(): string {
  return resolveBillingWebhookSecret();
}

export function signBillingWebhookPayload(rawPayload: string): string {
  return createHmac("sha256", billingWebhookSecret()).update(rawPayload).digest("hex");
}

export function verifyBillingWebhookSignature(rawPayload: string, signatureHeader: string): boolean {
  const expected = signBillingWebhookPayload(rawPayload);
  const clean = signatureHeader.replace(/^sha256=/i, "").trim();
  const a = Buffer.from(clean, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

// Replay protection: a valid signature over the same payload can be replayed
// indefinitely otherwise. Entries expire after 5 minutes; an explicit provider
// event id is preferred, falling back to the signature hex.
const billingWebhookReplayCache = new Map<string, number>();
const BILLING_REPLAY_TTL_MS = 5 * 60 * 1000;

export function consumeBillingWebhookReplayProtection(
  key: string,
  now: number = Date.now(),
): boolean {
  for (const [k, exp] of billingWebhookReplayCache) {
    if (exp <= now) billingWebhookReplayCache.delete(k);
  }
  if (billingWebhookReplayCache.has(key)) return false;
  billingWebhookReplayCache.set(key, now + BILLING_REPLAY_TTL_MS);
  return true;
}

export function resetBillingWebhookReplayCache(): void {
  billingWebhookReplayCache.clear();
}

export function processBillingWebhookEvent(event: {
  type: "subscription.updated" | "subscription.canceled" | "invoice.payment_failed";
  orgId: string;
  planTier?: PlanTier;
  providerCustomerId?: string;
  providerSubscriptionId?: string;
}): SubscriptionRecord | null {
  const existing = tenantStore.getSubscription(event.orgId);
  if (!existing) return null;

  let updated: SubscriptionRecord | null = null;
  if (event.type === "subscription.updated") {
    updated = tenantStore.upsertSubscription(event.orgId, {
      planTier: event.planTier ?? existing.planTier,
      status: "active",
      providerCustomerId: event.providerCustomerId ?? existing.providerCustomerId,
      providerSubscriptionId: event.providerSubscriptionId ?? existing.providerSubscriptionId,
    });
  } else if (event.type === "subscription.canceled") {
    updated = tenantStore.upsertSubscription(event.orgId, {
      planTier: "free",
      status: "canceled",
    });
  } else if (event.type === "invoice.payment_failed") {
    updated = tenantStore.upsertSubscription(event.orgId, {
      status: "past_due",
    });
  }

  tenantStore.appendAuditLog({
    orgId: event.orgId,
    actorUserId: null,
    actorEmail: "billing-webhook@system",
    action: `billing.${event.type}`,
    resourceType: "subscription",
    resourceId: updated?.id ?? existing.id,
    metadata: { planTier: updated?.planTier, status: updated?.status },
  });

  return updated;
}

/** Generate an executive enterprise PQC readiness, migration progress & governance report. */
export function generateEnterpriseReport(orgId: string) {
  const org = tenantStore.getOrganization(orgId);
  if (!org) return null;

  const projects = tenantStore.listProjects(orgId);
  const allAssets = tenantStore.listAssets(orgId);
  const auditSummary = tenantStore.getAuditLogs(orgId, 20);
  const billingSummary = getSubscriptionSummary(orgId);

  const projectSummaries = projects.map((project) => {
    const assets = allAssets.filter((a) => a.projectId === project.id);
    const readiness = evaluatePostQuantumReadiness({
      assets: assets.map((a) => ({
        id: a.id,
        name: a.name,
        algorithm: a.algorithm,
        keySize: a.keySize,
        criticality: a.criticality,
        internetFacing: a.internetFacing,
        dataShelfLifeYears: a.dataShelfLifeYears,
        location: a.location,
      })),
      crqcHorizonYears: project.crqcHorizonYears,
    });

    const migratedCount = assets.filter(
      (a) => a.migrationStatus === "migrated" || a.migrationStatus === "hybrid_deployed",
    ).length;

    return {
      projectId: project.id,
      projectName: project.name,
      environment: project.environment,
      assetCount: assets.length,
      migratedAssets: migratedCount,
      migrationProgressPct: assets.length === 0 ? 100 : Math.round((migratedCount / assets.length) * 100),
      readinessScore: readiness.readinessScore,
      grade: readiness.grade,
      hndlExposureIndex: readiness.hndlExposureIndex,
      wave1ImmediateCount: readiness.waves.wave1Immediate.length,
      estimatedEffortDays: readiness.estimatedTotalEffortDays,
    };
  });

  const orgReadiness = evaluatePostQuantumReadiness({
    assets: allAssets.map((a) => ({
      id: a.id,
      name: a.name,
      algorithm: a.algorithm,
      keySize: a.keySize,
      criticality: a.criticality,
      internetFacing: a.internetFacing,
      dataShelfLifeYears: a.dataShelfLifeYears,
      location: a.location,
    })),
    crqcHorizonYears: 8,
  });

  const migratedTotal = allAssets.filter(
    (a) => a.migrationStatus === "migrated" || a.migrationStatus === "hybrid_deployed",
  ).length;

  tenantStore.recordUsage(orgId, "reports", 1);

  return {
    reportId: `rep_${randomUUID().slice(0, 12)}`,
    generatedAt: new Date().toISOString(),
    organization: {
      id: org.id,
      name: org.name,
      planTier: org.planTier,
    },
    executiveSummary: {
      overallReadinessScore: orgReadiness.readinessScore,
      overallGrade: orgReadiness.grade,
      hndlExposureIndex: orgReadiness.hndlExposureIndex,
      totalProjects: projects.length,
      totalCryptoAssets: allAssets.length,
      quantumReadyAssets: orgReadiness.quantumReadyAssets,
      quantumVulnerableAssets: orgReadiness.quantumVulnerableAssets,
      brokenClassicalAssets: orgReadiness.brokenClassicalAssets,
      migrationProgressPct:
        allAssets.length === 0 ? 100 : Math.round((migratedTotal / allAssets.length) * 100),
      estimatedTotalEffortDays: orgReadiness.estimatedTotalEffortDays,
    },
    compliance: orgReadiness.compliance,
    projects: projectSummaries,
    governance: {
      auditLogEntries: auditSummary.totalEntries,
      auditChainVerified: auditSummary.chainVerified,
      activeMembers: tenantStore.listOrgMembers(orgId).length,
      activeApiKeys: tenantStore.listTenantApiKeys(orgId).filter((k) => !k.revokedAt).length,
    },
    subscription: billingSummary,
  };
}
