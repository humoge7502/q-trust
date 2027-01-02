import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { enforceUsageQuota } from "../middleware/metering.js";
import { trackAnalytics } from "../services/analytics.js";
import { requireEnterpriseAuth, requirePermission } from "../middleware/rbac.js";
import {
  PLAN_CATALOG,
  billingProviderConfigured,
  cancelProviderSubscription,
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
  type BillingTransitionHooks,
  type BillingTransitionSnapshot,
  type StripeBillingEvent,
} from "../services/billing.js";
import {
  BillingCheckoutPersistenceError,

  BillingWebhookDuplicateError,
  TenantPersistenceConflictError,
  tenantStore,
  type BillingWebhookProvider,
  type PlanTier,
} from "../services/tenant-store.js";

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

async function billingPersistenceFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  eventKey: string,
  err: unknown,
  transition: BillingTransitionSnapshot | null,
): Promise<void> {
  const rollback = () => {
    if (transition) {
      tenantStore.rollbackBillingTransition({
        orgId: transition.orgId,
        previousSubscription: transition.previousSubscription,
        previousOrgPlan: transition.previousOrgPlan,
        auditEntryId: transition.auditEntryId,
      });
    }
    tenantStore.discardPendingBillingWebhookEvent(eventKey);
  };

  let committed = tenantStore.isBillingWebhookProcessedInCache(eventKey);
  if (!committed) {
    try {
      committed = Boolean(
        await tenantStore.findProcessedBillingWebhookEvent(eventKey, { bypassCache: true }),
      );
    } catch (lookupErr) {
      request.log.error(
        { err: lookupErr, eventKey },
        "Billing webhook commit-status lookup failed during recovery",
      );
    }
  }

  if (committed) {
    if (!tenantStore.persistenceEnabled()) {
      reply.code(200).send({ received: true, duplicate: true });
      return;
    }
    rollback();
    try {
      await tenantStore.recoverFromPersistenceConflict();
      reply.code(200).send({ received: true, duplicate: true });
    } catch (recoveryErr) {
      request.log.error(
        { err: recoveryErr, eventKey },
        "Billing webhook committed but local conflict recovery failed",
      );
      reply.code(503).send({
        error: "Billing webhook committed but local state could not be reconciled",
        code: "billing_webhook_recovery_failed",
      });
    }
    return;
  }

  const conflict =
    err instanceof TenantPersistenceConflictError ||
    err instanceof BillingWebhookDuplicateError;
  rollback();
  if (conflict && tenantStore.persistenceEnabled()) {
    try {
      await tenantStore.recoverFromPersistenceConflict();
    } catch (recoveryErr) {
      request.log.error(
        { err: recoveryErr, eventKey },
        "Billing webhook conflict recovery failed",
      );
      reply.code(503).send({
        error: "Billing webhook conflict recovery failed; provider must retry",
        code: "billing_webhook_recovery_failed",
      });
      return;
    }
    try {
      if (
        await tenantStore.findProcessedBillingWebhookEvent(eventKey, { bypassCache: true })
      ) {
        reply.code(200).send({ received: true, duplicate: true });
        return;
      }
    } catch {
      // fall through: provider retry is safer than acknowledging an unknown state
    }
  }
  request.log.error(
    { err, eventKey },
    conflict
      ? "Billing webhook conflict recovered; provider must retry"
      : "Billing webhook persistence failed; provider must retry",
  );
  reply.code(503).send({
    error: "Billing webhook could not be persisted",
    code: "billing_webhook_retry",
  });
}

/**
 * QT-100: a production webhook may not be processed or acknowledged unless the
 * durable inbox store exists. When persistence is enabled (all environments),
 * verify the schema; in production a missing durable store is always fatal.
 */
