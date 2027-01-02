import { afterEach, describe, expect, it } from "vitest";
import { runtimeConfigIssues } from "../src/services/runtime-config.js";
import { configuredSharedRedisUrl } from "../src/services/shared-redis.js";

/**
 * QT-69 review: startup validation and runtime lookup must agree on the blank
 * primary rule. `QTRUST_REDIS_URL=""` with a valid `REDIS_URL` passes
 * runtime-config validation, so configuredSharedRedisUrl must resolve that
 * same fallback instead of returning null.
 */

const saved = {
  qtrust: process.env.QTRUST_REDIS_URL,
  redis: process.env.REDIS_URL,
};

afterEach(() => {
  if (saved.qtrust === undefined) delete process.env.QTRUST_REDIS_URL;
  else process.env.QTRUST_REDIS_URL = saved.qtrust;
  if (saved.redis === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = saved.redis;
});

describe("QT-69 shared Redis URL selection", () => {
  it("uses the valid REDIS_URL fallback when QTRUST_REDIS_URL is blank", () => {
    process.env.QTRUST_REDIS_URL = "";
    process.env.REDIS_URL = "redis://fallback.internal:6379";
    expect(configuredSharedRedisUrl()).toBe("redis://fallback.internal:6379");

    // The startup validator accepts the same configuration.
    const issues = runtimeConfigIssues({
      NODE_ENV: "production",
      QTRUST_RELAYER_PRIVATE_KEY: "0xabc",
      QTRUST_RELAYER_MIN_BALANCE_ETH: "0.01",
      QTRUST_RELAYER_DAILY_SPEND_CAP_ETH: "0.5",
      QTRUST_RELAYER_DAILY_SPEND_CAP_PER_ORG_ETH: "0.1",
      QTRUST_RELAYER_MAX_BASE_FEE_GWEI: "100",
      QTRUST_REDIS_URL: "",
      REDIS_URL: "redis://fallback.internal:6379",
    } as NodeJS.ProcessEnv);
    expect(issues).toEqual([]);
  });

  it("prefers a non-blank QTRUST_REDIS_URL over REDIS_URL", () => {
    process.env.QTRUST_REDIS_URL = " rediss://primary.internal:6380 ";
    process.env.REDIS_URL = "redis://fallback.internal:6379";
    expect(configuredSharedRedisUrl()).toBe("rediss://primary.internal:6380");
  });

  it("returns null when both values are blank or unset", () => {
    delete process.env.QTRUST_REDIS_URL;
    process.env.REDIS_URL = "   ";
    expect(configuredSharedRedisUrl()).toBeNull();
  });
});
