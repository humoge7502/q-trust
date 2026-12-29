import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { enforceUsageQuota } from "../middleware/metering.js";
import { trackAnalytics } from "../services/analytics.js";
import { requireEnterpriseAuth, requirePermission } from "../middleware/rbac.js";
import {
  PLAN_CATALOG,
  billingProviderConfigured,
  cancelProviderSubscription,
  consumeBillingWebhookReplayProtection,
  createBillingCheckout,
  createProviderCheckoutSession,
  generateEnterpriseReport,
  getSubscriptionSummary,
  onboardEnterpriseCustomer,
  processBillingWebhookEvent,
  processStripeBillingEvent,
  resolveStripeWebhookSecret,
  verifyBillingWebhookSignature,
  verifyStripeWebhookSignature,
  type StripeBillingEvent,
} from "../services/billing.js";
import { tenantStore, type PlanTier } from "../services/tenant-store.js";

/**
 * Stage 6 — SaaS Commercialization Routes.
 *
 * Exposes:
 *  - GET  /v1/billing/plans               (public plan & quota catalog)
 *  - POST /v1/billing/onboard             (self-serve customer onboarding)
 *  - GET  /v1/billing/subscription        (active plan + live usage & quotas)
 *  - POST /v1/billing/checkout            (upgrade/downgrade plan checkout)
 *  - POST /v1/billing/webhook             (HMAC-SHA256 verified billing webhook)
 *  - GET  /v1/billing/enterprise-report   (executive PQC & governance report)
 */

const PlanTierSchema = Type.Union([
  Type.Literal("free"),
  Type.Literal("pro"),
  Type.Literal("enterprise"),
]);

