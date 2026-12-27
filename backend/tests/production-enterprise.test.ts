import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { tenantStore } from "../src/services/tenant-store.js";
import { PACKAGE_VERSION } from "../src/config.js";

describe("Production Enterprise Hardening — RBAC, Simulator, CBOM, Tenant Isolation", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function onboardOrg(orgName: string, email: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: orgName,
        ownerEmail: email,
        ownerName: "Org Owner",
        password: "StrongPassword2026!",
        initialProjectName: "Core Banking Gateway",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      accessToken: string;
      organization: { id: string; name: string };
    };
    const projRes = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(projRes.statusCode).toBe(200);
    const projects = projRes.json().projects as Array<{ id: string; name: string }>;
    return {
      accessToken: body.accessToken,
      organization: body.organization,
      initialProject: projects[0]!,
    };
  }

  async function loginAs(email: string, password: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { accessToken: string; user: { role: string } };
  }

  it("enforces 6-role RBAC (analyst, viewer), member lifecycle, and owner-escalation guards", async () => {
    const uniq = Date.now();
    const orgA = await onboardOrg(`RbacCorp-${uniq}`, `owner-${uniq}@rbac.example`);
    // Raise org plan tier in store to allow >2 seats for full 6-role matrix verification.
    tenantStore.upsertSubscription(orgA.organization.id, { planTier: "pro", status: "active" });

    // Invite admin, analyst, and viewer
    const inviteAdmin = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${orgA.accessToken}` },
      payload: {
        email: `admin-${uniq}@rbac.example`,
        fullName: "Admin User",
        password: "StrongPassword2026!",
        role: "admin",
      },
    });
    expect(inviteAdmin.statusCode).toBe(201);
    const adminMembershipId = inviteAdmin.json().membership.id as string;

    const inviteAnalyst = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${orgA.accessToken}` },
      payload: {
        email: `analyst-${uniq}@rbac.example`,
        fullName: "Analyst User",
        password: "StrongPassword2026!",
        role: "analyst",
      },
    });
    expect(inviteAnalyst.statusCode).toBe(201);

    const inviteViewer = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${orgA.accessToken}` },
      payload: {
        email: `viewer-${uniq}@rbac.example`,
        fullName: "Viewer User",
        password: "StrongPassword2026!",
        role: "viewer",
      },
    });
    expect(inviteViewer.statusCode).toBe(201);
    const viewerMembershipId = inviteViewer.json().membership.id as string;

    const adminAuth = await loginAs(`admin-${uniq}@rbac.example`, "StrongPassword2026!");
    const analystAuth = await loginAs(`analyst-${uniq}@rbac.example`, "StrongPassword2026!");
    const viewerAuth = await loginAs(`viewer-${uniq}@rbac.example`, "StrongPassword2026!");

    // Admin CANNOT invite another owner (privilege escalation guard)
    const adminInviteOwner = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${adminAuth.accessToken}` },
      payload: {
        email: `escalated-${uniq}@rbac.example`,
        fullName: "Escalated",
        password: "StrongPassword2026!",
        role: "owner",
      },
    });
    expect(adminInviteOwner.statusCode).toBe(403);
    expect(adminInviteOwner.json().code).toBe("owner_role_restricted");

    // Admin CANNOT promote viewer to owner
    const adminPromoteOwner = await app.inject({
      method: "PATCH",
      url: `/v1/enterprise/org/members/${viewerMembershipId}`,
      headers: { authorization: `Bearer ${adminAuth.accessToken}` },
      payload: { role: "owner" },
    });
    expect(adminPromoteOwner.statusCode).toBe(403);
    expect(adminPromoteOwner.json().code).toBe("owner_role_restricted");

    // Viewer can read projects and assets, but cannot read audit logs or write assets
    const viewerProjects = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${viewerAuth.accessToken}` },
    });
    expect(viewerProjects.statusCode).toBe(200);

    const viewerAudit = await app.inject({
      method: "GET",
      url: "/v1/enterprise/audit-logs",
      headers: { authorization: `Bearer ${viewerAuth.accessToken}` },
    });
    expect(viewerAudit.statusCode).toBe(403);

    const viewerAddAsset = await app.inject({
      method: "POST",
      url: `/v1/enterprise/projects/${orgA.initialProject.id}/assets`,
      headers: { authorization: `Bearer ${viewerAuth.accessToken}` },
      payload: { name: "Blocked Asset", algorithm: "RSA-2048" },
    });
    expect(viewerAddAsset.statusCode).toBe(403);

    // Analyst CAN add assets and read audit logs, but CANNOT create projects or sign KMS
    const analystAddAsset = await app.inject({
      method: "POST",
      url: `/v1/enterprise/projects/${orgA.initialProject.id}/assets`,
      headers: { authorization: `Bearer ${analystAuth.accessToken}` },
      payload: { name: "Analyst Asset", algorithm: "ECDSA-P256", criticality: "High" },
    });
    expect(analystAddAsset.statusCode).toBe(201);

    const analystAudit = await app.inject({
      method: "GET",
      url: "/v1/enterprise/audit-logs",
      headers: { authorization: `Bearer ${analystAuth.accessToken}` },
    });
    expect(analystAudit.statusCode).toBe(200);

    const analystCreateProject = await app.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${analystAuth.accessToken}` },
      payload: { name: "Forbidden Project" },
    });
    expect(analystCreateProject.statusCode).toBe(403);

    // Owner CANNOT demote the last remaining owner
    const membersList = await app.inject({
      method: "GET",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${orgA.accessToken}` },
    });
    expect(membersList.statusCode).toBe(200);
    const ownerMember = (membersList.json().members as Array<{ membershipId: string; role: string }>).find(
      (m) => m.role === "owner",
    )!;
    const demoteLastOwner = await app.inject({
      method: "PATCH",
      url: `/v1/enterprise/org/members/${ownerMember.membershipId}`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
      payload: { role: "admin" },
    });
    expect(demoteLastOwner.statusCode).toBe(409);
    expect(demoteLastOwner.json().code).toBe("last_owner_protected");

    // Owner CAN update viewer role to auditor and remove admin
    const updateRole = await app.inject({
      method: "PATCH",
      url: `/v1/enterprise/org/members/${viewerMembershipId}`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
      payload: { role: "auditor" },
    });
    expect(updateRole.statusCode).toBe(200);
    expect(updateRole.json().membership.role).toBe("auditor");

    const removeMember = await app.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${adminMembershipId}`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
    });
    expect(removeMember.statusCode).toBe(200);
    expect(removeMember.json().removed).toBe(true);
  });

  it("runs deterministic What-If simulator without mutating live assets and exports CycloneDX 1.6 CBOM", async () => {
    const uniq = Date.now() + 1;
    const orgA = await onboardOrg(`SimCorp-${uniq}`, `sim-${uniq}@corp.example`);
    const orgB = await onboardOrg(`OtherCorp-${uniq}`, `other-${uniq}@corp.example`);
    const projectId = orgA.initialProject.id;

    // Seed 3 diverse assets
    const assetPayloads = [
      {
        name: "Public TLS Gateway",
        algorithm: "RSA-2048",
        keySize: 2048,
        criticality: "Critical",
        location: "edge/tls-ingress.conf",
        internetFacing: true,
        dataShelfLifeYears: 12,
      },
      {
        name: "Legacy Password Hash",
        algorithm: "MD5",
        criticality: "Critical",
        location: "auth/legacy-hash.py",
        internetFacing: false,
        dataShelfLifeYears: 5,
      },
      {
        name: "Already PQC Token Signer",
        algorithm: "ML-DSA-65",
        criticality: "High",
        location: "auth/pqc-signer.ts",
        internetFacing: true,
        dataShelfLifeYears: 10,
      },
    ];

    const createdAssetIds: string[] = [];
    for (const payload of assetPayloads) {
      const r = await app.inject({
        method: "POST",
        url: `/v1/enterprise/projects/${projectId}/assets`,
        headers: { authorization: `Bearer ${orgA.accessToken}` },
        payload,
      });
      expect(r.statusCode).toBe(201);
      createdAssetIds.push(r.json().asset.id as string);
    }

    // Run Hybrid ML-KEM-768 What-If simulation
    const simRes = await app.inject({
      method: "POST",
      url: `/v1/enterprise/projects/${projectId}/simulate`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
      payload: { profileId: "hybrid_ml_kem_768", crqcHorizonYears: 8 },
    });
    expect(simRes.statusCode).toBe(200);
    const simBody = simRes.json();
    expect(simBody.simulation.mode).toBe("simulated_projection");
    expect(simBody.simulation.mutatesLiveState).toBe(false);
    expect(simBody.simulation.delta.assetsMigratedCount).toBe(2); // RSA-2048 & MD5 migrated; ML-DSA-65 unchanged
    expect(simBody.simulation.projected.readinessScore).toBeGreaterThan(
      simBody.simulation.baseline.readinessScore,
    );

    // Verify live assets were NOT mutated by simulation
    const liveAssetsRes = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
    });
    expect(liveAssetsRes.statusCode).toBe(200);
    const liveAlgorithms = (liveAssetsRes.json().assets as Array<{ algorithm: string }>).map(
      (a) => a.algorithm,
    );
    expect(liveAlgorithms).toContain("RSA-2048");
    expect(liveAlgorithms).toContain("MD5");

    // Export CycloneDX 1.6 CBOM
    const cbomRes = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/cbom`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
    });
    expect(cbomRes.statusCode).toBe(200);
    const cbom = cbomRes.json();
    expect(cbom.bomFormat).toBe("CycloneDX");
    expect(cbom.specVersion).toBe("1.6");
    expect(cbom.components).toHaveLength(3);
    // QT-96: serialNumber must be unique per export, not derived from the project id.
    expect(cbom.serialNumber).not.toContain(projectId);
    const cbomSecond = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/cbom`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
    });
    expect(cbomSecond.statusCode).toBe(200);
    expect(cbomSecond.json().serialNumber).not.toBe(cbom.serialNumber);
    // Tool version must come from the package, not a hard-coded string.
    expect(cbom.metadata.tools.components[0].version).toBe(PACKAGE_VERSION);

    // Cross-tenant isolation: Org B cannot simulate, export CBOM, or delete Org A's assets
    const crossSim = await app.inject({
      method: "POST",
      url: `/v1/enterprise/projects/${projectId}/simulate`,
      headers: { authorization: `Bearer ${orgB.accessToken}` },
      payload: { profileId: "hybrid_ml_kem_768" },
    });
    expect(crossSim.statusCode).toBe(404);

    const crossCbom = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/cbom`,
      headers: { authorization: `Bearer ${orgB.accessToken}` },
    });
    expect(crossCbom.statusCode).toBe(404);

    const crossDelete = await app.inject({
      method: "DELETE",
      url: `/v1/enterprise/projects/${projectId}/assets/${createdAssetIds[0]}`,
      headers: { authorization: `Bearer ${orgB.accessToken}` },
    });
    expect(crossDelete.statusCode).toBe(404);

    // Org A CAN delete its own asset
    const ownDelete = await app.inject({
      method: "DELETE",
      url: `/v1/enterprise/projects/${projectId}/assets/${createdAssetIds[0]}`,
      headers: { authorization: `Bearer ${orgA.accessToken}` },
    });
    expect(ownDelete.statusCode).toBe(200);
    expect(ownDelete.json().deleted).toBe(true);
  });
});
