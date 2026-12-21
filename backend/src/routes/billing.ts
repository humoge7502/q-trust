import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import { requireEnterpriseAuth, requirePermission } from "../middleware/rbac.js";
import {
  PLAN_CATALOG,
  createBillingCheckout,
  generateEnterpriseReport,
  getSubscriptionSummary,
  onboardEnterpriseCustomer,
  processBillingWebhookEvent,
  verifyBillingWebhookSignature,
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
      plans: [PLAN_CATALOG.free, PLAN_CATALOG.pro, PLAN_CATALOG.enterprise],
    });
  });

  server.post(
    "/v1/billing/onboard",
    {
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
      if (!body.ownerEmail.includes("@")) {
        return reply.code(400).send({ error: "Valid email address is required" });
      }
      if (tenantStore.getUserByEmail(body.ownerEmail)) {
        return reply.code(409).send({ error: "An account with this email already exists" });
      }
      const result = onboardEnterpriseCustomer(body);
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
          activateImmediately: Type.Optional(Type.Boolean()),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const body = request.body as {
        targetPlan: PlanTier;
        billingCycle?: "monthly" | "annual";
        activateImmediately?: boolean;
      };
      const checkout = createBillingCheckout({
        orgId: claims.orgId,
        targetPlan: body.targetPlan,
        billingCycle: body.billingCycle ?? "monthly",
        actorUserId: claims.sub,
        actorEmail: claims.email,
        activateImmediately: body.activateImmediately,
      });
      return reply.code(200).send(checkout);
    },
  );

  server.post(
    "/v1/billing/webhook",
    {
      schema: {
        body: Type.Object({
          type: Type.Union([
            Type.Literal("subscription.updated"),
            Type.Literal("subscription.canceled"),
            Type.Literal("invoice.payment_failed"),
          ]),
          orgId: Type.String({ minLength: 1 }),
          planTier: Type.Optional(PlanTierSchema),
          providerCustomerId: Type.Optional(Type.String()),
          providerSubscriptionId: Type.Optional(Type.String()),
        }),
      },
    },
    async (request, reply) => {
      const sig = request.headers["x-qtrust-billing-signature"];
      const rawPayload = JSON.stringify(request.body);
      if (typeof sig !== "string" || !verifyBillingWebhookSignature(rawPayload, sig)) {
        return reply.code(401).send({ error: "Invalid billing webhook signature" });
      }
      const updated = processBillingWebhookEvent(
        request.body as Parameters<typeof processBillingWebhookEvent>[0],
      );
      if (!updated) {
        return reply.code(404).send({ error: "Organization subscription not found" });
      }
      return reply.code(200).send({ received: true, subscription: updated });
    },
  );

  server.get(
    "/v1/billing/enterprise-report",
    { preHandler: requirePermission("projects:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const report = generateEnterpriseReport(claims.orgId);
      if (!report) return reply.code(404).send({ error: "Organization not found" });
      return reply.code(200).send(report);
    },
  );
}
