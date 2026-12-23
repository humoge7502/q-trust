import type { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetRevokedAccessTokens,
  revokeAccessTokenShared,
  signAccessToken,
  verifyAccessToken,
  verifyAccessTokenShared,
} from "../src/services/enterprise-auth.js";
import {
  consumeBillingWebhookReplayProtection,
  resetBillingWebhookReplayCache,
} from "../src/services/billing.js";
import { setSharedRedisForTests } from "../src/services/shared-redis.js";

/**
 * Minimal in-memory ioredis double covering the commands used by the shared
 * security stores (SET ... EX/PX/NX, EXISTS, DEL).
 */
class FakeRedis {
  status = "ready";
  fail = false;
  readonly store = new Map<string, { value: string; expiresAt: number }>();

  private sweep(key: string): void {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt <= Date.now()) this.store.delete(key);
  }

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK" | null> {
    if (this.fail) throw new Error("redis unavailable");
    let ttlMs: number | null = null;
    let nx = false;
    for (let i = 0; i < args.length; i++) {
      const token = String(args[i]).toUpperCase();
      if (token === "EX") ttlMs = Number(args[++i]) * 1000;
      else if (token === "PX") ttlMs = Number(args[++i]);
      else if (token === "NX") nx = true;
    }
    this.sweep(key);
    if (nx && this.store.has(key)) return null;
    this.store.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : Date.now() + ttlMs,
    });
    return "OK";
  }

  async exists(key: string): Promise<number> {
    if (this.fail) throw new Error("redis unavailable");
    this.sweep(key);
    return this.store.has(key) ? 1 : 0;
  }

  async del(key: string): Promise<number> {
    if (this.fail) throw new Error("redis unavailable");
    return this.store.delete(key) ? 1 : 0;
  }
}

const JWT_SECRET = "shared-state-test-jwt-secret-0123456789abcdef";

describe("shared Redis security state", () => {
  const originalEnv = process.env;
  let fake: FakeRedis;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = "test";
    process.env.QTRUST_JWT_SECRET = JWT_SECRET;
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    resetRevokedAccessTokens();
    resetBillingWebhookReplayCache();
    fake = new FakeRedis();
    setSharedRedisForTests(fake as unknown as Redis);
  });

  afterEach(() => {
    setSharedRedisForTests(undefined);
    resetRevokedAccessTokens();
    resetBillingWebhookReplayCache();
    process.env = originalEnv;
  });

  describe("D-06 shared JWT revocation", () => {
    it("persists logout in Redis so another instance rejects the token", async () => {
      const signed = signAccessToken({
        userId: "user-1",
        email: "owner@shared.example",
        orgId: "org-1",
        role: "owner",
      });
      const claims = verifyAccessToken(signed.token);
      expect(claims).not.toBeNull();
      expect(await verifyAccessTokenShared(signed.token)).not.toBeNull();
      expect(fake.store.size).toBe(0);

      expect(await revokeAccessTokenShared(claims!.jti, claims!.exp)).toBe(true);
      const key = `qtrust:enterprise:revoked-jti:${claims!.jti}`;
      expect(fake.store.has(key)).toBe(true);

      // Simulate a second instance with an empty local revocation map.
      resetRevokedAccessTokens();
      expect(verifyAccessToken(signed.token)).not.toBeNull();
      expect(await verifyAccessTokenShared(signed.token)).toBeNull();
    });

    it("fails closed in production when the configured Redis store errors", async () => {
      process.env.NODE_ENV = "production";
      const signed = signAccessToken({
        userId: "user-2",
        email: "owner@outage.example",
        orgId: "org-2",
        role: "owner",
      });
      const claims = verifyAccessToken(signed.token);
      expect(claims).not.toBeNull();

      fake.fail = true;
      expect(await verifyAccessTokenShared(signed.token)).toBeNull();
      expect(await revokeAccessTokenShared(claims!.jti, claims!.exp)).toBe(false);
    });

    it("fails closed in production when Redis is configured but not ready", async () => {
      process.env.NODE_ENV = "production";
      process.env.QTRUST_REDIS_URL = "redis://redis.internal:6379";
      fake.status = "connecting";
      const signed = signAccessToken({
        userId: "user-3",
        email: "owner@notready.example",
        orgId: "org-3",
        role: "owner",
      });
      const claims = verifyAccessToken(signed.token);
      expect(claims).not.toBeNull();

      expect(await verifyAccessTokenShared(signed.token)).toBeNull();
      expect(await revokeAccessTokenShared(claims!.jti, claims!.exp)).toBe(false);
    });

    it("keeps process-local revocation working when no Redis is configured", async () => {
      setSharedRedisForTests(undefined);
      process.env.NODE_ENV = "production";
      const signed = signAccessToken({
        userId: "user-4",
        email: "owner@single.example",
        orgId: "org-4",
        role: "owner",
      });
      const claims = verifyAccessToken(signed.token);
      expect(claims).not.toBeNull();

      expect(await verifyAccessTokenShared(signed.token)).not.toBeNull();
      expect(await revokeAccessTokenShared(claims!.jti, claims!.exp)).toBe(true);
      expect(await verifyAccessTokenShared(signed.token)).toBeNull();
    });
  });

  describe("D-08 Redis-backed billing webhook replay protection", () => {
    it("shares replay detection across instances through Redis", async () => {
      const key = "id:evt_shared_1";
      expect(await consumeBillingWebhookReplayProtection(key)).toBe(true);
      expect(fake.store.has(`qtrust:billing:webhook:replay:${key}`)).toBe(true);

      // Simulate another instance with an empty local cache.
      resetBillingWebhookReplayCache();
      expect(await consumeBillingWebhookReplayProtection(key)).toBe(false);
    });

    it("fails closed in production when the configured Redis store errors", async () => {
      process.env.NODE_ENV = "production";
      process.env.QTRUST_REDIS_URL = "redis://redis.internal:6379";
      fake.fail = true;
      expect(await consumeBillingWebhookReplayProtection("id:evt_prod_error")).toBe(false);
    });

    it("falls back to the in-memory cache in dev when Redis errors", async () => {
      fake.fail = true;
      expect(await consumeBillingWebhookReplayProtection("id:evt_dev_fallback")).toBe(true);
      expect(await consumeBillingWebhookReplayProtection("id:evt_dev_fallback")).toBe(false);
    });
  });
});
