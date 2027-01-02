import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { tenantStore } from "../src/services/tenant-store.js";

/**
 * QT-52 (High) — an issued access token must not outlive the membership that
 * justified it.
 *
 * `requireEnterpriseAuth` verifies the JWT signature and then trusts
 * `claims.role` / `claims.orgId` for the token's whole 8-hour lifetime. It never
 * consults the store. So:
 *
 *  - a member demoted from admin to viewer keeps admin permissions, and
 *  - a member removed from the organisation entirely keeps full access,
 *
 * for up to 8 hours, with no way for an owner to cut them off. Revoking the
 * refresh token does not help: the access token is self-contained and already
 * minted.
 *
 * These tests use two separate organisations, as the audit requires.
 */
describe("QT-52 — membership is revalidated on every protected request", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer({ logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    };
    return { accessToken: body.accessToken, organization: body.organization };
  }

  async function loginAs(email: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: "StrongPassword2026!" },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { accessToken: string }).accessToken;
  }

  async function inviteAndAccept(
    inviterToken: string,
    email: string,
    fullName: string,
    role: string,
  ) {
    const invitation = await app.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${inviterToken}` },
      payload: { email, fullName, role },
    });
    expect(invitation.statusCode).toBe(202);
    const accepted = await app.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token: invitation.json().token, password: "StrongPassword2026!" },
    });
    expect(accepted.statusCode).toBe(201);
  }

  it("refuses a token whose membership was removed from the organisation", async () => {
    const uniq = Date.now();
    const owner = await onboardOrg(`QT52 Remove-${uniq}`, `owner-${uniq}@qt52.example`);

    // Add an analyst, then log in as them to obtain a live access token.
    const memberEmail = `analyst-${uniq}@qt52.example`;
    await inviteAndAccept(owner.accessToken, memberEmail, "Analyst User", "analyst");

    const memberToken = await loginAs(memberEmail);

    // The token works while the membership exists.
    const before = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(before.statusCode).toBe(200);

    // The owner removes the membership.
    const membershipId = tenantStore
      .listOrgMembers(owner.organization.id)
      .find((m) => m.email === memberEmail)!.membershipId;
    const removed = await app.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(removed.statusCode).toBe(200);

    // The already-issued token must stop working immediately.
    const after = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(after.statusCode).toBe(401);
  });

  it("applies a demotion immediately instead of trusting the token's baked-in role", async () => {
    const uniq = Date.now();
    const owner = await onboardOrg(`QT52 Demote-${uniq}`, `owner2-${uniq}@qt52.example`);

    const adminEmail = `admin-${uniq}@qt52.example`;
    await inviteAndAccept(owner.accessToken, adminEmail, "Admin User", "admin");

    const adminToken = await loginAs(adminEmail);
    const adminUserId = tenantStore.getUserByEmail(adminEmail)!.id;

    // As admin, writing a project is allowed.
    const asAdmin = await app.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: "Admin Project" },
    });
    expect(asAdmin.statusCode).toBe(201);

    // Demote to viewer.
    const membershipId = tenantStore
      .listOrgMembers(owner.organization.id)
      .find((m) => m.email === adminEmail)!.membershipId;
    const demoted = await app.inject({
      method: "PATCH",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { role: "viewer" },
    });
    expect(demoted.statusCode).toBe(200);

    // The same token must no longer carry admin rights.
    const afterDemotion = await app.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: "Should Be Refused" },
    });
    expect(afterDemotion.statusCode).toBe(403);
  });

  /**
   * QT-52 regression: the mixed API-key/JWT gate (`requireApiKeyOrEnterprise`,
   * behind /v1/write/*) is a second JWT entry point. It used to verify the
   * token and grant org-scoped auth without consulting the store, so a removed
   * member's still-valid token kept working there even after
   * `requireEnterpriseAuth` was fixed.
   */
  it("refuses a removed member's token on the mixed API-key/JWT gate too", async () => {
    const uniq = Date.now();
    const owner = await onboardOrg(`QT52 Mixed-${uniq}`, `owner3-${uniq}@qt52.example`);

    const memberEmail = `writer-${uniq}@qt52.example`;
    await inviteAndAccept(owner.accessToken, memberEmail, "Writer User", "security_engineer");

    const memberToken = await loginAs(memberEmail);
    const orgDid = `did:qtrust:org:${owner.organization.id}`;
    const writePayload = { cbomHash: `0x${"ab".repeat(32)}`, orgDid };

    // 1. The JWT authenticates through the mixed gate while the membership
    //    holds. Anything but 401 proves the gate accepted the credential.
    const before = await app.inject({
      method: "POST",
      url: "/v1/write/assets",
      headers: { authorization: `Bearer ${memberToken}` },
      payload: writePayload,
    });
    expect(before.statusCode).not.toBe(401);

    // 2. The owner removes the membership.
    const membershipId = tenantStore
      .listOrgMembers(owner.organization.id)
      .find((m) => m.email === memberEmail)!.membershipId;
    const removed = await app.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(removed.statusCode).toBe(200);

    // 3. The same token must now be refused by the mixed gate, with the same
    //    membership_revoked code the enterprise gate returns.
    const after = await app.inject({
      method: "POST",
      url: "/v1/write/assets",
      headers: { authorization: `Bearer ${memberToken}` },
      payload: writePayload,
    });
    expect(after.statusCode).toBe(401);
    expect((after.json() as { code?: string }).code).toBe("membership_revoked");
  });

  it("returns an availability error, not membership_revoked, when authority lookup fails", async () => {
    const uniq = Date.now();
    const owner = await onboardOrg(`QT52 Outage-${uniq}`, `owner4-${uniq}@qt52.example`);

    vi.spyOn(tenantStore, "getAuthoritativeAuthUserById").mockRejectedValueOnce(
      new Error("database connection lost"),
    );
    const enterpriseGate = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(enterpriseGate.statusCode).toBe(503);
    expect((enterpriseGate.json() as { code?: string }).code).toBe(
      "enterprise_authority_unavailable",
    );

    vi.spyOn(tenantStore, "getAuthoritativeAuthUserById").mockRejectedValueOnce(
      new Error("database connection lost"),
    );
    const mixedGate = await app.inject({
      method: "POST",
      url: "/v1/write/assets",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { cbomHash: `0x${"cd".repeat(32)}`, orgDid: `did:qtrust:org:${owner.organization.id}` },
    });
    expect(mixedGate.statusCode).toBe(503);
    expect((mixedGate.json() as { code?: string }).code).toBe(
      "enterprise_authority_unavailable",
    );
  });
});
