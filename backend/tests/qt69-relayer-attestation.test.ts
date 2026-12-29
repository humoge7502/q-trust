import type { Redis } from "ioredis";
import { WaitForTransactionReceiptTimeoutError } from "viem";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setSharedRedisForTests } from "../src/services/shared-redis.js";

const TX_HASH = `0x${"ab".repeat(32)}` as const;
const CBOM_HASH = `0x${"cd".repeat(32)}` as const;
const GAS_PRICE = 2n * 10n ** 9n;

process.env.NODE_ENV = "test";
process.env.QTRUST_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
process.env.QTRUST_ASSET_REGISTRY_ADDRESS = "0x" + "11".repeat(20);
process.env.QTRUST_VENDOR_REGISTRY_ADDRESS = "0x" + "22".repeat(20);
process.env.QTRUST_MIGRATION_REGISTRY_ADDRESS = "0x" + "44".repeat(20);
process.env.QTRUST_AUDIT_REGISTRY_ADDRESS = "0x" + "33".repeat(20);
process.env.QTRUST_RELAYER_MAX_QUEUE = "1";
process.env.QTRUST_RELAYER_QUEUE_TIMEOUT_MS = "100";
process.env.QTRUST_RELAYER_RECEIPT_TIMEOUT_MS = "1000";
process.env.QTRUST_RELAYER_MIN_BALANCE_ETH = "0.01";
process.env.QTRUST_RELAYER_TX_RESERVE_ETH = "0.01";
process.env.QTRUST_RELAYER_DAILY_SPEND_CAP_ETH = "0.015";
process.env.QTRUST_API_KEYS = "operator-test-key";

class FakeRedis {
  status = "ready";
  readonly store = new Map<string, { value: string; expiresAt: number }>();
  readonly lists = new Map<string, string[]>();

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK" | null> {
    let ttlMs: number | null = null;
    let nx = false;
    for (let i = 0; i < args.length; i += 1) {
      const token = String(args[i]).toUpperCase();
      if (token === "PX") ttlMs = Number(args[++i]);
      else if (token === "NX") nx = true;
    }
    if (nx && this.store.has(key)) return null;
    this.store.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : Date.now() + ttlMs,
    });
    return "OK";
  }

  async eval(
    script: string,
    _numKeys: number,
    key: string,
    token: string,
    ...args: unknown[]
  ): Promise<number> {
    const entry = this.store.get(key);
    if (!entry || entry.value !== token) return 0;
    if (script.includes("pexpire")) {
      entry.expiresAt = Date.now() + Number(args[0]);
      return 1;
    }
    if (script.includes("del")) {
      this.store.delete(key);
      return 1;
    }
    return 0;
  }

  async lpush(key: string, value: string): Promise<number> {
    const list = this.lists.get(key) ?? [];
    list.unshift(value);
    this.lists.set(key, list);
    return list.length;
  }

  async ltrim(key: string, start: number, stop: number): Promise<"OK"> {
    const list = this.lists.get(key) ?? [];
    this.lists.set(key, list.slice(start, stop + 1));
    return "OK";
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    return (this.lists.get(key) ?? []).slice(start, stop + 1);
  }

  async expire(): Promise<number> {
    return 1;
  }
}

const fakeRedis = new FakeRedis();
setSharedRedisForTests(fakeRedis as unknown as Redis);

const { writeContract, waitForTransactionReceipt, readContract, getBalance, getBlock } = vi.hoisted(() => ({
  writeContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: vi.fn(),
  getBalance: vi.fn(),
  getBlock: vi.fn(),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    waitForTransactionReceipt,
    readContract,
    getBalance,
    getBlock,
  }),
  getWalletClient: () => ({ writeContract }),
}));

const { registerCBOM, withRelayerContractWrite } =
  await import("../src/services/attestation.js");
const { RelayerLeaseLostError, RelayerQueueFullError, RelayerReceiptTimeoutError } =
  await import("../src/services/relayer-queue.js");

const successReceipt = {
  status: "success" as const,
  transactionHash: TX_HASH,
  gasUsed: 21_000n,
  effectiveGasPrice: GAS_PRICE,
  logs: [],
};

afterAll(() => {
  setSharedRedisForTests(undefined);
});

