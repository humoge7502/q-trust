import type { FastifyReply, FastifyRequest } from "fastify";
import {
  verifyAccessTokenShared,
  type AccessTokenClaims,
  type EnterpriseRole,
} from "../services/enterprise-auth.js";
import { tenantStore, type TenantStore } from "../services/tenant-store.js";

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
  if (!user.credentialVersion || claims.cv !== user.credentialVersion) return null;
  return { ...claims, role: membership.role };
}

/**
 * QT-86: every JWT gate revalidates the credential version and membership
 * against the durable authority (normalized tables, or the durable snapshot
 * as legacy fallback) when persistence is configured. A stale replica must not
 * accept a token invalidated by another replica's password reset.
 */
export async function revalidatedEnterpriseUserAuthoritative(
  claims: AccessTokenClaims,
  store: TenantStore = tenantStore,
): Promise<AccessTokenClaims | null> {
  const authenticated = await store.getAuthoritativeAuthUserById(
    claims.sub,
    claims.orgId,
  );
  if (!authenticated || !authenticated.membership) return null;
  const credentialVersion = authenticated.user.credentialVersion;
  if (!credentialVersion || !claims.cv || claims.cv !== credentialVersion) return null;
  return { ...claims, role: authenticated.membership.role };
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
  let user: AccessTokenClaims | null = null;
  try {
    user = await revalidatedEnterpriseUserAuthoritative(claims);
  } catch (err) {
    // QT-86: an authority outage is not evidence that the membership was
    // revoked. Deny access, but keep the availability failure distinct so
    // clients/operators can tell a DB outage from an invalid session.
    request.log.error({ err }, "Enterprise membership authority lookup failed");
    return reply.code(503).send({
      error: "Enterprise account state is temporarily unavailable",
      code: "enterprise_authority_unavailable",
    });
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
  // QT-86: read the authoritative user state rather than this replica's
  // potentially stale cache, so verification performed on another replica is
  // observed immediately. An authority outage stays an availability error.
  let authenticated: Awaited<
    ReturnType<typeof tenantStore.getAuthoritativeAuthUserById>
  >;
  try {
    authenticated = await tenantStore.getAuthoritativeAuthUserById(claims.sub, claims.orgId);
  } catch (err) {
    request.log.error({ err }, "Enterprise email-verification authority lookup failed");
    return reply.code(503).send({
      error: "Enterprise account state is temporarily unavailable",
      code: "enterprise_authority_unavailable",
    });
  }
  const user = authenticated?.user ?? null;
  if (!authenticated?.membership || !user || user.emailVerified !== true) {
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
