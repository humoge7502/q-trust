import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { tenantStore } from "../src/services/tenant-store.js";

/**
 * QT-49 (High) — the last-owner invariant must hold on every write path.
 *
 * PATCH /org/members/:memberId and DELETE /org/members/:memberId both refuse to
 * demote or remove the last owner ("last_owner_protected"). POST /org/members
 * did not: it called `addMembership`, which *overwrites the role of an existing
 * membership* rather than creating a second one. An admin holding
 * `members:manage` could therefore re-POST an existing owner's email with
 * `role: "viewer"` and demote that owner — including the last one — going
 * straight past both guards.
 *
 * The fix makes POST reject an email that is already a member, so PATCH stays
 * the single role-change path.
 */
describe("QT-49 — POST /org/members cannot demote the last owner", () => {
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
      organization: { id: string };
      user?: { id: string };
    };
    return { accessToken: body.accessToken, organization: body.organization };
  }

  it("refuses to re-add an existing owner and demote them via the member list", async () => {
    const uniq = Date.now();
    const email = `owner-${uniq}@qt49.example`;
    const org = await onboardOrg(`OwnerGuard-${uniq}`, email);

    const before = tenantStore.countOrgOwners(org.organization.id);
    expect(before).toBe(1);

    // The sole owner is re-presented through POST with a demoting role.
    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${org.accessToken}` },
      payload: {
        email,
        fullName: "Org Owner",
        role: "viewer",
      },
    });

    // Must not be a silent role change.
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "membership_exists" });

    // The invariant is intact: the organisation still has exactly one owner.
    expect(tenantStore.countOrgOwners(org.organization.id)).toBe(1);
    const owner = tenantStore.getUserByEmail(email);
    expect(owner).not.toBeNull();
    const membership = tenantStore.getMembershipForUser(owner!.id, org.organization.id);
    expect(membership?.role).toBe("owner");
  });

  it("still creates a genuinely new member", async () => {
    const uniq = Date.now();
    const org = await onboardOrg(`NewMember-${uniq}`, `owner-${uniq}@qt49b.example`);

    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${org.accessToken}` },
      payload: {
        email: `analyst-${uniq}@qt49b.example`,
        fullName: "Analyst User",
        role: "analyst",
      },
    });

    expect(res.statusCode).toBe(202);
    const accepted = await app.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: {
        token: res.json().token,
        password: "StrongPassword2026!",
      },
    });
    expect(accepted.statusCode).toBe(201);
    // Two owners must never appear as a side effect of adding a member.
    expect(tenantStore.countOrgOwners(org.organization.id)).toBe(1);
  });
});
