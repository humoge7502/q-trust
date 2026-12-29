import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "../src/services/secret-box.js";

const KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

describe("QT-83 secret-box AAD binding", () => {
  beforeEach(() => {
    process.env.QTRUST_WEBHOOK_ENC_KEY = KEY;
  });
  afterEach(() => {
    delete process.env.QTRUST_WEBHOOK_ENC_KEY;
  });

  it("round-trips an AAD-bound v2 secret only for the same binding", () => {
    const aad = "0x1111111111111111111111111111111111111111|https://hooks.example/a";
    const stored = encryptSecret("whsec_aad-secret-value", undefined, aad);
    expect(stored.startsWith("enc.v2.")).toBe(true);
    expect(decryptSecret(stored, aad)).toBe("whsec_aad-secret-value");
    expect(() =>
      decryptSecret(
        stored,
        "0x2222222222222222222222222222222222222222|https://hooks.example/a",
      ),
    ).toThrow();
    expect(() => decryptSecret(stored)).toThrow(/AAD context is required/);
  });

  it("keeps legacy v1 ciphertext decryption compatible", () => {
    const legacy = encryptSecret("legacy-v1-secret");
    expect(legacy.startsWith("enc.v1.")).toBe(true);
    expect(decryptSecret(legacy)).toBe("legacy-v1-secret");
  });
});
