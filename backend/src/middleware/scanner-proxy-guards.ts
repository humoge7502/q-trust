import type { FastifyReply, FastifyRequest } from "fastify";
import { requireApiKey, requireOperatorKey } from "./auth.js";
import { requireScope } from "./scopes.js";
import { enforceUsageQuota } from "./metering.js";

type ProxyGuard = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

const scanQuota = enforceUsageQuota("scans");

/**
 * QT-80: the hosted scanner proxy must run the same authentication,
 * authorization and quota middleware as the local route before forwarding
 * anything upstream.
 *
 * Keys are "<METHOD> <registered route pattern>". Only these registered
 * routes are proxied; in-process scanner routes (repo/snippet/dependency
 * discovery) and unknown paths fall through to normal local routing.
 *
 * Keep in sync with routes/scanner.ts (`POST /v1/scan/source|manifests|full`
 * require an unbound operator principal + scan quota) and gpu-service.ts
 * (every GPU route requires an API key, compute routes consume the scan
 * quota, and `/v1/gpu/status` is deliberately unmetered).
 */
const PROXIED_ROUTE_GUARDS: Readonly<Record<string, readonly ProxyGuard[]>> = {
  "POST /v1/scan/source": [requireApiKey, requireOperatorKey, requireScope("scan:write"), scanQuota],
  "POST /v1/scan/manifests": [requireApiKey, requireOperatorKey, requireScope("scan:write"), scanQuota],
  "POST /v1/scan/full": [requireApiKey, requireOperatorKey, requireScope("scan:write"), scanQuota],
  "GET /v1/gpu/status": [requireApiKey, requireScope("scan:write")],
  "POST /v1/gpu/side-channel/analyze": [requireApiKey, requireScope("scan:write"), scanQuota],
  "POST /v1/gpu/anomaly/score": [requireApiKey, requireScope("scan:write"), scanQuota],
  "GET /v1/gpu/quantum/estimate/:bits": [requireApiKey, requireScope("scan:write"), scanQuota],
  "POST /v1/gpu/rl/plan": [requireApiKey, requireScope("scan:write"), scanQuota],
};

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
  const guards = PROXIED_ROUTE_GUARDS[`${request.method} ${pattern}`];
  if (!guards) return false;

  for (const guard of guards) {
    const denied = await guard(request, reply);
    if (denied !== undefined || reply.sent) return true;
  }
  return true;
}
