/**
 * Relayer financial guardrails (audit OPS-1).
 *
 * A drained or griefed relayer silently halts every attestation; a gas-price
 * spike can burn the relay budget in minutes. These guardrails make the
 * failure loud instead of silent:
 *
 *  1. Minimum-balance circuit breaker — broadcast is refused when the
 *     relayer's native balance falls below QTRUST_RELAYER_MIN_BALANCE_ETH.
 *  2. Daily gas spend cap — after QTRUST_RELAYER_DAILY_SPEND_CAP_ETH of gas
 *     is spent in the trailing 24 h, broadcast is refused until the window
 *     rolls over. Per-day caps are approximate: spend accrues from receipts
 *     that report gasUsed * effectiveGasPrice. A trailing-24h per-org cap
 *     (QTRUST_RELAYER_DAILY_SPEND_CAP_PER_ORG_ETH) prevents one tenant from
 *     consuming the whole shared relayer budget.
 *  3. EIP-1559 fee ceiling — broadcast is refused when baseFee exceeds
 *     QTRUST_RELAYER_MAX_BASE_FEE_GWEI, instead of bidding into a spike.
 *
 * All thresholds are optional in local development; when unset the
 * corresponding guard is disabled so local anvil development is unaffected by
 * default. In production, when QTRUST_RELAYER_PRIVATE_KEY is set, runtime
 * configuration validation requires all four thresholds.
 */

import { randomUUID } from "node:crypto";
import type { Address } from "viem";
import { formatEther } from "viem";
import {
  configuredSharedRedisUrl,
  getSharedRedis,
  isSharedRedisReady,
} from "./shared-redis.js";
import {
  RelayerNoncePendingError,
  RelayerStorageUnavailableError,
} from "./relayer-queue.js";

export interface RelayerFinancialConfig {
  /** Minimum relayer balance in ETH below which broadcasting stops. */
  minBalanceEth: number | null;
  /** Maximum gas spend allowed per rolling 24 h window, in ETH. */
  dailySpendCapEth: number | null;
  /** Maximum gas spend allowed for one tenant/org in the same window, in ETH. */
  perOrgDailySpendCapEth?: number | null;
  /** Maximum acceptable base fee in Gwei; higher means refuse to bid. */
  maxBaseFeeGwei: number | null;
}

export interface RelayerFinancialSnapshot {
  address: Address | null;
  balanceEth: number | null;
  spendLast24hEth: number;
  spendWindowResetsInMs: number;
  config: RelayerFinancialConfig;
}

export type SpendEntry = {
  gasWei: bigint;
  baseFeePerGasGwei: number;
  timestamp: number;
  /** Tenant/org bucket charged for this transaction. */
  scope?: string;
  /** Transaction identity used to deduplicate hydrated receipts. */
  txHash?: string;
};

/** A pending broadcast budget hold persisted in shared Redis. */
export interface PendingSpendHold {
  id: string;
  gasWei: bigint;
  scope: string;
  createdAt: number;
  expiresAt: number;
  txHash?: string;
}

/** Release/bind handle for a durable pending spend hold. */
export interface PendingSpendHoldHandle {
  readonly id: string;
  /** Attach the broadcast transaction hash for receipt reconciliation. */
  bindTx(txHash: string): Promise<void>;
  /** Delete the hold after receipt settlement or a pre-broadcast failure. */
  release(): Promise<void>;
}

/** Budget bucket for spend recorded without an org/tenant scope. */
export const DEFAULT_SPEND_SCOPE = "unscoped";

/** Normalize an omitted scope to the shared default bucket (QT-69 review). */
function normalizeScope(scope?: string): string {
  return typeof scope === "string" && scope.length > 0 ? scope : DEFAULT_SPEND_SCOPE;
}

/**
 * Receipt identity for spend dedupe: the transaction hash when known (two
 * distinct receipts can share a millisecond, gas cost and scope), falling
 * back to the legacy composite key for scope-only/legacy entries.
 */
function spendIdentity(entry: SpendEntry): string {
  if (typeof entry.txHash === "string" && entry.txHash.length > 0) {
    return `tx:${entry.txHash.toLowerCase()}`;
  }
  return `${entry.timestamp}:${entry.gasWei.toString()}:${normalizeScope(entry.scope)}`;
}

