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
  readonly zsets = new Map<string, Map<string, number>>();
  readonly hashes = new Map<string, Map<string, string>>();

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

  async zadd(key: string, score: number | string, member: string): Promise<number> {
    const set = this.zsets.get(key) ?? new Map<string, number>();
    const existed = set.has(member);
    set.set(member, Number(score));
    this.zsets.set(key, set);
    return existed ? 0 : 1;
  }

  async zremrangebyscore(
    key: string,
    min: string | number,
    max: string | number,
  ): Promise<number> {
    const set = this.zsets.get(key);
    if (!set) return 0;
    let removed = 0;
    for (const [member, score] of [...set.entries()]) {
      if (scoreInRange(score, min, max)) {
        set.delete(member);
        removed += 1;
      }
    }
    if (set.size === 0) this.zsets.delete(key);
    return removed;
  }

  async zrangebyscore(
    key: string,
    min: string | number,
    max: string | number,
  ): Promise<string[]> {
    const set = this.zsets.get(key);
    if (!set) return [];
    return [...set.entries()]
      .filter(([, score]) => scoreInRange(score, min, max))
      .sort((a, b) => a[1] - b[1])
      .map(([member]) => member);
  }

  async hset(key: string, field: string, value: string): Promise<number> {
    const map = this.hashes.get(key) ?? new Map<string, string>();
    const existed = map.has(field);
    map.set(field, value);
    this.hashes.set(key, map);
    return existed ? 0 : 1;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    const map = this.hashes.get(key);
    if (!map) return 0;
    let removed = 0;
    for (const field of fields) {
      if (map.delete(field)) removed += 1;
    }
    if (map.size === 0) this.hashes.delete(key);
    return removed;
  }

  async expire(): Promise<number> {
    return 1;
  }
}

function scoreInRange(score: number, min: string | number, max: string | number): boolean {
  const bound = (value: string | number): { value: number; inclusive: boolean } => {
    const raw = String(value);
    if (raw === "-inf") return { value: Number.NEGATIVE_INFINITY, inclusive: false };
    if (raw === "+inf") return { value: Number.POSITIVE_INFINITY, inclusive: false };
    if (raw.startsWith("(")) return { value: Number(raw.slice(1)), inclusive: false };
    return { value: Number(raw), inclusive: true };
  };
  const lo = bound(min);
  const hi = bound(max);
  const aboveMin = lo.inclusive ? score >= lo.value : score > lo.value;
  const belowMax = hi.inclusive ? score <= hi.value : score < hi.value;
  return aboveMin && belowMax;
}

const SPEND_KEY = "qtrust:relayer:spend:v2";

const fakeRedis = new FakeRedis();
setSharedRedisForTests(fakeRedis as unknown as Redis);

type RecordedSpend = { gasWei: string; scope?: string; txHash?: string };

