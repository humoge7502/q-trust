import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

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
});
