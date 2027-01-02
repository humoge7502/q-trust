import { describe, expect, it, vi } from "vitest";
import { assertRuntimeConfig, runtimeConfigIssues } from "../src/services/runtime-config.js";

describe("QT-76 runtime configuration validation", () => {
  it("accepts valid documented values including local-mode defaults", () => {
    expect(runtimeConfigIssues({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toEqual([]);
    expect(
      runtimeConfigIssues({
        NODE_ENV: "test",
        PORT: "3001",
        QTRUST_RATE_LIMIT_MAX: "0",
        QTRUST_INDEXER_FROM_BLOCK: "100",
        QTRUST_INDEXER_REORG_DEPTH: "12",
        QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS: "30000",
        QTRUST_INDEXER_POLL_MS: "4000",
        QTRUST_INDEXER_LEASE_TTL_MS: "15000",
        QTRUST_INDEXER_HEARTBEAT_MS: "5000",
        QTRUST_INDEXER_FOLLOWER_RETRY_MS: "2000",
        QTRUST_BILLING_PROVIDER: "stripe",
        QTRUST_USE_MAINNET: "true",
        QTRUST_RPC_URLS: "http://localhost:8545,https://rpc.example.invalid",
        QTRUST_BASE_SEPOLIA_RPC: "http://localhost:8545",
        QTRUST_RELAYER_LOCK_TTL_MS: "60000",
      } as NodeJS.ProcessEnv),
    ).toEqual([]);
  });

  it("rejects malformed numeric limits, provider and mainnet flag", () => {
    const issues = runtimeConfigIssues({
      NODE_ENV: "test",
      PORT: "70000",
      QTRUST_RATE_LIMIT_MAX: "-5",
      QTRUST_INDEXER_FROM_BLOCK: "1.5",
      QTRUST_INDEXER_REORG_DEPTH: "0",
      QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS: "soon",
      QTRUST_INDEXER_POLL_MS: "0",
      QTRUST_INDEXER_LEASE_TTL_MS: "499",
      QTRUST_INDEXER_HEARTBEAT_MS: "soon",
      QTRUST_INDEXER_FOLLOWER_RETRY_MS: "0",
      QTRUST_BILLING_PROVIDER: "paypal",
      QTRUST_USE_MAINNET: "yes",
      QTRUST_RELAYER_MIN_BALANCE_ETH: "-1",
      QTRUST_RELAYER_MAX_QUEUE: "0",
      QTRUST_RELAYER_QUEUE_TIMEOUT_MS: "1",
      QTRUST_RELAYER_LOCK_TTL_MS: "500",
      QTRUST_RELAYER_RECEIPT_TIMEOUT_MS: "1",
    } as NodeJS.ProcessEnv);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining("PORT"),
        expect.stringContaining("QTRUST_RATE_LIMIT_MAX"),
        expect.stringContaining("QTRUST_INDEXER_FROM_BLOCK"),
        expect.stringContaining("QTRUST_INDEXER_REORG_DEPTH"),
        expect.stringContaining("QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS"),
        expect.stringContaining("QTRUST_INDEXER_POLL_MS"),
        expect.stringContaining("QTRUST_INDEXER_LEASE_TTL_MS"),
        expect.stringContaining("QTRUST_INDEXER_HEARTBEAT_MS"),
        expect.stringContaining("QTRUST_INDEXER_FOLLOWER_RETRY_MS"),
        expect.stringContaining("QTRUST_BILLING_PROVIDER"),
        expect.stringContaining("QTRUST_USE_MAINNET"),
        expect.stringContaining("QTRUST_RELAYER_MIN_BALANCE_ETH"),
        expect.stringContaining("QTRUST_RELAYER_MAX_QUEUE"),
        expect.stringContaining("QTRUST_RELAYER_QUEUE_TIMEOUT_MS"),
        expect.stringContaining("QTRUST_RELAYER_LOCK_TTL_MS"),
        expect.stringContaining("QTRUST_RELAYER_RECEIPT_TIMEOUT_MS"),
      ]),
    );
    expect(() =>
      assertRuntimeConfig({ NODE_ENV: "test", QTRUST_RATE_LIMIT_MAX: "abc" } as NodeJS.ProcessEnv),
    ).toThrow(/Runtime configuration invalid/);
  });

  it("requires relayer guard thresholds in production when a relayer key is configured", () => {
    const missing = runtimeConfigIssues({
      NODE_ENV: "production",
      QTRUST_RELAYER_PRIVATE_KEY: "0xabc",
    } as NodeJS.ProcessEnv);
    expect(missing).toEqual(
      expect.arrayContaining([
        expect.stringContaining("QTRUST_RELAYER_MIN_BALANCE_ETH"),
        expect.stringContaining("QTRUST_RELAYER_DAILY_SPEND_CAP_ETH"),
        expect.stringContaining("QTRUST_RELAYER_DAILY_SPEND_CAP_PER_ORG_ETH"),
        expect.stringContaining("QTRUST_RELAYER_MAX_BASE_FEE_GWEI"),
        expect.stringContaining("QTRUST_REDIS_URL"),
      ]),
    );
    expect(
      runtimeConfigIssues({
        NODE_ENV: "production",
        QTRUST_RELAYER_PRIVATE_KEY: "0xabc",
        QTRUST_RELAYER_MIN_BALANCE_ETH: "0.01",
        QTRUST_RELAYER_DAILY_SPEND_CAP_ETH: "0.5",
        QTRUST_RELAYER_DAILY_SPEND_CAP_PER_ORG_ETH: "0.1",
        QTRUST_RELAYER_MAX_BASE_FEE_GWEI: "100",
        QTRUST_REDIS_URL: "rediss://redis.example.invalid:6379",
      } as NodeJS.ProcessEnv),
    ).toEqual([]);
  });

  it("validates RPC URLs and requires HTTPS in production", () => {
    expect(
      runtimeConfigIssues({
        NODE_ENV: "test",
        QTRUST_RPC_URLS: "not-a-url",
      } as NodeJS.ProcessEnv),
    ).toEqual(expect.arrayContaining([expect.stringContaining("QTRUST_RPC_URLS")]));

    expect(
      runtimeConfigIssues({
        NODE_ENV: "production",
        QTRUST_RPC_URLS: "http://rpc.example.invalid,https://secure.example.invalid",
      } as NodeJS.ProcessEnv),
    ).toEqual(expect.arrayContaining([expect.stringContaining("https:// in production")]));

    expect(
      runtimeConfigIssues({
        NODE_ENV: "production",
        QTRUST_BASE_SEPOLIA_RPC: "https://rpc.example.invalid",
        QTRUST_RPC_URLS: "https://rpc2.example.invalid",
      } as NodeJS.ProcessEnv),
    ).toEqual([]);
  });

  it("requires an HTTPS email webhook URL in production", () => {
    expect(
      runtimeConfigIssues({
        NODE_ENV: "production",
        QTRUST_EMAIL_WEBHOOK_URL: "http://mail.example.invalid/hook",
      } as NodeJS.ProcessEnv),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("QTRUST_EMAIL_WEBHOOK_URL"),
        expect.stringContaining("https:// in production"),
      ]),
    );

    expect(
      runtimeConfigIssues({
        NODE_ENV: "production",
        QTRUST_EMAIL_WEBHOOK_URL: "https://mail.example.invalid/hook",
      } as NodeJS.ProcessEnv),
    ).toEqual([]);

    expect(
      runtimeConfigIssues({
        NODE_ENV: "test",
        QTRUST_EMAIL_WEBHOOK_URL: "http://localhost:4010/hook",
      } as NodeJS.ProcessEnv),
    ).toEqual([]);

    expect(
      runtimeConfigIssues({
        NODE_ENV: "test",
        QTRUST_EMAIL_WEBHOOK_URL: "not-a-url",
      } as NodeJS.ProcessEnv),
    ).toEqual(expect.arrayContaining([expect.stringContaining("QTRUST_EMAIL_WEBHOOK_URL")]));
  });

  it("buildServer fails at boot in production on invalid runtime config", async () => {
    const keys = [
      "NODE_ENV",
      "QTRUST_STANDALONE",
      "QTRUST_SERVERLESS",
      "QTRUST_RATE_LIMIT_MAX",
      "QTRUST_CORS_ORIGINS",
      "QTRUST_JWT_SECRET",
      "QTRUST_KMS_MASTER_KEY",
      "QTRUST_BILLING_WEBHOOK_SECRET",
      "QTRUST_TENANT_KEY_PEPPER",
      "QTRUST_SCAN_TARGET_PEPPER",
      "QTRUST_RPC_URLS",
      "QTRUST_BASE_SEPOLIA_RPC",
      "QTRUST_BASE_MAINNET_RPC",
      "QTRUST_BILLING_PROVIDER",
      "QTRUST_USE_MAINNET",
      "QTRUST_INDEXER_FROM_BLOCK",
      "QTRUST_INDEXER_REORG_DEPTH",
      "QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS",
      "QTRUST_INDEXER_POLL_MS",
      "QTRUST_INDEXER_LEASE_TTL_MS",
      "QTRUST_INDEXER_HEARTBEAT_MS",
      "QTRUST_INDEXER_FOLLOWER_RETRY_MS",
      "PORT",
    ] as const;
    const saved = new Map<string, string | undefined>(keys.map((k) => [k, process.env[k]]));
    try {
      process.env.NODE_ENV = "production";
      process.env.QTRUST_STANDALONE = "0";
      process.env.QTRUST_SERVERLESS = "1";
      process.env.QTRUST_RATE_LIMIT_MAX = "not-a-number";
      process.env.QTRUST_CORS_ORIGINS = "https://app.example";
      process.env.QTRUST_JWT_SECRET = "x".repeat(32);
      process.env.QTRUST_KMS_MASTER_KEY = "0".repeat(64);
      process.env.QTRUST_BILLING_WEBHOOK_SECRET = "webhook-secret-0123456789";
      process.env.QTRUST_TENANT_KEY_PEPPER = "tenant-pepper-0123456789";
      process.env.QTRUST_SCAN_TARGET_PEPPER = "scan-pepper-0123456789";
      delete process.env.QTRUST_RPC_URLS;
      delete process.env.QTRUST_BASE_SEPOLIA_RPC;
      delete process.env.QTRUST_BASE_MAINNET_RPC;
      delete process.env.QTRUST_BILLING_PROVIDER;
      delete process.env.QTRUST_USE_MAINNET;
      delete process.env.QTRUST_INDEXER_FROM_BLOCK;
      delete process.env.QTRUST_INDEXER_REORG_DEPTH;
      delete process.env.QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS;
      delete process.env.QTRUST_INDEXER_POLL_MS;
      delete process.env.PORT;
      vi.resetModules();
      const { buildServer } = await import("../src/server.js");
      await expect(buildServer()).rejects.toThrow(/Runtime configuration invalid/);
    } finally {
      for (const key of keys) {
        const value = saved.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      vi.resetModules();
    }
  });
});