describe("QT-69 relayer write reconciliation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakeRedis.store.clear();
    fakeRedis.lists.clear();
    getBalance.mockResolvedValue(10n ** 18n);
    getBlock.mockResolvedValue({ baseFeePerGas: undefined });
    writeContract.mockResolvedValue(TX_HASH);
    waitForTransactionReceipt.mockResolvedValue(successReceipt);
  });

  it("waits for the receipt and records scoped spend durably", async () => {
    const result = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://bafycbom" },
      { budgetScope: "org:tenant-a" },
    );

    expect(result).toEqual({ txHash: TX_HASH });
    expect(waitForTransactionReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ hash: TX_HASH, timeout: 1000 }),
    );
    const entries = fakeRedis.lists.get("qtrust:relayer:spend") ?? [];
    expect(entries).toHaveLength(1);
    const recorded = JSON.parse(entries[0]) as {
      gasWei: string;
      scope?: string;
    };
    expect(recorded.gasWei).toBe((21_000n * GAS_PRICE).toString());
    expect(recorded.scope).toBe("org:tenant-a");
  });

  it("rejects a second write while the bounded queue is occupied", async () => {
    let resolveWrite!: (hash: `0x${string}`) => void;
    writeContract.mockImplementationOnce(
      () =>
        new Promise<`0x${string}`>((resolve) => {
          resolveWrite = resolve;
        }),
    );
    const first = registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://first" },
      { budgetScope: "org:tenant-a" },
    );
    await vi.waitFor(() => expect(writeContract).toHaveBeenCalledTimes(1));
    await expect(
      registerCBOM(
        { cbomHash: CBOM_HASH, metadataURI: "ipfs://second" },
        { budgetScope: "org:tenant-b" },
      ),
    ).rejects.toBeInstanceOf(RelayerQueueFullError);
    resolveWrite(TX_HASH);
    await expect(first).resolves.toEqual({ txHash: TX_HASH });
  });

  it("surfaces a receipt timeout with the txHash and keeps reconciling spend", async () => {
    waitForTransactionReceipt
      .mockRejectedValueOnce(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH }))
      .mockResolvedValue(successReceipt);

    const error = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://timeout" },
      { budgetScope: "org:tenant-a" },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RelayerReceiptTimeoutError);
    expect((error as InstanceType<typeof RelayerReceiptTimeoutError>).txHash).toBe(TX_HASH);
    await vi.waitFor(() => expect(waitForTransactionReceipt).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(fakeRedis.lists.get("qtrust:relayer:spend")?.length ?? 0).toBe(1),
    );
  });

  it("releases the nonce lease before receipt confirmation so another write can proceed", async () => {
    let resolveFirstReceipt!: (receipt: typeof successReceipt) => void;
    waitForTransactionReceipt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstReceipt = resolve;
        }),
    );
    const first = registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://first-pending" },
      { budgetScope: "org:tenant-a" },
    );
    await vi.waitFor(() => expect(waitForTransactionReceipt).toHaveBeenCalledTimes(1));
    expect(fakeRedis.store.has("qtrust:relayer:nonce:lock")).toBe(false);

    const second = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://second" },
      { budgetScope: "org:tenant-b" },
    );
    expect(second).toEqual({ txHash: TX_HASH });
    resolveFirstReceipt(successReceipt);
    await expect(first).resolves.toEqual({ txHash: TX_HASH });
  });

  it("routes the generic guarded contract write through receipt confirmation too", async () => {
    const hash = await withRelayerContractWrite(
      "0x" + "11".repeat(20) as `0x${string}`,
      [],
      "registerEvidence",
      [],
      { budgetScope: "system:evidence-anchor" },
    );
    expect(hash).toBe(TX_HASH);
    expect(waitForTransactionReceipt).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the lease is lost before broadcast, releases the budget hold, and records no spend", async () => {
    let resumeBalance!: () => void;
    const balanceGate = new Promise<void>((resolve) => {
      resumeBalance = resolve;
    });
    getBalance.mockImplementationOnce(async () => {
      await balanceGate;
      return 10n ** 18n;
    });
    const lost = registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://lease-lost" },
      { budgetScope: "org:tenant-a" },
    );
    await vi.waitFor(() => expect(getBalance).toHaveBeenCalledTimes(1));
    const lockKey = "qtrust:relayer:nonce:lock";
    expect(fakeRedis.store.has(lockKey)).toBe(true);
    // Simulate expiry/takeover while the broadcast is still in preflight.
    fakeRedis.store.delete(lockKey);
    resumeBalance();

    await expect(lost).rejects.toBeInstanceOf(RelayerLeaseLostError);
    expect(writeContract).not.toHaveBeenCalled();
    expect(fakeRedis.lists.get("qtrust:relayer:spend") ?? []).toHaveLength(0);

    // The lease and the 0.01 ETH reservation were released; a retry fits
    // under the 0.015 ETH cap (a leaked 0.01 ETH hold would make it fail).
    const result = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://lease-retry" },
      { budgetScope: "org:tenant-b" },
    );
    expect(result).toEqual({ txHash: TX_HASH });
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(fakeRedis.lists.get("qtrust:relayer:spend")).toHaveLength(1);
  });

  async function writeApp() {
    const { default: Fastify } = await import("fastify");
    const { registerWriteRoutes } = await import("../src/routes/write.js");
    const app = Fastify({ logger: false });
    await app.register(registerWriteRoutes);
    return app;
  }

  it("returns 503 with a retryable code when the bounded write queue is saturated", async () => {
    const app = await writeApp();
    try {
      let resolveWrite!: (hash: `0x${string}`) => void;
      writeContract.mockImplementationOnce(
        () =>
          new Promise<`0x${string}`>((resolve) => {
            resolveWrite = resolve;
          }),
      );
      const first = app.inject({
        method: "POST",
        url: "/v1/write/assets",
        headers: { "x-api-key": "operator-test-key" },
        payload: { cbomHash: CBOM_HASH, metadataURI: "ipfs://blocked" },
      });
      await vi.waitFor(() => expect(writeContract).toHaveBeenCalledTimes(1));
      const second = await app.inject({
        method: "POST",
        url: "/v1/write/assets",
        headers: { "x-api-key": "operator-test-key" },
        payload: { cbomHash: CBOM_HASH, metadataURI: "ipfs://blocked-2" },
      });
      expect(second.statusCode).toBe(503);
      expect(second.json().code).toBe("relayer_queue_full");
      expect(second.headers["retry-after"]).toBe("1");
      resolveWrite(TX_HASH);
      expect((await first).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("returns 202 with the txHash when receipt confirmation times out", async () => {
    waitForTransactionReceipt
      .mockRejectedValueOnce(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH }))
      .mockResolvedValue(successReceipt);
    const app = await writeApp();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/write/assets",
        headers: { "x-api-key": "operator-test-key" },
        payload: { cbomHash: CBOM_HASH, metadataURI: "ipfs://pending" },
      });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toMatchObject({
        txHash: TX_HASH,
        status: "pending",
        code: "relayer_receipt_timeout",
      });
      await vi.waitFor(() => expect(waitForTransactionReceipt).toHaveBeenCalledTimes(2));
    } finally {
      await app.close();
    }
  });
});
