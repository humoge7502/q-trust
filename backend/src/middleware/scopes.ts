import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * QT-72: enforce a tenant API-key scope on a route.
 *
 * Static operator keys and operator sessions have unrestricted access; local
 * dev-open requests (no operatorAuth) stay open as before. Tenant API keys are
 * bound to their persisted scopes and are refused when the required scope is
 * missing. Enterprise JWTs are authorized by the RBAC guard on their routes
 * (they have no tenantApiKeyId), not by this API-key scope list.
 */
export function requireScope(scope: string) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const actor = request.operatorAuth;
    if (!actor) return undefined;
    if (actor.type === "static" || actor.type === "session") return undefined;
    if (actor.type === "tenant" && !actor.tenantApiKeyId) return undefined;
    if (Array.isArray(actor.scopes) && actor.scopes.includes(scope)) return undefined;
    return reply.code(403).send({
      error: `API key lacks required scope: ${scope}`,
      code: "insufficient_scope",
      required_scope: scope,
    });
  };
}
