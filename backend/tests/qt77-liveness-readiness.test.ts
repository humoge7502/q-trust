import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../src/services/attestation.js", () => ({
  relayerAddress: vi.fn(() => "0x0000000000000000000000000000000000000000"),
  relayerConfigured: vi.fn(() => true),
}));

const { registerHealthRoutes } = await import("../src/routes/health.js");
import type { ReadinessDeps } from "../src/routes/health.js";
const { CHAIN_ID } = await import("../src/config.js");

import { vi } from "vitest";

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

describe("QT-77 liveness vs readiness", () => {
  it("targets the dependency-free /health endpoint on the configurable PORT in the Dockerfile", () => {
    const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
    const healthcheck = dockerfile.split("\n").filter((line) => line.includes("curl -fsS"));
    expect(healthcheck.length).toBeGreaterThan(0);
    expect(healthcheck.join("\n")).toContain("/health");
    expect(healthcheck.join("\n")).toContain("${PORT}");
    expect(healthcheck.join("\n")).not.toContain("/ready");
  });

  it("caches readiness dependency probes for the configured window", async () => {
    const { default: Fastify } = await import("fastify");
    const prev = process.env.QTRUST_READY_CACHE_MS;
    process.env.QTRUST_READY_CACHE_MS = "30";
    const { deps, calls } = countingDeps();
    const app = Fastify({ logger: false });
    await app.register(registerHealthRoutes, deps);
    try {
      const first = await app.inject({ method: "GET", url: "/ready" });
      expect(first.statusCode).toBe(200);
      expect(calls()).toBe(1);
      // Within the window: served from cache, no new dependency probe.
      const second = await app.inject({ method: "GET", url: "/ready" });
      expect(second.statusCode).toBe(200);
      expect(calls()).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const third = await app.inject({ method: "GET", url: "/ready" });
      expect(third.statusCode).toBe(200);
      expect(calls()).toBe(2);
    } finally {
      await app.close();
      if (prev === undefined) delete process.env.QTRUST_READY_CACHE_MS;
      else process.env.QTRUST_READY_CACHE_MS = prev;
    }
  });
});