async function ensureBillingWebhookDurableStore(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  if (!tenantStore.persistenceEnabled()) {
    if (process.env.NODE_ENV === "production") {
      reply.code(503).send({
        error: "Billing webhook durable persistence is not configured",
        code: "billing_webhook_durability_unavailable",
      });
      return false;
    }
    return true;
  }
  try {
    await tenantStore.assertBillingWebhookInboxSchema();
    return true;
  } catch (err) {
    request.log.error(
      { err },
      "Billing webhook durable inbox schema is unavailable",
    );
    reply.code(503).send({
      error: "Billing webhook durable persistence schema is unavailable",
      code: "billing_webhook_durability_unavailable",
    });
    return false;
  }
}

/**
 * QT-100: reject a webhook before applying any transition unless its durable
 * inbox status is known. A database lookup failure is a retryable 503.
 */
async function billingWebhookAlreadyHandled(
  request: FastifyRequest,
  reply: FastifyReply,
  eventKey: string,
): Promise<boolean> {
  const pending = tenantStore.getPendingBillingWebhookEvent(eventKey);
  if (pending) {
    try {
      await tenantStore.flush();
    } catch (err) {
      await billingPersistenceFailure(request, reply, eventKey, err, null);
      return true;
    }
    reply.code(200).send({ received: true, duplicate: true });
    return true;
  }
  try {
    const processed = await tenantStore.findProcessedBillingWebhookEvent(eventKey);
    if (processed) {
      if (tenantStore.persistenceEnabled()) {
        try {
          await tenantStore.recoverFromPersistenceConflict();
        } catch (recoveryErr) {
          request.log.error(
            { err: recoveryErr, eventKey },
            "Billing webhook duplicate could not reconcile local state",
          );
          reply.code(503).send({
            error: "Billing webhook duplicate state could not be reconciled",
            code: "billing_webhook_recovery_failed",
          });
          return true;
        }
      }
      reply.code(200).send({ received: true, duplicate: true });
      return true;
    }
  } catch (err) {
    request.log.error(
      { err, eventKey },
      "Billing webhook inbox lookup failed; provider must retry",
    );
    reply.code(503).send({
      error: "Billing webhook could not be persisted",
      code: "billing_webhook_retry",
    });
    return true;
  }
  return false;
}

function queueBillingWebhookEvent(
  eventKey: string,
  provider: BillingWebhookProvider,
  eventType: string,
  orgId: string | null,
  transition: BillingTransitionSnapshot | null,
): void {
  tenantStore.queueBillingWebhookEvent(
    {
      eventKey,
      provider,
      eventType: eventType.slice(0, 128),
      orgId,
      processedAt: new Date().toISOString(),
    },
    transition,
  );
}

const billingWebhookChains = new Map<string, Promise<void>>();
const BILLING_WEBHOOK_SERIALIZATION_KEY = "billing-webhooks";

/**
 * QT-100: serialize all billing transitions in this process so recovery can
 * roll back exactly one event without interleaving another. Cross-replica
 * conflicts are resolved by the unique inbox row, snapshot version check, and
 * three-way snapshot merge in TenantStore.
 */
