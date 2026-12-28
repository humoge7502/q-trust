import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-qt71-"));
let kms: typeof import("../src/services/kms-provider.js").kmsManager;

describe("QT-71 KMS key-version resolution bounds", () => {
  beforeAll(async () => {
    process.env.QTRUST_KMS_MASTER_KEY = "b".repeat(64);
    process.env.QTRUST_KMS_STATE_PATH = path.join(dir, "kms-state.json");
    ({ kmsManager: kms } = await import("../src/services/kms-provider.js"));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env.QTRUST_KMS_MASTER_KEY;
    delete process.env.QTRUST_KMS_STATE_PATH;
  });

  it("rejects nonexistent global versions without growing the cache", async () => {
    const keyCount = (await kms.listKeys()).length;
    const signature = await kms.signHybrid("payload");
    const envelope = await kms.encryptEnvelope("payload");
    for (const keyId of [
      "qtrust-kms-v0",
      "qtrust-kms-v99",
      "qtrust-kms-v999999999999",
      "evil-key",
    ]) {
      expect((await kms.verifyHybrid("payload", { ...signature, keyId })).valid).toBe(false);
      const parts = envelope.split(".");
      parts[2] = keyId;
      await expect(kms.decryptEnvelope(parts.join("."))).rejects.toThrow("Unknown KMS keyId");
    }
    expect((await kms.listKeys()).length).toBe(keyCount);
  });

  it("rejects arbitrary per-org versions and does not create ring entries", async () => {
    const org = "org-qt71-bounds";
    const signature = await kms.signHybridForOrg(org, "org-payload");
    const before = (await kms.listKeysForOrg(org)).map((key) => key.keyId);
    const forged = { ...signature, keyId: `qtrust-kms-org-${org}-v999999` };
    expect((await kms.verifyHybridForOrg(org, "org-payload", forged)).valid).toBe(false);
    expect((await kms.verifyHybrid("org-payload", forged)).valid).toBe(false);
    expect((await kms.listKeysForOrg(org)).map((key) => key.keyId)).toEqual(before);
  });

  it("still resolves every version created by rotation", async () => {
    const org = "org-qt71-rotate";
    const v1 = await kms.signHybridForOrg(org, "rotate-payload");
    const v1Envelope = await kms.encryptForOrg(org, "rotate-secret");
    const v2 = await kms.rotateKeyForOrg(org);
    expect(v2.keyId).toBe(`qtrust-kms-org-${org}-v2`);
    expect((await kms.verifyHybridForOrg(org, "rotate-payload", v1)).valid).toBe(true);
    expect(await kms.decryptEnvelope(v1Envelope)).toBe("rotate-secret");
    expect(
      (await kms.verifyHybridForOrg(org, "rotate-payload", await kms.signHybridForOrg(org, "rotate-payload"))).valid,
    ).toBe(true);
  });
});
