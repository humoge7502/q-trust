import type { FastifyReply, FastifyRequest } from "fastify";
import { consumeMeteredUsage } from "../services/billing.js";
import { trackAnalytics } from "../services/analytics.js";

/**
 * Usage metering for organisation-bound credentials (D-05).
 *
 * Plan quotas (PLAN_CATALOG) cover scans, AI queries and reports. Operator
 * credentials, unbound static keys and dev-open local requests have no
 * organisation and stay unmetered. Org-bound requests resolve to one org and
 * consume quota before the route does any work.
 */

export type MeteredMetric = "scans" | "ai_queries" | "reports";

const TENANT_ORG_DID_PREFIX = "did:qtrust:org:";

/** Resolve the organisation a request is acting for, or null when unbound. */
export function meteredOrgId(request: FastifyRequest): string | null {
  // Enterprise JWTs carry the org id directly (requireEnterpriseAuth).
  const enterpriseOrgId = request.enterpriseUser?.orgId;
  if (typeof enterpriseOrgId === "string" && enterpriseOrgId.length > 0) {
    return enterpriseOrgId;
  }
  // Tenant API keys and `key=did:qtrust:org:<id>` static bindings carry the
  // organisation as a DID.
  const org = request.operatorAuth?.org;
  if (org?.kind === "did" && org.did.startsWith(TENANT_ORG_DID_PREFIX)) {
    const orgId = org.did.slice(TENANT_ORG_DID_PREFIX.length);
    if (orgId.length > 0) return orgId;
  }
  return null;
}

/**
 * Fastify preHandler factory enforcing a monthly plan quota for the caller's
 * organisation. Must run after authentication (requireApiKey or
 * requirePermission) so the org binding is populated.
 */
export function enforceUsageQuota(metric: MeteredMetric) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const orgId = meteredOrgId(request);
    if (orgId === null) return undefined;

    const result = consumeMeteredUsage(orgId, metric, 1);
    if (!result.allowed) {
      trackAnalytics(request.log, "quota_exceeded", {
        resource: metric,
        plan_tier: result.quota?.planTier ?? null,
      });
      return reply.code(402).send({
        error: `Monthly ${metric.replace("_", " ")} quota exceeded for the current plan.`,
        code: "quota_exceeded",
        quota: result.quota,
      });
    }
    return undefined;
  };
}
