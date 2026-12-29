import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const PASS = ["Strong", "Passw0rd", "!"].join("");
const ENV_KEYS = [
  "NODE_ENV",
  "QTRUST_SERVERLESS",
  "QTRUST_STANDALONE",
  "QTRUST_RATE_LIMIT_MAX",
  "QTRUST_REDIS_URL",
  "REDIS_URL",
  "QTRUST_JWT_SECRET",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));
const TEST_JWT_SECRET = randomBytes(32).toString("hex");

process.env.NODE_ENV = "test";
process.env.QTRUST_JWT_SECRET = TEST_JWT_SECRET;
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;

const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");
const {
  isRefreshTokenFamilyRevokedShared,
  resetRevokedAccessTokens,
  revokeRefreshFamilyShared,
  signAccessToken,
  verifyAccessToken,
  verifyAccessTokenShared,
} = await import("../src/services/enterprise-auth.js");
const { setSharedRedisForTests } = await import("../src/services/shared-redis.js");
const { setFamilyRevocationStoreForTests } = await import("../src/services/family-revocations.js");

class FakeRedis {
  status = "ready";
  failWrites = false;
  readonly store = new Map<string, { value: string; expiresAt: number }>();

  private sweep(key: string): void {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt <= Date.now()) this.store.delete(key);
  }

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK"> {
    if (this.failWrites) throw new Error("Redis write failed");
    let ttlMs: number | null = null;
    for (let i = 0; i < args.length; i += 1) {
      if (String(args[i]).toUpperCase() === "EX") {
        ttlMs = Number(args[++i]) * 1000;
      }
    }
    this.sweep(key);
    this.store.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : Date.now() + ttlMs,
    });
    return "OK";
  }

  async exists(key: string): Promise<number> {
    this.sweep(key);
    return this.store.has(key) ? 1 : 0;
  }
}