/**
 * QT-03: durable spend ledger. The old guard kept spend in process memory,
 * so a restart or a second replica reset the daily cap and allowed budget
 * overrun. When shared Redis is configured, entries persist in a bounded
 * sorted set (score = timestamp, pruned by the trailing 24 h window) shared
 * across instances; the in-memory array remains the fallback for local dev.
 *
 * QT-69 review: the ledger used to be a 1,000-entry list, so a busy 24 h
 * window silently dropped older receipts from hydrated totals. A time-bound
 * sorted set keeps every receipt inside the window regardless of volume.
 * The legacy list key (`qtrust:relayer:spend`) is ignored and left to expire;
 * this revision writes `qtrust:relayer:spend:v2`.
 */
export interface RelayerSpendPersistence {
  load(timestamp?: number): Promise<SpendEntry[]>;
  append(entry: SpendEntry): Promise<void>;
  loadPendingHolds?(timestamp?: number): Promise<PendingSpendHold[]>;
  savePendingHold?(hold: PendingSpendHold): Promise<void>;
  deletePendingHold?(id: string): Promise<void>;
  /**
   * Atomically claim an unconfirmed signed request identity. Returns true only
   * for the caller that owns the new token-bound claim. The implementation
   * must refuse to overwrite an existing live claim and bound the retention
   * by `ttlMs`.
   */
  claimPendingNonce?(key: string, token: string, ttlMs: number): Promise<boolean>;
  /** Compare-and-delete a pending claim owned by `token` (best effort). */
  releasePendingNonce?(key: string, token: string): Promise<void>;
}

const SPEND_REDIS_KEY = "qtrust:relayer:spend:v2";
const PENDING_HOLD_REDIS_KEY = "qtrust:relayer:holds:v1";
const PENDING_NONCE_REDIS_PREFIX = "qtrust:relayer:pending-nonce:";
const RELEASE_PENDING_NONCE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then " +
  "return redis.call('del', KEYS[1]) else return 0 end";
const REDIS_COMMAND_TIMEOUT_MS = 5_000;

function withStorageDeadline<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  void promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new RelayerStorageUnavailableError(message)),
        Math.max(1, timeoutMs),
      );
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function runStorageCommand<T>(operation: () => Promise<T>, message: string): Promise<T> {
  try {
    return await withStorageDeadline(operation(), REDIS_COMMAND_TIMEOUT_MS, message);
  } catch (err) {
    if (err instanceof RelayerStorageUnavailableError) throw err;
    throw new RelayerStorageUnavailableError(message);
  }
}

function unavailablePersistence(): RelayerSpendPersistence {
  const unavailable = async (): Promise<never> => {
    throw new RelayerStorageUnavailableError(
      "Relayer shared storage is configured but unavailable; refusing to broadcast",
    );
  };
  return {
    load: unavailable,
    append: unavailable,
    loadPendingHolds: unavailable,
    savePendingHold: unavailable,
    deletePendingHold: unavailable,
    claimPendingNonce: unavailable,
    releasePendingNonce: unavailable,
  };
}

