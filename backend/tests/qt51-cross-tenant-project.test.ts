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

  it("rejects a forged orgId instead of creating a project in any tenant", async () => {
    const uniq = Date.now();
    const victim = await onboardOrg(`VictimCorp-${uniq}`, `victim-${uniq}@qt51.example`);
    const attacker = await onboardOrg(`AttackerCorp-${uniq}`, `attacker-${uniq}@qt51.example`);
    const victimBefore = tenantStore.listProjects(victim.organization.id).length;
    const attackerBefore = tenantStore.listProjects(attacker.organization.id).length;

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

    // The unknown field is rejected outright, not silently discarded — the
    // issue's acceptance criterion is that unknown body fields are rejected.
    expect(res.statusCode).toBe(400);

    // Neither tenant gains a project.
    expect(tenantStore.listProjects(victim.organization.id).length).toBe(victimBefore);
    expect(tenantStore.listProjects(attacker.organization.id).length).toBe(attackerBefore);
    expect(
      tenantStore.listProjects(victim.organization.id).some((p) => p.name === "Injected Project"),
    ).toBe(false);
  });

  it("rejects other injected identity fields such as createdBy", async () => {
    const uniq = Date.now();
    const org = await onboardOrg(`InjectCorp-${uniq}`, `inject-${uniq}@qt51.example`);
    const before = tenantStore.listProjects(org.organization.id).length;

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

    expect(res.statusCode).toBe(400);
    expect(tenantStore.listProjects(org.organization.id).length).toBe(before);
  });

  it("still creates the project normally, attributed to the authenticated user", async () => {
    const uniq = Date.now();
    const email = `happy-${uniq}@qt51.example`;
    const org = await onboardOrg(`HappyCorp-${uniq}`, email);
    const owner = tenantStore.getUserByEmail(email)!;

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
      createdBy: string;
      name: string;
      environment: string;
      crqcHorizonYears: number;
    };
    expect(created.orgId).toBe(org.organization.id);
    expect(created.name).toBe("Legitimate Project");
    // The creator must be exactly the authenticated user — not merely some
    // other value that happens to differ from the forged input.
    expect(created.createdBy).toBe(owner.id);
    // The legitimate optional fields must still be honoured after the fix.
    expect(created.environment).toBe("staging");
    expect(created.crqcHorizonYears).toBe(12);
  });
});
