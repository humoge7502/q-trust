import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import {
  hashPassword,
  revokeAccessToken,
  signAccessToken,
  verifyPassword,
  type EnterpriseRole,
} from "../services/enterprise-auth.js";
import {
  requireEnterpriseAuth,
  requirePermission,
} from "../middleware/rbac.js";
import { tenantStore } from "../services/tenant-store.js";
import { checkResourceQuota, onboardEnterpriseCustomer } from "../services/billing.js";
import { evaluatePostQuantumReadiness } from "../services/pqc-readiness.js";
import { kmsManager } from "../services/kms-provider.js";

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
  Type.Literal("auditor"),
]);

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
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as { email: string; password: string };
      const user = tenantStore.getUserByEmail(body.email);
      if (!user || !verifyPassword(body.password, user.passwordHash)) {
        return reply.code(401).send({ error: "Invalid email or password" });
      }
      const membership = tenantStore.getMembershipForUser(user.id);
      if (!membership) {
        return reply.code(403).send({ error: "User has no active organization membership" });
      }
      const org = tenantStore.getOrganization(membership.orgId);
      const auth = signAccessToken({
        userId: user.id,
        email: user.email,
        orgId: membership.orgId,
        role: membership.role,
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
        user: { id: user.id, email: user.email, fullName: user.fullName, role: membership.role },
        organization: org,
      });
    },
  );

  // ---- Auth: Logout (revoke the presented token's jti) ----
  server.post(
    "/v1/enterprise/auth/logout",
    { preHandler: requireEnterpriseAuth },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      revokeAccessToken(claims.jti, claims.exp);
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "auth.logout",
        resourceType: "session",
        resourceId: claims.jti,
      });
      return reply.code(200).send({ revoked: true });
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
        user: { id: user.id, email: user.email, fullName: user.fullName, role: claims.role },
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
      preHandler: requirePermission("members:manage"),
      schema: {
        body: Type.Object({
          email: Type.String({ minLength: 5, maxLength: 180 }),
          fullName: Type.String({ minLength: 2, maxLength: 120 }),
          password: Type.String({ minLength: 8, maxLength: 128 }),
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
        password: string;
        role: EnterpriseRole;
      };
      let user = tenantStore.getUserByEmail(body.email);
      if (!user) {
        user = tenantStore.createUser({
          email: body.email,
          fullName: body.fullName,
          passwordHash: hashPassword(body.password),
        });
      }
      const membership = tenantStore.addMembership(claims.orgId, user.id, body.role);
      tenantStore.appendAuditLog({
        orgId: claims.orgId,
        actorUserId: claims.sub,
        actorEmail: claims.email,
        action: "org.member_added",
        resourceType: "membership",
        resourceId: membership.id,
        metadata: { memberEmail: user.email, role: body.role },
      });
      return reply.code(201).send({
        membership,
        user: { id: user.id, email: user.email, fullName: user.fullName, role: body.role },
      });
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
      preHandler: requirePermission("apikeys:manage"),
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
        }),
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
      const project = tenantStore.createProject({
        orgId: claims.orgId,
        ...body,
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
          keySize: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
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

  server.patch(
    "/v1/enterprise/projects/:projectId/assets/:assetId",
    {
      preHandler: requirePermission("assets:write"),
      schema: {
        body: Type.Object({
          algorithm: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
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
        }),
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
    async (_request, reply) => {
      return reply.code(200).send({
        provider: process.env.QTRUST_KMS_PROVIDER ?? "local-envelope-hybrid-pqc",
        keys: kmsManager.listKeys(),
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
      const signature = kmsManager.signHybrid(payload);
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
      const { payload, signature } = request.body as {
        payload: string;
        signature: Parameters<typeof kmsManager.verifyHybrid>[1];
      };
      const result = kmsManager.verifyHybrid(payload, signature);
      return reply.code(200).send(result);
    },
  );

  server.post(
    "/v1/enterprise/kms/rotate",
    { preHandler: requirePermission("kms:rotate") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const newKey = kmsManager.rotateKey();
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
      return reply.code(200).send({ activeKey: newKey, totalKeyVersions: kmsManager.listKeys().length });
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
      return reply.code(200).send(result);
    },
  );

  server.get(
    "/v1/enterprise/security/monitoring",
    { preHandler: requirePermission("audit:read") },
    async (request, reply) => {
      const claims = request.enterpriseUser!;
      const audit = tenantStore.getAuditLogs(claims.orgId, 10);
      const keys = kmsManager.listKeys();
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
