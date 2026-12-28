import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { validateSessionMock } = vi.hoisted(() => ({ validateSessionMock: vi.fn() }));

vi.mock("../src/services/operator-sessions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/operator-sessions.js")>();
  return { ...actual, validateSession: validateSessionMock };
});

const { createSession, isOperatorSessionToken, keyFingerprint } = await import(
  "../src/services/operator-sessions.js"
);
const { MAX_SESSION_LOOKUPS_PER_IP_PER_MINUTE, presentedKeyBucketForRateLimit } = await import(
  "../src/middleware/auth.js"
);

const ALPHA = "tenant-test-key-alpha-qt97";
const ORIGINAL_KEYS = process.env.QTRUST_API_KEYS;

describe("QT-97 bounded session classification for rate limiting", () => {
  beforeEach(() => {
    process.env.QTRUST_API_KEYS = ALPHA;
    validateSessionMock.mockReset();
  });

  afterEach(() => {
    if (ORIGINAL_KEYS === undefined) delete process.env.QTRUST_API_KEYS;
    else process.env.QTRUST_API_KEYS = ORIGINAL_KEYS;
  });

  it("recognizes only 43-character base64url session tokens", () => {
    expect(isOperatorSessionToken("A".repeat(43))).toBe(true);
    expect(isOperatorSessionToken("A".repeat(42))).toBe(false);
    expect(isOperatorSessionToken("A".repeat(44))).toBe(false);
    expect(isOperatorSessionToken(`${"A".repeat(42)}+`)).toBe(false);
    expect(isOperatorSessionToken("")).toBe(false);
  });

  it("does not touch session storage for malformed or non-session API keys", async () => {
    for (const key of ["garbage", "qt_ent_not-a-session", "A".repeat(42), "A".repeat(44)]) {
      await presentedKeyBucketForRateLimit(
        { headers: { "x-api-key": key }, ip: "198.51.100.1" },
        1_000_000,
      );
    }
    await presentedKeyBucketForRateLimit({ headers: {}, ip: "198.51.100.1" }, 1_000_000);
    expect(validateSessionMock).not.toHaveBeenCalled();
  });

  it("bounds session lookups per IP before validation", async () => {
    validateSessionMock.mockResolvedValue(null);
    const token = "B".repeat(43);
    const ip = "198.51.100.2";
    for (let i = 0; i < MAX_SESSION_LOOKUPS_PER_IP_PER_MINUTE + 5; i++) {
      expect(
        await presentedKeyBucketForRateLimit(
          { headers: { "x-api-key": token }, ip },
          2_000_000,
        ),
      ).toBe("k?");
    }
    expect(validateSessionMock).toHaveBeenCalledTimes(MAX_SESSION_LOOKUPS_PER_IP_PER_MINUTE);
  });

  it("maps a real session token to its issuer bucket and caches the result", async () => {
    const token = "C".repeat(43);
    const request = { headers: { "x-api-key": token }, ip: "198.51.100.3" };
    validateSessionMock
      .mockResolvedValueOnce({ keyFingerprint: keyFingerprint(ALPHA) })
      .mockResolvedValueOnce(null);

    expect(await presentedKeyBucketForRateLimit(request, 3_000_000)).toBe("k0");
    expect(await presentedKeyBucketForRateLimit(request, 3_001_000)).toBe("k0");
    expect(validateSessionMock).toHaveBeenCalledTimes(1);

    // After the short cache TTL the token is revalidated; a now-revoked session
    // falls back to the anonymous bucket.
    expect(await presentedKeyBucketForRateLimit(request, 3_011_001)).toBe("k?");
    expect(validateSessionMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to the anonymous bucket when session storage fails", async () => {
    const minted = await createSession(ALPHA);
    expect(minted).not.toBeNull();
    validateSessionMock.mockRejectedValue(new Error("redis unavailable"));
    const result = await presentedKeyBucketForRateLimit(
      { headers: { "x-api-key": minted!.token }, ip: "198.51.100.4" },
      4_000_000,
    );
    expect(result).toBe("k?");
  });
});
