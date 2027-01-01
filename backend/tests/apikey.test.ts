import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * QT-17: the fail-closed API-key policy lives in middleware/auth.ts
 * (requireApiKey reads QTRUST_API_KEYS + NODE_ENV per request). These tests
 * pin the BEHAVIOR that the deleted config.ts `API_KEY_REQUIRED` export used
 * to (incorrectly) claim to model: production and every other strict
 * deployment fail closed with no keys configured; keyless access stays open
 * only with the explicit QTRUST_LOCAL_DEV=1 opt-in.
 */
describe("API key fail-closed behavior (requireApiKey)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.QTRUST_API_KEYS;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  async function probeApp() {
    const { default: Fastify } = await import("fastify");
    const { requireApiKey } = await import("../src/middleware/auth.js");
    const app = Fastify({ logger: false });
    app.get("/v1/_probe", { preHandler: requireApiKey }, async () => ({ ok: true }));
    return app;
  }

  it("rejects unauthenticated calls in production when no keys are configured", async () => {
    process.env.NODE_ENV = "production";
    // config.ts fails fast in production without explicit CORS / HTTPS RPC.
    process.env.QTRUST_CORS_ORIGINS = "https://app.example.com";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://sepolia.base.org";
    const app = await probeApp();
    try {
      const res = await app.inject({ method: "GET", url: "/v1/_probe" });
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("stays open in keyless local dev", async () => {
    process.env.NODE_ENV = "test";
    process.env.QTRUST_LOCAL_DEV = "1";
    const app = await probeApp();
    try {
      const res = await app.inject({ method: "GET", url: "/v1/_probe" });
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("rejects keyless calls outside explicit local dev even when NODE_ENV=test", async () => {
    process.env.NODE_ENV = "test";
    delete process.env.QTRUST_LOCAL_DEV;
    const app = await probeApp();
    try {
      const res = await app.inject({ method: "GET", url: "/v1/_probe" });
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("rejects a wrong key when keys are configured (dev)", async () => {
    process.env.NODE_ENV = "test";
    process.env.QTRUST_API_KEYS = "correct-horse-key";
    const app = await probeApp();
    try {
      const bad = await app.inject({
        method: "GET",
        url: "/v1/_probe",
        headers: { "x-api-key": "wrong-key" },
      });
      expect(bad.statusCode).toBe(401);
      const good = await app.inject({
        method: "GET",
        url: "/v1/_probe",
        headers: { "x-api-key": "correct-horse-key" },
      });
      expect(good.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
