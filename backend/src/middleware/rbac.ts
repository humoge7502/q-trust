import type { FastifyReply, FastifyRequest } from "fastify";
import {
  verifyAccessTokenShared,
  type AccessTokenClaims,
  type EnterpriseRole,
} from "../services/enterprise-auth.js";
import { tenantStore, type TenantStore } from "../services/tenant-store.js";
import { EnterpriseAuthStateUnavailableError } from "../services/enterprise-auth-state-error.js";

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

/**
 * QT-52: re-read the caller's membership so authority always comes from the
 * store rather than from the token.
 *
 * The JWT carries `role` and `orgId` minted at login and lives for 8 hours.
 * Trusting those alone meant a member demoted to viewer kept admin
 * permissions, and a member removed from the organisation kept full access,
 * until the token expired — with no way for an owner to cut them off.
 *
 * Shared by every JWT entry point (requireEnterpriseAuth and the mixed
 * API-key/JWT gate in middleware/auth.ts) so a second gate cannot silently
 * reintroduce the bypass.
 *
 * Returns null when the membership is gone, in which case the caller must
 * fail closed. The tenant store is currently replica-local (see
 * docs/KNOWN_LIMITATIONS.md), so revocation is immediate on the replica that
 * served the removal and converges as other replicas observe the change.
 */
export function revalidatedEnterpriseUser(
  claims: AccessTokenClaims,
): AccessTokenClaims | null {
  const membership = tenantStore.getMembershipForUser(claims.sub, claims.orgId);
  if (!membership) return null;
  const user = tenantStore.getUserById(claims.sub);
  if (!user) return null;
  if (user.credentialVersion && claims.cv !== user.credentialVersion) return null;
  return { ...claims, role: membership.role };
}

/**
 * QT-86 review: on PostgreSQL-backed replicas the credential version is read
 * from the normalized users table, so a password reset on another replica
 * invalidates access tokens immediately. Missing/!readable auth state fails
 * closed through the typed error and never falls back to snapshot state.
 */
export async function revalidatedEnterpriseUserAuthoritative(
  claims: AccessTokenClaims,
  store: TenantStore = tenantStore,
): Promise<AccessTokenClaims | null> {
  const membership = store.getMembershipForUser(claims.sub, claims.orgId);
  if (!membership) return null;
  const user = store.getUserById(claims.sub);
  if (!user) return null;
  if (!(await store.isCredentialVersionCurrent(claims.sub, claims.cv))) return null;
  return { ...claims, role: membership.role };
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
  let user: AccessTokenClaims | null;
  try {
    user = await revalidatedEnterpriseUserAuthoritative(claims);
  } catch (err) {
    if (err instanceof EnterpriseAuthStateUnavailableError) {
      return reply.code(503).send({
        error: "Authentication state is unavailable",
        code: "auth_state_unavailable",
      });
    }
    throw err;
  }
  if (!user) {
    return reply.code(401).send({
      error: "Membership is no longer active for this organisation",
      code: "membership_revoked",
    });
  }
  request.enterpriseUser = user;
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

/**
 * QT-86: gate high-impact actions on a verified email. Enforced in production
 * and when QTRUST_REQUIRE_EMAIL_VERIFICATION=1; existing development/test
 * flows stay usable without a mail provider.
 */
export async function requireVerifiedEnterpriseEmail(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const claims = request.enterpriseUser;
  if (!claims) {
    return reply.code(401).send({ error: "Missing or invalid Authorization Bearer token" });
  }
  const enforce =
    process.env.NODE_ENV === "production" ||
    process.env.QTRUST_REQUIRE_EMAIL_VERIFICATION === "1";
  if (!enforce) return undefined;
  const user = tenantStore.getUserById(claims.sub);
  if (!user || user.emailVerified !== true) {
    return reply.code(403).send({
      error: "Verify your email address before performing this action",
      code: "email_verification_required",
    });
  }
  return undefined;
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
