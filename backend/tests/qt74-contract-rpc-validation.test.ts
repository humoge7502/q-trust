import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CONTRACT_KEYS = [
  "QTRUST_ASSET_REGISTRY_ADDRESS",
  "QTRUST_VENDOR_REGISTRY_ADDRESS",
  "QTRUST_MIGRATION_REGISTRY_ADDRESS",
  "QTRUST_AUDIT_REGISTRY_ADDRESS",
  "QTRUST_REVOCATION_ANCHOR_ADDRESS",
  "QTRUST_POLICY_COMMITMENT_ADDRESS",
  "QTRUST_SCHEMA_REGISTRY_ADDRESS",
  "QTRUST_TRUST_ANCHOR_REGISTRY_ADDRESS",
  "QTRUST_EVIDENCE_REGISTRY_ADDRESS",
] as const;
const ENV_KEYS = [
  ...CONTRACT_KEYS,
  "NODE_ENV",
  "QTRUST_USE_MAINNET",
  "QTRUST_RPC_URLS",
  "QTRUST_BASE_SEPOLIA_RPC",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

function setValidContracts(): void {
  CONTRACT_KEYS.forEach((key, index) => {
    process.env[key] = `0x${String(index + 1).repeat(40)}`;
  });
}

describe("QT-74 contract-address and RPC chain validation", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    setValidContracts();
  });

  afterEach(() => {
    vi.resetModules();
    for (const key of ENV_KEYS) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("validates addresses and treats invalid/zero entries as unconfigured", async () => {
    const cfg = await import("../src/config.js");
    expect(cfg.allContractsConfigured()).toBe(true);

    vi.resetModules();
    setValidContracts();
    process.env.QTRUST_VENDOR_REGISTRY_ADDRESS = "not-an-address";
    const invalid = await import("../src/config.js");
    expect(invalid.allContractsConfigured()).toBe(false);
    expect(invalid.CONTRACTS.vendorRegistry).toBe("0x0");

    vi.resetModules();
    setValidContracts();
    process.env.QTRUST_AUDIT_REGISTRY_ADDRESS = `0x${"0".repeat(40)}`;
    const zero = await import("../src/config.js");
    expect(zero.allContractsConfigured()).toBe(false);
  });

  it("uses CONTRACTS for attestation EIP-712 domains", async () => {
    const cfg = await import("../src/config.js");
    const attestation = await import("../src/services/attestation.js");
    expect(attestation.EIP712_DOMAIN.verifyingContract.toLowerCase()).toBe(
      cfg.CONTRACTS.vendorRegistry.toLowerCase(),
    );
    expect(attestation.EIP712_ASSET_DOMAIN.verifyingContract.toLowerCase()).toBe(
      cfg.CONTRACTS.assetRegistry.toLowerCase(),
    );
    expect(attestation.EIP712_MIGRATION_DOMAIN.verifyingContract.toLowerCase()).toBe(
      cfg.CONTRACTS.migrationRegistry.toLowerCase(),
    );
    expect(attestation.EIP712_AUDIT_DOMAIN.verifyingContract.toLowerCase()).toBe(
      cfg.CONTRACTS.auditRegistry.toLowerCase(),
    );
  });

  it("accepts matching chain IDs and disables wrong-chain endpoints", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://good.example,https://wrong.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://good.example";
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");

    const checks = await pool.verifyRpcChainIds(
      (url) => ({
        getChainId: async () => (url.includes("wrong") ? CHAIN_ID + 1 : CHAIN_ID),
      }),
      100,
    );
    expect(checks).toHaveLength(2);
    expect(checks.find((check) => check.endpoint === "good.example")).toMatchObject({
      ok: true,
      chainId: CHAIN_ID,
    });
    expect(checks.find((check) => check.endpoint === "wrong.example")).toMatchObject({
      ok: false,
      mismatched: true,
      chainId: CHAIN_ID + 1,
      expectedChainId: CHAIN_ID,
    });
  });

  it("keeps healthy configured endpoints functional", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://one.example,https://two.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://one.example";
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");
    const checks = await pool.verifyRpcChainIds(
      () => ({ getChainId: async () => CHAIN_ID }),
      100,
    );
    expect(checks.map((check) => check.ok)).toEqual([true, true]);
  });
});