export function createRedisSpendPersistence(): RelayerSpendPersistence | null {
  const redis = getSharedRedis();
  if (!redis) {
    // Redis was explicitly configured but its client could not be created.
    // Returning null here would silently select process-local state.
    return configuredSharedRedisUrl() !== null ? unavailablePersistence() : null;
  }
  return {
    async load(timestamp = Date.now()): Promise<SpendEntry[]> {
      if (!isSharedRedisReady(redis)) {
        throw new RelayerStorageUnavailableError(
          "Relayer spend storage is not ready; refusing to trust process-local spend",
        );
      }
      const raw = await runStorageCommand(
        () => redis.zrangebyscore(SPEND_REDIS_KEY, timestamp - DAY_MS, "+inf"),
        "Relayer spend ledger read failed; refusing to broadcast",
      );
      const out: SpendEntry[] = [];
      for (const item of raw) {
        try {
          const p = JSON.parse(item) as {
            gasWei?: string;
            baseFeePerGasGwei?: number;
            timestamp?: number;
            scope?: string;
            txHash?: string;
          };
          if (typeof p.gasWei === "string" && typeof p.timestamp === "number") {
            out.push({
              gasWei: BigInt(p.gasWei),
              baseFeePerGasGwei: typeof p.baseFeePerGasGwei === "number" ? p.baseFeePerGasGwei : 0,
              timestamp: p.timestamp,
              scope: normalizeScope(p.scope),
              ...(typeof p.txHash === "string" && p.txHash.length > 0 ? { txHash: p.txHash } : {}),
            });
          }
        } catch {
          // skip corrupt entries
        }
      }
      return out;
    },
    async append(entry: SpendEntry): Promise<void> {
      if (!isSharedRedisReady(redis)) {
        throw new RelayerStorageUnavailableError("Relayer spend storage is not ready");
      }
      const payload = JSON.stringify({
        gasWei: entry.gasWei.toString(),
        baseFeePerGasGwei: entry.baseFeePerGasGwei,
        timestamp: entry.timestamp,
        scope: normalizeScope(entry.scope),
        ...(entry.txHash ? { txHash: entry.txHash } : {}),
      });
      // Sorted-set member = receipt payload, score = timestamp. Prune by time,
      // not count, so a busy window cannot evict receipts still in range.
      await runStorageCommand(
        () => redis.zadd(SPEND_REDIS_KEY, entry.timestamp, payload),
        "Relayer spend ledger write failed",
      );
      await runStorageCommand(
        () => redis.zremrangebyscore(SPEND_REDIS_KEY, "-inf", `(${entry.timestamp - DAY_MS}`),
        "Relayer spend ledger pruning failed",
      );
      await runStorageCommand(
        () => redis.expire(SPEND_REDIS_KEY, 48 * 60 * 60),
        "Relayer spend ledger expiry update failed",
      );
    },
    async loadPendingHolds(timestamp = Date.now()): Promise<PendingSpendHold[]> {
      if (!isSharedRedisReady(redis)) {
        throw new RelayerStorageUnavailableError(
          "Relayer pending-hold storage is not ready; refusing to trust process-local holds",
        );
      }
      const raw = await runStorageCommand(
        () => redis.hgetall(PENDING_HOLD_REDIS_KEY),
        "Relayer pending-hold read failed; refusing to broadcast",
      );
      const holds: PendingSpendHold[] = [];
      const stale: string[] = [];
      for (const [id, value] of Object.entries(raw ?? {})) {
        try {
          const parsed = JSON.parse(value) as {
            gasWei?: string;
            scope?: string;
            createdAt?: number;
            expiresAt?: number;
            txHash?: string;
          };
          if (
            typeof parsed.gasWei !== "string" ||
            typeof parsed.createdAt !== "number" ||
            typeof parsed.expiresAt !== "number" ||
            parsed.expiresAt <= timestamp ||
            timestamp - parsed.createdAt > DAY_MS
          ) {
            stale.push(id);
            continue;
          }
          holds.push({
            id,
            gasWei: BigInt(parsed.gasWei),
            scope: normalizeScope(parsed.scope),
            createdAt: parsed.createdAt,
            expiresAt: parsed.expiresAt,
            ...(typeof parsed.txHash === "string" && parsed.txHash.length > 0
              ? { txHash: parsed.txHash }
              : {}),
          });
        } catch {
          stale.push(id);
        }
      }
      if (stale.length > 0) {
        await runStorageCommand(
          () => redis.hdel(PENDING_HOLD_REDIS_KEY, ...stale),
          "Relayer pending-hold cleanup failed",
        );
      }
      return holds;
    },
    async savePendingHold(hold: PendingSpendHold): Promise<void> {
      if (!isSharedRedisReady(redis)) {
        throw new RelayerStorageUnavailableError("Relayer pending-hold storage is unavailable");
      }
      const payload = JSON.stringify({
        gasWei: hold.gasWei.toString(),
        scope: normalizeScope(hold.scope),
        createdAt: hold.createdAt,
        expiresAt: hold.expiresAt,
        ...(hold.txHash ? { txHash: hold.txHash } : {}),
      });
      await runStorageCommand(
        () => redis.hset(PENDING_HOLD_REDIS_KEY, hold.id, payload),
        "Relayer pending-hold write failed",
      );
      await runStorageCommand(
        () => redis.expire(PENDING_HOLD_REDIS_KEY, Math.ceil(DAY_MS / 1_000)),
        "Relayer pending-hold expiry update failed",
      );
    },
    async deletePendingHold(id: string): Promise<void> {
      if (!isSharedRedisReady(redis)) return;
      await runStorageCommand(
        () => redis.hdel(PENDING_HOLD_REDIS_KEY, id),
        "Relayer pending-hold delete failed",
      );
    },
    async claimPendingNonce(key: string, token: string, ttlMs: number): Promise<boolean> {
      if (!isSharedRedisReady(redis)) {
        throw new RelayerStorageUnavailableError(
          "Relayer pending-nonce storage is not ready; refusing to submit a signed request",
        );
      }
      const result = await runStorageCommand(
        () =>
          redis.set(
            `${PENDING_NONCE_REDIS_PREFIX}${key}`,
            token,
            "PX",
            ttlMs,
            "NX",
          ),
        "Relayer pending-nonce claim failed; refusing to submit a signed request",
      );
      return result === "OK";
    },
    async releasePendingNonce(key: string, token: string): Promise<void> {
      if (!isSharedRedisReady(redis)) return;
      await runStorageCommand(
        () =>
          redis.eval(
            RELEASE_PENDING_NONCE_SCRIPT,
            1,
            `${PENDING_NONCE_REDIS_PREFIX}${key}`,
            token,
          ),
        "Relayer pending-nonce release failed",
      );
    },
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PENDING_NONCE_CLAIM_TTL_MS = DAY_MS;
const GWEI = 10n ** 9n;
const ETH = 10n ** 18n;
/** Process-local fallback only when no durable relayer persistence is configured. */
const localPendingSignerNonces = new Set<string>();

function num(env: string | undefined): number | null {
  if (!env || !env.trim()) return null;
  const v = Number(env);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function relayerFinancialConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): RelayerFinancialConfig {
  return {
    minBalanceEth: num(env.QTRUST_RELAYER_MIN_BALANCE_ETH),
    dailySpendCapEth: num(env.QTRUST_RELAYER_DAILY_SPEND_CAP_ETH),
    perOrgDailySpendCapEth: num(env.QTRUST_RELAYER_DAILY_SPEND_CAP_PER_ORG_ETH),
    maxBaseFeeGwei: num(env.QTRUST_RELAYER_MAX_BASE_FEE_GWEI),
  };
}

/** Tracks relayer spend and enforces the configured guardrails. */
export class RelayerGuard {
  private readonly spend: SpendEntry[] = [];
  private readonly config: RelayerFinancialConfig;
  private readonly persistence: RelayerSpendPersistence | null;

  constructor(config: RelayerFinancialConfig, persistence: RelayerSpendPersistence | null = null) {
    this.config = config;
    this.persistence = persistence;
  }

  /** Record gas actually spent for a mined transaction. */
  recordSpend(
    gasUsedWei: bigint,
    baseFeePerGasGwei: number,
    timestamp = Date.now(),
    scope?: string,
    txHash?: string,
  ): void {
    this.prune(timestamp);
    this.spend.push({
      gasWei: gasUsedWei,
      baseFeePerGasGwei,
      timestamp,
      scope: normalizeScope(scope),
      ...(txHash ? { txHash } : {}),
    });
  }

  /** QT-03: record spend durably (shared Redis) as well as in memory. */
  async recordSpendDurable(
    gasUsedWei: bigint,
    baseFeePerGasGwei: number,
    timestamp = Date.now(),
    scope?: string,
    txHash?: string,
  ): Promise<void> {
    this.recordSpend(gasUsedWei, baseFeePerGasGwei, timestamp, scope, txHash);
    if (!this.persistence) return;
    try {
      await this.persistence.append({
        gasWei: gasUsedWei,
        baseFeePerGasGwei,
        timestamp,
        scope: normalizeScope(scope),
        ...(txHash ? { txHash } : {}),
      });
    } catch {
      // Memory record already registered; a persistence outage must not
      // hide the spend locally.
    }
  }

  /** Merge durable spend records from other replicas/restarts (QT-03). */
  async hydrateSpend(timestamp = Date.now()): Promise<void> {
    if (!this.persistence) return;
    let remote: SpendEntry[] = [];
    try {
      remote = await this.persistence.load(timestamp);
    } catch (err) {
      throw this.authoritativeStorageError(
        err,
        "Relayer spend ledger read failed; refusing to broadcast",
      );
    }
    const known = new Set(this.spend.map((e) => spendIdentity(e)));
    for (const entry of remote) {
      if (timestamp - entry.timestamp > DAY_MS) continue;
      const normalized: SpendEntry = { ...entry, scope: normalizeScope(entry.scope) };
      const key = spendIdentity(normalized);
      if (!known.has(key)) {
        this.spend.push(normalized);
        known.add(key);
      }
    }
    this.spend.sort((a, b) => a.timestamp - b.timestamp);
    this.prune(timestamp);
    await this.hydratePendingHolds(timestamp, remote);
  }

  /** Estimated per-transaction gas hold (QT-03): reserved before broadcast. */
  private reservedWei = 0n;
  private readonly reservedByScope = new Map<string, bigint>();
  /** Durable in-flight holds loaded from / written to shared Redis. */
  private readonly pendingHolds = new Map<string, PendingSpendHold>();

  /** Whether this guard was configured with shared relayer persistence. */
  usesDurablePersistence(): boolean {
    return this.persistence !== null;
  }

  /** Whether the configured persistence supports distributed pending holds. */
  supportsDurableHolds(): boolean {
    const persistence = this.persistence;
    return Boolean(
      typeof persistence?.loadPendingHolds === "function" &&
        typeof persistence.savePendingHold === "function" &&
        typeof persistence.deletePendingHold === "function",
    );
  }

  reserveSpend(estimatedWei: bigint, scope?: string): void {
    const bucket = normalizeScope(scope);
    this.reservedWei += estimatedWei;
    this.reservedByScope.set(bucket, (this.reservedByScope.get(bucket) ?? 0n) + estimatedWei);
  }

  releaseReservation(estimatedWei: bigint, scope?: string): void {
    const bucket = normalizeScope(scope);
    this.reservedWei = this.reservedWei > estimatedWei ? this.reservedWei - estimatedWei : 0n;
    const remaining = (this.reservedByScope.get(bucket) ?? 0n) - estimatedWei;
    if (remaining > 0n) this.reservedByScope.set(bucket, remaining);
    else this.reservedByScope.delete(bucket);
  }

  /**
   * Persist a pending broadcast hold in shared Redis before any transaction is
   * submitted. The hold stays in Redis until receipt settlement (or a
   * pre-broadcast failure), so another replica or a restarted process keeps
   * counting the in-flight reservation toward the global and per-org caps.
   */
  async reserveSpendDurable(
    estimatedWei: bigint,
    scope?: string,
  ): Promise<PendingSpendHoldHandle> {
    const persistence = this.persistence;
    if (!persistence?.savePendingHold || !persistence.deletePendingHold) {
      throw new RelayerStorageUnavailableError(
        "Durable relayer pending-hold storage is not configured",
      );
    }
    const createdAt = Date.now();
    // Refuse a reservation unless the durable ledger and outstanding holds
    // were just read successfully. A new replica must not reserve against
    // stale process-local state during a Redis outage.
    await this.hydrateSpend(createdAt);
    const hold: PendingSpendHold = {
      id: randomUUID(),
      gasWei: estimatedWei,
      scope: normalizeScope(scope),
      createdAt,
      expiresAt: createdAt + DAY_MS,
    };
    try {
      await persistence.savePendingHold(hold);
    } catch (err) {
      throw this.authoritativeStorageError(
        err,
        "Relayer pending-hold write failed; refusing to broadcast",
      );
    }
    this.pendingHolds.set(hold.id, hold);
    let current = hold;
    let released = false;
    return {
      id: hold.id,
      bindTx: async (txHash: string) => {
        if (released) return;
        current = { ...current, txHash };
        this.pendingHolds.set(current.id, current);
        try {
          await persistence.savePendingHold?.(current);
        } catch {
          // The hold remains counted locally and expires via TTL; a receipt
          // write can still settle it before then.
        }
      },
      release: async () => {
        if (released) return;
        released = true;
        this.pendingHolds.delete(hold.id);
        try {
          await persistence.deletePendingHold?.(hold.id);
        } catch {
          // Expiry removes a hold whose delete could not reach Redis.
        }
      },
    };
  }

  /** Current in-flight reservation in wei (test/diagnostics). */
  reservedSpendWei(scope?: string): bigint {
    const normalized = scope === undefined ? undefined : normalizeScope(scope);
    const durable = [...this.pendingHolds.values()].reduce(
      (total, hold) =>
        normalized === undefined || hold.scope === normalized ? total + hold.gasWei : total,
      0n,
    );
    return scope === undefined
      ? this.reservedWei + durable
      : (this.reservedByScope.get(normalized ?? DEFAULT_SPEND_SCOPE) ?? 0n) + durable;
  }

  /** Gas spent (ETH) over the trailing 24 h. */
  spendLast24h(timestamp = Date.now(), scope?: string): number {
    this.prune(timestamp);
    const bucket = scope === undefined ? undefined : normalizeScope(scope);
    return this.spend
      .filter((e) => bucket === undefined || normalizeScope(e.scope) === bucket)
      .reduce((acc, e) => acc + Number(e.gasWei) / Number(ETH), 0);
  }

  /**
   * Gate a broadcast. Throws with a descriptive error when a configured
   * guardrail is violated. `getBalance` and `getBaseFee` are injected for
   * testability.
   */
  async assertCanBroadcast(input: {
    relayerAddress: Address | null;
    getBalance: (addr: Address) => Promise<bigint>;
    getBaseFeeGwei: () => Promise<number | null>;
    /** Tenant/org bucket for the per-org budget. */
    scope?: string;
  }): Promise<void> {
    const { relayerAddress, getBalance, getBaseFeeGwei } = input;
    const budgetScope = normalizeScope(input.scope);

    if (this.config.maxBaseFeeGwei !== null) {
      const baseFee = await getBaseFeeGwei();
      if (baseFee !== null && baseFee > this.config.maxBaseFeeGwei) {
        throw new Error(
          `Relayer guard: base fee ${baseFee.toFixed(2)} Gwei exceeds cap ` +
            `${this.config.maxBaseFeeGwei} Gwei — refusing to bid into a fee spike`,
        );
      }
    }

    if (this.config.minBalanceEth !== null && relayerAddress) {
      const balance = await getBalance(relayerAddress);
      const balanceEth = Number(balance) / Number(ETH);
      if (balanceEth < this.config.minBalanceEth) {
        throw new Error(
          `Relayer guard: balance ${balanceEth.toFixed(6)} ETH is below the ` +
            `${this.config.minBalanceEth} ETH minimum — fund ${relayerAddress}`,
        );
      }
    }

    const perOrgCap = this.config.perOrgDailySpendCapEth ?? null;
    const hasSpendCaps =
      this.config.dailySpendCapEth !== null || perOrgCap !== null;
    if (hasSpendCaps || this.persistence) {
      // QT-03: hydrate durable spend before checking so a restart or a
      // second replica cannot reset the cap; count in-flight reservations.
      // QT-69 review: any configured durable persistence must return an
      // authoritative read, even when no spend caps are enabled, before a
      // broadcast is allowed to proceed.
      await this.hydrateSpend();
    }
    const now = Date.now();
    if (this.config.dailySpendCapEth !== null) {
      const spent = this.spendLast24h(now) + Number(this.reservedSpendWei()) / Number(ETH);
      if (spent >= this.config.dailySpendCapEth) {
        throw new Error(
          `Relayer guard: daily gas spend ${spent.toFixed(6)} ETH reached the ` +
            `${this.config.dailySpendCapEth} ETH cap — broadcasting paused until the window rolls over`,
        );
      }
    }
    if (perOrgCap !== null) {
      const scopedReserved = this.reservedSpendWei(budgetScope);
      const spent = this.spendLast24h(now, budgetScope) + Number(scopedReserved) / Number(ETH);
      if (spent >= perOrgCap) {
        throw new Error(
          `Relayer guard: daily gas spend for ${budgetScope} (${spent.toFixed(6)} ETH) ` +
            `reached the ${perOrgCap} ETH per-org cap`,
        );
      }
    }
  }

  /**
   * QT-69 review: atomically fence an identical unconfirmed signed request
   * across replicas. Durable persistence uses a token-owned, bounded-TTL
   * Redis SET NX claim and compare-and-delete release. Only when no shared
   * persistence is configured does the process-local Set provide the fallback.
   */
  async claimPendingSignerNonce(
    registry: Address,
    signer: Address,
    nonce: bigint,
    operation: string,
  ): Promise<{ release(): Promise<void> }> {
    const key = `${registry.toLowerCase()}:${signer.toLowerCase()}:${nonce.toString()}`;
    const pendingError = () =>
      new RelayerNoncePendingError(
        `Relayer busy: an identical ${operation} request (nonce ${nonce.toString()}) is still pending confirmation; retry later`,
      );
    const persistence = this.persistence;
    if (!persistence) {
      if (localPendingSignerNonces.has(key)) throw pendingError();
      localPendingSignerNonces.add(key);
      let released = false;
      return {
        release: async () => {
          if (released) return;
          released = true;
          localPendingSignerNonces.delete(key);
        },
      };
    }
    if (!persistence.claimPendingNonce || !persistence.releasePendingNonce) {
      throw new RelayerStorageUnavailableError(
        "Relayer pending-nonce claim storage is not configured; refusing to submit",
      );
    }
    const token = randomUUID();
    let claimed: boolean;
    try {
      claimed = await persistence.claimPendingNonce(
        key,
        token,
        PENDING_NONCE_CLAIM_TTL_MS,
      );
    } catch (err) {
      throw this.authoritativeStorageError(
        err,
        "Relayer pending-nonce claim failed; refusing to submit a signed request",
      );
    }
    if (!claimed) throw pendingError();
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        try {
          await persistence.releasePendingNonce?.(key, token);
        } catch {
          // Compare-and-delete is best effort; the bounded TTL is the final
          // release so a failed cleanup can never allow an early duplicate.
        }
      },
    };
  }

  snapshot(relayerAddress: Address | null): RelayerFinancialSnapshot {
    const now = Date.now();
    return {
      address: relayerAddress,
      balanceEth: null, // populated by the caller with live chain state
      spendLast24hEth: this.spendLast24h(now),
      spendWindowResetsInMs:
        this.spend.length > 0 ? Math.max(0, this.spend[0].timestamp + DAY_MS - now) : 0,
      config: this.config,
    };
  }

  private prune(now: number): void {
    while (this.spend.length > 0 && now - this.spend[0].timestamp > DAY_MS) {
      this.spend.shift();
    }
  }

  /**
   * Refresh durable pending holds and reconcile any whose transaction hash is
   * already present in the durable receipt ledger. A crash between receipt
   * persistence and hold deletion therefore cannot leak budget capacity past
   * the hold TTL.
   */
  private async hydratePendingHolds(
    timestamp: number,
    durableSpend: SpendEntry[],
  ): Promise<void> {
    const persistence = this.persistence;
    if (!persistence?.loadPendingHolds) return;
    let remote: PendingSpendHold[];
    try {
      remote = await persistence.loadPendingHolds(timestamp);
    } catch (err) {
      throw this.authoritativeStorageError(
        err,
        "Relayer pending-hold read failed; refusing to broadcast",
      );
    }
    const spendTx = new Set(
      durableSpend
        .map((entry) => entry.txHash?.toLowerCase())
        .filter((tx): tx is string => typeof tx === "string" && tx.length > 0),
    );
    const next = new Map<string, PendingSpendHold>();
    for (const hold of remote) {
      const expired = hold.expiresAt <= timestamp || timestamp - hold.createdAt > DAY_MS;
      const settled =
        typeof hold.txHash === "string" && spendTx.has(hold.txHash.toLowerCase());
      if (expired) continue;
      if (settled) {
        if (persistence.deletePendingHold) {
          try {
            await persistence.deletePendingHold(hold.id);
          } catch {
            // Retried on the next hydration; TTL remains the final bound.
          }
        }
        continue;
      }
      next.set(hold.id, hold);
    }
    this.pendingHolds.clear();
    for (const [id, hold] of next) this.pendingHolds.set(id, hold);
  }

  private authoritativeStorageError(err: unknown, message: string): Error {
    return err instanceof RelayerStorageUnavailableError
      ? err
      : new RelayerStorageUnavailableError(message);
  }
}

/** Estimate the gas cost (wei) of a receipt. */
export function receiptCostWei(receipt: {
  gasUsed: bigint | number | string;
  effectiveGasPrice?: bigint | number | string;
}): bigint {
  // viem receipts carry bigint values, but mocks / RPC variants can surface
  // numbers or hex-strings — coerce explicitly so BigInt math never mixes.
  const gasUsed = BigInt(receipt.gasUsed ?? 0);
  const price = receipt.effectiveGasPrice === undefined ? 0n : BigInt(receipt.effectiveGasPrice);
  return gasUsed * price;
}

/** Format a wei amount as a human-readable ETH string. */
export function weiToEthString(wei: bigint): string {
  return formatEther(wei);
}

/** Gwei (number) to wei (bigint). */
export function gweiToWei(gwei: number): bigint {
  return BigInt(Math.round(gwei)) * GWEI;
}
