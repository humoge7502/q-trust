import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { tenantStore } from "../src/services/tenant-store.js";

/**
 * QT-51 (High) — cross-tenant project creation via a client-supplied orgId.
 *
 * POST /v1/enterprise/projects called:
 *
 *     tenantStore.createProject({ orgId: claims.orgId, ...body, createdBy: ... })
 *
 * The spread ran *after* `orgId`, so an `orgId` in the request body replaced the
 * caller's own tenant id. Any user holding projects:write could create a project
 * inside an organisation they do not belong to.
 *
 * Every tenant-sensitive case here uses two separate organisations, as the audit
 * requires.
 */
describe("QT-51 — a project is always created in the caller's own tenant", () => {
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
        initialProjectName: "Initial Project",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      accessToken: string;
      organization: { id: string; name: string };
    };
    return { accessToken: body.accessToken, organization: body.organization };
  }

  it("ignores a forged orgId and scopes the project to the caller's organisation", async () => {
    const uniq = Date.now();
    const victim = await onboardOrg(`VictimCorp-${uniq}`, `victim-${uniq}@qt51.example`);
    const attacker = await onboardOrg(`AttackerCorp-${uniq}`, `attacker-${uniq}@qt51.example`);

    // The attacker targets the victim's organisation id explicitly.
    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${attacker.accessToken}` },
      payload: {
        name: "Injected Project",
        description: "should not appear in the victim tenant",
        orgId: victim.organization.id,
      },
    });

    expect(res.statusCode).toBe(201);
    const created = res.json().project as { id: string; orgId: string };

    // The project belongs to the attacker, not the victim.
    expect(created.orgId).toBe(attacker.organization.id);
    expect(created.orgId).not.toBe(victim.organization.id);

    // It is reachable through the attacker's own tenant.
    const attackerProjects = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${attacker.accessToken}` },
    });
    expect(attackerProjects.statusCode).toBe(200);
    const attackerIds = (attackerProjects.json().projects as Array<{ id: string }>).map((p) => p.id);
    expect(attackerIds).toContain(created.id);

    // And NOT through the victim's tenant, nor in the underlying store.
    const victimProjects = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${victim.accessToken}` },
    });
    expect(victimProjects.statusCode).toBe(200);
    const victimIds = (victimProjects.json().projects as Array<{ id: string }>).map((p) => p.id);
    expect(victimIds).not.toContain(created.id);

    expect(tenantStore.getProject(victim.organization.id, created.id)).toBeNull();
    expect(tenantStore.getProject(attacker.organization.id, created.id)).not.toBeNull();
  });

  it("ignores other injected identity fields such as createdBy", async () => {
    const uniq = Date.now();
    const org = await onboardOrg(`InjectCorp-${uniq}`, `inject-${uniq}@qt51.example`);

    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${org.accessToken}` },
      payload: {
        name: "Attribution Attack",
        // Neither of these may be honoured: the creator is the authenticated user.
        createdBy: "00000000-0000-0000-0000-000000000000",
        orgId: "11111111-1111-1111-1111-111111111111",
      },
    });

    expect(res.statusCode).toBe(201);
    const created = res.json().project as { orgId: string; createdBy: string };
    expect(created.orgId).toBe(org.organization.id);
    expect(created.createdBy).not.toBe("00000000-0000-0000-0000-000000000000");
  });

  it("still creates the project normally when no forged field is supplied", async () => {
    const uniq = Date.now();
    const org = await onboardOrg(`HappyCorp-${uniq}`, `happy-${uniq}@qt51.example`);

    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${org.accessToken}` },
      payload: {
        name: "Legitimate Project",
        description: "ordinary create",
        environment: "staging",
        crqcHorizonYears: 12,
      },
    });

    expect(res.statusCode).toBe(201);
    const created = res.json().project as {
      orgId: string;
      name: string;
      environment: string;
      crqcHorizonYears: number;
    };
    expect(created.orgId).toBe(org.organization.id);
    expect(created.name).toBe("Legitimate Project");
    // The legitimate optional fields must still be honoured after the fix.
    expect(created.environment).toBe("staging");
    expect(created.crqcHorizonYears).toBe(12);
  });
});