function claimsOf(token: string): { familyId?: string; jti?: string; familyExp?: number } {
  const part = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as {
    familyId?: string;
    jti?: string;
    familyExp?: number;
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

  afterEach(() => {
    setSharedRedisForTests(undefined);
    setFamilyRevocationStoreForTests(undefined);
    resetRevokedAccessTokens();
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

  it("rejects expired refresh families and expired family-bound claims", () => {
    const now = Date.now();
    const expiredFamily = "qt108-expired-family";
    tenantStore.createRefreshToken({
      userId: "u-expired",
      orgId: "o-expired",
      tokenHash: "qt108-expired-token-hash",
      familyId: expiredFamily,
      expiresAt: new Date(now - 1000).toISOString(),
    });
    const expiredFamilyToken = signAccessToken({
      userId: "u-expired",
      email: "expired@family.example",
      orgId: "o-expired",
      role: "analyst",
      familyId: expiredFamily,
    });
    expect(verifyAccessToken(expiredFamilyToken.token)).toBeNull();

    const liveFamily = "qt108-live-family";
    tenantStore.createRefreshToken({
      userId: "u-live",
      orgId: "o-live",
      tokenHash: "qt108-live-token-hash",
      familyId: liveFamily,
      expiresAt: new Date(now + 60_000).toISOString(),
    });
    const liveFamilyToken = signAccessToken({
      userId: "u-live",
      email: "live@family.example",
      orgId: "o-live",
      role: "analyst",
      familyId: liveFamily,
    });
    expect(verifyAccessToken(liveFamilyToken.token)).not.toBeNull();

    const expiredClaimToken = signAccessToken({
      userId: "u-live",
      email: "live@family.example",
      orgId: "o-live",
      role: "analyst",
      familyId: liveFamily,
      familyExpiresAt: new Date(now - 1000).toISOString(),
    });
    expect(verifyAccessToken(expiredClaimToken.token)).toBeNull();
  });

  it("allows a live family from shared state when another instance has no local snapshot", async () => {
    const fake = new FakeRedis();
    setSharedRedisForTests(fake as unknown as Redis);
    const first = await onboard();
    expect(claimsOf(first.accessToken).familyExp).toBeGreaterThan(Math.floor(Date.now() / 1000));

    // Simulate a restarted/other instance: empty local revocation map and no
    // hydrated refresh-token rows. No shared revocation marker exists.
    resetRevokedAccessTokens();
    tenantStore.reset();
    const claims = await verifyAccessTokenShared(first.accessToken);
    expect(claims).not.toBeNull();
    expect(claims?.orgId).toBe(first.organization.id);
  });

  it("enforces logout family revocation from Redis in another instance with an empty local snapshot", async () => {
    const fake = new FakeRedis();
    setSharedRedisForTests(fake as unknown as Redis);
    const first = await onboard();
    const refreshed = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const second = refreshed.json() as { accessToken: string };
    const familyId = claimsOf(second.accessToken).familyId;
    expect(familyId).toBe(claimsOf(first.accessToken).familyId);

    const logout = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/logout",
      headers: { authorization: `Bearer ${first.accessToken}` },
    });
    expect(logout.statusCode).toBe(200);
    expect(fake.store.has(`qtrust:enterprise:revoked-family:${familyId}`)).toBe(true);

    // The second token has a different, unrevoked jti; only the shared family
    // marker can reject it after the local snapshot is cleared.
    resetRevokedAccessTokens();
    tenantStore.reset();
    expect(await verifyAccessTokenShared(second.accessToken)).toBeNull();
  });

  it("keeps revocation durable when Redis write fails and repairs it on a second stale instance", async () => {
    const fake = new FakeRedis();
    setSharedRedisForTests(fake as unknown as Redis);
    const durable = new Map<string, number>();
    setFamilyRevocationStoreForTests({
      async record(familyId, expiresAtSeconds) {
        durable.set(familyId, expiresAtSeconds);
      },
      async isRevoked(familyId) {
        const expiresAt = durable.get(familyId);
        return expiresAt !== undefined && expiresAt > Math.floor(Date.now() / 1000);
      },
    });
    const first = await onboard();
    const refreshed = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const second = refreshed.json() as { accessToken: string };
    const familyId = claimsOf(second.accessToken).familyId!;

    fake.failWrites = true;
    const logout = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/logout",
      headers: { authorization: `Bearer ${first.accessToken}` },
    });
    expect(logout.statusCode).toBe(200);
    expect(durable.has(familyId)).toBe(true);
    expect(fake.store.has(`qtrust:enterprise:revoked-family:${familyId}`)).toBe(false);

    // A second process has no local revocation map and no hydrated tenant
    // snapshot. Redis has recovered, but its marker is still absent; the
    // durable record must still reject the family and repair the marker.
    resetRevokedAccessTokens();
    tenantStore.reset();
    fake.failWrites = false;
    expect(await verifyAccessTokenShared(second.accessToken)).toBeNull();
    expect(fake.store.has(`qtrust:enterprise:revoked-family:${familyId}`)).toBe(true);
  });

  it("fails closed in production when no durable family revocation store is configured", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const fake = new FakeRedis();
      setSharedRedisForTests(fake as unknown as Redis);
      setFamilyRevocationStoreForTests(null);
      fake.failWrites = true;
      expect(await revokeRefreshFamilyShared("qt108-no-durable-store")).toBe(false);
      resetRevokedAccessTokens();
      fake.failWrites = false;
      expect(await isRefreshTokenFamilyRevokedShared("qt108-no-durable-store")).toBe(true);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it("does not acknowledge session revocation when the durable write fails and retries it", async () => {
    const fake = new FakeRedis();
    setSharedRedisForTests(fake as unknown as Redis);
    const durable = new Map<string, number>();
    let failDurable = false;
    setFamilyRevocationStoreForTests({
      async record(familyId, expiresAtSeconds) {
        if (failDurable) throw new Error("durable store unavailable");
        durable.set(familyId, expiresAtSeconds);
      },
      async isRevoked(familyId) {
        const expiresAt = durable.get(familyId);
        return expiresAt !== undefined && expiresAt > Math.floor(Date.now() / 1000);
      },
    });

    // Logout: 503 until the durable row exists; a refresh attempt retries the
    // same family revocation instead of acknowledging a lost revocation.
    const logoutUser = await onboard();
    const refreshed = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: logoutUser.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const logoutTokens = refreshed.json() as { accessToken: string; refreshToken: string };
    const logoutFamily = claimsOf(logoutTokens.accessToken).familyId!;
    failDurable = true;
    const failedLogout = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/logout",
      headers: { authorization: `Bearer ${logoutUser.accessToken}` },
    });
    expect(failedLogout.statusCode).toBe(503);
    expect(failedLogout.json()).toMatchObject({ code: "session_revocation_unavailable" });
    expect(durable.has(logoutFamily)).toBe(false);
    failDurable = false;
    const retriedRefresh = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: logoutTokens.refreshToken },
    });
    expect(retriedRefresh.statusCode).toBe(401);
    expect(retriedRefresh.json()).toMatchObject({ code: "refresh_revoked" });
    expect(durable.has(logoutFamily)).toBe(true);

    // Member removal: 503 and membership retained when the durable write fails;
    // retry completes only after the family record is written.
    const owner = await onboard();
    seq += 1;
    const memberEmail = `qt108-retry-member-${seq}@family.example`;
    const invite = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { email: memberEmail, fullName: "QT108 Retry Member", password: PASS, role: "analyst" },
    });
    expect(invite.statusCode).toBe(201);
    const membershipId = invite.json().membership.id as string;
    const memberLogin = await login(memberEmail);
    const memberFamily = claimsOf(memberLogin.accessToken).familyId!;
    failDurable = true;
    const failedRemoval = await server.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(failedRemoval.statusCode).toBe(503);
    expect(failedRemoval.json()).toMatchObject({ code: "session_revocation_unavailable" });
    expect(durable.has(memberFamily)).toBe(false);
    failDurable = false;
    const retriedRemoval = await server.inject({
      method: "DELETE",
      url: `/v1/enterprise/org/members/${membershipId}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(retriedRemoval.statusCode).toBe(200);
    expect(durable.has(memberFamily)).toBe(true);
    expect((await me(memberLogin.accessToken)).statusCode).toBe(401);

    // Refresh-token reuse: 503 when family revocation cannot be made durable;
    // the retry persists the family and remains unauthorized.
    const reuseUser = await onboard();
    const rotated = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: reuseUser.refreshToken },
    });
    expect(rotated.statusCode).toBe(200);
    const reuseFamily = claimsOf(reuseUser.accessToken).familyId!;
    failDurable = true;
    const failedReuse = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: reuseUser.refreshToken },
    });
    expect(failedReuse.statusCode).toBe(503);
    expect(failedReuse.json()).toMatchObject({ code: "session_revocation_unavailable" });
    expect(durable.has(reuseFamily)).toBe(false);
    failDurable = false;
    const retriedReuse = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: reuseUser.refreshToken },
    });
    expect(retriedReuse.statusCode).toBe(401);
    expect(retriedReuse.json()).toMatchObject({ code: "refresh_reuse_detected" });
    expect(durable.has(reuseFamily)).toBe(true);
  }, 30_000);

  it("persists durable family revocation from logout when shared Redis writes fail in production", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const fake = new FakeRedis();
      setSharedRedisForTests(fake as unknown as Redis);
      const durable = new Map<string, number>();
      setFamilyRevocationStoreForTests({
        async record(familyId, expiresAtSeconds) {
          durable.set(familyId, expiresAtSeconds);
        },
        async isRevoked(familyId) {
          const expiresAt = durable.get(familyId);
          return expiresAt !== undefined && expiresAt > Math.floor(Date.now() / 1000);
        },
      });

      const first = await onboard();
      const refreshed = await server.inject({
        method: "POST",
        url: "/v1/enterprise/auth/refresh",
        payload: { refreshToken: first.refreshToken },
      });
      expect(refreshed.statusCode).toBe(200);
      const second = refreshed.json() as { accessToken: string };
      const familyId = claimsOf(second.accessToken).familyId!;
      const staleSnapshot = structuredClone(tenantStore.exportState());

      fake.failWrites = true;
      const logout = await server.inject({
        method: "POST",
        url: "/v1/enterprise/auth/logout",
        headers: { authorization: `Bearer ${first.accessToken}` },
      });
      expect(logout.statusCode).toBe(503);
      expect(logout.json()).toMatchObject({ code: "session_revocation_unavailable" });
      expect(durable.has(familyId)).toBe(true);
      const marker = `qtrust:enterprise:revoked-family:${familyId}`;
      expect(fake.store.has(marker)).toBe(false);

      // Second replica with a stale pre-revocation snapshot; Redis recovers
      // without a marker, so only the durable row can reject the family.
      resetRevokedAccessTokens();
      tenantStore.reset();
      tenantStore.importState(staleSnapshot);
      fake.failWrites = false;
      expect(await verifyAccessTokenShared(second.accessToken)).toBeNull();
      expect(fake.store.has(marker)).toBe(true);
    } finally {
      process.env.NODE_ENV = previous;
    }
  }, 30_000);
});
