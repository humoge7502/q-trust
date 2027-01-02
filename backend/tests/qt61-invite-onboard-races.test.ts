import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { tenantStore } from "../src/services/tenant-store.js";
import { verifyPassword } from "../src/services/enterprise-auth.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const PASSWORD_A = ["QT61", "Race", "Passw0rd", "A!"].join("-");
const PASSWORD_B = ["QT61", "Race", "Passw0rd", "B!"].join("-");

/**
 * QT-61 review regressions: moving scrypt password hashing off the event loop
 * introduced awaits in registration and member-invite handlers. Both handlers
 * must remain safe when two requests interleave at that await.
 */
describe("QT-61 — concurrent invite/registration races around password hashing", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    tenantStore.reset();
  });

  async function onboard(orgName: string, email: string) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: orgName,
        ownerEmail: email,
        ownerName: "Org Owner",
        password: PASSWORD_A,
        initialProjectName: "Initial Project",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { accessToken: string; organization: { id: string } };
    return { accessToken: body.accessToken, organizationId: body.organization.id };
  }

  it("returns 409 to the losing concurrent registration and leaves one organization", async () => {
    const [first, second] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/v1/billing/onboard",
        payload: {
          organizationName: "Concurrent Org A",
          ownerEmail: "Race-Owner@qt61.example",
          ownerName: "Race Owner A",
          password: PASSWORD_A,
        },
      }),
      app.inject({
        method: "POST",
        url: "/v1/billing/onboard",
        payload: {
          organizationName: "Concurrent Org B",
          ownerEmail: "  race-owner@qt61.example ",
          ownerName: "Race Owner B",
          password: PASSWORD_B,
        },
      }),
    ]);

    const statuses = [first.statusCode, second.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const state = tenantStore.exportState();
    expect(state.orgs).toHaveLength(1);
    expect(state.users).toHaveLength(1);
    expect(state.memberships).toHaveLength(1);
    expect(Object.keys(state.subscriptionsByOrg)).toHaveLength(1);
    // The surviving organization has its owner — no ownerless organization.
    expect(tenantStore.listOrgMembers(state.orgs[0]!.id)).toHaveLength(1);
    expect(state.memberships[0]!.role).toBe("owner");
  });

  it("enforces the seat quota across concurrent invites that await hashing", async () => {
    const owner = await onboard("Seat Race Org", "seat-owner@qt61.example");

    const invite = (email: string) =>
      app.inject({
        method: "POST",
        url: "/v1/enterprise/org/members",
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: {
          email,
          fullName: "Seat Candidate",
          password: PASSWORD_A,
          role: "viewer",
        },
      });

    const responses = await Promise.all([
      invite("seat-one@qt61.example"),
      invite("seat-two@qt61.example"),
    ]);

    const statuses = responses.map((r) => r.statusCode).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 402]);
    const limited = responses.find((r) => r.statusCode === 402)!;
    expect(limited.json()).toMatchObject({ code: "quota_exceeded" });
    // Free plan allows two seats: the owner plus exactly one invitee.
    expect(tenantStore.listOrgMembers(owner.organizationId)).toHaveLength(2);
  });

  it("reuses a user created during hashing so both organizations receive their membership", async () => {
    const orgA = await onboard("Invite Org A", "owner-a@qt61.example");
    const orgB = await onboard("Invite Org B", "owner-b@qt61.example");
    const sharedEmail = "shared-invitee@qt61.example";

    const invite = (accessToken: string, fullName: string, password: string) =>
      app.inject({
        method: "POST",
        url: "/v1/enterprise/org/members",
        headers: { authorization: `Bearer ${accessToken}` },
        payload: {
          email: sharedEmail,
          fullName,
          password,
          role: "viewer",
        },
      });

    const [first, second] = await Promise.all([
      invite(orgA.accessToken, "Shared Invitee A", PASSWORD_A),
      invite(orgB.accessToken, "Shared Invitee B", PASSWORD_B),
    ]);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);

    const user = tenantStore.getUserByEmail(sharedEmail);
    expect(user).not.toBeNull();
    // The reused account keeps the password chosen by whichever request
    // created it — the loser must not overwrite the hash.
    expect(verifyPassword(PASSWORD_A, user!.passwordHash) || verifyPassword(PASSWORD_B, user!.passwordHash)).toBe(
      true,
    );

    expect(tenantStore.listOrgMembers(orgA.organizationId).map((m) => m.email)).toContain(sharedEmail);
    expect(tenantStore.listOrgMembers(orgB.organizationId).map((m) => m.email)).toContain(sharedEmail);
    const memberships = tenantStore
      .exportState()
      .memberships.filter((m) => m.userId === user!.id);
    expect(memberships).toHaveLength(2);
    expect(tenantStore.exportState().users).toHaveLength(3);
  });
});
