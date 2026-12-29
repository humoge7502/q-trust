import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID, scryptSync } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { TenantStore, tenantStore } from "../src/services/tenant-store.js";
import {
  hashPassword,
  hashPasswordAsync,
  verifyPassword,
  verifyPasswordAsync,
} from "../src/services/enterprise-auth.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const PASSWORD = "LifecyclePassword2026!";

describe("QT-86 enterprise account and invitation lifecycle", () => {
  let server: FastifyInstance;
  const originalEnv = process.env;
  let counter = 0;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer({ logger: false });
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    process.env = originalEnv;
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.QTRUST_SERVERLESS = "1";
    process.env.QTRUST_STANDALONE = "0";
    process.env.QTRUST_RATE_LIMIT_MAX = "0";
    delete process.env.QTRUST_REQUIRE_EMAIL_VERIFICATION;
    tenantStore.reset();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  function uniqueEmail(prefix: string): string {
    counter += 1;
    return `${prefix}-${Date.now()}-${counter}-${randomUUID().slice(0, 8)}@lifecycle.example`;
  }

  async function onboard(email: string, organizationName: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName,
        ownerEmail: email,
        ownerName: "Lifecycle Owner",
        password: PASSWORD,
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      accessToken: string;
      organization: { id: string; name: string };
      user: { id: string };
    };
  }

  it("issues invitation tokens, requires acceptance, and rejects duplicate registration", async () => {
    const ownerEmail = uniqueEmail("owner");
    const owner = await onboard(ownerEmail, "Invitation Co");
    const inviteeEmail = uniqueEmail("invitee");
    const headers = { authorization: `Bearer ${owner.accessToken}` };

    const invitation = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers,
      payload: { email: inviteeEmail, fullName: "Invited Analyst", role: "analyst" },
    });
    expect(invitation.statusCode).toBe(202);
    expect(invitation.json()).toMatchObject({
      invited: true,
      email: inviteeEmail,
      role: "analyst",
    });
    const token = invitation.json().token as string;
    expect(token).toBeTruthy();
    expect(tenantStore.getUserByEmail(inviteeEmail)).toBeNull();
    expect(
      tenantStore.listOrgMembers(owner.organization.id).some((m) => m.email === inviteeEmail),
    ).toBe(false);

    const tampered = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token: token.slice(0, -2) + "xx", password: PASSWORD },
    });
    expect(tampered.statusCode).toBe(400);
    expect(tampered.json()).toMatchObject({ code: "invitation_invalid" });

    const missingPassword = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token },
    });
    expect(missingPassword.statusCode).toBe(400);
    expect(missingPassword.json()).toMatchObject({ code: "password_required" });

    const accepted = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token, password: PASSWORD },
    });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json()).toMatchObject({
      accepted: true,
      user: { email: inviteeEmail, role: "analyst" },
      membership: { orgId: owner.organization.id, role: "analyst" },
    });

    const replay = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token, password: PASSWORD },
    });
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toMatchObject({ code: "invitation_already_used" });

    const tokenPayload = JSON.parse(
      Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"),
    ) as { jti: string };
    expect(tokenPayload.jti).toBeTruthy();
    const restored = new TenantStore();
    restored.importState(JSON.parse(JSON.stringify(tenantStore.exportState())));
    expect(restored.isInvitationConsumed(tokenPayload.jti)).toBe(true);

    const duplicate = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Duplicate Co",
        ownerEmail: inviteeEmail,
        ownerName: "Duplicate",
        password: PASSWORD,
      },
    });
    expect(duplicate.statusCode).toBe(409);

    const login = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: inviteeEmail, password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({
      user: { email: inviteeEmail, role: "analyst" },
      organization: { id: owner.organization.id },
    });

    const invitee = tenantStore.getUserByEmail(inviteeEmail)!;
    const membershipId = tenantStore
      .listOrgMembers(owner.organization.id)
      .find((m) => m.email === inviteeEmail)!.membershipId;
    const removed = await server.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers,
    });
    expect(removed.statusCode).toBe(200);
    const replayAfterRemoval = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token, password: PASSWORD },
    });
    expect(replayAfterRemoval.statusCode).toBe(409);
    expect(replayAfterRemoval.json()).toMatchObject({ code: "invitation_already_used" });
    expect(
      tenantStore.getMembershipForUser(invitee.id, owner.organization.id),
    ).toBeNull();
  });

  it("requires explicit organization selection when a user belongs to multiple organizations", async () => {
    const sharedEmail = uniqueEmail("multi");
    const orgA = await onboard(sharedEmail, "Multi Org A");
    const ownerBEmail = uniqueEmail("owner-b");
    const orgB = await onboard(ownerBEmail, "Multi Org B");

    const invitation = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${orgB.accessToken}` },
      payload: { email: sharedEmail, fullName: "Lifecycle Owner", role: "viewer" },
    });
    expect(invitation.statusCode).toBe(202);
    const accepted = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/invitations/accept",
      payload: { token: invitation.json().token },
    });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json().membership).toMatchObject({
      orgId: orgB.organization.id,
      role: "viewer",
    });

    const ambiguous = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: sharedEmail, password: PASSWORD },
    });
    expect(ambiguous.statusCode).toBe(409);
    expect(ambiguous.json()).toMatchObject({ code: "organization_selection_required" });
    expect(
      ambiguous.json().organizations.map((o: { id: string }) => o.id).sort(),
    ).toEqual([orgA.organization.id, orgB.organization.id].sort());

    const selectedB = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: sharedEmail, password: PASSWORD, orgId: orgB.organization.id },
    });
    expect(selectedB.statusCode).toBe(200);
    expect(selectedB.json()).toMatchObject({
      organization: { id: orgB.organization.id },
      user: { role: "viewer" },
    });

    const selectedA = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: sharedEmail, password: PASSWORD, orgId: orgA.organization.id },
    });
    expect(selectedA.statusCode).toBe(200);
    expect(selectedA.json().user.role).toBe("owner");

    const foreignOrg = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: sharedEmail, password: PASSWORD, orgId: "not-my-organization" },
    });
    expect(foreignOrg.statusCode).toBe(403);
    expect(foreignOrg.json()).toMatchObject({ code: "organization_access_denied" });
  });

  it("resets a password once and revokes existing refresh tokens", async () => {
    const email = uniqueEmail("recovery");
    await onboard(email, "Recovery Co");
    const login = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const oldRefreshToken = login.json().refreshToken as string;
    const oldAccessToken = login.json().accessToken as string;

    const unknownEmail = uniqueEmail("unknown");
    const unknown = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/password/forgot",
      payload: { email: unknownEmail },
    });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json()).toMatchObject({ requested: true, providerConfigured: false });
    expect(unknown.json().token).toBeUndefined();

    const forgot = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/password/forgot",
      payload: { email },
    });
    expect(forgot.statusCode).toBe(200);
    const resetToken = forgot.json().token as string;
    expect(resetToken).toBeTruthy();

    const newPassword = "ReplacementPassword2027!";
    const reset = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/password/reset",
      payload: { token: resetToken, password: newPassword },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().reset).toBe(true);
    expect(reset.json().refreshTokensRevoked).toBeGreaterThanOrEqual(1);

    const oldAccess = await server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: { authorization: `Bearer ${oldAccessToken}` },
    });
    expect(oldAccess.statusCode).toBe(401);

    const refresh = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: oldRefreshToken },
    });
    expect(refresh.statusCode).toBe(401);

    const oldLogin = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: PASSWORD },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: newPassword },
    });
    expect(newLogin.statusCode).toBe(200);

    const reuse = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/password/reset",
      payload: { token: resetToken, password: "AnotherPassword2028!" },
    });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json()).toMatchObject({ code: "password_reset_invalid" });
  });

  it("enforces the verified-email gate on sensitive actions when enabled", async () => {
    process.env.QTRUST_REQUIRE_EMAIL_VERIFICATION = "1";
    const ownerEmail = uniqueEmail("gate");
    const owner = await onboard(ownerEmail, "Verification Gate Co");
    const headers = { authorization: `Bearer ${owner.accessToken}` };

    const blockedInvite = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers,
      payload: { email: uniqueEmail("blocked"), fullName: "Blocked User", role: "viewer" },
    });
    expect(blockedInvite.statusCode).toBe(403);
    expect(blockedInvite.json()).toMatchObject({ code: "email_verification_required" });

    const blockedKey = await server.inject({
      method: "POST",
      url: "/v1/enterprise/api-keys",
      headers,
      payload: { name: "Blocked key" },
    });
    expect(blockedKey.statusCode).toBe(403);
    expect(blockedKey.json()).toMatchObject({ code: "email_verification_required" });

    const blockedCheckout = await server.inject({
      method: "POST",
      url: "/v1/billing/checkout",
      headers,
      payload: { targetPlan: "pro", billingCycle: "monthly" },
    });
    expect(blockedCheckout.statusCode).toBe(403);
    expect(blockedCheckout.json()).toMatchObject({ code: "email_verification_required" });

    const tokenRes = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verification-token",
      headers,
    });
    expect(tokenRes.statusCode).toBe(200);
    const verified = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verify",
      payload: { token: tokenRes.json().token },
    });
    expect(verified.statusCode).toBe(200);

    const allowedInvite = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers,
      payload: { email: uniqueEmail("allowed"), fullName: "Allowed User", role: "viewer" },
    });
    expect(allowedInvite.statusCode).toBe(202);
  });

  it("issues strengthened scrypt2 hashes while still verifying legacy scrypt hashes", async () => {
    const asyncHash = await hashPasswordAsync(PASSWORD);
    const syncHash = hashPassword(PASSWORD);
    expect(asyncHash).toMatch(/^scrypt2\$32768\$8\$1\$/);
    expect(syncHash).toMatch(/^scrypt2\$32768\$8\$1\$/);
    expect(verifyPassword(PASSWORD, asyncHash)).toBe(true);
    expect(await verifyPasswordAsync(PASSWORD, asyncHash)).toBe(true);
    expect(verifyPassword("wrong-password", asyncHash)).toBe(false);

    const legacySalt = "00112233445566778899aabbccddeeff";
    const legacyHash = `scrypt$${legacySalt}$${scryptSync(PASSWORD, legacySalt, 64).toString("hex")}`;
    expect(verifyPassword(PASSWORD, legacyHash)).toBe(true);
    expect(await verifyPasswordAsync(PASSWORD, legacyHash)).toBe(true);
    expect(await verifyPasswordAsync("wrong-password", legacyHash)).toBe(false);
  });
});