export async function registerBillingRoutes(server: FastifyInstance): Promise<void> {
  server.get("/v1/billing/plans", async (_request, reply) => {
    return reply.code(200).send({
      currency: "USD",
      providerConfigured: billingProviderConfigured(),
      canonicalPricingUrl: "/pricing",
      billingNote:
        "Published commercial pricing is the assurance-led model at /pricing. In-product subscription tiers below are an indicative reference catalog; paid tiers are not purchasable unless the owner approves pricing and configures a payment provider.",
      plans: [PLAN_CATALOG.free, PLAN_CATALOG.pro, PLAN_CATALOG.enterprise],
    });
  });

  server.post(
    "/v1/billing/onboard",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          organizationName: Type.String({ minLength: 2, maxLength: 120 }),
          ownerEmail: Type.String({ minLength: 5, maxLength: 180 }),
          ownerName: Type.String({ minLength: 2, maxLength: 120 }),
          password: Type.String({ minLength: 8, maxLength: 128 }),
          planTier: Type.Optional(PlanTierSchema),
          initialProjectName: Type.Optional(Type.String({ minLength: 2, maxLength: 120 })),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as {
        organizationName: string;
        ownerEmail: string;
        ownerName: string;
        password: string;
        planTier?: PlanTier;
        initialProjectName?: string;
      };
      if (body.planTier && body.planTier !== "free") {
        return reply.code(400).send({
          error: "Paid plans require a verified billing checkout and webhook. Self-serve onboarding starts on the free tier.",
          code: "paid_plan_requires_billing",
        });
      }
      if (!body.ownerEmail.includes("@")) {
        return reply.code(400).send({ error: "Valid email address is required" });
      }
      if (tenantStore.getUserByEmail(body.ownerEmail)) {
        return reply.code(409).send({ error: "An account with this email already exists" });
      }
      const result = onboardEnterpriseCustomer(body);
      trackAnalytics(request.log, "workspace_created", {
        plan_tier: "free",
        has_initial_project: Boolean(body.initialProjectName),
      });
      return reply.code(201).send(result);
    },
  );

  server.get(
    "/v1/billing/subscription",
    { preHandler: requireEnterpriseAuth },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const summary = getSubscriptionSummary(claims.orgId);
      if (!summary) return reply.code(404).send({ error: "Subscription not found" });
      return reply.code(200).send(summary);
    },
  );

  server.post(
    "/v1/billing/checkout",
    {
      preHandler: requirePermission("billing:manage"),
      schema: {
        body: Type.Object({
          targetPlan: PlanTierSchema,
          billingCycle: Type.Optional(Type.Union([Type.Literal("monthly"), Type.Literal("annual")])),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const body = request.body as {
        targetPlan: PlanTier;
        billingCycle?: "monthly" | "annual";
      };
      if (body.targetPlan === "free") {
        const current = tenantStore.getSubscription(claims.orgId);
        if (
          current?.providerSubscriptionId &&
          current.planTier !== "free" &&
          billingProviderConfigured()
        ) {
          try {
            await cancelProviderSubscription({
              providerSubscriptionId: current.providerSubscriptionId,
            });
          } catch {
            return reply.code(502).send({
              error: "Payment provider subscription could not be cancelled; plan unchanged",
              code: "billing_provider_cancel_failed",
            });
          }
        }
      } else {
        const current = tenantStore.getSubscription(claims.orgId);
        const requestedCycle = body.billingCycle ?? "monthly";
        if (current?.providerSubscriptionId && current.planTier !== "free") {
          const sameActivePlan =
            current.planTier === body.targetPlan &&
            current.billingCycle === requestedCycle &&
            ["active", "trialing", "past_due"].includes(current.status);
          if (!sameActivePlan) {
            return reply.code(409).send({
              error:
                "Paid plan changes with an active provider subscription require provider lifecycle support; cancel to free first or use the provider portal",
              code: "billing_provider_plan_change_unsupported",
            });
          }
        }
      }
      const checkout = createBillingCheckout({
        orgId: claims.orgId,
        targetPlan: body.targetPlan,
        billingCycle: body.billingCycle ?? "monthly",
        actorUserId: claims.sub,
        actorEmail: claims.email,
      });
      trackAnalytics(request.log, "checkout_started", {
        target_plan: body.targetPlan,
        billing_cycle: body.billingCycle ?? "monthly",
        provider_configured: checkout.providerConfigured,
      });
      if (checkout.status === "pending_payment") {
        trackAnalytics(request.log, "checkout_pending", {
          target_plan: body.targetPlan,
          billing_cycle: body.billingCycle ?? "monthly",
          provider_configured: checkout.providerConfigured,
        });
      }
      // F-12: when the provider is configured AND the owner has approved paid
      // pricing, open a real provider checkout session. The subscription still
      // activates only from a verified webhook — never from this response.
      if (checkout.purchasable && checkout.status === "pending_payment") {
        try {
          const session = await createProviderCheckoutSession({
            orgId: claims.orgId,
            targetPlan: body.targetPlan,
            billingCycle: body.billingCycle ?? "monthly",
            customerEmail: claims.email,
          });
          if (session) {
            return reply.code(200).send({
              ...checkout,
              provider: session.provider,
              providerSessionId: session.providerSessionId,
              checkoutUrl: session.checkoutUrl,
            });
          }
        } catch {
          return reply.code(502).send({
            error: "Payment provider checkout could not be created; no charge was made",
            code: "billing_provider_unavailable",
          });
        }
      }
      return reply.code(200).send(checkout);
    },
  );

  server.post(
    "/v1/billing/webhook",
    {
      schema: {
        body: Type.Object({
          // Internal signed webhook uses the narrow union below; Stripe
          // events carry provider types (`checkout.session.completed`, …).
          // The handler validates the internal shape explicitly.
          type: Type.String({ minLength: 1, maxLength: 128 }),
          id: Type.Optional(Type.String()),
          data: Type.Optional(Type.Any()),
          orgId: Type.Optional(Type.String({ minLength: 1 })),
          planTier: Type.Optional(PlanTierSchema),
          providerCustomerId: Type.Optional(Type.String()),
          providerSubscriptionId: Type.Optional(Type.String()),
        }),
      },
    },
    async (request, reply) => {
      const rawPayload =
        (request as FastifyRequest & { rawBody?: string }).rawBody ??
        JSON.stringify(request.body);
      const stripeSig = request.headers["stripe-signature"];
      if (typeof stripeSig === "string") {
        // F-12: Stripe-signed provider webhook. Secret is the Stripe endpoint
        // signing secret (falls back to the shared billing webhook secret).
        let stripeSecret: string;
        try {
          stripeSecret = resolveStripeWebhookSecret();
        } catch {
          return reply.code(503).send({
            error: "Stripe billing webhook is not configured",
            code: "billing_stripe_webhook_unavailable",
          });
        }
        if (!verifyStripeWebhookSignature(rawPayload, stripeSig, stripeSecret)) {
          return reply.code(401).send({
            error: "Invalid Stripe webhook signature",
            code: "billing_webhook_invalid_signature",
          });
        }
        let event: StripeBillingEvent;
        try {
          event = JSON.parse(rawPayload) as StripeBillingEvent;
        } catch {
          return reply.code(400).send({ error: "Invalid webhook JSON" });
        }
        const replayKey =
          typeof event.id === "string" && event.id.length > 0
            ? `stripe:${event.id}`
            : `stripe-sig:${stripeSig}`;
        if (!(await consumeBillingWebhookReplayProtection(replayKey))) {
          return reply.code(409).send({
            error: "Duplicate billing webhook (replay detected)",
            code: "billing_webhook_replayed",
          });
        }
        const result = processStripeBillingEvent(event);
        if (!result.handled) {
          return reply.code(200).send({ received: true, ignored: true });
        }
        if (!result.subscription) {
          return reply.code(404).send({ error: "Organization subscription not found" });
        }
        trackAnalytics(request.log, "subscription_activated", {
          plan_tier: result.subscription.planTier,
          billing_cycle: result.subscription.billingCycle,
        });
        return reply.code(200).send({ received: true, subscription: result.subscription });
      }

      const sig = request.headers["x-qtrust-billing-signature"];
      const tsHeader = request.headers["x-qtrust-billing-timestamp"];
      if (typeof tsHeader !== "string" || tsHeader.trim() === "") {
        return reply.code(401).send({
          error: "Billing webhook timestamp is required",
          code: "billing_webhook_timestamp_required",
        });
      }
      const tsText = tsHeader.trim();
      const ts = Number(tsText);
      if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
        return reply.code(401).send({
          error: "Billing webhook timestamp outside the allowed 5-minute window",
          code: "billing_webhook_stale",
        });
      }
      // Verify the HMAC over timestamp + raw request bytes captured by the
      // JSON parser (CTO-F/QT-65). Re-serializing request.body would break
      // against a real provider and depends on key order.
      if (typeof sig !== "string" || !verifyBillingWebhookSignature(rawPayload, sig, tsText)) {
        return reply.code(401).send({ error: "Invalid billing webhook signature" });
      }
      const internalEvent = request.body as {
        type: string;
        orgId?: string;
        planTier?: PlanTier;
        providerCustomerId?: string;
        providerSubscriptionId?: string;
      };
      if (
        !internalEvent.type ||
        typeof internalEvent.orgId !== "string" ||
        internalEvent.orgId.length === 0 ||
        !["subscription.updated", "subscription.canceled", "invoice.payment_failed"].includes(
          internalEvent.type,
        )
      ) {
        return reply.code(400).send({ error: "Invalid internal billing webhook event" });
      }
      const eventId = request.headers["x-qtrust-billing-event-id"];
      const signatureKey = sig.replace(/^sha256=/i, "").trim();
      const replayKey =
        typeof eventId === "string" && eventId.trim() !== ""
          ? `id:${eventId.trim()}`
          : `sig:${signatureKey}`;
      if (!(await consumeBillingWebhookReplayProtection(replayKey))) {
        return reply.code(409).send({
          error: "Duplicate billing webhook (replay detected)",
          code: "billing_webhook_replayed",
        });
      }
      const updated = processBillingWebhookEvent({
        ...(internalEvent as unknown as Parameters<typeof processBillingWebhookEvent>[0]),
        eventCreatedAt: new Date(ts * 1000).toISOString(),
      });
      if (!updated) {
        return reply.code(404).send({ error: "Organization subscription not found" });
      }
      trackAnalytics(request.log, "subscription_activated", {
        plan_tier: updated.planTier,
        billing_cycle: updated.billingCycle,
      });
      return reply.code(200).send({ received: true, subscription: updated });
    },
  );

  server.get(
    "/v1/billing/enterprise-report",
    {
      preHandler: [requirePermission("projects:read"), enforceUsageQuota("reports")],
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const report = generateEnterpriseReport(claims.orgId);
      if (!report) return reply.code(404).send({ error: "Organization not found" });
      return reply.code(200).send(report);
    },
  );
}
