import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { tenantStore } from "../src/services/tenant-store.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const PASS = "Strong" + "-" + "Passw0rd!";

/**
 * CTO-J — rotating refresh tokens with reuse detection + email verification.
 */
describe("enterprise auth refresh tokens & email verification", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    tenantStore.reset();
  });

  let seq = 0;
  async function onboard() {
    seq += 1;
    const email = `refresh-${seq}@tenant.example`;
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: `Refresh Co ${seq}`,
        ownerEmail: email,
        ownerName: "Refresh Owner",
        password: PASS,
        planTier: "free",
      },
    });
    expect(res.statusCode).toBe(201);
    return {
      ...(res.json() as {
        accessToken: string;
        refreshToken: string;
        refreshTokenExpiresAt: string;
        emailVerified: boolean;
      }),
      email,
    };
  }

  it("onboarding issues a refresh token and marks email unverified", async () => {
    const body = await onboard();
    expect(body.refreshToken).toBeTruthy();
    expect(body.refreshTokenExpiresAt).toBeTruthy();
    expect(body.emailVerified).toBe(false);

    // The raw token is never stored — only its hash.
    const stored = tenantStore.exportState().refreshTokens ?? [];
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((r) => r.tokenHash !== body.refreshToken)).toBe(true);
  });

  it("rotates refresh tokens and rejects reuse by revoking the whole family", async () => {
    const first = await onboard();

    const r1 = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(r1.statusCode).toBe(200);
    const second = r1.json() as { accessToken: string; refreshToken: string };
    expect(second.refreshToken).not.toBe(first.refreshToken);

    // New access token works.
    const me = await server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: { authorization: `Bearer ${second.accessToken}` },
    });
    expect(me.statusCode).toBe(200);

    // Replaying the consumed token is detected and burns the family.
    const replay = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json()).toMatchObject({ code: "refresh_reuse_detected" });

    // The successor token is now revoked too.
    const successor = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    expect(successor.statusCode).toBe(401);
    expect(successor.json()).toMatchObject({ code: "refresh_revoked" });
  });

  it("rejects garbage refresh tokens", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: "definitely-not-a-real-refresh-token" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "refresh_invalid" });
  });

  it("login issues refresh tokens and logout revokes the refresh family", async () => {
    const onboarded = await onboard();
    const login = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email: onboarded.email, password: PASS },
    });
    expect(login.statusCode).toBe(200);
    const { accessToken, refreshToken } = login.json() as {
      accessToken: string;
      refreshToken: string;
    };
    expect(refreshToken).toBeTruthy();

    const logout = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/logout",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { refreshToken },
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toMatchObject({ revoked: true, refreshRevoked: true });

    const refresh = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken },
    });
    expect(refresh.statusCode).toBe(401);
  });

  it("issues, redeems, and rejects replayed email verification tokens", async () => {
    const body = await onboard();
    const auth = { authorization: `Bearer ${body.accessToken}` };

    // Endpoint requires authentication.
    const anon = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verification-token",
    });
    expect(anon.statusCode).toBe(401);

    const issued = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verification-token",
      headers: auth,
    });
    expect(issued.statusCode).toBe(200);
    const { token, providerConfigured, delivered } = issued.json() as {
      token: string;
      providerConfigured: boolean;
      delivered: boolean;
    };
    expect(token).toBeTruthy();
    // No mail provider is configured in tests: must not pretend delivery.
    expect(providerConfigured).toBe(false);
    expect(delivered).toBe(false);

    const verify = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verify",
      payload: { token },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json()).toMatchObject({ verified: true });

    const me = await server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: auth,
    });
    expect(me.json().user.emailVerified).toBe(true);

    // Re-requesting a token reports already verified.
    const again = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verification-token",
      headers: auth,
    });
    expect(again.json()).toMatchObject({ emailVerified: true, alreadyVerified: true });

    // Tampered token is rejected.
    const tampered = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/email/verify",
      payload: { token: token.slice(0, -2) + "xx" },
    });
    expect(tampered.statusCode).toBe(400);
  });

  it("refresh tokens survive snapshot export/import round-trip (durable)", async () => {
    const body = await onboard();
    const snapshot = JSON.parse(JSON.stringify(tenantStore.exportState()));
    tenantStore.reset();
    tenantStore.importState(snapshot);

    // After a simulated restart/hydrate the presented refresh token still rotates.
    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/refresh",
      payload: { refreshToken: body.refreshToken },
    });
    expect(res.statusCode).toBe(200);
  });
});
