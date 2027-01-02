import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  currentPeriodKey,
  tenantStore,
  type BillingCheckoutIntentRecord,

  type BillingTransitionRollback,
  type PlanTier,
  type SubscriptionRecord,
  type SubscriptionStatus,
  type UsageRecord,
} from "./tenant-store.js";
import { evaluatePostQuantumReadiness } from "./pqc-readiness.js";
import { hashPassword, signAccessToken } from "./enterprise-auth.js";
import { issueRefreshToken } from "./refresh-tokens.js";
import {
  configuredSharedRedisUrl,
  getSharedRedis,
  isProduction,
  isSharedRedisReady,
  warnProcessLocalFallback,
} from "./shared-redis.js";
import {
  DEV_BILLING_WEBHOOK_SECRET,
  LOCAL_DEV_ENV,
  isExplicitLocalDevelopment,
} from "./enterprise-config.js";

export type BillingTransitionSnapshot = BillingTransitionRollback;

export interface BillingTransitionHooks {
  onTransition?: (snapshot: BillingTransitionSnapshot) => void;
  onAudit?: (auditEntryId: string) => void;
}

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

export interface QuotaCheckResult {
  allowed: boolean;
  planTier: PlanTier;
  resource: string;
  used: number;
  limit: number;
  remaining: number;
}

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

export function checkResourceQuota(
  orgId: string,
  resource: "projects" | "assets" | "seats" | "scans" | "ai_queries" | "reports",
  now: number = Date.now(),
): QuotaCheckResult {
  const sub = tenantStore.getSubscription(orgId);
  const tier: PlanTier = effectiveSubscriptionEntitlement(sub, now).planTier;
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
  now: number = Date.now(),
): { allowed: boolean; quota?: QuotaCheckResult } {
  if (metric === "scans" || metric === "ai_queries" || metric === "reports") {
    const quota = checkResourceQuota(orgId, metric, now);
    if (!quota.allowed) {
      return { allowed: false, quota };
    }
  }
  tenantStore.recordUsage(orgId, metric, quantity);
  return { allowed: true };
}

