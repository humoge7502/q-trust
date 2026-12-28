import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * QT-04 regression coverage.
 *
 * Two distinct defects are pinned here:
 *
 *  1. The global rate-limit key was built from the LITERAL request path, so
 *     every value of a path parameter was its own bucket. A caller could walk
 *     `/v1/assets/<anything>` forever and never hit the per-route limit.
 *  2. `trustProxy` was unset, so behind a tunnel or edge proxy `request.ip`
 *     was the proxy's socket address — every customer shared one bucket.
 *
 * The limiter is deliberately left ENABLED (unlike the rest of the suite,
 * which sets QTRUST_RATE_LIMIT_MAX=0) because the behavior under test only
 * exists when it is on.
 */
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";

describe("QT-04 — rate-limit bucket keys and proxy trust", () => {
  describe("resolveTrustProxy()", () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
      saved.QTRUST_TRUST_PROXY = process.env.QTRUST_TRUST_PROXY;
      saved.VERCEL = process.env.VERCEL;
      delete process.env.QTRUST_TRUST_PROXY;
      delete process.env.VERCEL;
    });

    afterAll(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    it("does not trust forwarded headers by default", async () => {
      const { resolveTrustProxy } = await import("../src/server.js");
      expect(resolveTrustProxy()).toBe(false);
    });

    it.each([
      ["0", false],
      ["false", false],
      ["FALSE", false],
      ["1", true],
      ["true", true],
      ["2", 2],
      ["5", 5],
      ["10.0.0.0/8", "10.0.0.0/8"],
    ])("maps QTRUST_TRUST_PROXY=%s to %j", async (raw, expected) => {
      process.env.QTRUST_TRUST_PROXY = raw;
      const { resolveTrustProxy } = await import("../src/server.js");
      expect(resolveTrustProxy()).toEqual(expected);
    });

    it("trusts the forwarded chain on Vercel regardless of the variable", async () => {
      process.env.VERCEL = "1";
      process.env.QTRUST_TRUST_PROXY = "0";
      const { resolveTrustProxy } = await import("../src/server.js");
      expect(resolveTrustProxy()).toBe(true);
    });
  });

  describe("rateLimitKey()", () => {
    it("uses the registered route pattern, not the concrete path", async () => {
      const { rateLimitKey } = await import("../src/server.js");
      const request = {
        ip: "203.0.113.7",
        url: "/v1/assets/0xdeadbeef?verbose=1",
        headers: {},
        routeOptions: { url: "/v1/assets/:id" },
      } as unknown as FastifyRequest;
      const key = await rateLimitKey(request);
      expect(key).toContain("/v1/assets/:id");
      expect(key).not.toContain("0xdeadbeef");
      expect(key).not.toContain("verbose");
      expect(key.startsWith("203.0.113.7:")).toBe(true);
    });

    it("falls back to the path for unmatched (404) requests", async () => {
      const { rateLimitKey } = await import("../src/server.js");
      const request = {
        ip: "203.0.113.7",
        url: "/nope?x=1",
        headers: {},
        routeOptions: undefined,
      } as unknown as FastifyRequest;
      expect(await rateLimitKey(request)).toBe("203.0.113.7:/nope:anon");
    });
  });

  describe("live limiter behavior", () => {
    let server: FastifyInstance;

    beforeAll(async () => {
      delete process.env.QTRUST_RATE_LIMIT_MAX;
      const { buildServer } = await import("../src/server.js");
      server = await buildServer();
      await server.ready();
    });

    afterAll(async () => {
      await server.close();
    });

    // /v1/tx/:hash declares max 60/min and rejects a malformed hash with a 400
    // before touching the chain, so it is a cheap, real per-route limit to
    // exercise. Under the old path-keyed generator every unique hash was its
    // own bucket and the limiter never fired; under the route-pattern key they
    // all share one counter.
    const hammer = async (
      server: FastifyInstance,
      opts: { remoteAddress: string; vary: (i: number) => string; headers?: Record<string, string>; count: number },
    ): Promise<number[]> => {
      const codes: number[] = [];
      for (let i = 0; i < opts.count; i++) {
        const res = await server.inject({
          method: "GET",
          url: `/v1/tx/${opts.vary(i)}`,
          remoteAddress: opts.remoteAddress,
          headers: opts.headers,
        });
        codes.push(res.statusCode);
      }
      return codes;
    };

    it("shares one bucket across different path-parameter values", async () => {
      // 61 distinct hashes (all malformed, each a different literal path).
      const codes = await hammer(server, {
        remoteAddress: "198.51.100.10",
        count: 61,
        vary: (i) => `0x${i.toString(16).padStart(63, "0")}z`,
      });
      expect(codes.slice(0, 60).every((c) => c === 400)).toBe(true);
      expect(codes[60]).toBe(429);
    });

    it("ignores X-Forwarded-For when proxy trust is off", async () => {
      // A spoofed header per request would mint a fresh bucket per call if the
      // forwarded chain were trusted; with trust off they all fall into the
      // socket address's single bucket and the limit still fires.
      const codes = await hammer(server, {
        remoteAddress: "198.51.100.20",
        count: 61,
        vary: (i) => `0x${i.toString(16).padStart(63, "0")}y`,
        headers: { "x-forwarded-for": "1.2.3.4" },
      });
      expect(codes).toContain(429);
    });
  });
});
