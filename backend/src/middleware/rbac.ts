import type { FastifyReply, FastifyRequest } from "fastify";
import {
  verifyAccessTokenShared,
  type AccessTokenClaims,
  type EnterpriseRole,
} from "../services/enterprise-auth.js";

/**
 * Stage 5 — Role-Based Access Control (RBAC) & Tenant Isolation Middleware.
 */

export type Permission =
  | "org:manage"
  | "members:manage"
  | "apikeys:manage"
  | "projects:read"
  | "projects:write"
  | "assets:read"
  | "assets:write"
  | "audit:read"
  | "billing:manage"
  | "kms:sign"
  | "kms:rotate";

const ROLE_PERMISSIONS: Record<EnterpriseRole, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([
    "org:manage",
    "members:manage",
    "apikeys:manage",
    "projects:read",
    "projects:write",
    "assets:read",
    "assets:write",
    "audit:read",
    "billing:manage",
    "kms:sign",
    "kms:rotate",
  ]),
  admin: new Set<Permission>([
    "org:manage",
    "members:manage",
    "apikeys:manage",
    "projects:read",
    "projects:write",
    "assets:read",
    "assets:write",
    "audit:read",
    "billing:manage",
    "kms:sign",
  ]),
  security_engineer: new Set<Permission>([
    "projects:read",
    "projects:write",
    "assets:read",
    "assets:write",
    "audit:read",
    "kms:sign",
  ]),
  analyst: new Set<Permission>([
    "projects:read",
    "assets:read",
    "assets:write",
    "audit:read",
  ]),
  auditor: new Set<Permission>([
    "projects:read",
    "assets:read",
    "audit:read",
  ]),
  viewer: new Set<Permission>([
    "projects:read",
    "assets:read",
  ]),
};

declare module "fastify" {
  interface FastifyRequest {
    enterpriseUser?: AccessTokenClaims;
  }
}

export function hasPermission(role: EnterpriseRole, perm: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(perm) ?? false;
}

/** Verify Bearer JWT and populate `request.enterpriseUser`. */
export async function requireEnterpriseAuth(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const auth = request.headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "Missing or invalid Authorization Bearer token" });
  }
  const token = auth.slice("Bearer ".length).trim();
  const claims = await verifyAccessTokenShared(token);
  if (!claims) {
    return reply.code(401).send({ error: "Invalid or expired access token" });
  }
  request.enterpriseUser = claims;
  return undefined;
}

/** Factory returning a Fastify preHandler enforcing a specific RBAC permission. */
export function requirePermission(permission: Permission) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const authFail = await requireEnterpriseAuth(request, reply);
    if (authFail !== undefined) return authFail;
    const user = request.enterpriseUser!;
    if (!hasPermission(user.role, permission)) {
      return reply.code(403).send({
        error: `Role '${user.role}' lacks required permission '${permission}'`,
        code: "rbac_forbidden",
      });
    }
    return undefined;
  };
}

/** Enforce strict tenant boundary: caller's JWT orgId must match targetOrgId. */
export function assertTenantScope(
  user: AccessTokenClaims,
  targetOrgId: string,
  reply: FastifyReply,
): boolean {
  if (user.orgId !== targetOrgId) {
    reply.code(403).send({
      error: "Cross-tenant access denied",
      code: "tenant_isolation_violation",
    });
    return false;
  }
  return true;
}
