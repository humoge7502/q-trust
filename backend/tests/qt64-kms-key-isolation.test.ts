import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

describe("QT-64 durable tenant KMS key material", () => {
  const originalEnv = process.env;
  const dirs: string[] = [];

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    process.env = originalEnv;
    vi.resetModules();
  });

  function tempState(name = "kms-state.json"): string {
    const dir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-qt64-"));
    dirs.push(dir);
    return path.join(dir, name);
  }

  async function loadManager(statePath: string, master: string) {
    process.env.QTRUST_KMS_MASTER_KEY = master;
    process.env.QTRUST_KMS_STATE_PATH = statePath;
    vi.resetModules();
    return (await import("../src/services/kms-provider.js")).kmsManager;
  }

  it("uses random tenant key material that survives restart and preserves rotation history", async () => {
    const master = "c".repeat(64);
    const stateA = tempState("a.json");
    const stateB = tempState("b.json");
    const org = "org-qt64-restart";

    const managerA = await loadManager(stateA, master);
    const v1Signature = managerA.signHybridForOrg(org, "payload-v1");
    const v1Envelope = managerA.encryptForOrg(org, "secret-v1");
    const rotated = managerA.rotateKeyForOrg(org);
    expect(rotated.keyId).toBe(`qtrust-kms-org-${org}-v2`);
    const v2Signature = managerA.signHybridForOrg(org, "payload-v2");
    const v2Envelope = managerA.encryptForOrg(org, "secret-v2");

    const state = JSON.parse(readFileSync(stateA, "utf8")) as {
      version: number;
      activeKeyId: string;
      orgActiveKeyIds: Record<string, string>;
      versions: Array<{ keyId: string; wrapped?: Record<string, string> }>;
    };
    expect(state.version).toBe(2);
    expect(state.activeKeyId).toBe("qtrust-kms-v1");
    expect(state.orgActiveKeyIds[org]).toBe(rotated.keyId);
    expect(state.versions.length).toBeGreaterThanOrEqual(2);
    for (const version of state.versions) {
      expect(Object.keys(version.wrapped ?? {}).sort()).toEqual(["ciphertext", "iv", "tag"]);
    }

    // Simulate a fresh process with the same master and state file.
    const restarted = await loadManager(stateA, master);
    expect(restarted.listKeysForOrg(org).find((key) => key.status === "active")?.keyId).toBe(
      rotated.keyId,
    );
    expect(restarted.verifyHybridForOrg(org, "payload-v1", v1Signature).valid).toBe(true);
    expect(restarted.verifyHybridForOrg(org, "payload-v2", v2Signature).valid).toBe(true);
    expect(restarted.decryptEnvelope(v1Envelope)).toBe("secret-v1");
    expect(restarted.decryptEnvelope(v2Envelope)).toBe("secret-v2");

    // Same master, fresh state: a tenant's v1 must not be derivable from keyId
    // + master alone. Different state dirs therefore produce different material.
    const managerB = await loadManager(stateB, master);
    const otherSignature = managerB.signHybridForOrg(org, "payload-v1");
    expect(otherSignature.keyId).toBe(`qtrust-kms-org-${org}-v1`);
    expect(otherSignature.ed25519PublicKeyHex).not.toBe(v1Signature.ed25519PublicKeyHex);
    expect(otherSignature.mlDsa65PublicKeyHex).not.toBe(v1Signature.mlDsa65PublicKeyHex);
  });

  it("loads legacy version-1 deterministic state and migrates it on next persistence", async () => {
    const master = "d".repeat(64);
    const statePath = tempState("legacy.json");
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        versions: [
          {
            keyId: "qtrust-kms-v1",
            createdAt: "2026-01-01T00:00:00.000Z",
            status: "active",
          },
        ],
      }),
    );

    const manager = await loadManager(statePath, master);
    const signature = manager.signHybrid("legacy-payload");
    const envelope = manager.encryptEnvelope("legacy-secret");
    expect(signature.keyId).toBe("qtrust-kms-v1");
    manager.rotateKey();

    const migrated = JSON.parse(readFileSync(statePath, "utf8")) as {
      version: number;
      activeKeyId: string;
      versions: Array<{ keyId: string; wrapped?: unknown }>;
    };
    expect(migrated.version).toBe(2);
    expect(migrated.activeKeyId).toBe("qtrust-kms-v2");
    expect(migrated.versions.find((v) => v.keyId === "qtrust-kms-v1")?.wrapped).toBeTruthy();

    const restarted = await loadManager(statePath, master);
    expect(restarted.decryptEnvelope(envelope)).toBe("legacy-secret");
    expect(restarted.verifyHybrid("legacy-payload", signature).valid).toBe(true);
  });

  it("fails closed when wrapped key material is tampered with", async () => {
    const master = "e".repeat(64);
    const statePath = tempState("tampered.json");
    const manager = await loadManager(statePath, master);
    manager.signHybridForOrg("org-qt64-tamper", "payload");

    const state = JSON.parse(readFileSync(statePath, "utf8")) as {
      versions: Array<{ wrapped: { ciphertext: string } }>;
    };
    const wrapped = state.versions[0].wrapped.ciphertext;
    state.versions[0].wrapped.ciphertext =
      (wrapped[0] === "A" ? "B" : "A") + wrapped.slice(1);
    writeFileSync(statePath, JSON.stringify(state));

    await expect(loadManager(statePath, master)).rejects.toThrow();
  });

  it("rolls back a tenant rotation when state persistence fails", async () => {
    const master = "f".repeat(64);
    const statePath = tempState("rollback.json");
    const org = "org-qt64-rollback";
    const manager = await loadManager(statePath, master);
    const v1 = manager.signHybridForOrg(org, "payload");
    const stateDir = path.dirname(statePath);

    // Replace the state directory with a regular file so the next mkdir/write
    // fails after the in-memory rotation candidate has been created.
    rmSync(stateDir, { recursive: true, force: true });
    writeFileSync(stateDir, "not a directory");

    expect(() => manager.rotateKeyForOrg(org)).toThrow(/Unable to persist KMS state/);
    expect(manager.listKeysForOrg(org).map((key) => key.keyId)).toEqual([v1.keyId]);
    expect(manager.listKeysForOrg(org)[0].status).toBe("active");
    expect(manager.signHybridForOrg(org, "payload-after").keyId).toBe(v1.keyId);
  });
});
