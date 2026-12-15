import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { presentedKeyBucket } from "../src/middleware/auth.js";

const req = (key?: string) => ({ headers: key === undefined ? {} : { "x-api-key": key } });
const ALPHA = "tenant-test-key-alpha";
const BETA = "tenant-test-key-beta";
const ORIGINAL_KEYS = process.env.QTRUST_API_KEYS;

describe("presentedKeyBucket", () => {
  beforeEach(() => {
    process.env.QTRUST_API_KEYS = `${ALPHA},${BETA}`;
  });
  afterEach(() => {
    if (ORIGINAL_KEYS === undefined) delete process.env.QTRUST_API_KEYS;
    else process.env.QTRUST_API_KEYS = ORIGINAL_KEYS;
  });

  it("maps a configured credential to a stable handle that carries no key material", () => {
    const a = presentedKeyBucket(req(ALPHA));
    const b = presentedKeyBucket(req(ALPHA));
    expect(a).toBe(b);
    expect(a).toMatch(/^k\d+$/);
    expect(a).not.toContain(ALPHA);
  });

  it("separates configured credentials and pools unknown ones with anonymous traffic", () => {
    expect(presentedKeyBucket(req(ALPHA))).not.toBe(presentedKeyBucket(req(BETA)));
    expect(presentedKeyBucket(req("not-a-configured-key"))).toBe("k?");
    expect(presentedKeyBucket(req())).toBe("anon");
    expect(presentedKeyBucket(req(""))).toBe("anon");
  });
});
