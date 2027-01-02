import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import {
  credentialVersionForPasswordHash,
  hashPasswordAsync,
  RECOVERY_TOKEN_TTL_SECONDS,
  revokeAccessTokenShared,
  revokeRefreshFamilyShared,
  signAccessToken,
  signEmailVerificationToken,
  signInvitationToken,
  signRecoveryToken,
  verifyEmailVerificationToken,
  verifyInvitationToken,
  verifyPasswordOrDummy,
  verifyRecoveryToken,
  type EnterpriseRole,
} from "../services/enterprise-auth.js";
import {
  beginLoginAttempt,
  finishLoginAttempt,
  recordLoginFailure,
  recordLoginSuccess,
} from "../services/login-throttle.js";
import {
  issueRefreshToken,
  issueRefreshTokenAuthoritative,
  revokeRefreshToken,
  revokeRefreshTokenShared,
  revokeRefreshTokensForUserInOrgShared,
  rotateRefreshToken,
  rotateRefreshTokenAuthoritative,
} from "../services/refresh-tokens.js";
import {
  requireEnterpriseAuth,
  requirePermission,
  requireVerifiedEnterpriseEmail,
} from "../middleware/rbac.js";
import { tenantStore } from "../services/tenant-store.js";
import { checkResourceQuota, onboardEnterpriseCustomer } from "../services/billing.js";
import { evaluatePostQuantumReadiness } from "../services/pqc-readiness.js";
import { identifyAlgorithm } from "../services/crypto-identifier.js";
import {
  SIMULATION_PROFILES,
  simulateMigrationScenario,
  type SimulationProfileId,
} from "../services/migration-simulator.js";
import { kmsManager } from "../services/kms-provider.js";
import { trackAnalytics } from "../services/analytics.js";
import { PACKAGE_VERSION } from "../config.js";
import { isExplicitLocalDevelopment } from "../services/enterprise-config.js";

/**
 * Stages 4 & 5 — Enterprise Multi-Tenant API Routes.
 *
 * Covers:
 *  - User Authentication (`/v1/enterprise/auth/register`, `/login`, `/me`)
 *  - Organization & Member RBAC (`/v1/enterprise/org`, `/org/members`)
 *  - Scoped Tenant API Keys (`/v1/enterprise/api-keys`)
 *  - Project Management (`/v1/enterprise/projects`)
 *  - Cryptographic Asset Inventory (`/v1/enterprise/projects/:projectId/assets`)
 *  - Project Security Scorecard (`/v1/enterprise/projects/:projectId/scorecard`)
 *  - Enterprise KMS Hybrid PQC Signing & Key Rotation (`/v1/enterprise/kms/*`)
 *  - Tamper-Evident Audit Logs & Security Monitoring (`/v1/enterprise/audit-logs`, `/security/monitoring`)
 */

const RoleEnum = Type.Union([
  Type.Literal("owner"),
  Type.Literal("admin"),
  Type.Literal("security_engineer"),
  Type.Literal("analyst"),
  Type.Literal("auditor"),
  Type.Literal("viewer"),
]);

async function deliverEmailToken(params: {
  to: string;
  token: string;
  purpose: "email-verification" | "organization-invitation" | "password-reset";
  expiresAt: string;
}): Promise<{ delivered: boolean; providerConfigured: boolean }> {
  const webhookUrl = process.env.QTRUST_EMAIL_WEBHOOK_URL?.trim();
  const providerConfigured = Boolean(webhookUrl);
  let delivered = false;
  if (webhookUrl) {
    // QT-86: enforce transport security at the point of use as well as at
    // startup so a misconfigured plaintext webhook can never receive tokens.
    let parsed: URL | null = null;
    try {
      parsed = new URL(webhookUrl);
    } catch {
      parsed = null;
    }
    const production = process.env.NODE_ENV === "production";
    const protocolAllowed =
      parsed !== null &&
      (parsed.protocol === "https:" || (!production && parsed.protocol === "http:"));
    if (!protocolAllowed) {
      return { delivered: false, providerConfigured };
    }
    try {
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(process.env.QTRUST_EMAIL_WEBHOOK_TOKEN
            ? { authorization: `Bearer ${process.env.QTRUST_EMAIL_WEBHOOK_TOKEN}` }
            : {}),
        },
        body: JSON.stringify({
          to: params.to,
          token: params.token,
          expiresAt: params.expiresAt,
          purpose: params.purpose,
        }),
        signal: AbortSignal.timeout(5000),
      });
      delivered = res.ok;
    } catch {
      delivered = false;
    }
  }
  return { delivered, providerConfigured };
}

