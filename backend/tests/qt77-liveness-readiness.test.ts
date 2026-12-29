import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../src/services/attestation.js", () => ({
  relayerAddress: vi.fn(() => "0x0000000000000000000000000000000000000000"),
  relayerConfigured: vi.fn(() => true),
}));

const { registerHealthRoutes } = await import("../src/routes/health.js");
import type { ReadinessDeps } from "../src/routes/health.js";
const { CHAIN_ID } = await import("../src/config.js");

function countingDeps(): { deps: ReadinessDeps; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    deps: {
      checkPostgres: async () => {
        calls += 1;
        return "ok";
      },
      checkRedis: async () => "ok",
      checkRpc: async () => CHAIN_ID,
      indexerStatus: () => ({ running: true, lagBlocks: 0 }),
      relayerConfigured: () => true,
    },
  };
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function healthDeps(overrides: Partial<ReadinessDeps> = {}): ReadinessDeps {
  return {
    checkPostgres: async () => "ok",
    checkRedis: async () => "ok",
    checkRpc: async () => CHAIN_ID,
    indexerStatus: () => ({ running: true, lagBlocks: 0 }),
    relayerConfigured: () => true,
    ...overrides,
  };
}

describe("QT-77 liveness vs readiness", () => {
  it("targets the dependency-free /health endpoint on the configurable PORT in the Dockerfile", () => {
    const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
    const lines = dockerfile.split("\n");
    const start = lines.findIndex((line) => line.startsWith("HEALTHCHECK"));
    expect(start).toBeGreaterThanOrEqual(0);
    const healthcheck = lines.slice(start);
    const end = healthcheck.findIndex((line, index) => index > 0 && line.trim() === "");
    const probe = healthcheck.slice(0, end === -1 ? healthcheck.length : end).join("\n");
    expect(probe).toContain("curl -fsS");
    expect(probe).toContain("/health");
    expect(probe).toContain('port="${PORT:-3001}"');
    expect(probe).toContain('[ "$port" != "0" ]');
    expect(probe).not.toContain("/ready");
  });

  it("exempts /health from the global limiter while leaving other routes limited", async () => {
    const { default: Fastify } = await import("fastify");
    const { default: rateLimit } = await import("@fastify/rate-limit");
    const app = Fastify({ logger: false });
    await app.register(rateLimit, { max: 1, timeWindow: "1 minute" });
    await app.register(registerHealthRoutes, healthDeps());
    try {
      const healthResponses = [
        await app.inject({ method: "GET", url: "/health" }),
        await app.inject({ method: "GET", url: "/health" }),
      ];
      expect(healthResponses.map((response) => response.statusCode)).toEqual([200, 200]);

      const readyResponses = [
        await app.inject({ method: "GET", url: "/ready" }),
        await app.inject({ method: "GET", url: "/ready" }),
      ];
      expect(readyResponses.map((response) => response.statusCode)).toEqual([200, 429]);
    } finally {
      await app.close();
    }
  });

  it("caches readiness dependency probes for the configured window", async () => {
    const { default: Fastify } = await import("fastify");
    const prev = process.env.QTRUST_READY_CACHE_MS;
    process.env.QTRUST_READY_CACHE_MS = "30";
    vi.useFakeTimers({ toFake: ["performance"] });
    const { deps, calls } = countingDeps();
    const app = Fastify({ logger: false });
    await app.register(registerHealthRoutes, deps);
    try {
      const first = await app.inject({ method: "GET", url: "/ready" });
      expect(first.statusCode).toBe(200);
      expect(calls()).toBe(1);
      // Within the window: served from cache, no new dependency probe.
      vi.advanceTimersByTime(10);
      const second = await app.inject({ method: "GET", url: "/ready" });
      expect(second.statusCode).toBe(200);
      expect(calls()).toBe(1);
      vi.advanceTimersByTime(21);
      const third = await app.inject({ method: "GET", url: "/ready" });
      expect(third.statusCode).toBe(200);
      expect(calls()).toBe(2);
    } finally {
      await app.close();
      vi.useRealTimers();
      if (prev === undefined) delete process.env.QTRUST_READY_CACHE_MS;
      else process.env.QTRUST_READY_CACHE_MS = prev;
    }
  });

  it("shares one dependency probe across concurrent cold-cache requests", async () => {
    const { default: Fastify } = await import("fastify");
    const prev = process.env.QTRUST_READY_CACHE_MS;
    process.env.QTRUST_READY_CACHE_MS = "1000";
    const gate = deferred();
    let calls = 0;
    const app = Fastify({ logger: false });
    await app.register(
      registerHealthRoutes,
      healthDeps({
        checkPostgres: async () => {
          calls += 1;
          await gate.promise;
          return "ok";
        },
      }),
    );
    try {
      const requests = [
        app.inject({ method: "GET", url: "/ready" }),
        app.inject({ method: "GET", url: "/v1/ready" }),
        app.inject({ method: "GET", url: "/ready" }),
      ];
      await new Promise((resolve) => setImmediate(resolve));
      expect(calls).toBe(1);
      gate.resolve();
      const responses = await Promise.all(requests);
      expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200]);
      expect(calls).toBe(1);
    } finally {
      gate.resolve();
      await app.close();
      if (prev === undefined) delete process.env.QTRUST_READY_CACHE_MS;
      else process.env.QTRUST_READY_CACHE_MS = prev;
    }
  });

  it("shares one dependency probe across concurrent requests after cache expiry", async () => {
    const { default: Fastify } = await import("fastify");
    const prev = process.env.QTRUST_READY_CACHE_MS;
    process.env.QTRUST_READY_CACHE_MS = "5";
    const gate = deferred();
    let calls = 0;
    const app = Fastify({ logger: false });
    await app.register(
      registerHealthRoutes,
      healthDeps({
        checkPostgres: async () => {
          calls += 1;
          if (calls > 1) await gate.promise;
          return "ok";
        },
      }),
    );
    try {
      const warmed = await app.inject({ method: "GET", url: "/ready" });
      expect(warmed.statusCode).toBe(200);
      expect(calls).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const requests = [
        app.inject({ method: "GET", url: "/ready" }),
        app.inject({ method: "GET", url: "/ready" }),
      ];
      await new Promise((resolve) => setImmediate(resolve));
      expect(calls).toBe(2);
      gate.resolve();
      const responses = await Promise.all(requests);
      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      expect(calls).toBe(2);
    } finally {
      gate.resolve();
      await app.close();
      if (prev === undefined) delete process.env.QTRUST_READY_CACHE_MS;
      else process.env.QTRUST_READY_CACHE_MS = prev;
    }
  });

  it("clears the in-flight probe after a failure so the next request retries", async () => {
    const { default: Fastify } = await import("fastify");
    const prev = process.env.QTRUST_READY_CACHE_MS;
    process.env.QTRUST_READY_CACHE_MS = "1000";
    const gate = deferred();
    let calls = 0;
    let fail = true;
    const app = Fastify({ logger: false });
    await app.register(
      registerHealthRoutes,
      healthDeps({
        checkPostgres: async () => {
          calls += 1;
          await gate.promise;
          return "ok";
        },
        indexerStatus: () => {
          if (fail) throw new Error("indexer status unavailable");
          return { running: true, lagBlocks: 0 };
        },
      }),
    );
    try {
      const failedRequests = [
        app.inject({ method: "GET", url: "/ready" }),
        app.inject({ method: "GET", url: "/ready" }),
      ];
      await new Promise((resolve) => setImmediate(resolve));
      gate.resolve();
      const failed = await Promise.all(failedRequests);
      expect(failed.map((response) => response.statusCode)).toEqual([500, 500]);
      expect(calls).toBe(1);

      fail = false;
      const recovered = await app.inject({ method: "GET", url: "/ready" });
      expect(recovered.statusCode).toBe(200);
      expect(calls).toBe(2);
      expect(recovered.json().status).toBe("ready");
    } finally {
      gate.resolve();
      await app.close();
      if (prev === undefined) delete process.env.QTRUST_READY_CACHE_MS;
      else process.env.QTRUST_READY_CACHE_MS = prev;
    }
  });
});
