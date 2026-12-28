import { afterEach, describe, expect, it } from "vitest";
import { presentedKeyBucketForRateLimit } from "../src/middleware/auth.js";

const ALPHA = "tenant-test-key-alpha-qt97";
const BETA = "tenant-test-key-beta-qt97";
const ORIGINAL_KEYS = process.env.QTRUST_API_KEYS;
const ORIGINAL_REDIS = process.env.QTRUST_REDIS_URL;
const ORIGINAL_CAP = process.env.QTRUST_OPERATOR_SESSION_MEMORY_MAX;

describe("operator-session rate-limit classification and bounds (QT-97)", () => {
  afterEach(() => {
    if (ORIGINAL_KEYS === undefined) delete process.env.QTRUST_API_KEYS;
    else process.env.QTRUST_API_KEYS = ORIGINAL_KEYS;
    if (ORIGINAL_REDIS === undefined) delete process.env.QTRUST_REDIS_URL;
    else process.env.QTRUST_REDIS_URL = ORIGINAL_REDIS;
    if (ORIGINAL_CAP === undefined) delete process.env.QTRUST_OPERATOR_SESSION_MEMORY_MAX;
    else process.env.QTRUST_OPERATOR_SESSION_MEMORY_MAX = ORIGINAL_CAP;
  });

  it("maps an operator-session token to the static key's bucket", async () => {
    process.env.QTRUST_API_KEYS = `${ALPHA},${BETA}`;
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    const { createSession } = await import("../src/services/operator-sessions.js");

    const minted = await createSession(ALPHA);
    expect(minted).not.toBeNull();
    const request = { headers: { "x-api-key": minted!.token } };

    // The static key is index 0; a session it minted must share that bucket,
    // not the anonymous `k?` bucket.
    expect(await presentedKeyBucketForRateLimit(request)).toBe("k0");
    expect(await presentedKeyBucketForRateLimit({ headers: { "x-api-key": "garbage" } })).toBe("k?");
  });

  it("evicts the oldest in-memory session when the cap is reached", async () => {
    process.env.QTRUST_API_KEYS = `${ALPHA},${BETA}`;
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    process.env.QTRUST_OPERATOR_SESSION_MEMORY_MAX = "2";
    const { createSession, validateSession } = await import("../src/services/operator-sessions.js");

    const a = await createSession(ALPHA);
    const b = await createSession(ALPHA);
    const c = await createSession(ALPHA);
    expect(a && b && c).toBeTruthy();

    // Cap is 2: minting c must evict the oldest (a).
    expect(await validateSession(a!.token)).toBeNull();
    expect(await validateSession(b!.token)).not.toBeNull();
    expect(await validateSession(c!.token)).not.toBeNull();
  });
});
