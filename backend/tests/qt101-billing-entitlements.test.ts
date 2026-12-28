import { beforeEach, describe, expect, it } from "vitest";
import { tenantStore, type SubscriptionRecord } from "../src/services/tenant-store.js";
import {
  checkResourceQuota,
  effectiveSubscriptionEntitlement,
  getSubscriptionSummary,
  PLAN_CATALOG,
  processStripeBillingEvent,
} from "../src/services/billing.js";

const DAY = 86_400_000;

function subscription(overrides: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    id: "sub-1",
    orgId: "org-1",
    planTier: "pro",
    status: "active",
    billingCycle: "annual",
    providerCustomerId: null,
    providerSubscriptionId: null,
    currentPeriodStart: "2026-01-01T00:00:00.000Z",
    currentPeriodEnd: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("QT-101 subscription entitlement policy", () => {
  beforeEach(() => {
    tenantStore.reset();
  });

  it("honors active and trialing plans only through their period end (monthly and annual)", () => {
    const now = Date.UTC(2026, 5, 15);
    const annual = subscription({ billingCycle: "annual", currentPeriodEnd: new Date(now + 180 * DAY).toISOString() });
    const monthly = subscription({
      billingCycle: "monthly",
      currentPeriodEnd: new Date(now + 20 * DAY).toISOString(),
    });
    expect(effectiveSubscriptionEntitlement(annual, now)).toMatchObject({
      planTier: "pro",
      reason: "active",
    });
    expect(effectiveSubscriptionEntitlement(monthly, now).planTier).toBe("pro");
    expect(effectiveSubscriptionEntitlement(subscription({ status: "trialing" }), now)).toMatchObject({
      planTier: "pro",
      reason: "trialing",
    });

    const expired = subscription({ currentPeriodEnd: new Date(now - DAY).toISOString() });
    expect(effectiveSubscriptionEntitlement(expired, now)).toMatchObject({
      planTier: "free",
      reason: "period_expired",
    });
    expect(effectiveSubscriptionEntitlement(subscription({ status: "canceled" }), now)).toMatchObject({
      planTier: "free",
      reason: "canceled",
    });
    expect(effectiveSubscriptionEntitlement(null, now)).toMatchObject({
      planTier: "free",
      reason: "no_subscription",
    });
  });

  it("allows an explicit past-due grace window and then downgrades", () => {
    const now = Date.UTC(2026, 5, 15);
    const withinGrace = subscription({
      status: "past_due",
      currentPeriodEnd: new Date(now - 2 * DAY).toISOString(),
    });
    expect(effectiveSubscriptionEntitlement(withinGrace, now)).toMatchObject({
      planTier: "pro",
      reason: "past_due_grace",
      effectiveThrough: new Date(now + 5 * DAY).toISOString(),
    });
    const beyondGrace = subscription({
      status: "past_due",
      currentPeriodEnd: new Date(now - 8 * DAY).toISOString(),
    });
    expect(effectiveSubscriptionEntitlement(beyondGrace, now)).toMatchObject({
      planTier: "free",
      reason: "period_expired",
    });
    expect(effectiveSubscriptionEntitlement(withinGrace, now, 0).planTier).toBe("free");
  });

  it("applies effective plan to quota checks and subscription summaries", () => {
    const org = tenantStore.createOrganization("QT101 Quotas");
    const now = Date.now();
    tenantStore.upsertSubscription(org.id, {
      planTier: "pro",
      status: "active",
      billingCycle: "annual",
      currentPeriodEnd: new Date(now + 300 * DAY).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now)).toMatchObject({
      planTier: "pro",
      limit: PLAN_CATALOG.pro.limits.monthlyScans,
    });

    tenantStore.upsertSubscription(org.id, {
      currentPeriodEnd: new Date(now - 1000).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now)).toMatchObject({
      planTier: "free",
      limit: PLAN_CATALOG.free.limits.monthlyScans,
    });
    const summary = getSubscriptionSummary(org.id, now);
    expect(summary?.effectivePlanTier).toBe("free");
    expect(summary?.plan.tier).toBe("free");
    expect(summary?.subscription.planTier).toBe("pro");

    tenantStore.upsertSubscription(org.id, {
      status: "past_due",
      currentPeriodEnd: new Date(now - 2 * DAY).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("pro");
    tenantStore.upsertSubscription(org.id, {
      currentPeriodEnd: new Date(now - 8 * DAY).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");
  });

  it("propagates Stripe renewal period and annual cycle through the event handler", () => {
    const org = tenantStore.createOrganization("QT101 Renewal");
    const now = Date.now();
    tenantStore.upsertSubscription(org.id, {
      planTier: "pro",
      status: "active",
      billingCycle: "monthly",
      currentPeriodEnd: new Date(now - 1000).toISOString(),
    });
    const endSeconds = Math.floor((now + 365 * DAY) / 1000);
    const startSeconds = Math.floor(now / 1000);
    const result = processStripeBillingEvent({
      type: "customer.subscription.updated",
      data: {
        object: {
          metadata: { orgId: org.id, planTier: "pro" },
          status: "active",
          subscription: "sub_qt101",
          customer: "cus_qt101",
          current_period_start: startSeconds,
          current_period_end: endSeconds,
          items: { data: [{ price: { recurring: { interval: "year" } } }] },
        },
      },
    });
    expect(result.handled).toBe(true);
    expect(result.subscription).toMatchObject({
      planTier: "pro",
      status: "active",
      billingCycle: "annual",
      currentPeriodEnd: new Date(endSeconds * 1000).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("pro");
  });
});
