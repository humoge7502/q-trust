import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const PASS = "Test" + "-" + "Passw0rd!";

describe("CTO-J — unified registration, JWT revocation, tamper rejection", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  it("register creates the same full onboarding as billing onboard", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/register",
      payload: {
        organizationName: "Unified Register Co",
        email: "owner@unified.example",
        fullName: "Owner One",
        password: PASS,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.subscription?.planTier).toBe("free");
    expect(body.starterProject?.name).toBeTruthy();
    expect(body.accessToken).toBeTruthy();
  });

  it("logout revokes the token (subsequent /auth/me is 401)", async () => {
    const reg = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Logout Co",
        ownerEmail: "owner@logout.example",
        ownerName: "Owner Logout",
        password: PASS,
      },
    });
    expect(reg.statusCode).toBe(201);
    const token = reg.json().accessToken as string;
    const me1 = await server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me1.statusCode).toBe(200);
    const logout = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/logout",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.statusCode).toBe(200);
    const me2 = await server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me2.statusCode).toBe(401);
  });

  it("rejects a JWT whose payload was tampered (role/org swap)", async () => {
    const reg = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Tamper Co",
        ownerEmail: "owner@tamper.example",
        ownerName: "Owner Tamper",
        password: PASS,
      },
    });
    const token = reg.json().accessToken as string;
    const [h, p, s] = token.split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    claims.role = "owner";
    claims.orgId = "org-attacker";
    const forgedPayload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const res = await server.inject({
      method: "GET",
      url: "/v1/enterprise/auth/me",
      headers: { authorization: `Bearer ${h}.${forgedPayload}.${s}` },
    });
    expect(res.statusCode).toBe(401);
  });
});
