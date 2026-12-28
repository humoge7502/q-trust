import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const PASS = ["Strong", "Passw0rd", "!"].join("");
const ENV_KEYS = [
  "NODE_ENV",
  "QTRUST_SERVERLESS",
  "QTRUST_STANDALONE",
  "QTRUST_RATE_LIMIT_MAX",
  "QTRUST_REDIS_URL",
  "REDIS_URL",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

process.env.NODE_ENV = "test";
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;

const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");

function claimsOf(token: string): { familyId?: string; jti?: string } {
  const part = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as {
    familyId?: string;
    jti?: string;
  };
}

describe("QT-108 session family revocation", () => {
  let server: FastifyInstance;
  let seq = 0;

  beforeAll(async () => {
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    tenantStore.reset();
    for (const key of ENV_KEYS) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    tenantStore.reset();
  });

  async function onboard() {
    seq += 1;
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: `QT108 Co ${seq}`,
        ownerEmail: `qt108-owner-${seq}@family.example`,
        ownerName: "QT108 Owner",
        password: PASS,
        planTier: "free",
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      accessToken: string;
      refreshToken: string;
      organization: { id: string };
    };
  }

  async function login(email: string) {
    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: PASS },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { accessToken: string; refreshToken: string };
  }

  async function me(token: string) {
    return server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
  }

  it("binds access tokens to the refresh family and logout revokes every generation", async () => {
    const first = await onboard();
    const refreshed = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const second = refreshed.json() as { accessToken: string; refreshToken: string };

    const c1 = claimsOf(first.accessToken);
    const c2 = claimsOf(second.accessToken);
    expect(typeof c1.familyId).toBe("string");
    expect(c1.familyId).toBe(c2.familyId);

    // Logout from the first access token, without resending the refresh token.
    const logout = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/logout",
      headers: { authorization: `Bearer ${first.accessToken}` },
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toMatchObject({ revoked: true, refreshRevoked: true });

    // Both access-token generations and the whole refresh family are dead.
    expect((await me(second.accessToken)).statusCode).toBe(401);
    expect((await me(first.accessToken)).statusCode).toBe(401);
    const nextRefresh = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    expect(nextRefresh.statusCode).toBe(401);
    expect(nextRefresh.json()).toMatchObject({ code: "refresh_revoked" });
  });

  it("refresh-token reuse revokes the family and invalidates live access tokens", async () => {
    const first = await onboard();
    const refreshed = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    const second = refreshed.json() as { accessToken: string; refreshToken: string };
    expect((await me(second.accessToken)).statusCode).toBe(200);

    const reuse = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json()).toMatchObject({ code: "refresh_reuse_detected" });

    expect((await me(second.accessToken)).statusCode).toBe(401);
    const successor = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    expect(successor.statusCode).toBe(401);
    expect(successor.json()).toMatchObject({ code: "refresh_revoked" });
  });

  it("removing a member revokes their access family and re-adding cannot resurrect old tokens", async () => {
    const owner = await onboard();
    seq += 1;
    const email = `qt108-member-${seq}@family.example`;
    const invite = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { email, fullName: "QT108 Member", password: PASS, role: "analyst" },
    });
    expect(invite.statusCode).toBe(201);
    const membershipId = invite.json().membership.id as string;

    const first = await login(email);
    const refreshed = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const second = refreshed.json() as { accessToken: string; refreshToken: string };
    expect((await me(second.accessToken)).statusCode).toBe(200);

    const del = await server.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(del.statusCode).toBe(200);
    expect((await me(second.accessToken)).statusCode).toBe(401);
    const afterRemoval = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    expect(afterRemoval.statusCode).toBe(401);
    expect(afterRemoval.json()).toMatchObject({ code: "refresh_revoked" });

    // Re-add the same user (existing user record, new membership).
    const readd = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { email, fullName: "QT108 Member", password: PASS, role: "analyst" },
    });
    expect(readd.statusCode).toBe(201);

    // Old family stays dead even after the membership is restored.
    expect((await me(second.accessToken)).statusCode).toBe(401);
    const oldRefresh = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    expect(oldRefresh.statusCode).toBe(401);

    // A fresh login creates a new family and works.
    const fresh = await login(email);
    expect(claimsOf(fresh.accessToken).familyId).not.toBe(claimsOf(second.accessToken).familyId);
    expect((await me(fresh.accessToken)).statusCode).toBe(200);
  });
});