export function getSubscriptionSummary(orgId: string, now: number = Date.now()): {
  subscription: SubscriptionRecord;
  plan: PlanDefinition;
  effectivePlanTier: PlanTier;
  entitlement: SubscriptionEntitlement;
  catalog: Record<PlanTier, PlanDefinition>;
  providerConfigured: boolean;
  pricingApproved: boolean;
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
  const entitlement = effectiveSubscriptionEntitlement(subscription, now);
  return {
    subscription,
    plan: PLAN_CATALOG[entitlement.planTier],
    effectivePlanTier: entitlement.planTier,
    entitlement,
    catalog: PLAN_CATALOG,
    providerConfigured: billingProviderConfigured(),
    pricingApproved: paidPricingApproved(),
    periodKey: currentPeriodKey(),
    usage: {
      projects: checkResourceQuota(orgId, "projects", now),
      assets: checkResourceQuota(orgId, "assets", now),
      seats: checkResourceQuota(orgId, "seats", now),
      scans: checkResourceQuota(orgId, "scans", now),
      ai_queries: checkResourceQuota(orgId, "ai_queries", now),
      reports: checkResourceQuota(orgId, "reports", now),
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

  const refresh = issueRefreshToken({ userId: user.id, orgId: org.id });
  const auth = signAccessToken({
    userId: user.id,
    email: user.email,
    orgId: org.id,
    role: "owner",
    familyId: refresh.familyId,
    familyExpiresAt: refresh.refreshTokenExpiresAt,
  });

  return {
    organization: org,
    user: { id: user.id, email: user.email, fullName: user.fullName, role: "owner" as const },
    starterProject,
    subscription: tenantStore.getSubscription(org.id),
    accessToken: auth.token,
    expiresAt: auth.expiresAt,
    refreshToken: refresh.refreshToken,
    refreshTokenExpiresAt: refresh.refreshTokenExpiresAt,
    emailVerified: false,
  };
}

/**
 * Create a checkout session for a plan change.
 *
 * Paid tiers NEVER activate from caller input: only a verified billing webhook
 * (`processBillingWebhookEvent`) may upgrade a subscription. Returns a pending
 * checkout handle until a real payment provider is wired (owner decision).
 */
/**
 * F-12 payment-provider boundary. The adapter speaks the Stripe Checkout
 * Sessions + webhook contract over plain HTTPS (no SDK dependency). It only
 * goes live when the owner supplies `QTRUST_BILLING_PROVIDER=stripe`,
 * `QTRUST_BILLING_PROVIDER_KEY`, and explicitly approves paid pricing with
 * `QTRUST_BILLING_PRICING_APPROVED=1`; otherwise paid checkout stays pending
 * and reports `providerConfigured: false` / `purchasable: false`.
 */
export function billingProviderName(env: NodeJS.ProcessEnv = process.env): "stripe" | null {
  const name = env.QTRUST_BILLING_PROVIDER?.trim().toLowerCase();
  return name === "stripe" ? "stripe" : null;
}

export function billingProviderConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return billingProviderName(env) === "stripe" && Boolean(env.QTRUST_BILLING_PROVIDER_KEY?.trim());
}

export function paidPricingApproved(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.QTRUST_BILLING_PRICING_APPROVED === "1";
}

/** A tier can be bought only when free, or provider + owner price approval are set. */
export function planPurchasable(tier: PlanTier, env: NodeJS.ProcessEnv = process.env): boolean {
  if (tier === "free") return true;
  return billingProviderConfigured(env) && paidPricingApproved(env);
}

export interface ProviderCheckoutSession {
  provider: "stripe";
  providerSessionId: string;
  checkoutUrl: string;
}

/**
 * Create a Stripe Checkout Session for a paid subscription. Returns null when
 * the provider is not configured+approved (caller keeps pending_payment).
 * `fetchImpl` is injectable for deterministic tests; no real network calls
 * happen unless explicitly configured.
 */
export async function createProviderCheckoutSession(params: {
  orgId: string;
  targetPlan: PlanTier;
  billingCycle: "monthly" | "annual";
  customerEmail?: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  idempotencyKey?: string;
}): Promise<ProviderCheckoutSession | null> {
  const env = params.env ?? process.env;
  if (!planPurchasable(params.targetPlan, env)) return null;
  const secretKey = env.QTRUST_BILLING_PROVIDER_KEY?.trim();
  if (!secretKey) return null;
  const plan = PLAN_CATALOG[params.targetPlan];
  const amountUsd = params.billingCycle === "annual" ? plan.annualPriceUsd : plan.monthlyPriceUsd;
  const successUrl =
    env.QTRUST_BILLING_SUCCESS_URL?.trim() || "http://localhost:3000/enterprise?billing=success";
  const cancelUrl =
    env.QTRUST_BILLING_CANCEL_URL?.trim() || "http://localhost:3000/enterprise?billing=cancelled";

  const form = new URLSearchParams();
  form.set("mode", "subscription");
  form.set("success_url", successUrl);
  form.set("cancel_url", cancelUrl);
  form.set("client_reference_id", params.orgId);
  form.set("metadata[orgId]", params.orgId);
  form.set("metadata[planTier]", params.targetPlan);
  form.set("subscription_data[metadata][orgId]", params.orgId);
  form.set("subscription_data[metadata][planTier]", params.targetPlan);
  if (params.customerEmail) form.set("customer_email", params.customerEmail);
  form.set("line_items[0][quantity]", "1");
  form.set("line_items[0][price_data][currency]", "usd");
  form.set("line_items[0][price_data][unit_amount]", String(Math.round(amountUsd * 100)));
  form.set("line_items[0][price_data][product_data][name]", `Q-Trust ${plan.name}`);
  form.set(
    "line_items[0][price_data][recurring][interval]",
    params.billingCycle === "annual" ? "year" : "month",
  );

  const fetchImpl = params.fetchImpl ?? fetch;
  const base = (env.QTRUST_BILLING_API_BASE?.trim() || "https://api.stripe.com").replace(/\/$/, "");
  const res = await fetchImpl(`${base}/v1/checkout/sessions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secretKey}`,
      "content-type": "application/x-www-form-urlencoded",
      ...(params.idempotencyKey ? { "idempotency-key": params.idempotencyKey } : {}),
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Billing provider checkout failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as { id?: string; url?: string };
  if (!data.id || !data.url) {
    throw new Error("Billing provider returned an incomplete checkout session");
  }
  return { provider: "stripe", providerSessionId: data.id, checkoutUrl: data.url };
}

/**
 * QT-65: cancel the provider subscription when a tenant downgrades to free.
 * A 404 is treated as already-cancelled so retries remain idempotent.
 */
export async function cancelProviderSubscription(params: {
  providerSubscriptionId: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}): Promise<void> {
  const env = params.env ?? process.env;
  if (!billingProviderConfigured(env)) return;
  if (!/^[A-Za-z0-9_-]{3,255}$/.test(params.providerSubscriptionId)) {
    throw new Error("Invalid provider subscription id");
  }
  const secretKey = env.QTRUST_BILLING_PROVIDER_KEY?.trim();
  if (!secretKey) return;
  const fetchImpl = params.fetchImpl ?? fetch;
  const base = (env.QTRUST_BILLING_API_BASE?.trim() || "https://api.stripe.com").replace(/\/$/, "");
  const res = await fetchImpl(
    `${base}/v1/subscriptions/${encodeURIComponent(params.providerSubscriptionId)}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (res.status === 404) return;
  if (!res.ok) {
    throw new Error(`Billing provider subscription cancellation failed with HTTP ${res.status}`);
  }
}

export interface BillingCheckoutResult {
  checkoutSessionId: string;
  planTier: PlanTier;
  billingCycle: "monthly" | "annual";
  amountUsd: number;
  provider: "stripe" | null;
  providerConfigured: boolean;
  pricingApproved: boolean;
  purchasable: boolean;
  purchaseNote: string;
  status: "completed" | "pending_payment";
  subscription: SubscriptionRecord | null;
  providerSessionId?: string;
  checkoutUrl?: string;
  reused?: boolean;
}

export const BILLING_CHECKOUT_INTENT_TTL_MS = 24 * 60 * 60 * 1000;

export async function createBillingCheckout(params: {
  orgId: string;
  targetPlan: PlanTier;
  billingCycle: "monthly" | "annual";
  actorUserId: string;
  actorEmail: string;
}): Promise<BillingCheckoutResult> {
  const plan = PLAN_CATALOG[params.targetPlan];
  const now = new Date();
  const amountUsd = params.billingCycle === "annual" ? plan.annualPriceUsd : plan.monthlyPriceUsd;

  // Only downgrading to the free tier may apply immediately. Paid upgrades
  // stay pending until a signed webhook confirms payment.
  const shouldActivate = params.targetPlan === "free";
  let subscription = tenantStore.getSubscription(params.orgId);
  const providerConfigured = billingProviderConfigured();
  const pricingApproved = paidPricingApproved();
  const purchasable = planPurchasable(params.targetPlan);
  const purchaseNote = plan.purchaseNote;

  // A repeated request for the plan and cycle that are already active must
  // not create a second provider subscription.
  if (
    !shouldActivate &&
    subscription &&
    subscription.status === "active" &&
    subscription.planTier === params.targetPlan &&
    subscription.billingCycle === params.billingCycle &&
    subscription.providerSubscriptionId
  ) {
    return {
      checkoutSessionId: subscription.providerSubscriptionId,
      planTier: params.targetPlan,
      billingCycle: params.billingCycle,
      amountUsd,
      provider: billingProviderName(),
      providerConfigured,
      pricingApproved,
      purchasable,
      purchaseNote,
      status: "completed",
      subscription,
      reused: true,
    };
  }

  const sessionId = `cs_qtrust_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  let claimedIntent: BillingCheckoutIntentRecord | null = null;
  const nowIso = now.toISOString();
  if (shouldActivate) {
    const durationDays = params.billingCycle === "annual" ? 365 : 30;
    subscription = tenantStore.upsertSubscription(params.orgId, {
      planTier: "free",
      status: "active",
      billingCycle: params.billingCycle,
      currentPeriodStart: now.toISOString(),
      currentPeriodEnd: new Date(now.getTime() + durationDays * 24 * 3600 * 1000).toISOString(),
    });
    await tenantStore.completeBillingCheckoutIntent(params.orgId, { notAfter: nowIso });
  } else {
    claimedIntent = await tenantStore.claimBillingCheckoutIntent(
      {
        checkoutSessionId: sessionId,
        orgId: params.orgId,
        targetPlan: params.targetPlan,
        billingCycle: params.billingCycle,
        amountUsd,
        provider: billingProviderName(),
        providerSessionId: null,
        checkoutUrl: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      new Date(now.getTime() - BILLING_CHECKOUT_INTENT_TTL_MS).toISOString(),
    );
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
    checkoutSessionId: claimedIntent?.checkoutSessionId ?? sessionId,
    planTier: params.targetPlan,
    billingCycle: params.billingCycle,
    amountUsd: claimedIntent?.amountUsd ?? amountUsd,
    provider: claimedIntent?.provider ?? billingProviderName(),
    providerConfigured,
    pricingApproved,
    purchasable,
    purchaseNote,
    status: shouldActivate ? "completed" : "pending_payment",
    subscription,
    ...(claimedIntent?.providerSessionId
      ? { providerSessionId: claimedIntent.providerSessionId }
      : {}),
    ...(claimedIntent?.checkoutUrl ? { checkoutUrl: claimedIntent.checkoutUrl } : {}),
    ...(claimedIntent && claimedIntent.checkoutSessionId !== sessionId
      ? { reused: true }
      : {}),
  };
}

export function resolveBillingWebhookSecret(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const secret = env.QTRUST_BILLING_WEBHOOK_SECRET?.trim();
  const stripeSecret = env.QTRUST_STRIPE_WEBHOOK_SECRET?.trim();
  if (secret && stripeSecret && secret === stripeSecret) {
    throw new Error(
      "QTRUST_BILLING_WEBHOOK_SECRET and QTRUST_STRIPE_WEBHOOK_SECRET must be different secrets",
    );
  }
  const localDev = isExplicitLocalDevelopment(env);
  if (secret && secret.length >= 16 && (localDev || secret !== DEV_BILLING_WEBHOOK_SECRET)) {
    return secret;
  }
  if (!localDev) {
    if (secret === DEV_BILLING_WEBHOOK_SECRET) {
      throw new Error("QTRUST_BILLING_WEBHOOK_SECRET must not use the known development placeholder");
    }
    throw new Error(
      `QTRUST_BILLING_WEBHOOK_SECRET (>= 16 chars) must be configured outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
    );
  }
  return secret && secret.length > 0 ? secret : DEV_BILLING_WEBHOOK_SECRET;
}

/** QT-65: Stripe has its own webhook secret and never shares the internal HMAC. */
export function resolveStripeWebhookSecret(env: NodeJS.ProcessEnv = process.env): string {
  const internal = env.QTRUST_BILLING_WEBHOOK_SECRET?.trim() ?? "";
  const configured = env.QTRUST_STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  if (configured.length > 0 && configured.length < 16) {
    throw new Error("QTRUST_STRIPE_WEBHOOK_SECRET must be at least 16 characters");
  }
  if (env.NODE_ENV === "production") {
    if (configured.length < 16) {
      throw new Error(
        "QTRUST_STRIPE_WEBHOOK_SECRET (>= 16 chars) must be configured in production",
      );
    }
    if (internal && internal === configured) {
      throw new Error(
        "QTRUST_STRIPE_WEBHOOK_SECRET must be different from QTRUST_BILLING_WEBHOOK_SECRET",
      );
    }
    return configured;
  }
  if (configured.length > 0) return configured;
  if (internal.length > 0) return internal;
  return "qtrust-dev-stripe-webhook-secret";
}

function billingWebhookSecret(): string {
  return resolveBillingWebhookSecret();
}

export function signBillingWebhookPayload(
  rawPayload: string,
  timestamp: number | string = Math.floor(Date.now() / 1000),
): string {
  return createHmac("sha256", billingWebhookSecret())
    .update(`${String(timestamp)}.${rawPayload}`)
    .digest("hex");
}

export function verifyBillingWebhookSignature(
  rawPayload: string,
  signatureHeader: string,
  timestamp: number | string,
): boolean {
  const expected = signBillingWebhookPayload(rawPayload, timestamp);
  const clean = signatureHeader.replace(/^sha256=/i, "").trim();
  const a = Buffer.from(clean, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * F-12: verify a Stripe-Signature header (`t=<unix>,v1=<hex>[,v1=…]`) against
 * the exact raw payload. Rejects stale timestamps and unknown schemes.
 */
export function verifyStripeWebhookSignature(
  rawPayload: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || typeof signatureHeader !== "string" || signatureHeader.length === 0) {
    return false;
  }
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") timestamp = Number(value);
    else if (key === "v1" && value) signatures.push(value);
  }
  if (timestamp === null || !Number.isFinite(timestamp) || signatures.length === 0) {
    return false;
  }
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawPayload}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  let matched = false;
  for (const candidate of signatures) {
    const buf = Buffer.from(candidate, "utf8");
    if (buf.length === expectedBuf.length && timingSafeEqual(buf, expectedBuf)) matched = true;
  }
  return matched;
}

export interface StripeBillingEvent {
  id?: string;
  type?: string;
  /** Stripe event creation time, seconds since the Unix epoch. */
  created?: number;
  data?: { object?: Record<string, unknown> };
}

const STRIPE_SUBSCRIPTION_STATUS_MAP: Record<string, SubscriptionStatus> = {
  active: "active",
  trialing: "trialing",
  past_due: "past_due",
  canceled: "canceled",
  unpaid: "unpaid",
  incomplete: "incomplete",
  incomplete_expired: "incomplete_expired",
  paused: "paused",
};

/**
 * F-12: translate a verified Stripe event into the internal subscription
 * state machine. Organisation + plan come from metadata attached at checkout
 * creation, or from the stored provider customer/subscription id; unknown
 * events are ignored (handled: false) rather than guessed. Provider event
 * timestamps prevent older events from overwriting newer state.
 */
export function processStripeBillingEvent(
  event: StripeBillingEvent,
  hooks?: BillingTransitionHooks,
): {
  handled: boolean;
  orgId: string | null;
  subscription: SubscriptionRecord | null;
} {
  const object = event.data?.object ?? {};
  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  const subscriptionDetails = (object.subscription_details ?? {}) as {
    metadata?: Record<string, unknown>;
  };
  const detailMeta = subscriptionDetails.metadata ?? {};
  const rawOrgId = metadata.orgId ?? detailMeta.orgId;
  const orgId =
    typeof rawOrgId === "string" && rawOrgId.length > 0
      ? rawOrgId
      : typeof object.client_reference_id === "string" &&
          tenantStore.getSubscription(object.client_reference_id)
        ? object.client_reference_id
        : null;
  const customerId = typeof object.customer === "string" ? object.customer : undefined;
  const providerSubscriptionId =
    typeof object.subscription === "string"
      ? object.subscription
      : event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted"
        ? typeof object.id === "string"
          ? object.id
          : undefined
        : undefined;
  const resolvedOrgId =
    orgId ??
    (customerId ? tenantStore.getOrgIdByProviderCustomerId(customerId) : null) ??
    (providerSubscriptionId
      ? tenantStore.getOrgIdByProviderSubscriptionId(providerSubscriptionId)
      : null);
  if (!resolvedOrgId) return { handled: false, orgId: null, subscription: null };

  const rawPlan = metadata.planTier ?? detailMeta.planTier;
  const planTier: PlanTier | undefined =
    rawPlan === "free" || rawPlan === "pro" || rawPlan === "enterprise" ? rawPlan : undefined;

  // QT-101: Stripe puts the current period at top level on subscription
  // objects (older API versions) or under items[].current_period_*. The
  // recurring interval distinguishes monthly/annual billing cycles.
  const items =
    (object.items as
      | {
          data?: Array<{
            current_period_start?: unknown;
            current_period_end?: unknown;
            price?: { recurring?: { interval?: string } };
          }>;
        }
      | undefined)?.data ?? [];
  const firstItem = items[0];
  const interval = firstItem?.price?.recurring?.interval;
  const rawCycle = metadata.billingCycle ?? detailMeta.billingCycle;
  const billingCycle: "monthly" | "annual" | undefined =
    interval === "year" || rawCycle === "annual"
      ? "annual"
      : interval === "month" || rawCycle === "monthly"
        ? "monthly"
        : undefined;
  const unixToIso = (value: unknown): string | undefined => {
    const num =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim() !== ""
          ? Number(value)
          : NaN;
    return Number.isFinite(num) && num > 0 ? new Date(num * 1000).toISOString() : undefined;
  };
  const currentPeriodStart =
    unixToIso(object.current_period_start) ?? unixToIso(firstItem?.current_period_start);
  const currentPeriodEnd =
    unixToIso(object.current_period_end) ?? unixToIso(firstItem?.current_period_end);
  const periodContext = {
    billingCycle,
    currentPeriodStart,
    currentPeriodEnd,
    eventCreatedAt: unixToIso(event.created),
  };

  const processEvent = (
    input: Parameters<typeof processBillingWebhookEvent>[0],
  ) => processBillingWebhookEvent(input, hooks);

  let subscription: SubscriptionRecord | null = null;
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      if (object.payment_status !== "paid") {
        return { handled: false, orgId: resolvedOrgId, subscription: null };
      }
      subscription = processEvent({
        type: "subscription.updated",
        orgId: resolvedOrgId,
        ...periodContext,
        planTier,
        providerCustomerId: customerId,
        providerSubscriptionId,
        checkoutSessionId: typeof object.id === "string" ? object.id : undefined,
      });
      break;
    case "customer.subscription.updated": {
      const rawStatus = typeof object.status === "string" ? object.status : "";
      const status = STRIPE_SUBSCRIPTION_STATUS_MAP[rawStatus] ?? "incomplete";
      if (status === "canceled" || status === "incomplete_expired") {
        subscription = processEvent({
          type: "subscription.canceled",
          orgId: resolvedOrgId,
          ...periodContext,
          providerCustomerId: customerId,
          providerSubscriptionId,
        });
      } else if (status === "past_due") {
        subscription = processEvent({
          type: "invoice.payment_failed",
          orgId: resolvedOrgId,
          ...periodContext,
          providerCustomerId: customerId,
          providerSubscriptionId,
        });
      } else {
        subscription = processEvent({
          type: "subscription.updated",
          orgId: resolvedOrgId,
          ...periodContext,
          status,
          planTier,
          providerCustomerId: customerId,
          providerSubscriptionId,
        });
      }
      break;
    }
    case "customer.subscription.deleted":
      subscription = processEvent({
        type: "subscription.canceled",
        orgId: resolvedOrgId,
        ...periodContext,
        providerCustomerId: customerId,
        providerSubscriptionId,
      });
      break;
    case "invoice.payment_failed":
      subscription = processEvent({
        type: "invoice.payment_failed",
        orgId: resolvedOrgId,
        ...periodContext,
        providerCustomerId: customerId,
        providerSubscriptionId,
      });
      break;
    default:
      return { handled: false, orgId: resolvedOrgId, subscription: null };
  }
  return { handled: true, orgId: resolvedOrgId, subscription };
}

// Replay protection: a valid signature over the same payload can be replayed
// indefinitely otherwise. Entries expire after 5 minutes; an explicit provider
// event id is preferred, falling back to the signature hex. Redis is used when
// configured (D-08) so replay detection is shared across API replicas; without
// Redis the in-memory map is the documented single-instance fallback.
const billingWebhookReplayCache = new Map<string, number>();
const BILLING_REPLAY_TTL_MS = 5 * 60 * 1000;
const BILLING_REPLAY_KEY_PREFIX = "qtrust:billing:webhook:replay:";

export async function consumeBillingWebhookReplayProtection(
  key: string,
  now: number = Date.now(),
): Promise<boolean> {
  const redis = getSharedRedis();
  if (isSharedRedisReady(redis)) {
    const ttlMs = Math.max(1, now + BILLING_REPLAY_TTL_MS - Date.now());
    try {
      const result = await redis.set(
        BILLING_REPLAY_KEY_PREFIX + key,
        "1",
        "PX",
        ttlMs,
        "NX",
      );
      return result === "OK";
    } catch {
      // Production fails closed: an unverifiable replay store must not let a
      // duplicate webhook through. Dev falls back to the in-memory map.
      if (isProduction()) return false;
    }
  } else if (configuredSharedRedisUrl() !== null && isProduction()) {
    return false;
  } else if (configuredSharedRedisUrl() === null) {
    warnProcessLocalFallback("Billing webhook replay protection");
  }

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

export function processBillingWebhookEvent(
  event: {
    type: "subscription.updated" | "subscription.canceled" | "invoice.payment_failed";
    orgId: string;
    status?: SubscriptionStatus;
    planTier?: PlanTier;
    providerCustomerId?: string;
    providerSubscriptionId?: string;
    eventCreatedAt?: string;
    billingCycle?: "monthly" | "annual";
    currentPeriodStart?: string;
    currentPeriodEnd?: string;
    checkoutSessionId?: string;

  },
  hooks?: BillingTransitionHooks,
): SubscriptionRecord | null {
  const existing = tenantStore.getSubscription(event.orgId);
  if (!existing) return null;
  const transition: BillingTransitionRollback = {

    orgId: event.orgId,
    previousSubscription: structuredClone(existing),
    previousOrgPlan: tenantStore.getOrganization(event.orgId)?.planTier ?? null,
    auditEntryId: null,
  };
  hooks?.onTransition?.(transition);

  const suppliedEventMs = event.eventCreatedAt
    ? Date.parse(event.eventCreatedAt)
    : Number.NaN;
  const eventAtMs = Number.isFinite(suppliedEventMs) ? suppliedEventMs : Date.now();
  const eventAt = new Date(eventAtMs).toISOString();
  const previousAtMs = existing.lastProviderEventAt
    ? Date.parse(existing.lastProviderEventAt)
    : Number.NaN;
  if (Number.isFinite(previousAtMs) && eventAtMs < previousAtMs) {
    return existing;
  }
  if (
    event.providerSubscriptionId &&
    existing.providerSubscriptionId &&
    event.providerSubscriptionId !== existing.providerSubscriptionId &&
    Number.isFinite(previousAtMs) &&
    eventAtMs <= previousAtMs
  ) {
    return existing;
  }


  let updated: SubscriptionRecord | null = null;
  if (event.type === "subscription.updated") {
    updated = tenantStore.upsertSubscription(event.orgId, {
      planTier: event.planTier ?? existing.planTier,
      status: event.status ?? "active",
      providerCustomerId: event.providerCustomerId ?? existing.providerCustomerId,
      providerSubscriptionId: event.providerSubscriptionId ?? existing.providerSubscriptionId,
      billingCycle: event.billingCycle,
      currentPeriodStart: event.currentPeriodStart,
      currentPeriodEnd: event.currentPeriodEnd,
      lastProviderEventAt: eventAt,
    });
    // QT-99: queue the fenced checkout-intent deletion with this transition so
    // it commits atomically with the QT-100 webhook inbox row and snapshot.
    transition.checkoutIntentCompletion = tenantStore.beginBillingCheckoutIntentCompletion(
      event.orgId,
      event.checkoutSessionId
        ? { expectedCheckoutSessionId: event.checkoutSessionId }
        : { notAfter: eventAt },
    );
  } else if (event.type === "subscription.canceled") {
    updated = tenantStore.upsertSubscription(event.orgId, {
      planTier: "free",
      status: "canceled",
      providerCustomerId: event.providerCustomerId ?? existing.providerCustomerId,
      providerSubscriptionId: event.providerSubscriptionId ?? existing.providerSubscriptionId,
      billingCycle: event.billingCycle,
      currentPeriodStart: event.currentPeriodStart,
      currentPeriodEnd: event.currentPeriodEnd,
      lastProviderEventAt: eventAt,
    });
  } else if (event.type === "invoice.payment_failed") {
    updated = tenantStore.upsertSubscription(event.orgId, {
      status: "past_due",
      providerCustomerId: event.providerCustomerId ?? existing.providerCustomerId,
      providerSubscriptionId: event.providerSubscriptionId ?? existing.providerSubscriptionId,
      billingCycle: event.billingCycle,
      currentPeriodStart: event.currentPeriodStart,
      currentPeriodEnd: event.currentPeriodEnd,
      lastProviderEventAt: eventAt,
    });
  }

  const auditEntry = tenantStore.appendAuditLog({
    orgId: event.orgId,
    actorUserId: null,
    actorEmail: "billing-webhook@system",
    action: `billing.${event.type}`,
    resourceType: "subscription",
    resourceId: updated?.id ?? existing.id,
    metadata: { planTier: updated?.planTier, status: updated?.status },
  });
  hooks?.onAudit?.(auditEntry.id);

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
