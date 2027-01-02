import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import type { Address } from "viem";
import type { CertificationDeps } from "../src/services/certification.js";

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
  "QTRUST_VC_ISSUER_KEY",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

function setValidContracts(): void {
  CONTRACT_KEYS.forEach((key, index) => {
    process.env[key] = `0x${String(index + 1).repeat(40)}`;
  });
}

const ORG = "0x1111111111111111111111111111111111111111" as Address;
const NOW = new Date("2026-10-24T12:00:00.000Z");
const ANCHOR_HASH = `0x${"f".repeat(64)}`;
// QT-75: pages and summaries carry read-freshness metadata.
const FRESH = {
  source: "indexer" as const,
  observedHead: null,
  snapshotBlock: null,
  snapshotVerified: false,
  indexerReadiness: null,
};

function certificationDeps(): CertificationDeps {
  const audit = {
    org_address: ORG,
    exists: true,
    result: "Passed",
    result_code: 1,
    timestamp: Math.floor(NOW.getTime() / 1000) - 86_400,
  };
  return {
    summary: async () => ({
      ...FRESH,
      org: ORG,
      asset_count: 2,
      migration_counts: { total: 1, verified: 1, unverified: 0 },
      latest_audit: audit,
    }),
    // One included asset with total 2 signs an explicit truncation disclosure.
    assets: async () => ({
      ...FRESH,
      items: [
        {
          asset_id: `0x${"a".repeat(64)}`,
          org_did: ORG,
          cbom_hash: `0x${"b".repeat(64)}`,
          metadata_uri: "ipfs://cbom-1",
          timestamp: 1_760_000_000,
          last_updated: 1_760_000_000,
          active: true,
        },
      ],
      total: 2,
      offset: 0,
      limit: 1,
    }),
    migrations: async () => ({
      ...FRESH,
      items: [
        {
          migration_id: `0x${"c".repeat(64)}`,
          asset_id: `0x${"a".repeat(64)}`,
          org_did: ORG,
          from_algorithm: "RSA-2048",
          to_algorithm: "ML-KEM-768",
          evidence_hash: `0x${"d".repeat(64)}`,
          evidence_uri: "ipfs://evidence-1",
          timestamp: 1_760_000_500,
          verified: true,
        },
      ],
      total: 1,
      offset: 0,
      limit: 200,
    }),
    attestations: async () => ({
      ...FRESH,
      items: [
        {
          attestation_id: `0x${"e".repeat(64)}`,
          vendor_did: "0x2222222222222222222222222222222222222222",
          product_id: "load-balancer",
          version: "4.2.0",
          algorithm: "ML-KEM-768",
          supported: true,
          evidence_uri: "ipfs://vendor-evidence",
          timestamp: 1_760_000_900,
          revoked: false,
        },
      ],
      total: 1,
      offset: 0,
      limit: 200,
    }),
    audit: async () => audit,
    revocation: async () => ({
      checked: true,
      root: `0x${"9".repeat(64)}`,
      configured: true,
    }),
    anchor: async () => ({
      chain_id: 84532,
      chain_name: "Base Sepolia",
      block_number: 12_345_678,
      block_hash: ANCHOR_HASH,
      block_timestamp: 1_760_001_000,
      anchored: true,
    }),
  };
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

  it("lazily verifies endpoints before the first read (serverless path)", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://lazy.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://lazy.example";
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");
    const methods: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const parsed =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string })
          : {};
      methods.push(parsed.method ?? "");
      const result =
        parsed.method === "eth_chainId" ? `0x${CHAIN_ID.toString(16)}` : "0x2a";
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? 1, result }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(methods[0]).toBe("eth_chainId");
      expect(methods).toContain("eth_blockNumber");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects writes instead of falling back when every endpoint is disabled", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://wrong-one.example,https://wrong-two.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://wrong-one.example";
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");
    const checks = await pool.verifyRpcChainIds(
      () => ({ getChainId: async () => CHAIN_ID + 1 }),
      100,
    );
    expect(checks.every((check) => check.mismatched === true)).toBe(true);

    const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const write = pool.getWalletClient(account).writeContract as unknown as (
      args: object,
    ) => Promise<unknown>;
    await expect(write({})).rejects.toThrow(/chain-ID verification/);
  });

  it("does not let a transport-failed endpoint recover without wrong-chain revalidation", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://flaky.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://flaky.example";
    const pool = await import("../src/services/rpc-pool.js");
    let now = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    let phase: "down" | "wrong" = "down";
    const methods: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const parsed =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string })
          : {};
      methods.push(parsed.method ?? "");
      if (phase === "down") throw new Error("network down");
      // After the cooldown the endpoint is reachable but reports a wrong chain.
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? 1, result: "0x1" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      const first = await pool.verifyRpcChainIds(undefined, 50);
      expect(first[0]).toMatchObject({ ok: false });
      expect(first[0]?.mismatched).toBeUndefined();
      const callsAfterFailure = methods.length;

      // Within cooldown the unverified endpoint is neither used nor retried.
      await expect(pool.getPublicClient().getBlockNumber()).rejects.toThrow(
        /chain-ID verification/,
      );
      expect(methods.length).toBe(callsAfterFailure);

      // After the cooldown the transport now works, but revalidation sees the
      // wrong chain and permanently disables the endpoint.
      now += 61_000;
      phase = "wrong";
      await expect(pool.getPublicClient().getBlockNumber()).rejects.toThrow(
        /chain-ID verification/,
      );
      expect(methods.every((method) => method === "eth_chainId")).toBe(true);
      const callsAfterWrongChain = methods.length;
      await expect(pool.getPublicClient().getBlockNumber()).rejects.toThrow(
        /chain-ID verification/,
      );
      expect(methods.length).toBe(callsAfterWrongChain);
    } finally {
      fetchSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it("revalidates a recovered endpoint after cooldown while another endpoint stays healthy", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://recover.example,https://steady.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://recover.example";
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");
    const recoverUrl = "https://recover.example/";
    const steadyUrl = "https://steady.example/";
    let now = 10_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const chainIdCalls: string[] = [];
    const blockCalls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string })
          : {};
      if (parsed.method === "eth_chainId") {
        chainIdCalls.push(url);
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: parsed.id ?? 1,
            result: `0x${CHAIN_ID.toString(16)}`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (parsed.method === "eth_blockNumber") {
        blockCalls.push(url);
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? 1, result: "0x2a" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`unexpected RPC method: ${parsed.method ?? "unknown"}`);
    });
    try {
      const initial = await pool.verifyRpcChainIds(
        (url) => ({
          getChainId: async () => {
            if (url.includes("recover")) throw new Error("network down");
            return CHAIN_ID;
          },
        }),
        50,
      );
      expect(initial.map((check) => check.ok)).toEqual([false, true]);
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(blockCalls).toEqual([steadyUrl]);

      // The cooldown still applies: no chain-ID probe while it is active.
      const chainChecksBeforeCooldown = chainIdCalls.length;
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(chainIdCalls).toHaveLength(chainChecksBeforeCooldown);

      // The healthy endpoint must not starve the previously failed endpoint:
      // once eligible, it is revalidated before it can re-enter the pool.
      now += 60_001;
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(chainIdCalls).toContain(recoverUrl);

      // Revalidated means eligible again: if the steady endpoint fails, the
      // recovered endpoint is selected instead of being skipped forever.
      await pool.verifyRpcChainIds(
        (url) => ({
          getChainId: async () => {
            if (url.includes("steady")) throw new Error("network down");
            return CHAIN_ID;
          },
        }),
        50,
      );
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(blockCalls[blockCalls.length - 1]).toBe(recoverUrl);
    } finally {
      fetchSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it("permanently excludes a recovered endpoint that now reports the wrong chain", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://recover.example,https://steady.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://recover.example";
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");
    const recoverUrl = "https://recover.example/";
    let now = 20_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const recoverChainIdCalls: string[] = [];
    const blockCalls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsed =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string })
          : {};
      if (parsed.method === "eth_chainId") {
        if (url.includes("recover")) recoverChainIdCalls.push(url);
        const chainId = url.includes("recover") ? CHAIN_ID + 1 : CHAIN_ID;
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: parsed.id ?? 1,
            result: `0x${chainId.toString(16)}`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (parsed.method === "eth_blockNumber") {
        blockCalls.push(url);
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? 1, result: "0x2a" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`unexpected RPC method: ${parsed.method ?? "unknown"}`);
    });
    try {
      await pool.verifyRpcChainIds(
        (url) => ({
          getChainId: async () => {
            if (url.includes("recover")) throw new Error("network down");
            return CHAIN_ID;
          },
        }),
        50,
      );
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);

      now += 60_001;
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(recoverChainIdCalls).toEqual([recoverUrl]);
      expect(blockCalls).not.toContain(recoverUrl);

      // A wrong-chain endpoint is permanently excluded: later calls neither
      // revalidate it nor route reads through it while the healthy one serves.
      now += 60_001;
      expect(await pool.getPublicClient().getBlockNumber()).toBe(42n);
      expect(recoverChainIdCalls).toEqual([recoverUrl]);
      expect(blockCalls).not.toContain(recoverUrl);
    } finally {
      fetchSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it("keeps certification trust and coverage checks while refusing a recovered wrong-chain endpoint", async () => {
    process.env.QTRUST_USE_MAINNET = "false";
    process.env.QTRUST_RPC_URLS = "https://recover.example";
    process.env.QTRUST_BASE_SEPOLIA_RPC = "https://recover.example";
    process.env.QTRUST_VC_ISSUER_KEY = "11".repeat(32);
    const { CHAIN_ID } = await import("../src/config.js");
    const pool = await import("../src/services/rpc-pool.js");
    const certification = await import("../src/services/certification.js");
    const bundle = await certification.issueCertification(
      { org: ORG, now: NOW, evidence_limit: 1 },
      certificationDeps(),
    );
    expect(bundle.verdict).toBe("CERTIFIED");
    expect(bundle.claims.evidence_coverage).toEqual({
      assets: { included: 1, total: 2, complete: false },
      migrations: { included: 1, total: 1, complete: true },
      attestations: { included: 1, total: 1, complete: true },
    });

    // #344's signed coverage validation still rejects inconsistent metadata
    // under the trusted-issuer policy.
    const tampered = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    tampered.claims.evidence_coverage!.assets.included = 2;
    const tamperedResult = await certification.verifyCertificationBundle(tampered, { now: NOW });
    expect(tamperedResult.issuer_trusted).toBe(true);
    expect(tamperedResult.trust_scope).toBe("platform");
    expect(tamperedResult.checked.merkle).toBe(false);
    expect(tamperedResult.reasons).toContain(
      "evidence coverage metadata is inconsistent for asset",
    );
    expect(tamperedResult.valid).toBe(false);

    let now = 30_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const methods: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const parsed =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string })
          : {};
      methods.push(parsed.method ?? "");
      if (parsed.method === "eth_chainId") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: parsed.id ?? 1,
            result: `0x${(CHAIN_ID + 1).toString(16)}`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`unexpected RPC method after wrong-chain revalidation: ${parsed.method ?? "unknown"}`);
    });
    try {
      // First the endpoint is unreachable; certification's chain check must
      // fail closed through the pool rather than using an unverified client.
      const initial = await pool.verifyRpcChainIds(
        () => ({
          getChainId: async () => {
            throw new Error("network down");
          },
        }),
        50,
      );
      expect(initial[0]).toMatchObject({ ok: false });
      expect(initial[0]?.mismatched).toBeUndefined();
      const unavailable = await certification.verifyCertificationBundle(bundle, {
        now: NOW,
        check_chain: true,
      });
      expect(unavailable.chain_anchor).toBe("unavailable");
      expect(unavailable.valid).toBe(false);
      expect(unavailable.issuer_trusted).toBe(true);
      expect(unavailable.checked.merkle).toBe(true);
      expect(methods).toEqual([]);

      // After the cooldown it is reachable but reports the wrong chain. The
      // pool revalidates it, permanently excludes it, and certification never
      // fetches the anchored block from it. Trust and coverage checks survive.
      now += 60_001;
      const wrongChain = await certification.verifyCertificationBundle(bundle, {
        now: NOW,
        check_chain: true,
      });
      expect(methods).toEqual(["eth_chainId"]);
      expect(wrongChain.chain_anchor).toBe("unavailable");
      expect(wrongChain.valid).toBe(false);
      expect(wrongChain.reasons).toContain("could not fetch the anchored block");
      expect(wrongChain.issuer_trusted).toBe(true);
      expect(wrongChain.trust_scope).toBe("platform");
      expect(wrongChain.checked.merkle).toBe(true);
      expect(wrongChain.checked.signature).toBe(true);

      // Permanently excluded: no later chain-ID probe or block read.
      now += 60_001;
      const stillExcluded = await certification.verifyCertificationBundle(bundle, {
        now: NOW,
        check_chain: true,
      });
      expect(stillExcluded.chain_anchor).toBe("unavailable");
      expect(methods).toEqual(["eth_chainId"]);
    } finally {
      fetchSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });
});
