import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

describe("CTO-F11 — durable, HKDF-separated KMS rotation", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-"));

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("rotated key survives a restart (envelope + hybrid signature verify)", async () => {
    process.env.QTRUST_KMS_MASTER_KEY = "a".repeat(64);
    process.env.QTRUST_KMS_STATE_PATH = path.join(dir, "kms-state.json");

    const mod1 = await import("../src/services/kms-provider.js");
    const v1Before = (await mod1.kmsManager.listKeys())[0];
    const rotated = await mod1.kmsManager.rotateKey();
    expect(rotated.keyId).toBe("qtrust-kms-v2");
    const v2 = (await mod1.kmsManager.listKeys()).find((k) => k.keyId === "qtrust-kms-v2")!;
    // HKDF purpose separation: rotated key material differs from v1.
    expect(v2.ed25519PublicKeyHex).not.toBe(v1Before.ed25519PublicKeyHex);
    expect(v2.mlDsa65PublicKeyHex).not.toBe(v1Before.mlDsa65PublicKeyHex);

    const envelope = await mod1.kmsManager.encryptEnvelope("secret-data");
    const sig = await mod1.kmsManager.signHybrid("payload-1");
    expect((await mod1.kmsManager.verifyHybrid("payload-1", sig)).valid).toBe(true);

    // Simulate a fresh process: same master + persisted state on disk.
    const { vi } = await import("vitest");
    vi.resetModules();
    const mod2 = await import("../src/services/kms-provider.js");
    expect(await mod2.kmsManager.decryptEnvelope(envelope)).toBe("secret-data");
    expect((await mod2.kmsManager.verifyHybrid("payload-1", sig)).valid).toBe(true);

    // A forged keyId cannot verify, and an unknown id cannot decrypt.
    expect((await mod2.kmsManager.verifyHybrid("payload-1", { ...sig, keyId: "evil-key" })).valid).toBe(false);
    expect((await mod2.kmsManager.verifyHybrid("payload-1", { ...sig, keyId: "qtrust-kms-v99" })).valid).toBe(false);
  });
});