function spendEntries(): RecordedSpend[] {
  const set = fakeRedis.zsets.get(SPEND_KEY);
  return set ? [...set.keys()].map((member) => JSON.parse(member) as RecordedSpend) : [];
}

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
const {
  RelayerLeaseLostError,
  RelayerQueueFullError,
  RelayerReceiptTimeoutError,
  RelayerStorageUnavailableError,
} = await import("../src/services/relayer-queue.js");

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
    fakeRedis.status = "ready";
    fakeRedis.store.clear();
    fakeRedis.zsets.clear();
    fakeRedis.hashes.clear();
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
    const entries = spendEntries();
    expect(entries).toHaveLength(1);
    const recorded = entries[0];
    expect(recorded.gasWei).toBe((21_000n * GAS_PRICE).toString());
    expect(recorded.scope).toBe("org:tenant-a");
    expect(recorded.txHash).toBe(TX_HASH);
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

  it("refuses to broadcast when authoritative hold reads fail despite an outstanding remote hold", async () => {
    const now = Date.now();
    fakeRedis.hashes.set(
      "qtrust:relayer:holds:v1",
      new Map([
        [
          "remote-pending-hold",
          JSON.stringify({
            gasWei: (10n ** 17n).toString(),
            scope: "org:tenant-a",
            createdAt: now,
            expiresAt: now + 24 * 60 * 60 * 1000,
          }),
        ],
      ]),
    );
    fakeRedis.status = "reconnecting";
    const error = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://must-not-broadcast" },
      { budgetScope: "org:tenant-a" },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RelayerStorageUnavailableError);
    expect((error as InstanceType<typeof RelayerStorageUnavailableError>).code).toBe(
      "relayer_storage_unavailable",
    );
    expect(writeContract).not.toHaveBeenCalled();
    expect(fakeRedis.hashes.get("qtrust:relayer:holds:v1")?.size).toBe(1);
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
    await vi.waitFor(() => expect(spendEntries()).toHaveLength(1));
  });

  it("releases the nonce lease before receipt confirmation so another write can proceed", async () => {
    // A retained budget reservation intentionally gates concurrent writes
    // while a receipt is pending (see the reservation test below); a zero
    // reserve isolates the lease-release property under test here.
    const previousReserve = process.env.QTRUST_RELAYER_TX_RESERVE_ETH;
    process.env.QTRUST_RELAYER_TX_RESERVE_ETH = "0";
    try {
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
    } finally {
      if (previousReserve === undefined) delete process.env.QTRUST_RELAYER_TX_RESERVE_ETH;
      else process.env.QTRUST_RELAYER_TX_RESERVE_ETH = previousReserve;
    }
  });

  it("keeps the budget reservation until the pending receipt's spend is recorded", async () => {
    // Cap 0.015 ETH, reserve 0.01 ETH: while the first write's receipt is
    // pending, its reservation must still count, so a second write cannot
    // start (previously the reservation was released at broadcast).
    let resolveReceipt!: (receipt: typeof successReceipt) => void;
    waitForTransactionReceipt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReceipt = resolve;
        }),
    );
    const first = registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://pending-hold" },
      { budgetScope: "org:tenant-a" },
    );
    await vi.waitFor(() => expect(waitForTransactionReceipt).toHaveBeenCalledTimes(1));

    const blocked = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://while-pending" },
      { budgetScope: "org:tenant-b" },
    ).catch((err: unknown) => err);
    expect(blocked).toBeInstanceOf(Error);
    expect((blocked as Error).message).toMatch(/daily gas spend .* cap/i);
    expect(writeContract).toHaveBeenCalledTimes(1);

    resolveReceipt(successReceipt);
    await expect(first).resolves.toEqual({ txHash: TX_HASH });
    await vi.waitFor(() => expect(spendEntries()).toHaveLength(1));

    // Receipt spend recorded and reservation released: 0.000042 spent +
    // 0.01 reserved < 0.015 cap, so a later write is admitted again.
    const after = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://after-settled" },
      { budgetScope: "org:tenant-b" },
    );
    expect(after).toEqual({ txHash: TX_HASH });
    expect(writeContract).toHaveBeenCalledTimes(2);
  });

  it("returns the txHash as pending on a receipt-query failure and reconciles spend before releasing the hold", async () => {
    let resolveReconcileReceipt!: (receipt: typeof successReceipt) => void;
    waitForTransactionReceipt
      .mockRejectedValueOnce(new Error("receipt RPC unavailable"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReconcileReceipt = resolve;
          }),
      )
      .mockResolvedValue(successReceipt);

    const error = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://rpc-failure" },
      { budgetScope: "org:tenant-a" },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RelayerReceiptTimeoutError);
    expect((error as InstanceType<typeof RelayerReceiptTimeoutError>).txHash).toBe(TX_HASH);
    await vi.waitFor(() => expect(waitForTransactionReceipt).toHaveBeenCalledTimes(2));

    // Reconciliation is still unresolved: no spend recorded yet and the
    // reservation still blocks a second write.
    expect(spendEntries()).toHaveLength(0);
    const blocked = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://during-reconcile" },
      { budgetScope: "org:tenant-b" },
    ).catch((err: unknown) => err);
    expect((blocked as Error).message).toMatch(/daily gas spend .* cap/i);
    expect(writeContract).toHaveBeenCalledTimes(1);

    resolveReconcileReceipt(successReceipt);
    await vi.waitFor(() => expect(spendEntries()).toHaveLength(1));
    expect(spendEntries()[0].txHash).toBe(TX_HASH);
    expect(spendEntries()[0].scope).toBe("org:tenant-a");

    // Hold released after spend recorded: a later write fits under the cap.
    const after = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://after-reconcile" },
      { budgetScope: "org:tenant-b" },
    );
    expect(after).toEqual({ txHash: TX_HASH });
  });

  it("keeps retrying receipt queries after transient failures until spend is recorded", async () => {
    waitForTransactionReceipt
      .mockRejectedValueOnce(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH }))
      .mockRejectedValueOnce(new Error("receipt RPC unavailable"))
      .mockResolvedValue(successReceipt);

    const error = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://retry-receipt" },
      { budgetScope: "org:tenant-a" },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RelayerReceiptTimeoutError);
    await vi.waitFor(
      () => expect(waitForTransactionReceipt.mock.calls.length).toBeGreaterThanOrEqual(3),
      { timeout: 10_000 },
    );
    await vi.waitFor(() => expect(spendEntries()).toHaveLength(1), { timeout: 10_000 });
    // Once resolved, the background loop stops (a single recorded receipt).
    const calls = waitForTransactionReceipt.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(waitForTransactionReceipt.mock.calls.length).toBe(calls);
    expect(spendEntries()).toHaveLength(1);
  });

  it("records a reverted receipt's spend once and stops reconciling", async () => {
    const revertedReceipt = { ...successReceipt, status: "reverted" as const };
    waitForTransactionReceipt
      .mockRejectedValueOnce(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH }))
      .mockResolvedValue(revertedReceipt);

    const error = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://reconciled-revert" },
      { budgetScope: "org:tenant-a" },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RelayerReceiptTimeoutError);
    await vi.waitFor(() => expect(spendEntries()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(waitForTransactionReceipt).toHaveBeenCalledTimes(2);
    expect(spendEntries()).toHaveLength(1);
  });

  it("fails closed on a confirmed revert but still records its gas spend", async () => {
    waitForTransactionReceipt.mockResolvedValue({ ...successReceipt, status: "reverted" });
    await expect(
      registerCBOM(
        { cbomHash: CBOM_HASH, metadataURI: "ipfs://confirmed-revert" },
        { budgetScope: "org:tenant-a" },
      ),
    ).rejects.toThrow(/registerCBOM transaction reverted on-chain/);
    expect(spendEntries()).toHaveLength(1);
    expect(spendEntries()[0].txHash).toBe(TX_HASH);
    expect(waitForTransactionReceipt).toHaveBeenCalledTimes(1);
  });

  it("fences the lease after transaction preparation and before submission", async () => {
    writeContract.mockImplementationOnce(async (config: unknown) => {
      const { account } = config as {
        account?: { signTransaction: (tx: unknown, options?: unknown) => Promise<unknown> };
      };
      expect(account).toBeDefined();
      // Simulate a lease takeover during viem's async nonce/gas/fee prep;
      // viem then calls account.signTransaction on the fenced account.
      fakeRedis.store.delete("qtrust:relayer:nonce:lock");
      await account!.signTransaction({}, {});
      return TX_HASH;
    });

    await expect(
      registerCBOM(
        { cbomHash: CBOM_HASH, metadataURI: "ipfs://fenced" },
        { budgetScope: "org:tenant-a" },
      ),
    ).rejects.toBeInstanceOf(RelayerLeaseLostError);
    expect(waitForTransactionReceipt).not.toHaveBeenCalled();
    expect(spendEntries()).toHaveLength(0);

    // Pre-broadcast failure released the reservation: a retry fits the cap.
    const retry = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://fenced-retry" },
      { budgetScope: "org:tenant-b" },
    );
    expect(retry).toEqual({ txHash: TX_HASH });
    expect(writeContract).toHaveBeenCalledTimes(2);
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

  it("runs the caller beforeBroadcast fence after preflight and again inside fenced signing", async () => {
    let fenceCalls = 0;
    const beforeBroadcast = vi.fn(async () => {
      fenceCalls += 1;
      if (fenceCalls === 2) throw new Error("evidence anchor lease lost");
    });
    writeContract.mockImplementationOnce(async (config: unknown) => {
      const { account } = config as {
        account?: { signTransaction: (tx: unknown, options?: unknown) => Promise<unknown> };
      };
      expect(account).toBeDefined();
      await account!.signTransaction({}, {});
      return TX_HASH;
    });

    await expect(
      withRelayerContractWrite(
        "0x" + "11".repeat(20) as `0x${string}`,
        [],
        "registerEvidence",
        [],
        { budgetScope: "system:evidence-anchor", beforeBroadcast },
      ),
    ).rejects.toThrow(/evidence anchor lease lost/);
    expect(beforeBroadcast).toHaveBeenCalledTimes(2);
    expect(writeContract).toHaveBeenCalledTimes(1);

    // Pre-broadcast failure released the durable budget hold; retry fits the cap.
    await expect(
      registerCBOM(
        { cbomHash: CBOM_HASH, metadataURI: "ipfs://fence-retry" },
        { budgetScope: "org:tenant-b" },
      ),
    ).resolves.toEqual({ txHash: TX_HASH });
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
    expect(spendEntries()).toHaveLength(0);

    // The lease and the 0.01 ETH reservation were released; a retry fits
    // under the 0.015 ETH cap (a leaked 0.01 ETH hold would make it fail).
    const result = await registerCBOM(
      { cbomHash: CBOM_HASH, metadataURI: "ipfs://lease-retry" },
      { budgetScope: "org:tenant-b" },
    );
    expect(result).toEqual({ txHash: TX_HASH });
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(spendEntries()).toHaveLength(1);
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
