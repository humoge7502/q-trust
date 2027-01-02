import type { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setSharedRedisForTests } from "../src/services/shared-redis.js";

/**
 * QT-59/QT-69 coordination: a caller-owned distributed lease must be re-proved
 * after a queued relayer write acquires the queue/lease, not only before the
 * call starts waiting. This is the queued-takeover window the evidence anchor
 * scheduler must close.
 */

process.env.NODE_ENV = "test";
process.env.QTRUST_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
process.env.QTRUST_ASSET_REGISTRY_ADDRESS = "0x" + "11".repeat(20);
process.env.QTRUST_VENDOR_REGISTRY_ADDRESS = "0x" + "22".repeat(20);
process.env.QTRUST_MIGRATION_REGISTRY_ADDRESS = "0x" + "44".repeat(20);
process.env.QTRUST_AUDIT_REGISTRY_ADDRESS = "0x" + "33".repeat(20);
process.env.QTRUST_RELAYER_MAX_QUEUE = "2";
process.env.QTRUST_RELAYER_QUEUE_TIMEOUT_MS = "2000";
process.env.QTRUST_RELAYER_RECEIPT_TIMEOUT_MS = "1000";
process.env.QTRUST_RELAYER_MIN_BALANCE_ETH = "0.01";
process.env.QTRUST_RELAYER_TX_RESERVE_ETH = "0.01";
process.env.QTRUST_RELAYER_DAILY_SPEND_CAP_ETH = "0.03";

const TX_HASH = `0x${"ab".repeat(32)}` as const;
const TARGET = `0x${"11".repeat(20)}` as const;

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

const fakeRedis = new FakeRedis();
setSharedRedisForTests(fakeRedis as unknown as Redis);

const { writeContract, waitForTransactionReceipt, readContract, getBalance, getBlock } =
  vi.hoisted(() => ({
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

const { withRelayerContractWrite } = await import("../src/services/attestation.js");

const successReceipt = {
  status: "success" as const,
  transactionHash: TX_HASH,
  gasUsed: 21_000n,
  effectiveGasPrice: 2n * 10n ** 9n,
  logs: [],
};

afterAll(() => {
  setSharedRedisForTests(undefined);
});

describe("QT-69 queued pre-broadcast ownership fence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakeRedis.store.clear();
    fakeRedis.zsets.clear();
    fakeRedis.hashes.clear();
    getBalance.mockResolvedValue(10n ** 18n);
    getBlock.mockResolvedValue({ baseFeePerGas: undefined });
    waitForTransactionReceipt.mockResolvedValue(successReceipt);
    writeContract.mockResolvedValue(TX_HASH);
  });

  it("re-proves the caller fence only after a queued write acquires the relayer slot", async () => {
    let releaseFirst!: (hash: `0x${string}`) => void;
    writeContract.mockImplementationOnce(
      () =>
        new Promise<`0x${string}`>((resolve) => {
          releaseFirst = resolve;
        }),
    );
    const firstFence = vi.fn(async () => undefined);
    const secondFence = vi.fn(async () => {
      throw new Error("anchor lease lost while queued");
    });

    const first = withRelayerContractWrite(TARGET, [], "registerEvidence", [], {
      budgetScope: "system:evidence-anchor",
      beforeBroadcast: firstFence,
    });
    await vi.waitFor(() => expect(writeContract).toHaveBeenCalledTimes(1));

    const second = withRelayerContractWrite(TARGET, [], "registerEvidence", [], {
      budgetScope: "system:evidence-anchor",
      beforeBroadcast: secondFence,
    });
    const secondOutcome = second.catch((err: unknown) => err);

    // The second write is waiting for the relayer queue; its fence must not be
    // treated as valid before the queue slot is actually acquired.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(secondFence).not.toHaveBeenCalled();

    releaseFirst(TX_HASH);
    await expect(first).resolves.toBe(TX_HASH);
    const failure = await secondOutcome;
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/anchor lease lost while queued/);
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(secondFence).toHaveBeenCalledTimes(1);
    expect(firstFence).toHaveBeenCalled();
  });
});
