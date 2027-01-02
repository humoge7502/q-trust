import type { FastifyReply, FastifyRequest } from "fastify";
import { requireApiKey, requireOperatorKey } from "./auth.js";
import { requireScope } from "./scopes.js";

type ProxyGuard = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

interface ProxiedRoute {
  guards: readonly ProxyGuard[];
  /** True when the upstream route's own preHandler enforces the scan quota. */
  metered: boolean;
}

/**
 * QT-80: the hosted scanner proxy must run the same authentication,
 * authorization and tenant-scope checks as the local route before forwarding.
 *
 * Keys are "<METHOD> <registered route pattern>". Only these registered
 * routes are proxied; in-process scanner routes (repo/snippet/dependency
 * discovery) and unknown paths fall through to normal local routing.
 *
 * Metering is deliberately NOT in this table. The upstream backend is the
 * single quota authority and runs the route's real `enforceUsageQuota`
 * middleware after re-authenticating the forwarded caller. Charging here too
 * would double-charge a shared store. The proxy only marks metered routes so
 * it can send a signed, request-bound operation id and make tunnel retries
 * idempotent (see services/proxy-accounting.ts).
 *
 * Keep in sync with routes/scanner.ts (`POST /v1/scan/source|manifests|full`
 * require an unbound operator principal + scan quota) and gpu-service.ts
 * (every GPU route requires an API key + scan:write scope, compute routes
 * consume the scan quota, and `/v1/gpu/status` is deliberately unmetered).
 */
const PROXIED_ROUTES: Readonly<Record<string, ProxiedRoute>> = {
  "POST /v1/scan/source": {
    guards: [requireApiKey, requireOperatorKey, requireScope("scan:write")],
    metered: true,
  },
  "POST /v1/scan/manifests": {
    guards: [requireApiKey, requireOperatorKey, requireScope("scan:write")],
    metered: true,
  },
  "POST /v1/scan/full": {
    guards: [requireApiKey, requireOperatorKey, requireScope("scan:write")],
    metered: true,
  },
  "GET /v1/gpu/status": {
    guards: [requireApiKey, requireScope("scan:write")],
    metered: false,
  },
  "POST /v1/gpu/side-channel/analyze": {
    guards: [requireApiKey, requireScope("scan:write")],
    metered: true,
  },
  "POST /v1/gpu/anomaly/score": {
    guards: [requireApiKey, requireScope("scan:write")],
    metered: true,
  },
  "GET /v1/gpu/quantum/estimate/:bits": {
    guards: [requireApiKey, requireScope("scan:write")],
    metered: true,
  },
  "POST /v1/gpu/rl/plan": {
    guards: [requireApiKey, requireScope("scan:write")],
    metered: true,
  },
};

/** True only for a registered proxied route whose upstream route meters. */
export function isMeteredProxiedRoute(request: FastifyRequest): boolean {
  const pattern = request.routeOptions?.url;
  if (!pattern) return false;
  return PROXIED_ROUTES[`${request.method} ${pattern}`]?.metered === true;
}

/**
 * @returns false when this request is not a registered proxied route;
 *          true when it is proxied (allowed, or denied with a reply sent).
 */
export async function applyProxiedRouteGuards(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  const pattern = request.routeOptions?.url;
  if (!pattern) return false;
  const route = PROXIED_ROUTES[`${request.method} ${pattern}`];
  if (!route) return false;

  for (const guard of route.guards) {
    const denied = await guard(request, reply);
    if (denied !== undefined || reply.sent) return true;
  }
  return true;
}
