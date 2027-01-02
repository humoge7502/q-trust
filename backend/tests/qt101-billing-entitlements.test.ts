import { beforeEach, describe, expect, it } from "vitest";
import { tenantStore, type SubscriptionRecord } from "../src/services/tenant-store.js";
import {
  checkResourceQuota,
  consumeMeteredUsage,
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

  it("requires a valid, already-started period and fails closed on inactive statuses", () => {
    const now = Date.UTC(2026, 5, 15);
    const future = subscription({
      currentPeriodStart: new Date(now + DAY).toISOString(),
      currentPeriodEnd: new Date(now + 30 * DAY).toISOString(),
    });
    expect(effectiveSubscriptionEntitlement(future, now)).toEqual({
      planTier: "free",
      reason: "period_not_started",
      effectiveThrough: null,
    });
    expect(
      effectiveSubscriptionEntitlement(subscription({ currentPeriodStart: "not-a-date" }), now),
    ).toEqual({ planTier: "free", reason: "invalid_period", effectiveThrough: null });
    expect(
      effectiveSubscriptionEntitlement(subscription({ currentPeriodEnd: "not-a-date" }), now),
    ).toEqual({ planTier: "free", reason: "invalid_period", effectiveThrough: null });
    expect(
      effectiveSubscriptionEntitlement(
        subscription({
          currentPeriodStart: new Date(now + 2 * DAY).toISOString(),
          currentPeriodEnd: new Date(now + DAY).toISOString(),
        }),
        now,
      ),
    ).toEqual({ planTier: "free", reason: "invalid_period", effectiveThrough: null });

    for (const status of ["unpaid", "incomplete", "incomplete_expired", "paused"] as const) {
      expect(effectiveSubscriptionEntitlement(subscription({ status }), now)).toEqual({
        planTier: "free",
        reason: "inactive",
        effectiveThrough: null,
      });
    }
  });

  it("keeps the current free-plan behavior when no paid entitlement applies", () => {
    const org = tenantStore.createOrganization("QT101 Free Plan");
    const now = Date.now();
    expect(effectiveSubscriptionEntitlement(null, now)).toEqual({
      planTier: "free",
      reason: "no_subscription",
      effectiveThrough: null,
    });
    expect(checkResourceQuota(org.id, "scans", now)).toMatchObject({
      planTier: "free",
      limit: PLAN_CATALOG.free.limits.monthlyScans,
    });
    expect(getSubscriptionSummary(org.id, now)).toMatchObject({
      effectivePlanTier: "free",
      plan: { tier: "free" },
    });
    expect(consumeMeteredUsage(org.id, "scans", 1, now).allowed).toBe(true);
  });

  it("applies effective plan to quota checks and subscription summaries", () => {
    const org = tenantStore.createOrganization("QT101 Quotas");
    const now = Date.now();
    tenantStore.upsertSubscription(org.id, {
      planTier: "pro",
      status: "active",
      billingCycle: "annual",
      currentPeriodStart: new Date(now - DAY).toISOString(),
      currentPeriodEnd: new Date(now + 300 * DAY).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now)).toMatchObject({
      planTier: "pro",
      limit: PLAN_CATALOG.pro.limits.monthlyScans,
    });

    tenantStore.upsertSubscription(org.id, {
      currentPeriodStart: new Date(now - 2 * DAY).toISOString(),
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
      currentPeriodStart: new Date(now - 10 * DAY).toISOString(),
      currentPeriodEnd: new Date(now - 2 * DAY).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("pro");
    tenantStore.upsertSubscription(org.id, {
      currentPeriodStart: new Date(now - 20 * DAY).toISOString(),
      currentPeriodEnd: new Date(now - 8 * DAY).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");
  });

  it("propagates Stripe renewal period and annual cycle through the event handler", async () => {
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
    const result = await processStripeBillingEvent({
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

  it("maps provider status transitions and period updates to effective entitlements", async () => {
    const org = tenantStore.createOrganization("QT101 Transitions");
    const now = Date.now();
    tenantStore.upsertSubscription(org.id, {
      planTier: "pro",
      status: "active",
      billingCycle: "monthly",
      currentPeriodStart: new Date(now - 30 * DAY).toISOString(),
      currentPeriodEnd: new Date(now - DAY).toISOString(),
    });
    const seconds = (offsetDays: number): number =>
      Math.floor((now + offsetDays * DAY) / 1000);
    const update = (status: string, startDays: number, endDays: number, interval = "month") =>
      processStripeBillingEvent({
        type: "customer.subscription.updated",
        data: {
          object: {
            metadata: { orgId: org.id, planTier: "pro" },
            status,
            subscription: "sub_qt101_transition",
            customer: "cus_qt101_transition",
            current_period_start: seconds(startDays),
            current_period_end: seconds(endDays),
            items: { data: [{ price: { recurring: { interval } } }] },
          },
        },
      });

    const pastDue = await update("past_due", -2, 10);
    expect(pastDue.subscription).toMatchObject({
      status: "past_due",
      billingCycle: "monthly",
      currentPeriodStart: new Date(seconds(-2) * 1000).toISOString(),
      currentPeriodEnd: new Date(seconds(10) * 1000).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("pro");

    const unpaid = await update("unpaid", -1, 30, "year");
    expect(unpaid.subscription).toMatchObject({
      status: "unpaid",
      billingCycle: "annual",
      currentPeriodStart: new Date(seconds(-1) * 1000).toISOString(),
      currentPeriodEnd: new Date(seconds(30) * 1000).toISOString(),
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");
    expect(getSubscriptionSummary(org.id, now)?.entitlement).toMatchObject({
      planTier: "free",
      reason: "inactive",
    });

    const paused = await update("paused", -1, 30);
    expect(paused.subscription).toMatchObject({ status: "paused" });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");

    const incomplete = await update("incomplete", -1, 30);
    expect(incomplete.subscription).toMatchObject({ status: "incomplete" });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");

    const unknown = await update("unexpected_provider_state", -1, 30);
    expect(unknown.subscription).toMatchObject({ status: "incomplete" });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");

    const incompleteExpired = await update("incomplete_expired", -1, 30);
    expect(incompleteExpired.subscription).toMatchObject({
      status: "canceled",
      planTier: "free",
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");

    const trialing = await update("trialing", 1, 31);
    expect(trialing.subscription).toMatchObject({
      status: "trialing",
      billingCycle: "monthly",
    });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("free");

    const active = await update("active", -1, 30);
    expect(active.subscription).toMatchObject({ status: "active" });
    expect(checkResourceQuota(org.id, "scans", now).planTier).toBe("pro");

    const canceled = await update("canceled", -1, 30);
    expect(canceled.subscription).toMatchObject({ status: "canceled", planTier: "free" });
  });
});
