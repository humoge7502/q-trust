import { describe, expect, it, vi } from "vitest";

vi.mock("../src/services/attestation.js", () => ({
  relayerAddress: vi.fn(() => {
    throw new Error("QTRUST_RELAYER_PRIVATE_KEY is required");
  }),
  relayerConfigured: vi.fn(() => false),
}));

const { registerHealthRoutes } = await import("../src/routes/health.js");
import type { ReadinessDeps } from "../src/routes/health.js";
const { CHAIN_ID } = await import("../src/config.js");

describe("GET /health", () => {
  it("returns liveness even when the relayer key is absent", async () => {
    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerHealthRoutes);

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "ok", relayer: null });
    await app.close();
  });
});

function fakeDeps(overrides: Partial<ReadinessDeps> = {}): ReadinessDeps {
  return {
    checkPostgres: async () => "ok",
    checkRedis: async () => "ok",
    checkRpc: async () => CHAIN_ID,
    indexerStatus: () => ({ running: true, lagBlocks: 0 }),
    relayerConfigured: () => true,
    ...overrides,
  };
}

describe("GET /ready (QT-16)", () => {
  async function readyApp(deps: ReadinessDeps) {
    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerHealthRoutes, deps);
    return app;
  }

  it("is ready when every configured dependency is up", async () => {
    const app = await readyApp(fakeDeps());
    try {
      const res = await app.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: "ready" });
      expect(res.json().checks.rpc).toMatchObject({ status: "ok", chain_id: CHAIN_ID });
    } finally {
      await app.close();
    }
  });

  it("surfaces confirmed safe-head completeness in readiness", async () => {
    const app = await readyApp(
      fakeDeps({
        indexerStatus: () => ({
          running: true,
          lagBlocks: 2,
          complete: true,
          reason: "fresh",
          cursorBlock: "103",
          observedHeadBlock: "105",
          safeHeadBlock: "102",
          completeThroughBlock: "102",
          confirmationDepth: 3,
        }),
      }),
    );
    try {
      const res = await app.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(200);
      expect(res.json().checks.indexer).toMatchObject({
        status: "ok",
        lag_blocks: 2,
        complete: true,
        reason: "fresh",
        cursor_block: "103",
        observed_head_block: "105",
        safe_head_block: "102",
        complete_through_block: "102",
        confirmation_depth: 3,
      });
    } finally {
      await app.close();
    }
  });

  it("is not ready when Postgres is configured but down", async () => {
    const app = await readyApp(fakeDeps({ checkPostgres: async () => "down" }));
    try {
      const res = await app.inject({ method: "GET", url: "/v1/ready" });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.postgres.status).toBe("down");
    } finally {
      await app.close();
    }
  });

  it("is not ready on RPC chain mismatch and on excessive indexer lag", async () => {
    const app = await readyApp(fakeDeps({ checkRpc: async () => 1 }));
    try {
      const res = await app.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.rpc.status).toBe("down");
    } finally {
      await app.close();
    }

    const laggy = await readyApp(fakeDeps({ indexerStatus: () => ({ running: true, lagBlocks: 999_999 }) }));
    try {
      const res = await laggy.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.indexer.status).toBe("down");
    } finally {
      await laggy.close();
    }
  });

  it("does not gate on disabled indexer or unconfigured optional deps (non-prod relayer)", async () => {
    const app = await readyApp(
      fakeDeps({
        checkPostgres: async () => "not_configured",
        checkRedis: async () => "not_configured",
        indexerStatus: () => ({ running: false, lagBlocks: null }),
        relayerConfigured: () => false,
      }),
    );
    try {
      const res = await app.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(200);
      expect(res.json().checks.indexer.status).toBe("disabled");
      expect(res.json().checks.relayer.status).toBe("not_configured");
    } finally {
      await app.close();
    }
  });

  it("is not ready when contracts require indexing but no leader lease is active", async () => {
    const app = await readyApp(
      fakeDeps({
        indexerRequired: () => true,
        checkIndexerLease: async () => false,
        indexerStatus: () => ({ running: true, leader: false, lagBlocks: null }),
      }),
    );
    try {
      const res = await app.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.indexer).toMatchObject({
        status: "down",
        cluster_lease_active: false,
      });
    } finally {
      await app.close();
    }
  });

  it("keeps a follower ready when another replica owns the indexer lease", async () => {
    const app = await readyApp(
      fakeDeps({
        indexerRequired: () => true,
        checkIndexerLease: async () => true,
        indexerStatus: () => ({ running: true, leader: false, lagBlocks: null }),
      }),
    );
    try {
      const res = await app.inject({ method: "GET", url: "/ready" });
      expect(res.statusCode).toBe(200);
      expect(res.json().checks.indexer).toMatchObject({
        status: "ok",
        leader_here: false,
        cluster_lease_active: true,
      });
    } finally {
      await app.close();
    }
  });
});