async function serializeBillingWebhook<T>(
  eventKey: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = billingWebhookChains.get(eventKey);
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  billingWebhookChains.set(eventKey, current);
  try {
    if (previous) await previous;
    return await task();
  } finally {
    release();
    if (billingWebhookChains.get(eventKey) === current) {
      billingWebhookChains.delete(eventKey);
    }
  }
}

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
      let checkout;
      try {
        checkout = await createBillingCheckout({
          orgId: claims.orgId,
          targetPlan: body.targetPlan,
          billingCycle: body.billingCycle ?? "monthly",
          actorUserId: claims.sub,
          actorEmail: claims.email,
        });
      } catch (err) {
        if (err instanceof BillingCheckoutPersistenceError) {
          return reply.code(503).send({
            error:
              "Billing checkout state is unavailable; no provider session was created",
            code: "billing_state_unavailable",
          });
        }
        throw err;
      }
      if (checkout.status === "pending_payment") {
        try {
          // Make the intent durable before a provider session can be opened;
          // its checkoutSessionId is also the provider idempotency key.
          await tenantStore.flush();
        } catch {
          return reply.code(503).send({
            error: "Billing checkout intent could not be persisted; no provider session was created",
            code: "billing_state_unavailable",
          });
        }
      }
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
      if (checkout.purchasable && checkout.status === "pending_payment" && !checkout.checkoutUrl) {
        let session;
        try {
          session = await createProviderCheckoutSession({
            orgId: claims.orgId,
            targetPlan: body.targetPlan,
            billingCycle: body.billingCycle ?? "monthly",
            customerEmail: claims.email,
            idempotencyKey: checkout.checkoutSessionId,
          });
        } catch {
          return reply.code(502).send({
            error: "Payment provider checkout could not be created; no charge was made",
            code: "billing_provider_unavailable",
          });
        }
        if (session) {
          let recorded;
          try {
            recorded = await tenantStore.recordBillingCheckoutProviderSession(
              claims.orgId,
              checkout.checkoutSessionId,
              {
                provider: session.provider,
                providerSessionId: session.providerSessionId,
                checkoutUrl: session.checkoutUrl,
              },
            );
          } catch {
            return reply.code(503).send({
              error:
                "Payment provider session was created but could not be persisted; retry safely",
              code: "billing_state_unavailable",
            });
          }
          if (!recorded) {
            return reply.code(409).send({
              error:
                "Checkout intent was superseded before the provider session could be recorded; retry checkout",
              code: "billing_checkout_intent_superseded",
            });
          }
          try {
            // Persist the rest of the request state; the canonical intent row
            // has already been updated conditionally on the claimed session id.
            await tenantStore.flush();
          } catch {
            return reply.code(503).send({
              error:
                "Payment provider session was created but could not be persisted; retry safely",
              code: "billing_state_unavailable",
            });
          }
          return reply.code(200).send({
            ...checkout,
            provider: session.provider,
            providerSessionId: session.providerSessionId,
            checkoutUrl: session.checkoutUrl,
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
        const secret = resolveStripeWebhookSecret();
        if (!verifyStripeWebhookSignature(rawPayload, stripeSig, secret)) {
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
        if (!(await ensureBillingWebhookDurableStore(request, reply))) return reply;
        return await serializeBillingWebhook(BILLING_WEBHOOK_SERIALIZATION_KEY, async () => {
          const alreadyHandled = await billingWebhookAlreadyHandled(request, reply, replayKey);
          if (alreadyHandled) return reply;
          if (!tenantStore.hasPendingBillingWebhookCapacity(replayKey)) {
            return reply.code(503).send({
              error: "Billing webhook queue is full; provider must retry",
              code: "billing_webhook_busy",
            });
          }
          const transitionRef: { current: BillingTransitionSnapshot | null } = { current: null };
          const hooks: BillingTransitionHooks = {
            onTransition: (snapshot) => {
              transitionRef.current = snapshot;
            },
            onAudit: (auditEntryId) => {
              if (transitionRef.current) transitionRef.current.auditEntryId = auditEntryId;
            },
          };
          let result: ReturnType<typeof processStripeBillingEvent>;
          try {
            result = processStripeBillingEvent(event, hooks);
          } catch (err) {
            if (transitionRef.current) {
              tenantStore.rollbackBillingTransition(transitionRef.current);
            }
            throw err;
          }
          if (!result.handled) {
            try {
              queueBillingWebhookEvent(
                replayKey,
                "stripe",
                event.type ?? "unknown",
                result.orgId,
                transitionRef.current,
              );
            } catch (err) {
              if (transitionRef.current) {
                tenantStore.rollbackBillingTransition(transitionRef.current);
              }
              request.log.error(
                { err, eventKey: replayKey },
                "Billing webhook could not be queued",
              );
              return reply.code(503).send({
                error: "Billing webhook queue is full; provider must retry",
                code: "billing_webhook_busy",
              });
            }
            try {
              await tenantStore.flush();
            } catch (err) {
              await billingPersistenceFailure(
                request,
                reply,
                replayKey,
                err,
                transitionRef.current,
              );
              return reply;
            }
            return reply.code(200).send({ received: true, ignored: true });
          }
          if (!result.subscription) {
            return reply.code(404).send({ error: "Organization subscription not found" });
          }
          try {
            queueBillingWebhookEvent(
              replayKey,
              "stripe",
              event.type ?? "unknown",
              result.orgId,
              transitionRef.current,
            );
          } catch (err) {
            if (transitionRef.current) {
              tenantStore.rollbackBillingTransition(transitionRef.current);
            }
            request.log.error(
              { err, eventKey: replayKey },
              "Billing webhook could not be queued",
            );
            return reply.code(503).send({
              error: "Billing webhook queue is full; provider must retry",
              code: "billing_webhook_busy",
            });
          }
          try {
            await tenantStore.flush();
          } catch (err) {
            await billingPersistenceFailure(
              request,
              reply,
              replayKey,
              err,
              transitionRef.current,
            );
            return reply;
          }
          trackAnalytics(request.log, "subscription_activated", {
            plan_tier: result.subscription.planTier,
            billing_cycle: result.subscription.billingCycle,
          });
          return reply.code(200).send({ received: true, subscription: result.subscription });
        });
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
      // JSON parser (CTO-F/QT-65) — re-serializing request.body would break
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
      if (!(await ensureBillingWebhookDurableStore(request, reply))) return reply;
      return await serializeBillingWebhook(BILLING_WEBHOOK_SERIALIZATION_KEY, async () => {
        const alreadyHandled = await billingWebhookAlreadyHandled(request, reply, replayKey);
        if (alreadyHandled) return reply;
        if (!tenantStore.hasPendingBillingWebhookCapacity(replayKey)) {
          return reply.code(503).send({
            error: "Billing webhook queue is full; provider must retry",
            code: "billing_webhook_busy",
          });
        }
        const transitionRef: { current: BillingTransitionSnapshot | null } = { current: null };
        const hooks: BillingTransitionHooks = {
          onTransition: (snapshot) => {
            transitionRef.current = snapshot;
          },
          onAudit: (auditEntryId) => {
            if (transitionRef.current) transitionRef.current.auditEntryId = auditEntryId;
          },
        };
        let updated: ReturnType<typeof processBillingWebhookEvent>;
        try {
          updated = processBillingWebhookEvent(
            {
              ...(internalEvent as unknown as Parameters<typeof processBillingWebhookEvent>[0]),
              eventCreatedAt: new Date(ts * 1000).toISOString(),
            },
            hooks,
          );
        } catch (err) {
          if (transitionRef.current) {
            tenantStore.rollbackBillingTransition(transitionRef.current);
          }
          throw err;
        }
        if (!updated) {
          return reply.code(404).send({ error: "Organization subscription not found" });
        }
        try {
          queueBillingWebhookEvent(
            replayKey,
            "internal",
            internalEvent.type,
            updated.orgId,
            transitionRef.current,
          );
        } catch (err) {
          if (transitionRef.current) {
            tenantStore.rollbackBillingTransition(transitionRef.current);
          }
          request.log.error(
            { err, eventKey: replayKey },
            "Billing webhook could not be queued",
          );
          return reply.code(503).send({
            error: "Billing webhook queue is full; provider must retry",
            code: "billing_webhook_busy",
          });
        }
        try {
          await tenantStore.flush();
        } catch (err) {
          await billingPersistenceFailure(
            request,
            reply,
            replayKey,
            err,
            transitionRef.current,
          );
          return reply;
        }
        trackAnalytics(request.log, "subscription_activated", {
          plan_tier: updated.planTier,
          billing_cycle: updated.billingCycle,
        });
        return reply.code(200).send({ received: true, subscription: updated });
      });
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
