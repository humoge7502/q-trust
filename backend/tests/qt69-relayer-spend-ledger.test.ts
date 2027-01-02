import type { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import {
  RelayerGuard,
  createRedisSpendPersistence,
  type RelayerSpendPersistence,
  type SpendEntry,
} from "../src/services/relayer-guard.js";
import {
  RelayerNoncePendingError,
  RelayerStorageUnavailableError,
} from "../src/services/relayer-queue.js";
import { setSharedRedisForTests } from "../src/services/shared-redis.js";

/**
 * QT-69 review regressions for the durable relayer spend ledger:
 *  - omitted scopes normalize to the same default bucket for recording,
 *    restoring, reserving and checking (EAS path under the per-org cap);
 *  - hydrated receipts dedupe by transaction hash, not (timestamp, cost, scope);
 *  - the shared ledger is a time-scored sorted set pruned by the trailing
 *    window, so a busy day cannot evict receipts still inside 24 h.
 */

const ADDR = "0x0000000000000000000000000000000000000001" as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const SPEND_KEY = "qtrust:relayer:spend:v2";
const PENDING_HOLD_KEY = "qtrust:relayer:holds:v1";
const PENDING_NONCE_PREFIX = "qtrust:relayer:pending-nonce:";
const REGISTRY = "0x3333333333333333333333333333333333333333" as const;
const SIGNER = "0x1111111111111111111111111111111111111111" as const;

function eth(n: number): bigint {
  return BigInt(Math.round(n * 1e9)) * 10n ** 9n;
}

function txHash(n: number): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

class FakeRedis {
  status = "ready";
  readonly zsets = new Map<string, Map<string, number>>();
  readonly hashes = new Map<string, Map<string, string>>();
  readonly store = new Map<string, { value: string; expiresAt: number }>();

  private liveEntry(key: string): { value: string; expiresAt: number } | undefined {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK" | null> {
    let ttlMs: number | null = null;
    let nx = false;
    for (let i = 0; i < args.length; i += 1) {
      const token = String(args[i]).toUpperCase();
      if (token === "PX") ttlMs = Number(args[++i]);
      else if (token === "NX") nx = true;
    }
    if (nx && this.liveEntry(key)) return null;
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
  ): Promise<number> {
    const entry = this.liveEntry(key);
    if (!entry || entry.value !== token) return 0;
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

afterAll(() => {
  setSharedRedisForTests(undefined);
});

describe("QT-69 relayer spend ledger review fixes", () => {
  it("charges omitted-scope (EAS) spend and reservations to the default per-org bucket", async () => {
    const guard = new RelayerGuard({
      minBalanceEth: null,
      dailySpendCapEth: null,
      perOrgDailySpendCapEth: 0.1,
      maxBaseFeeGwei: null,
    });
    // EAS records spend without a scope; it must land in the same default
    // bucket that the unscoped per-org check evaluates.
    guard.recordSpend(eth(0.11), 2, Date.now());
    expect(guard.spendLast24h(Date.now(), "unscoped")).toBeCloseTo(0.11, 6);
    // Global aggregation stays separate and still includes it.
    expect(guard.spendLast24h()).toBeCloseTo(0.11, 6);

    const check = (scope?: string) =>
      guard.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
        scope,
      });

    await expect(check()).rejects.toThrow(/per-org cap/);
    await expect(check("unscoped")).rejects.toThrow(/per-org cap/);
    await expect(check("org:b")).resolves.toBeUndefined();

    // Reservations without a scope are held in the same bucket too.
    const reserving = new RelayerGuard({
      minBalanceEth: null,
      dailySpendCapEth: null,
      perOrgDailySpendCapEth: 0.1,
      maxBaseFeeGwei: null,
    });
    reserving.reserveSpend(eth(0.1));
    expect(reserving.reservedSpendWei("unscoped")).toBe(eth(0.1));
    await expect(
      reserving.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
      }),
    ).rejects.toThrow(/per-org cap/);
    await expect(
      reserving.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
        scope: "org:b",
      }),
    ).resolves.toBeUndefined();
    reserving.releaseReservation(eth(0.1));
    expect(reserving.reservedSpendWei("unscoped")).toBe(0n);
  });

  it("normalizes omitted scopes when persisting and hydrating spend", async () => {
    const appended: SpendEntry[] = [];
    const persistence: RelayerSpendPersistence = {
      async load() {
        // Legacy/remote entry without a scope field.
        return [{ gasWei: eth(0.11), baseFeePerGasGwei: 2, timestamp: Date.now() - 1_000 }];
      },
      async append(entry) {
        appended.push(entry);
      },
    };
    const config = {
      minBalanceEth: null,
      dailySpendCapEth: null,
      perOrgDailySpendCapEth: 0.1,
      maxBaseFeeGwei: null,
    };
    const writer = new RelayerGuard(config, persistence);
    await writer.recordSpendDurable(eth(0.02), 2);
    expect(appended[0]?.scope).toBe("unscoped");

    // A fresh replica hydrating the legacy unscoped entry enforces the cap.
    const restored = new RelayerGuard(config, persistence);
    await restored.hydrateSpend();
    expect(restored.spendLast24h(Date.now(), "unscoped")).toBeCloseTo(0.11, 6);
    await expect(
      restored.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
      }),
    ).rejects.toThrow(/per-org cap/);
  });

  it("dedupes hydrated receipts by transaction hash, preserving distinct same-timestamp receipts", async () => {
    const ts = Date.now() - 5_000;
    const local: SpendEntry = {
      gasWei: eth(0.3),
      baseFeePerGasGwei: 2,
      timestamp: ts,
      scope: "org:a",
      txHash: txHash(1),
    };
    const remote: SpendEntry[] = [
      local,
      // Same millisecond, gas and scope, different transaction.
      { gasWei: eth(0.3), baseFeePerGasGwei: 2, timestamp: ts, scope: "org:a", txHash: txHash(2) },
    ];
    const persistence: RelayerSpendPersistence = {
      async load() {
        return remote;
      },
      async append() {},
    };
    const guard = new RelayerGuard(
      { minBalanceEth: null, dailySpendCapEth: 1, perOrgDailySpendCapEth: null, maxBaseFeeGwei: null },
      persistence,
    );
    guard.recordSpend(local.gasWei, 2, ts, "org:a", local.txHash);
    await guard.hydrateSpend();
    // tx 1 is already known (not double counted); tx 2 is distinct and kept.
    expect(guard.spendLast24h(Date.now(), "org:a")).toBeCloseTo(0.6, 6);
  });

  it("stores the shared ledger in a time-scored sorted set that keeps every receipt in the window", async () => {
    const redis = new FakeRedis();
    setSharedRedisForTests(redis as unknown as Redis);
    const persistence = createRedisSpendPersistence();
    expect(persistence).not.toBeNull();

    const base = Date.now() - 60_000;
    const count = 1_200;
    for (let i = 0; i < count; i += 1) {
      await persistence!.append({
        gasWei: 1_000_000_000_000n,
        baseFeePerGasGwei: 2,
        timestamp: base + i,
        scope: i % 2 === 0 ? "org:a" : "org:b",
        txHash: txHash(i + 1),
      });
    }
    // More than 1,000 receipts inside 24 h: nothing is evicted by count.
    expect(redis.zsets.get(SPEND_KEY)?.size).toBe(count);
    const loaded = await persistence!.load(base + count);
    expect(loaded).toHaveLength(count);
    expect(loaded.filter((entry) => entry.scope === "org:a")).toHaveLength(600);

    // Time pruning: appending a receipt one day later drops the old window.
    const later = base + DAY_MS + 10_000;
    await persistence!.append({
      gasWei: 1_000_000_000_000n,
      baseFeePerGasGwei: 2,
      timestamp: later,
      scope: "org:a",
      txHash: txHash(9_999),
    });
    const remaining = await persistence!.load(later);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.txHash).toBe(txHash(9_999));
    expect(redis.zsets.get(SPEND_KEY)?.size).toBe(1);
  });

  it("persists pending holds across replicas/restarts and reconciles them by transaction identity", async () => {
    const redis = new FakeRedis();
    setSharedRedisForTests(redis as unknown as Redis);
    const persistence = createRedisSpendPersistence();
    expect(persistence).not.toBeNull();
    const config = {
      minBalanceEth: null,
      dailySpendCapEth: 0.015,
      perOrgDailySpendCapEth: 0.01,
      maxBaseFeeGwei: null,
    };
    const first = new RelayerGuard(config, persistence);
    const hold = await first.reserveSpendDurable(eth(0.01), "org:a");
    expect(redis.hashes.get("qtrust:relayer:holds:v1")?.size).toBe(1);

    const check = (guard: RelayerGuard, scope: string) =>
      guard.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
        scope,
      });
    const replica = new RelayerGuard(config, persistence);
    await expect(check(replica, "org:a")).rejects.toThrow(/per-org cap/);
    const restarted = new RelayerGuard(config, persistence);
    await expect(check(restarted, "org:b")).resolves.toBeUndefined();

    await hold.bindTx(txHash(1));
    await first.recordSpendDurable(eth(0.0001), 2, Date.now(), "org:a", txHash(2));
    const wrongReceipt = new RelayerGuard(config, persistence);
    await wrongReceipt.hydrateSpend();
    expect((await persistence!.loadPendingHolds!(Date.now())).map((entry) => entry.id)).toEqual([
      hold.id,
    ]);

    await first.recordSpendDurable(eth(0.0001), 2, Date.now(), "org:a", txHash(1));
    const matched = new RelayerGuard(config, persistence);
    await matched.hydrateSpend();
    expect(await persistence!.loadPendingHolds!(Date.now())).toHaveLength(0);
    await expect(check(matched, "org:a")).resolves.toBeUndefined();
  });

  it("refuses a new replica's reservation and broadcast when Redis reads fail despite an outstanding remote hold", async () => {
    const redis = new FakeRedis();
    setSharedRedisForTests(redis as unknown as Redis);
    const persistence = createRedisSpendPersistence();
    expect(persistence).not.toBeNull();
    const config = {
      minBalanceEth: null,
      dailySpendCapEth: 0.015,
      perOrgDailySpendCapEth: 0.01,
      maxBaseFeeGwei: null,
    };
    const owner = new RelayerGuard(config, persistence);
    await owner.reserveSpendDurable(eth(0.01), "org:a");
    const replica = new RelayerGuard(config, persistence);
    const check = (scope: string) =>
      replica.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
        scope,
      });

    redis.status = "reconnecting";
    await expect(check("org:b")).rejects.toBeInstanceOf(RelayerStorageUnavailableError);
    await expect(check("org:b")).rejects.toMatchObject({
      code: "relayer_storage_unavailable",
    });
    await expect(replica.reserveSpendDurable(eth(0.001), "org:b")).rejects.toMatchObject({
      code: "relayer_storage_unavailable",
    });
    // The failed reservation must not write a second hold.
    expect(redis.hashes.get(PENDING_HOLD_KEY)?.size).toBe(1);

    // Once the authoritative read succeeds, the remote hold blocks the cap.
    redis.status = "ready";
    await expect(check("org:a")).rejects.toThrow(/per-org cap/);
    await expect(check("org:b")).resolves.toBeUndefined();
  });

  it("propagates durable receipt and hold read errors instead of accepting stale local state", async () => {
    const config = {
      minBalanceEth: null,
      dailySpendCapEth: 1,
      perOrgDailySpendCapEth: null,
      maxBaseFeeGwei: null,
    };
    const check = (guard: RelayerGuard) =>
      guard.assertCanBroadcast({
        relayerAddress: ADDR,
        getBalance: async () => eth(1),
        getBaseFeeGwei: async () => null,
      });
    const loadFailure: RelayerSpendPersistence = {
      async load() {
        throw new Error("redis connection refused");
      },
      async append() {},
    };
    const ledgerFailure = new RelayerGuard(config, loadFailure);
    await expect(check(ledgerFailure)).rejects.toBeInstanceOf(RelayerStorageUnavailableError);
    await expect(ledgerFailure.reserveSpendDurable(eth(0.01), "org:a")).rejects.toMatchObject({
      code: "relayer_storage_unavailable",
    });

    const holdFailure: RelayerSpendPersistence = {
      async load() {
        return [];
      },
      async append() {},
      async loadPendingHolds() {
        throw new Error("redis timeout");
      },
      async savePendingHold() {},
      async deletePendingHold() {},
    };
    const holdsGuard = new RelayerGuard(config, holdFailure);
    await expect(check(holdsGuard)).rejects.toBeInstanceOf(RelayerStorageUnavailableError);
    await expect(holdsGuard.reserveSpendDurable(eth(0.01), "org:a")).rejects.toMatchObject({
      code: "relayer_storage_unavailable",
    });
  });

  it("fences duplicate pending signed-request claims across guard instances with owner-safe release and bounded expiry", async () => {
    const redis = new FakeRedis();
    setSharedRedisForTests(redis as unknown as Redis);
    const persistence = createRedisSpendPersistence();
    expect(persistence).not.toBeNull();
    const config = {
      minBalanceEth: null,
      dailySpendCapEth: null,
      perOrgDailySpendCapEth: null,
      maxBaseFeeGwei: null,
    };
    const workerA = new RelayerGuard(config, persistence);
    const workerB = new RelayerGuard(config, persistence);
    const claimA = await workerA.claimPendingSignerNonce(REGISTRY, SIGNER, 0n, "postAuditSigned");
    const claimKey = `${PENDING_NONCE_PREFIX}${REGISTRY}:${SIGNER}:0`;
    const stored = redis.store.get(claimKey);
    expect(stored?.value).toEqual(expect.any(String));
    expect(stored?.expiresAt).toBeGreaterThan(Date.now());
    expect(stored?.expiresAt).toBeLessThanOrEqual(Date.now() + DAY_MS);

    await expect(
      workerB.claimPendingSignerNonce(REGISTRY, SIGNER, 0n, "postAuditSigned"),
    ).rejects.toBeInstanceOf(RelayerNoncePendingError);
    // A genuinely different nonce is not blocked by another pending request.
    const otherNonce = await workerB.claimPendingSignerNonce(
      REGISTRY,
      SIGNER,
      1n,
      "postAuditSigned",
    );
    await otherNonce.release();

    // Confirmation/failure release frees the identity for a later retry.
    await claimA.release();
    expect(redis.store.has(claimKey)).toBe(false);
    const claimB = await workerB.claimPendingSignerNonce(
      REGISTRY,
      SIGNER,
      0n,
      "postAuditSigned",
    );
    expect(redis.store.get(claimKey)?.value).not.toBe(stored?.value);
    await claimB.release();
    expect(redis.store.has(claimKey)).toBe(false);

    // The TTL is the final safety bound if a worker dies without releasing.
    const expiring = await workerA.claimPendingSignerNonce(
      REGISTRY,
      SIGNER,
      0n,
      "postAuditSigned",
    );
    const live = redis.store.get(claimKey);
    expect(live).toBeDefined();
    live!.expiresAt = Date.now() - 1;
    const afterExpiry = await workerB.claimPendingSignerNonce(
      REGISTRY,
      SIGNER,
      0n,
      "postAuditSigned",
    );
    const replacementToken = redis.store.get(claimKey)?.value;
    // A stale owner must not be able to delete the successor's live claim.
    await expiring.release();
    expect(redis.store.get(claimKey)?.value).toBe(replacementToken);
    await afterExpiry.release();
    expect(redis.store.has(claimKey)).toBe(false);
  });

  it("refuses distributed pending claims while Redis is not ready", async () => {
    const redis = new FakeRedis();
    setSharedRedisForTests(redis as unknown as Redis);
    const persistence = createRedisSpendPersistence();
    const worker = new RelayerGuard(
      {
        minBalanceEth: null,
        dailySpendCapEth: null,
        perOrgDailySpendCapEth: null,
        maxBaseFeeGwei: null,
      },
      persistence,
    );
    redis.status = "reconnecting";
    await expect(
      worker.claimPendingSignerNonce(REGISTRY, SIGNER, 0n, "postAuditSigned"),
    ).rejects.toBeInstanceOf(RelayerStorageUnavailableError);
  });
});