export async function registerEnterpriseRoutes(server: FastifyInstance): Promise<void> {
  // ---- Auth: Register ----
  // Unified with billing onboarding (CTO-J): one account-creation path creates
  // org + owner + starter project + free subscription + audit entry.
  server.post(
    "/v1/enterprise/auth/register",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          organizationName: Type.String({ minLength: 2, maxLength: 120 }),
          email: Type.String({ minLength: 5, maxLength: 180 }),
          fullName: Type.String({ minLength: 2, maxLength: 120 }),
          password: Type.String({ minLength: 8, maxLength: 128 }),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as {
        organizationName: string;
        email: string;
        fullName: string;
        password: string;
      };
      if (!body.email.includes("@")) {
        return reply.code(400).send({ error: "Valid email address is required" });
      }
      if (tenantStore.getUserByEmail(body.email)) {
        return reply.code(409).send({ error: "Email is already registered" });
      }
      const result = onboardEnterpriseCustomer({
        organizationName: body.organizationName,
        ownerEmail: body.email,
        ownerName: body.fullName,
        password: body.password,
        planTier: "free",
      });
      trackAnalytics(request.log, "workspace_created", {
        plan_tier: "free",
        has_initial_project: true,
      });
      return reply.code(201).send(result);
    },
  );

  // ---- Auth: Login ----
  server.post(
    "/v1/enterprise/auth/login",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          email: Type.String({ minLength: 3, maxLength: 180 }),
          password: Type.String({ minLength: 1, maxLength: 128 }),
          orgId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as { email: string; password: string; orgId?: string };
      const admission = beginLoginAttempt(body.email);
      if (!admission.admitted) {
        trackAnalytics(request.log, "login_failed", { reason: "throttled" });
        reply.header("Retry-After", String(admission.retryAfterSeconds));
        return reply.code(429).send({ error: "Too many failed login attempts. Try again later." });
      }
      try {
        let authUser: Awaited<
          ReturnType<typeof tenantStore.getAuthoritativeAuthUserByEmail>
        > | null;
        try {
          authUser = await tenantStore.getAuthoritativeAuthUserByEmail(body.email);
        } catch {
          return reply.code(503).send({
            error: "Enterprise account state is temporarily unavailable",
            code: "enterprise_authority_unavailable",
          });
        }
        const user = authUser?.user ?? null;
        // QT-87: unknown accounts verify against a dummy hash with the same
        // scrypt work, and hashing is async so attempts do not block the loop.
        const passwordOk = await verifyPasswordOrDummy(body.password, user?.passwordHash);
        if (!user || !passwordOk) {
          recordLoginFailure(body.email);
          trackAnalytics(request.log, "login_failed", { reason: "invalid_credentials" });
          return reply.code(401).send({ error: "Invalid email or password" });
        }
        recordLoginSuccess(body.email);
        const memberships = authUser?.memberships ?? [];
        if (memberships.length === 0) {
          trackAnalytics(request.log, "login_failed", { reason: "no_membership" });
          return reply.code(403).send({ error: "User has no active organization membership" });
        }
        const requestedOrgId = body.orgId?.trim();
        let membership = memberships[0]!;
        if (requestedOrgId) {
          const selected = memberships.find((m) => m.orgId === requestedOrgId);
          if (!selected) {
            return reply.code(403).send({
              error: "You do not have access to the selected organization",
              code: "organization_access_denied",
            });
          }
          membership = selected;
        } else if (memberships.length > 1) {
          return reply.code(409).send({
            error: "Select an organization to continue",
            code: "organization_selection_required",
            organizations: memberships.map((m) => ({
              id: m.orgId,
              name: tenantStore.getOrganization(m.orgId)?.name ?? null,
              role: m.role,
            })),
          });
        }
        trackAnalytics(request.log, "login_succeeded", { role: membership.role });
        const org = tenantStore.getOrganization(membership.orgId);
        const credentialVersion =
          user.credentialVersion ?? credentialVersionForPasswordHash(user.passwordHash);
        // QT-86: issue the refresh token only inside the locked authority
        // transaction while the verified credential version is still current,
        // so a concurrent password reset cannot leave a live session behind.
        const refresh = await issueRefreshTokenAuthoritative({
          userId: user.id,
          orgId: membership.orgId,
          expectedCredentialVersion: credentialVersion,
        });
        if (!refresh) {
          trackAnalytics(request.log, "login_failed", { reason: "credential_changed" });
          return reply.code(401).send({
            error: "Your credentials changed during sign-in. Please sign in again.",
            code: "credential_changed",
          });
        }
        const auth = signAccessToken({
          userId: user.id,
          email: user.email,
          orgId: membership.orgId,
          role: membership.role,
          credentialVersion,
          familyId: refresh.familyId,
          familyExpiresAt: refresh.refreshTokenExpiresAt,
        });
        tenantStore.appendAuditLog({
          orgId: membership.orgId,
          actorUserId: user.id,
          actorEmail: user.email,
          action: "auth.login",
          resourceType: "user",
          resourceId: user.id,
        });
        return reply.code(200).send({
          accessToken: auth.token,
          expiresAt: auth.expiresAt,
          refreshToken: refresh.refreshToken,
          refreshTokenExpiresAt: refresh.refreshTokenExpiresAt,
          emailVerified: user.emailVerified === true,
          user: { id: user.id, email: user.email, fullName: user.fullName, role: membership.role },
          organization: org,
        });
      } finally {
        finishLoginAttempt(body.email, admission.token);
      }
    },
  );

  // ---- Auth: Refresh (rotating refresh tokens, reuse detection) ----
  server.post(
    "/v1/enterprise/auth/refresh",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          refreshToken: Type.String({ minLength: 16, maxLength: 512 }),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as { refreshToken: string };
      let rotated;
      try {
        rotated = await rotateRefreshTokenAuthoritative(body.refreshToken);
      } catch {
        return reply.code(503).send({
          error: "Enterprise account state is temporarily unavailable",
          code: "enterprise_authority_unavailable",
        });
      }
      if (!rotated.ok) {
        const sharedOk = rotated.familyId
          ? await revokeRefreshFamilyShared(rotated.familyId)
          : true;
        if (!sharedOk) {
          return reply.code(503).send({
            error: "Session revocation store unavailable",
            code: "session_revocation_unavailable",
          });
        }
        return reply.code(401).send({
          error: "Invalid, expired, or revoked refresh token",
          code: `refresh_${rotated.reason}`,
        });
      }
      const user = tenantStore.getUserById(rotated.userId);
      const membership = tenantStore.getMembershipForUser(rotated.userId, rotated.orgId);
      if (!user || !membership) {
        return reply.code(401).send({ error: "Account no longer active", code: "refresh_inactive" });
      }
      const auth = signAccessToken({
        userId: user.id,
        email: user.email,
        orgId: membership.orgId,
        role: membership.role,
        credentialVersion: user.credentialVersion,
        familyId: rotated.refresh.familyId,
        familyExpiresAt: rotated.refresh.refreshTokenExpiresAt,
      });
      tenantStore.appendAuditLog({
        orgId: membership.orgId,
        actorUserId: user.id,
        actorEmail: user.email,
        action: "auth.refreshed",
        resourceType: "session",
        resourceId: rotated.refresh.familyId,
      });
      return reply.code(200).send({
        accessToken: auth.token,
        expiresAt: auth.expiresAt,
        refreshToken: rotated.refresh.refreshToken,
        refreshTokenExpiresAt: rotated.refresh.refreshTokenExpiresAt,
        user: { id: user.id, email: user.email, fullName: user.fullName, role: membership.role },
      });
    },
  );

  // ---- Auth: Logout (revoke the presented token's jti) ----
  server.post(
    "/v1/enterprise/auth/logout",
    { preHandler: requireEnterpriseAuth },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const revoked = await revokeAccessTokenShared(claims.jti, claims.exp);
      const body = (request.body ?? {}) as { refreshToken?: string };
      const refreshResult =
        typeof body.refreshToken === "string"
          ? await revokeRefreshTokenShared(body.refreshToken)
          : { revoked: false, sharedOk: true };
      // QT-108: revoke the whole family bound to this access token even when
      // the client does not send its refresh token.
      const familyRevoked =
        typeof claims.familyId === "string"
          ? tenantStore.revokeRefreshTokenFamily(claims.familyId)
          : 0;
      const familySharedOk =
        typeof claims.familyId === "string"
          ? await revokeRefreshFamilyShared(claims.familyId)
          : true;
      // Attempt the durable family revocation even when the per-token shared
      // marker could not be written; the handler still fails closed below.
      if (!revoked || !refreshResult.sharedOk || !familySharedOk) {
        return reply.code(503).send({
          error: "Session revocation store unavailable",
          code: "session_revocation_unavailable",
        });
      }
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "auth.logout",
        resourceType: "session",
        resourceId: claims.jti,
      });
      return reply.code(200).send({
        revoked: true,
        refreshRevoked: refreshResult.revoked || familyRevoked > 0,
      });
    },
  );

  // ---- Auth: Email verification (CTO-J) ----
  server.post(
    "/v1/enterprise/auth/email/verification-token",
    {
      preHandler: requireEnterpriseAuth,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const user = tenantStore.getUserById(claims.sub);
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (user.emailVerified) {
        return reply.code(200).send({ emailVerified: true, alreadyVerified: true });
      }
      const issued = signEmailVerificationToken({ userId: user.id, email: user.email });
      // Delivery is honest: if no mail/webhook provider is configured we do
      // not pretend an email was sent. Non-production responses may carry the
      // token so local flows/tests can complete verification.
      const delivery = await deliverEmailToken({
        to: user.email,
        token: issued.token,
        purpose: "email-verification",
        expiresAt: issued.expiresAt,
      });

      return reply.code(200).send({
        emailVerified: false,
        delivered: delivery.delivered,
        providerConfigured: delivery.providerConfigured,
        expiresAt: issued.expiresAt,
        ...(isExplicitLocalDevelopment() ? { token: issued.token } : {}),
      });
    },
  );

  server.post(
    "/v1/enterprise/auth/email/verify",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          token: Type.String({ minLength: 10, maxLength: 2048 }),
        }),
      },
    },
    async (request, reply) => {
      const { token } = request.body as { token: string };
      const payload = verifyEmailVerificationToken(token);
      if (!payload) {
        return reply.code(400).send({
          error: "Invalid or expired email verification token",
          code: "email_verification_invalid",
        });
      }
      const user = tenantStore.getUserById(payload.sub);
      if (!user || user.email !== payload.email) {
        return reply.code(400).send({
          error: "Verification token does not match a user",
          code: "email_verification_invalid",
        });
      }
      tenantStore.markUserEmailVerified(user.id);
      const membership = tenantStore.getMembershipForUser(user.id);
      if (membership) {
        tenantStore.appendAuditLog({
          orgId: membership.orgId,
          actorUserId: user.id,
          actorEmail: user.email,
          action: "auth.email_verified",
          resourceType: "user",
          resourceId: user.id,
        });
      }
      return reply.code(200).send({ verified: true, email: user.email });
    },
  );

  // ---- QT-86: invitation acceptance ----
  server.post(
    "/v1/enterprise/auth/invitations/accept",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          token: Type.String({ minLength: 10, maxLength: 4096 }),
          password: Type.Optional(Type.String({ minLength: 8, maxLength: 128 })),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as { token: string; password?: string };
      const invitation = verifyInvitationToken(body.token);
      if (!invitation) {
        return reply.code(400).send({
          error: "Invalid or expired invitation token",
          code: "invitation_invalid",
        });
      }
      let authUser: Awaited<
        ReturnType<typeof tenantStore.getAuthoritativeAuthUserByEmail>
      > | null;
      try {
        authUser = await tenantStore.getAuthoritativeAuthUserByEmail(invitation.email);
      } catch {
        return reply.code(503).send({
          error: "Enterprise account state is temporarily unavailable",
          code: "enterprise_authority_unavailable",
        });
      }
      const existingUser = authUser?.user ?? null;
      if (!existingUser && !body.password) {
        return reply.code(400).send({
          error: "A password is required to accept an invitation for a new account",
          code: "password_required",
        });
      }
      let passwordHash: string | undefined;
      if (!existingUser) {
        passwordHash = await hashPasswordAsync(body.password!);
      }
      let accepted: Awaited<
        ReturnType<typeof tenantStore.acceptInvitationAuthoritatively>
      >;
      try {
        accepted = await tenantStore.acceptInvitationAuthoritatively({
          jti: invitation.jti,
          orgId: invitation.orgId,
          email: invitation.email,
          fullName: invitation.fullName,
          role: invitation.role,
          passwordHash,
          expiresAt: invitation.exp * 1000,
        });
      } catch {
        return reply.code(503).send({
          error: "Enterprise account state is temporarily unavailable",
          code: "enterprise_authority_unavailable",
        });
      }
      if (accepted.status === "invitation_already_used") {
        return reply.code(409).send({
          error: "This invitation has already been accepted or used",
          code: "invitation_already_used",
        });
      }
      if (accepted.status === "membership_exists") {
        return reply.code(409).send({
          error: "This user is already a member of the organization",
          code: "membership_exists",
          membershipId: accepted.membershipId,
        });
      }
      if (accepted.status === "invitation_invalid") {
        return reply.code(400).send({
          error: "Invalid or expired invitation token",
          code: "invitation_invalid",
        });
      }
      if (accepted.status === "password_required") {
        return reply.code(400).send({
          error: "A password is required to accept an invitation for a new account",
          code: "password_required",
        });
      }
      if (accepted.status === "seat_quota_exceeded") {
        return reply.code(402).send({
          error: "Seat limit reached for current plan. Upgrade to add more members.",
          code: "quota_exceeded",
          quota: {
            allowed: false,
            planTier: accepted.quota.planTier,
            resource: "seats",
            used: accepted.quota.used,
            limit: accepted.quota.limit,
            remaining: Math.max(0, accepted.quota.limit - accepted.quota.used),
          },
        });
      }
      const { user, membership, organization: org } = accepted;
      tenantStore.appendAuditLog({
        orgId: invitation.orgId,
        actorUserId: user.id,
        actorEmail: user.email,
        action: "org.invitation_accepted",
        resourceType: "membership",
        resourceId: membership.id,
        metadata: { memberEmail: user.email, role: invitation.role },
      });
      return reply.code(201).send({
        accepted: true,
        membership,
        user: { id: user.id, email: user.email, fullName: user.fullName, role: invitation.role },
        organization: org,
      });
    },
  );

  // ---- QT-86: password recovery ----
  server.post(
    "/v1/enterprise/auth/password/forgot",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          email: Type.String({ minLength: 3, maxLength: 180 }),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as { email: string };
      let user = null;
      try {
        user = (await tenantStore.getAuthoritativeAuthUserByEmail(body.email))?.user ?? null;
      } catch {
        return reply.code(503).send({
          error: "Enterprise account state is temporarily unavailable",
          code: "enterprise_authority_unavailable",
        });
      }
      // QT-86: compute the public expiry the same way for known and unknown
      // accounts (whole-second, matching token issue time) so the response
      // shape does not reveal whether the account exists.
      const publicExpiresAt = new Date(
        (Math.floor(Date.now() / 1000) + RECOVERY_TOKEN_TTL_SECONDS) * 1000,
      ).toISOString();
      let issued: { token: string; expiresAt: string } | null = null;
      if (user) {
        issued = signRecoveryToken({
          userId: user.id,
          email: user.email,
          version:
            user.credentialVersion ?? credentialVersionForPasswordHash(user.passwordHash),
        });
        // Delivery is decoupled from the response path so its latency does not
        // distinguish known from unknown accounts.
        void deliverEmailToken({
          to: user.email,
          token: issued.token,
          purpose: "password-reset",
          expiresAt: issued.expiresAt,
        }).catch((err) => {
          request.log.warn({ err }, "Password recovery email delivery failed");
        });
      }
      // Keep the response identical for known and unknown addresses.
      return reply.code(200).send({
        requested: true,
        providerConfigured: Boolean(process.env.QTRUST_EMAIL_WEBHOOK_URL?.trim()),
        expiresAt: publicExpiresAt,
        ...(process.env.NODE_ENV !== "production" && issued ? { token: issued.token } : {}),
      });
    },
  );

  server.post(
    "/v1/enterprise/auth/password/reset",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object({
          token: Type.String({ minLength: 10, maxLength: 4096 }),
          password: Type.String({ minLength: 8, maxLength: 128 }),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as { token: string; password: string };
      const payload = verifyRecoveryToken(body.token);
      if (!payload) {
        return reply.code(400).send({
          error: "Invalid, expired, or already-used password reset token",
          code: "password_reset_invalid",
        });
      }
      const passwordHash = await hashPasswordAsync(body.password);
      let reset: Awaited<
        ReturnType<typeof tenantStore.resetPasswordAuthoritatively>
      >;
      try {
        reset = await tenantStore.resetPasswordAuthoritatively({
          userId: payload.sub,
          email: payload.email,
          credentialVersion: payload.pv,
          passwordHash,
        });
      } catch {
        return reply.code(503).send({
          error: "Enterprise account state is temporarily unavailable",
          code: "enterprise_authority_unavailable",
        });
      }
      if (!reset.ok) {
        return reply.code(400).send({
          error: "Invalid, expired, or already-used password reset token",
          code: "password_reset_invalid",
        });
      }
      const refreshTokensRevoked = reset.refreshTokensRevoked;
      const membership = reset.membership;
      if (membership) {
        tenantStore.appendAuditLog({
          orgId: membership.orgId,
          actorUserId: reset.user.id,
          actorEmail: reset.user.email,
          action: "auth.password_reset",
          resourceType: "user",
          resourceId: reset.user.id,
        });
      }
      return reply.code(200).send({ reset: true, refreshTokensRevoked });
    },
  );

  // ---- Auth: Current User ----
  server.get(
    "/v1/enterprise/auth/me",
    { preHandler: requireEnterpriseAuth },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const user = tenantStore.getUserById(claims.sub);
      const org = tenantStore.getOrganization(claims.orgId);
      if (!user || !org) {
        return reply.code(404).send({ error: "Account or organization not found" });
      }
      return reply.code(200).send({
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: claims.role,
          emailVerified: user.emailVerified === true,
        },
        organization: org,
      });
    },
  );

  // ---- Organization & Members ----
  server.get(
    "/v1/enterprise/org",
    { preHandler: requireEnterpriseAuth },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const org = tenantStore.getOrganization(claims.orgId);
      if (!org) return reply.code(404).send({ error: "Organization not found" });
      return reply.code(200).send({
        organization: org,
        memberCount: tenantStore.listOrgMembers(claims.orgId).length,
        projectCount: tenantStore.listProjects(claims.orgId).length,
        assetCount: tenantStore.listAssets(claims.orgId).length,
      });
    },
  );

  server.get(
    "/v1/enterprise/org/members",
    { preHandler: requirePermission("members:manage") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      return reply.code(200).send({ members: tenantStore.listOrgMembers(claims.orgId) });
    },
  );

  server.post(
    "/v1/enterprise/org/members",
    {
      preHandler: [requirePermission("members:manage"), requireVerifiedEnterpriseEmail],
      schema: {
        body: Type.Object({
          email: Type.String({ minLength: 5, maxLength: 180 }),
          fullName: Type.String({ minLength: 2, maxLength: 120 }),
          role: RoleEnum,
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const quota = checkResourceQuota(claims.orgId, "seats");
      if (!quota.allowed) {
        return reply.code(402).send({
          error: "Seat limit reached for current plan. Upgrade to add more members.",
          code: "quota_exceeded",
          quota,
        });
      }
      const body = request.body as {
        email: string;
        fullName: string;
        role: EnterpriseRole;
      };
      if (!body.email.includes("@")) {
        return reply.code(400).send({ error: "Valid email address is required" });
      }
      if (body.role === "owner" && claims.role !== "owner") {
        return reply.code(403).send({
          error: "Only an organization owner may invite another owner",
          code: "owner_role_restricted",
        });
      }
      // QT-49: addMembership *overwrites* the role of an existing membership
      // rather than creating a second one, so re-POSTing an existing member's
      // email was a silent role change. That let an admin holding
      // members:manage demote an owner — including the last one — without
      // passing either guard that PATCH and DELETE enforce
      // ("last_owner_protected"). Role changes must go through PATCH, which
      // checks the owner-cap and last-owner invariants; this route only
      // creates. Without this check the last-owner invariant is unenforceable.
      const existingUser = tenantStore.getUserByEmail(body.email);
      if (existingUser) {
        const existingMembership = tenantStore.getMembershipForUser(
          existingUser.id,
          claims.orgId,
        );
        if (existingMembership) {
          return reply.code(409).send({
            error: "This user is already a member of the organization",
            code: "membership_exists",
            membershipId: existingMembership.id,
          });
        }
      }
      const email = body.email.trim().toLowerCase();
      const fullName = body.fullName.trim();
      if (fullName.length < 2) {
        return reply.code(400).send({
          error: "Full name must be at least 2 characters",
          code: "invalid_full_name",
        });
      }
      const invitation = signInvitationToken({
        orgId: claims.orgId,
        email,
        fullName,
        role: body.role,
      });
      const delivery = await deliverEmailToken({
        to: email,
        token: invitation.token,
        purpose: "organization-invitation",
        expiresAt: invitation.expiresAt,
      });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "org.member_invited",
        resourceType: "organization_invitation",
        resourceId: email,
        metadata: { memberEmail: email, role: body.role },
      });
      return reply.code(202).send({
        invited: true,
        email,
        fullName: body.fullName.trim(),
        role: body.role,
        expiresAt: invitation.expiresAt,
        delivered: delivery.delivered,
        providerConfigured: delivery.providerConfigured,
        ...(process.env.NODE_ENV !== "production" ? { token: invitation.token } : {}),
      });
    },
  );

  server.patch(
    "/v1/enterprise/org/members/:membershipId",
    {
      preHandler: requirePermission("members:manage"),
      schema: {
        body: Type.Object({
          role: RoleEnum,
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { membershipId } = request.params as { membershipId: string };
      const { role } = request.body as { role: EnterpriseRole };
      const existing = tenantStore.getMembershipById(claims.orgId, membershipId);
      if (!existing) {
        return reply.code(404).send({ error: "Membership not found" });
      }
      // Only an owner may assign or modify the owner role.
      if ((role === "owner" || existing.role === "owner") && claims.role !== "owner") {
        return reply.code(403).send({
          error: "Only an organization owner may assign or modify the owner role",
          code: "owner_role_restricted",
        });
      }
      // Never allow demoting the last remaining owner.
      if (existing.role === "owner" && role !== "owner" && tenantStore.countOrgOwners(claims.orgId) <= 1) {
        return reply.code(409).send({
          error: "Cannot demote the last organization owner",
          code: "last_owner_protected",
        });
      }
      const previousRole = existing.role;
      const updated = tenantStore.updateMembershipRole(claims.orgId, membershipId, role);
      if (!updated) {
        return reply.code(404).send({ error: "Membership not found" });
      }
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "org.member_role_updated",
        resourceType: "membership",
        resourceId: updated.id,
        metadata: { targetUserId: updated.userId, previousRole, newRole: role },
      });
      return reply.code(200).send({ membership: updated });
    },
  );

  server.delete(
    "/v1/enterprise/org/members/:membershipId",
    { preHandler: requirePermission("members:manage") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { membershipId } = request.params as { membershipId: string };
      const existing = tenantStore.getMembershipById(claims.orgId, membershipId);
      if (!existing) {
        return reply.code(404).send({ error: "Membership not found" });
      }
      if (existing.role === "owner" && claims.role !== "owner") {
        return reply.code(403).send({
          error: "Only an organization owner may remove an owner",
          code: "owner_role_restricted",
        });
      }
      if (existing.role === "owner" && tenantStore.countOrgOwners(claims.orgId) <= 1) {
        return reply.code(409).send({
          error: "Cannot remove the last organization owner",
          code: "last_owner_protected",
        });
      }
      // QT-108: removing a member ends their sessions for this organisation —
      // every access token carries a familyId checked at verification time.
      // Record the durable revocations before acknowledging the removal and
      // before dropping the local family list a retry would need.
      const revokedSessions = await revokeRefreshTokensForUserInOrgShared(
        existing.userId,
        claims.orgId,
      );
      if (!revokedSessions.sharedOk) {
        return reply.code(503).send({
          error: "Session revocation store unavailable",
          code: "session_revocation_unavailable",
        });
      }
      const removed = tenantStore.removeMembership(claims.orgId, membershipId);
      if (!removed) {
        return reply.code(404).send({ error: "Membership not found" });
      }
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "org.member_removed",
        resourceType: "membership",
        resourceId: removed.id,
        metadata: {
          targetUserId: removed.userId,
          removedRole: removed.role,
          revokedSessions: revokedSessions.count,
        },
      });
      return reply.code(200).send({ removed: true, membershipId });
    },
  );

  // ---- Scoped Tenant API Keys ----
  server.get(
    "/v1/enterprise/api-keys",
    { preHandler: requirePermission("apikeys:manage") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const keys = tenantStore.listTenantApiKeys(claims.orgId).map((k) => ({
        id: k.id,
        name: k.name,
        keyPrefix: k.keyPrefix,
        scopes: k.scopes,
        revokedAt: k.revokedAt,
        createdAt: k.createdAt,
      }));
      return reply.code(200).send({ apiKeys: keys });
    },
  );

  server.post(
    "/v1/enterprise/api-keys",
    {
      preHandler: [requirePermission("apikeys:manage"), requireVerifiedEnterpriseEmail],
      schema: {
        body: Type.Object({
          name: Type.String({ minLength: 2, maxLength: 80 }),
          scopes: Type.Optional(Type.Array(Type.String({ minLength: 2, maxLength: 50 }), { maxItems: 20 })),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const body = request.body as { name: string; scopes?: string[] };
      const { record, plaintextKey } = tenantStore.createTenantApiKey({
        orgId: claims.orgId,
        name: body.name,
        scopes: body.scopes ?? ["scan:write", "projects:read"],
        createdBy: claims.sub,
      });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "apikey.created",
        resourceType: "tenant_api_key",
        resourceId: record.id,
        metadata: { name: record.name, scopes: record.scopes },
      });
      return reply.code(201).send({
        apiKey: {
          id: record.id,
          name: record.name,
          keyPrefix: record.keyPrefix,
          scopes: record.scopes,
          createdAt: record.createdAt,
        },
        plaintextKey,
        warning: "Store this key securely now — it will not be shown again.",
      });
    },
  );

  server.delete(
    "/v1/enterprise/api-keys/:keyId",
    { preHandler: requirePermission("apikeys:manage") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { keyId } = request.params as { keyId: string };
      const ok = tenantStore.revokeTenantApiKey(claims.orgId, keyId);
      if (!ok) return reply.code(404).send({ error: "API key not found" });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "apikey.revoked",
        resourceType: "tenant_api_key",
        resourceId: keyId,
      });
      return reply.code(200).send({ revoked: true, keyId });
    },
  );

  // ---- Projects ----
  server.get(
    "/v1/enterprise/projects",
    { preHandler: requirePermission("projects:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const projects = tenantStore.listProjects(claims.orgId).map((p) => {
        const assets = tenantStore.listAssets(claims.orgId, p.id);
        const readiness = evaluatePostQuantumReadiness({
          assets: assets.map((a) => ({
            id: a.id,
            name: a.name,
            algorithm: a.algorithm,
            keySize: a.keySize,
            criticality: a.criticality,
            internetFacing: a.internetFacing,
            dataShelfLifeYears: a.dataShelfLifeYears,
            location: a.location,
          })),
          crqcHorizonYears: p.crqcHorizonYears,
        });
        return {
          ...p,
          assetCount: assets.length,
          readinessScore: readiness.readinessScore,
          grade: readiness.grade,
        };
      });
      return reply.code(200).send({ projects });
    },
  );

  server.post(
    "/v1/enterprise/projects",
    {
      preHandler: requirePermission("projects:write"),
      schema: {
        body: Type.Object({
          name: Type.String({ minLength: 2, maxLength: 120 }),
          description: Type.Optional(Type.String({ maxLength: 500 })),
          repositoryRef: Type.Optional(Type.String({ maxLength: 256 })),
          environment: Type.Optional(
            Type.Union([
              Type.Literal("production"),
              Type.Literal("staging"),
              Type.Literal("development"),
            ]),
          ),
          crqcHorizonYears: Type.Optional(Type.Number({ minimum: 1, maximum: 30 })),
        }, { additionalProperties: false }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const quota = checkResourceQuota(claims.orgId, "projects");
      if (!quota.allowed) {
        return reply.code(402).send({
          error: "Project limit reached for current plan.",
          code: "quota_exceeded",
          quota,
        });
      }
      const body = request.body as {
        name: string;
        description?: string;
        repositoryRef?: string;
        environment?: "production" | "staging" | "development";
        crqcHorizonYears?: number;
      };
      // QT-51: the tenant is taken from the authenticated claims and nowhere
      // else. Spreading `body` here previously ran AFTER `orgId`, so a client
      // that put `orgId` in the request body replaced its own tenant id and
      // created the project inside another organisation. Fields are therefore
      // listed explicitly: a request-body key can never reach createProject
      // unless it is named below.
      const project = tenantStore.createProject({
        orgId: claims.orgId,
        name: body.name,
        description: body.description,
        repositoryRef: body.repositoryRef,
        environment: body.environment,
        crqcHorizonYears: body.crqcHorizonYears,
        createdBy: claims.sub,
      });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "project.created",
        resourceType: "project",
        resourceId: project.id,
        metadata: { name: project.name, environment: project.environment },
      });
      return reply.code(201).send({ project });
    },
  );

  server.get(
    "/v1/enterprise/projects/:projectId",
    { preHandler: requirePermission("projects:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      const project = tenantStore.getProject(claims.orgId, projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      return reply.code(200).send({
        project,
        assets: tenantStore.listAssets(claims.orgId, projectId),
      });
    },
  );

  server.delete(
    "/v1/enterprise/projects/:projectId",
    { preHandler: requirePermission("projects:write") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      const ok = tenantStore.deleteProject(claims.orgId, projectId);
      if (!ok) return reply.code(404).send({ error: "Project not found" });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "project.deleted",
        resourceType: "project",
        resourceId: projectId,
      });
      return reply.code(200).send({ deleted: true, projectId });
    },
  );

  // ---- Project Cryptographic Asset Inventory ----
  server.get(
    "/v1/enterprise/projects/:projectId/assets",
    { preHandler: requirePermission("assets:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      if (!tenantStore.getProject(claims.orgId, projectId)) {
        return reply.code(404).send({ error: "Project not found" });
      }
      return reply.code(200).send({ assets: tenantStore.listAssets(claims.orgId, projectId) });
    },
  );

  server.post(
    "/v1/enterprise/projects/:projectId/assets",
    {
      preHandler: requirePermission("assets:write"),
      schema: {
        body: Type.Object({
          name: Type.String({ minLength: 1, maxLength: 140 }),
          algorithm: Type.String({ minLength: 1, maxLength: 80 }),
          keySize: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 65536 }), Type.Null()])),
          criticality: Type.Optional(
            Type.Union([
              Type.Literal("Critical"),
              Type.Literal("High"),
              Type.Literal("Medium"),
              Type.Literal("Low"),
            ]),
          ),
          location: Type.Optional(Type.String({ maxLength: 240 })),
          internetFacing: Type.Optional(Type.Boolean()),
          dataShelfLifeYears: Type.Optional(Type.Number({ minimum: 0, maximum: 50 })),
          migrationStatus: Type.Optional(
            Type.Union([
              Type.Literal("discovered"),
              Type.Literal("in_progress"),
              Type.Literal("hybrid_deployed"),
              Type.Literal("migrated"),
              Type.Literal("accepted_risk"),
            ]),
          ),
          notes: Type.Optional(Type.String({ maxLength: 500 })),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      if (!tenantStore.getProject(claims.orgId, projectId)) {
        return reply.code(404).send({ error: "Project not found" });
      }
      const quota = checkResourceQuota(claims.orgId, "assets");
      if (!quota.allowed) {
        return reply.code(402).send({
          error: "Asset inventory limit reached for current plan.",
          code: "quota_exceeded",
          quota,
        });
      }
      const body = request.body as Record<string, unknown>;
      const asset = tenantStore.createAsset({
        orgId: claims.orgId,
        projectId,
        name: String(body.name),
        algorithm: String(body.algorithm),
        keySize: (body.keySize as number | null | undefined) ?? null,
        criticality: body.criticality as "Critical" | "High" | "Medium" | "Low" | undefined,
        location: body.location as string | undefined,
        internetFacing: body.internetFacing as boolean | undefined,
        dataShelfLifeYears: body.dataShelfLifeYears as number | undefined,
        migrationStatus: body.migrationStatus as
          | "discovered"
          | "in_progress"
          | "hybrid_deployed"
          | "migrated"
          | "accepted_risk"
          | undefined,
        notes: body.notes as string | undefined,
      });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "asset.created",
        resourceType: "crypto_asset",
        resourceId: asset.id,
        metadata: { projectId, algorithm: asset.algorithm, criticality: asset.criticality },
      });
      return reply.code(201).send({ asset });
    },
  );

  const allowedAssetPatchFields = new Set([
    "name",
    "algorithm",
    "keySize",
    "location",
    "internetFacing",
    "dataShelfLifeYears",
    "migrationStatus",
    "criticality",
    "notes",
  ]);

  server.patch(
    "/v1/enterprise/projects/:projectId/assets/:assetId",
    {
      // QT-88: reject unknown fields before AJV can strip them. This keeps the
      // schema strict without depending on the global removeAdditional option
      // being changed by the separate QT-51 project-creation PR.
      preValidation: async (request, reply) => {
        const body = request.body;
        if (body && typeof body === "object" && !Array.isArray(body)) {
          const unknown = Object.keys(body).filter((key) => !allowedAssetPatchFields.has(key));
          if (unknown.length > 0) {
            return reply.code(400).send({
              statusCode: 400,
              error: "Bad Request",
              message: `Unknown field(s): ${unknown.sort().join(", ")}`,
            });
          }
        }
      },
      preHandler: requirePermission("assets:write"),
      schema: {
        body: Type.Object({
          name: Type.Optional(Type.String({ minLength: 1, maxLength: 140 })),
          algorithm: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
          keySize: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 65536 }), Type.Null()])),
          location: Type.Optional(Type.String({ maxLength: 240 })),
          internetFacing: Type.Optional(Type.Boolean()),
          dataShelfLifeYears: Type.Optional(Type.Number({ minimum: 0, maximum: 50 })),
          migrationStatus: Type.Optional(
            Type.Union([
              Type.Literal("discovered"),
              Type.Literal("in_progress"),
              Type.Literal("hybrid_deployed"),
              Type.Literal("migrated"),
              Type.Literal("accepted_risk"),
            ]),
          ),
          criticality: Type.Optional(
            Type.Union([
              Type.Literal("Critical"),
              Type.Literal("High"),
              Type.Literal("Medium"),
              Type.Literal("Low"),
            ]),
          ),
          notes: Type.Optional(Type.String({ maxLength: 500 })),
        }, { additionalProperties: false }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId, assetId } = request.params as { projectId: string; assetId: string };
      const updated = tenantStore.updateAsset(
        claims.orgId,
        projectId,
        assetId,
        request.body as Record<string, unknown>,
      );
      if (!updated) return reply.code(404).send({ error: "Asset not found" });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "asset.updated",
        resourceType: "crypto_asset",
        resourceId: assetId,
        metadata: { migrationStatus: updated.migrationStatus, algorithm: updated.algorithm },
      });
      return reply.code(200).send({ asset: updated });
    },
  );

  server.delete(
    "/v1/enterprise/projects/:projectId/assets/:assetId",
    { preHandler: requirePermission("assets:write") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId, assetId } = request.params as { projectId: string; assetId: string };
      const deleted = tenantStore.deleteAsset(claims.orgId, projectId, assetId);
      if (!deleted) return reply.code(404).send({ error: "Asset not found" });
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "asset.deleted",
        resourceType: "crypto_asset",
        resourceId: assetId,
        metadata: { projectId },
      });
      return reply.code(200).send({ deleted: true, assetId });
    },
  );

  // ---- Tenant-Scoped CycloneDX 1.6 CBOM Export ----
  server.get(
    "/v1/enterprise/projects/:projectId/cbom",
    { preHandler: requirePermission("assets:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      const project = tenantStore.getProject(claims.orgId, projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const org = tenantStore.getOrganization(claims.orgId);
      const assets = tenantStore.listAssets(claims.orgId, projectId);
      const now = new Date().toISOString();
      const cbom = {
        bomFormat: "CycloneDX",
        specVersion: "1.6",
        // A CycloneDX serialNumber must be unique per BOM document. Deriving it
        // from project.id made every export of a project share one identifier.
        serialNumber: `urn:uuid:${randomUUID()}`,
        version: 1,
        metadata: {
          timestamp: now,
          tools: {
            components: [
              {
                type: "application",
                name: "Q-Trust Enterprise CBOM Exporter",
                version: PACKAGE_VERSION,
              },
            ],
          },
          component: {
            type: "application",
            name: project.name,
            group: org?.slug ?? claims.orgId,
            description: project.description || undefined,
          },
        },
        components: assets.map((asset) => {
          const id = identifyAlgorithm(asset.algorithm);
          return {
            type: "cryptographic-asset",
            "bom-ref": `crypto-${asset.id}`,
            name: asset.name,
            cryptoProperties: {
              assetType: "algorithm",
              algorithmProperties: {
                primitive: id.primitive,
                parameterSetIdentifier: asset.keySize ? String(asset.keySize) : undefined,
                nistQuantumSecurityLevel: id.securityCategory ?? 0,
              },
            },
            properties: [
              { name: "qtrust:algorithm", value: asset.algorithm },
              { name: "qtrust:canonicalAlgorithm", value: id.canonicalName },
              { name: "qtrust:quantumCategory", value: id.quantumCategory },
              { name: "qtrust:criticality", value: asset.criticality },
              { name: "qtrust:migrationStatus", value: asset.migrationStatus },
              { name: "qtrust:location", value: asset.location || "unspecified" },
              { name: "qtrust:internetFacing", value: String(asset.internetFacing) },
              { name: "qtrust:dataShelfLifeYears", value: String(asset.dataShelfLifeYears) },
            ],
          };
        }),
      };
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "cbom.exported",
        resourceType: "project",
        resourceId: project.id,
        metadata: { assetCount: assets.length, specVersion: "1.6" },
      });
      return reply.code(200).send(cbom);
    },
  );

  // ---- Deterministic Migration What-If Simulator ----
  server.post(
    "/v1/enterprise/projects/:projectId/simulate",
    {
      preHandler: requirePermission("projects:read"),
      schema: {
        body: Type.Object({
          profileId: Type.Union([
            Type.Literal("hybrid_ml_kem_768"),
            Type.Literal("pure_fips_203_204"),
            Type.Literal("cnsa_2_0_high_assurance"),
            Type.Literal("wave1_critical_only"),
          ]),
          crqcHorizonYears: Type.Optional(Type.Number({ minimum: 1, maximum: 30 })),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      const project = tenantStore.getProject(claims.orgId, projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const body = request.body as {
        profileId: SimulationProfileId;
        crqcHorizonYears?: number;
      };
      const assets = tenantStore.listAssets(claims.orgId, projectId);
      const simulation = simulateMigrationScenario({
        assets: assets.map((a) => ({
          id: a.id,
          name: a.name,
          algorithm: a.algorithm,
          keySize: a.keySize,
          criticality: a.criticality,
          internetFacing: a.internetFacing,
          dataShelfLifeYears: a.dataShelfLifeYears,
          location: a.location,
        })),
        profileId: body.profileId,
        crqcHorizonYears: body.crqcHorizonYears ?? project.crqcHorizonYears,
      });
      return reply.code(200).send({
        project: { id: project.id, name: project.name, environment: project.environment },
        availableProfiles: Object.values(SIMULATION_PROFILES).map((p) => ({
          id: p.id,
          label: p.label,
          compatibilityRisk: p.compatibilityRisk,
        })),
        simulation,
      });
    },
  );

  // ---- Project Readiness Scorecard ----
  server.get(
    "/v1/enterprise/projects/:projectId/scorecard",
    { preHandler: requirePermission("projects:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { projectId } = request.params as { projectId: string };
      const project = tenantStore.getProject(claims.orgId, projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const assets = tenantStore.listAssets(claims.orgId, projectId);
      const report = evaluatePostQuantumReadiness({
        assets: assets.map((a) => ({
          id: a.id,
          name: a.name,
          algorithm: a.algorithm,
          keySize: a.keySize,
          criticality: a.criticality,
          internetFacing: a.internetFacing,
          dataShelfLifeYears: a.dataShelfLifeYears,
          location: a.location,
        })),
        crqcHorizonYears: project.crqcHorizonYears,
      });
      const migrated = assets.filter(
        (a) => a.migrationStatus === "migrated" || a.migrationStatus === "hybrid_deployed",
      ).length;
      return reply.code(200).send({
        project,
        migrationProgressPct: assets.length === 0 ? 100 : Math.round((migrated / assets.length) * 100),
        scorecard: report,
      });
    },
  );

  // ---- Stage 5: Enterprise KMS Hybrid PQC Signing & Key Rotation ----
  server.get(
    "/v1/enterprise/kms/status",
    { preHandler: requirePermission("kms:sign") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      return reply.code(200).send({
        provider: process.env.QTRUST_KMS_PROVIDER ?? "local-envelope-hybrid-pqc",
        // F-11: tenants see only their own per-tenant ring.
        scope: "per-tenant",
        orgId: claims.orgId,
        keys: kmsManager.listKeysForOrg(claims.orgId),
      });
    },
  );

  server.post(
    "/v1/enterprise/kms/sign",
    {
      preHandler: requirePermission("kms:sign"),
      schema: {
        body: Type.Object({
          payload: Type.String({ minLength: 1, maxLength: 65536 }),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { payload } = request.body as { payload: string };
      const signature = kmsManager.signHybridForOrg(claims.orgId, payload);
      tenantStore.recordUsage(claims.orgId, "kms_signs", 1);
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "kms.hybrid_signed",
        resourceType: "kms_key",
        resourceId: signature.keyId,
        metadata: { payloadSha256: signature.payloadSha256, scheme: signature.scheme },
      });
      return reply.code(200).send({ signature });
    },
  );

  server.post(
    "/v1/enterprise/kms/verify",
    {
      // D-11: verification is public-key only, but require an authenticated
      // enterprise caller so anonymous traffic cannot burn CPU in two
      // signature verifications per request.
      preHandler: requireEnterpriseAuth,
      schema: {
        body: Type.Object({
          payload: Type.String({ minLength: 1, maxLength: 65536 }),
          signature: Type.Object({
            scheme: Type.Literal("Hybrid-Ed25519-MLDSA65"),
            keyId: Type.String(),
            payloadSha256: Type.String(),
            ed25519SignatureHex: Type.String(),
            mlDsa65SignatureHex: Type.String(),
            ed25519PublicKeyHex: Type.String(),
            mlDsa65PublicKeyHex: Type.String(),
            signedAt: Type.String(),
          }),
        }),
      },
    },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const { payload, signature } = request.body as {
        payload: string;
        signature: Parameters<typeof kmsManager.verifyHybrid>[1];
      };
      const result = kmsManager.verifyHybridForOrg(claims.orgId, payload, signature);
      trackAnalytics(request.log, "kms_sign_verified", {
        valid: result.valid,
        key_known: result.keyKnown,
      });
      return reply.code(200).send(result);
    },
  );

  server.post(
    "/v1/enterprise/kms/rotate",
    { preHandler: [requirePermission("kms:rotate"), requireVerifiedEnterpriseEmail] },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const newKey = kmsManager.rotateKeyForOrg(claims.orgId);
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "kms.key_rotated",
        resourceType: "kms_key",
        resourceId: newKey.keyId,
      });
      tenantStore.recordSecurityEvent({
        orgId: claims.orgId,
        severity: "info",
        category: "kms_rotation",
        message: `KMS master key rotated to ${newKey.keyId} by ${claims.email}`,
      });
      return reply.code(200).send({ activeKey: newKey, totalKeyVersions: kmsManager.listKeysForOrg(claims.orgId).length });
    },
  );

  // ---- Audit Logs & Security Monitoring ----
  server.get(
    "/v1/enterprise/audit-logs",
    { preHandler: requirePermission("audit:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const query = request.query as { limit?: string };
      const limit = Number(query.limit) || 100;
      const result = tenantStore.getAuditLogs(claims.orgId, limit);
      trackAnalytics(request.log, "audit_chain_verified", {
        verified: result.chainVerified,
        entry_count: result.totalEntries,
      });
      return reply.code(200).send(result);
    },
  );

  server.get(
    "/v1/enterprise/security/monitoring",
    { preHandler: requirePermission("audit:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const audit = tenantStore.getAuditLogs(claims.orgId, 10);
      const keys = kmsManager.listKeysForOrg(claims.orgId);
      const activeKey = keys.find((k) => k.status === "active") ?? null;
      return reply.code(200).send({
        status: audit.chainVerified ? "healthy" : "integrity_alert",
        tenantIsolation: "enforced",
        rbacEnabled: true,
        auditChainVerified: audit.chainVerified,
        auditTotalEntries: audit.totalEntries,
        activeKmsKeyId: activeKey?.keyId ?? null,
        kmsScheme: "AES-256-GCM + Hybrid-Ed25519-MLDSA65",
        recentEvents: tenantStore.listSecurityEvents(claims.orgId, 25),
        checkedAt: new Date().toISOString(),
      });
    },
  );
}
