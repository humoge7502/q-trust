import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import { signAccessToken } from "../src/services/enterprise-auth.js";
import {
  DEFAULT_RATE_LIMIT_MAX,
  MAX_RATE_LIMIT_MAX,
  resolveRateLimitMax,
} from "../src/services/rate-limit-config.js";

const originalEnv = process.env;
const JWT_SECRET = "qt73-rate-limit-test-secret-0123456789abcdef";

function request(headers: Record<string, string>, ip = "203.0.113.7"): FastifyRequest {
  return {
    ip,
    url: "/v1/enterprise/projects",
    headers,
    routeOptions: { url: "/v1/enterprise/projects" },
  } as unknown as FastifyRequest;
}

function tokenFor(userId: string, orgId = "org-qt73"): string {
  return signAccessToken({
    userId,
    email: `${userId}@example.test`,
    orgId,
    role: "owner",
  }).token;
}

describe("QT-73 rate-limit configuration", () => {
  it("uses the documented default and accepts bounded numeric values", () => {
    expect(resolveRateLimitMax({} as NodeJS.ProcessEnv)).toBe(DEFAULT_RATE_LIMIT_MAX);
    expect(resolveRateLimitMax({ QTRUST_RATE_LIMIT_MAX: "" } as NodeJS.ProcessEnv)).toBe(
      DEFAULT_RATE_LIMIT_MAX,
    );
    expect(resolveRateLimitMax({ QTRUST_RATE_LIMIT_MAX: "250" } as NodeJS.ProcessEnv)).toBe(250);
    expect(
      resolveRateLimitMax({
        NODE_ENV: "production",
        QTRUST_RATE_LIMIT_MAX: "120",
      } as NodeJS.ProcessEnv),
    ).toBe(120);
    expect(resolveRateLimitMax({ QTRUST_RATE_LIMIT_MAX: String(MAX_RATE_LIMIT_MAX) } as NodeJS.ProcessEnv)).toBe(
      MAX_RATE_LIMIT_MAX,
    );
  });

  it.each(["abc", "1.5", "-1", "1_000", "1000001", " 12x "])(
    "rejects malformed QTRUST_RATE_LIMIT_MAX=%s",
    (raw) => {
      expect(() =>
        resolveRateLimitMax({ QTRUST_RATE_LIMIT_MAX: raw } as NodeJS.ProcessEnv),
      ).toThrow(/QTRUST_RATE_LIMIT_MAX/);
    },
  );

  it("allows zero only outside production", () => {
    expect(resolveRateLimitMax({ QTRUST_RATE_LIMIT_MAX: "0" } as NodeJS.ProcessEnv)).toBe(0);
    expect(() =>
      resolveRateLimitMax({
        NODE_ENV: "production",
        QTRUST_RATE_LIMIT_MAX: "0",
      } as NodeJS.ProcessEnv),
    ).toThrow(/refused in production/);
  });
});

describe("QT-73 verified bearer rate-limit identity", () => {
  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QTRUST_JWT_SECRET: JWT_SECRET,
      QTRUST_SERVERLESS: "1",
      QTRUST_STANDALONE: "0",
      QTRUST_RATE_LIMIT_MAX: "120",
    };
    delete process.env.QTRUST_API_KEYS;
    delete process.env.QTRUST_TRUST_PROXY;
    delete process.env.VERCEL;
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.resetModules();
  });

  it("separates verified users and organizations into independent buckets", async () => {
    const { rateLimitKey } = await import("../src/server.js");
    const alice = tokenFor("user-alice", "org-a");
    const bob = tokenFor("user-bob", "org-a");
    const aliceOtherOrg = tokenFor("user-alice", "org-b");

    const aliceKey = rateLimitKey(request({ authorization: `Bearer ${alice}` }));
    const bobKey = rateLimitKey(request({ authorization: `Bearer ${bob}` }));
    const otherOrgKey = rateLimitKey(request({ authorization: `Bearer ${aliceOtherOrg}` }));

    expect(aliceKey).toBe("203.0.113.7:/v1/enterprise/projects:jwt:org-a:user-alice");
    expect(bobKey).toBe("203.0.113.7:/v1/enterprise/projects:jwt:org-a:user-bob");
    expect(otherOrgKey).toBe("203.0.113.7:/v1/enterprise/projects:jwt:org-b:user-alice");
    expect(new Set([aliceKey, bobKey, otherOrgKey]).size).toBe(3);
    expect(aliceKey).not.toContain(alice);
  });

  it("falls back to the anonymous IP bucket for invalid or wrong-secret tokens", async () => {
    const { rateLimitKey } = await import("../src/server.js");
    const anonymous = "203.0.113.7:/v1/enterprise/projects:anon";

    expect(rateLimitKey(request({ authorization: "Bearer not-a-jwt" }))).toBe(anonymous);
    expect(rateLimitKey(request({ authorization: "Bearer " }))).toBe(anonymous);
    expect(rateLimitKey(request({}))).toBe(anonymous);
    expect(rateLimitKey(request({ authorization: "Bearer visible-but-invalid" }, "198.51.100.8"))).toBe(
      "198.51.100.8:/v1/enterprise/projects:anon",
    );

    const oldToken = tokenFor("user-retired", "org-a");
    process.env.QTRUST_JWT_SECRET = "a-different-qt73-test-secret-0123456789abcdef";
    expect(rateLimitKey(request({ authorization: `Bearer ${oldToken}` }))).toBe(anonymous);
  });

  it("keeps a valid API-key bucket when both a key and a verified JWT are present", async () => {
    process.env.QTRUST_API_KEYS = "qt73-operator-key";
    const { rateLimitKey } = await import("../src/server.js");
    const jwt = tokenFor("user-with-key", "org-a");

    expect(
      rateLimitKey(
        request({
          "x-api-key": "qt73-operator-key",
          authorization: `Bearer ${jwt}`,
        }),
      ),
    ).toBe("203.0.113.7:/v1/enterprise/projects:k0");
  });

  it("does not let an invalid x-api-key header split a verified JWT bucket", async () => {
    const { rateLimitKey } = await import("../src/server.js");
    const jwt = tokenFor("user-alice", "org-a");
    const validKey = rateLimitKey(request({ authorization: `Bearer ${jwt}` }));
    expect(
      rateLimitKey(
        request({
          "x-api-key": "not-a-configured-key",
          authorization: `Bearer ${jwt}`,
        }),
      ),
    ).toBe(validKey);
  });

  it("gives two authenticated users behind one IP independent live limiters", async () => {
    const { buildServer } = await import("../src/server.js");
    const server = await buildServer();
    await server.ready();
    try {
      const alice = tokenFor("live-alice", "org-live");
      const bob = tokenFor("live-bob", "org-live");
      const remoteAddress = "198.51.100.41";
      const urlFor = (i: number) => `/v1/tx/0x${i.toString(16).padStart(62, "0")}zz`;

      const aliceCodes: number[] = [];
      for (let i = 0; i < 61; i++) {
        const res = await server.inject({
          method: "GET",
          url: urlFor(i),
          remoteAddress,
          headers: { authorization: `Bearer ${alice}` },
        });
        aliceCodes.push(res.statusCode);
      }
      expect(aliceCodes.slice(0, 60).every((code) => code === 400)).toBe(true);
      expect(aliceCodes[60]).toBe(429);

      const bobFirst = await server.inject({
        method: "GET",
        url: urlFor(0),
        remoteAddress,
        headers: { authorization: `Bearer ${bob}` },
      });
      expect(bobFirst.statusCode).toBe(400);
    } finally {
      await server.close();
    }
  });
});
