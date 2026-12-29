import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { tenantStore } from "../src/services/tenant-store.js";

const hook = vi.hoisted(() => ({
  onVerify: null as null | (() => Promise<void>),
}));

vi.mock("../src/services/enterprise-auth.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/enterprise-auth.js")>();
  return {
    ...actual,
    verifyPasswordOrDummy: async (password: string, stored: string | null | undefined) => {
      if (hook.onVerify) await hook.onVerify();
      return actual.verifyPasswordOrDummy(password, stored);
    },
  };
});

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const PASSWORD = "LifecyclePassword2026!";
const NEW_PASSWORD = "ReplacementPassword2027!";

describe("QT-86 login vs password reset race", () => {
  let server: FastifyInstance;
  const originalEnv = process.env;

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
    hook.onVerify = null;
    tenantStore.reset();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it("does not mint a refresh token when a password reset commits during verification", async () => {
    const email = `login-race-${Date.now()}@lifecycle.example`;
    const onboard = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: "Login Race Co",
        ownerEmail: email,
        ownerName: "Race Owner",
        password: PASSWORD,
      },
    });
    expect(onboard.statusCode).toBe(201);

    const forgot = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/password/forgot",
      payload: { email },
    });
    expect(forgot.statusCode).toBe(200);
    const resetToken = forgot.json().token as string;
    expect(resetToken).toBeTruthy();

    let resetTriggered = false;
    hook.onVerify = async () => {
      if (resetTriggered) return;
      resetTriggered = true;
      const reset = await server.inject({
        method: "POST",
        url: "/v1/enterprise/auth/password/reset",
        payload: { token: resetToken, password: NEW_PASSWORD },
      });
      expect(reset.statusCode).toBe(200);
    };

    const login = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: PASSWORD },
    });
    expect(login.statusCode).toBe(401);
    expect(login.json()).toMatchObject({ code: "credential_changed" });
    expect(login.json().refreshToken).toBeUndefined();

    const user = tenantStore.getUserByEmail(email)!;
    const activeTokens = (tenantStore.exportState().refreshTokens ?? []).filter(
      (token) => token.userId === user.id && !token.revokedAt,
    );
    expect(activeTokens).toHaveLength(0);

    const newLogin = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      payload: { email, password: NEW_PASSWORD },
    });
    expect(newLogin.statusCode).toBe(200);
  });
});
