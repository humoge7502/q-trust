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

import type { Address } from "viem";
import { formatEther } from "viem";
import { getSharedRedis, isSharedRedisReady } from "./shared-redis.js";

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
}

const SPEND_REDIS_KEY = "qtrust:relayer:spend:v2";

export function createRedisSpendPersistence(): RelayerSpendPersistence | null {
  const redis = getSharedRedis();
  if (!redis) return null;
  return {
    async load(timestamp = Date.now()): Promise<SpendEntry[]> {
      if (!isSharedRedisReady(redis)) return [];
      const raw = await redis.zrangebyscore(SPEND_REDIS_KEY, timestamp - DAY_MS, "+inf");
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
      if (!isSharedRedisReady(redis)) return;
      const payload = JSON.stringify({
        gasWei: entry.gasWei.toString(),
        baseFeePerGasGwei: entry.baseFeePerGasGwei,
        timestamp: entry.timestamp,
        scope: normalizeScope(entry.scope),
        ...(entry.txHash ? { txHash: entry.txHash } : {}),
      });
      // Sorted-set member = receipt payload, score = timestamp. Prune by time,
      // not count, so a busy window cannot evict receipts still in range.
      await redis.zadd(SPEND_REDIS_KEY, entry.timestamp, payload);
      await redis.zremrangebyscore(SPEND_REDIS_KEY, "-inf", `(${entry.timestamp - DAY_MS}`);
      await redis.expire(SPEND_REDIS_KEY, 48 * 60 * 60);
    },
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const GWEI = 10n ** 9n;
const ETH = 10n ** 18n;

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
    } catch {
      return;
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
  }

  /** Estimated per-transaction gas hold (QT-03): reserved before broadcast. */
  private reservedWei = 0n;
  private readonly reservedByScope = new Map<string, bigint>();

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

  /** Current in-flight reservation in wei (test/diagnostics). */
  reservedSpendWei(scope?: string): bigint {
    return scope === undefined
      ? this.reservedWei
      : (this.reservedByScope.get(normalizeScope(scope)) ?? 0n);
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
    if (hasSpendCaps) {
      // QT-03: hydrate durable spend before checking so a restart or a
      // second replica cannot reset the cap; count in-flight reservations.
      await this.hydrateSpend();
    }
    const now = Date.now();
    if (this.config.dailySpendCapEth !== null) {
      const spent = this.spendLast24h(now) + Number(this.reservedWei) / Number(ETH);
      if (spent >= this.config.dailySpendCapEth) {
        throw new Error(
          `Relayer guard: daily gas spend ${spent.toFixed(6)} ETH reached the ` +
            `${this.config.dailySpendCapEth} ETH cap — broadcasting paused until the window rolls over`,
        );
      }
    }
    if (perOrgCap !== null) {
      const scopedReserved = this.reservedByScope.get(budgetScope) ?? 0n;
      const spent = this.spendLast24h(now, budgetScope) + Number(scopedReserved) / Number(ETH);
      if (spent >= perOrgCap) {
        throw new Error(
          `Relayer guard: daily gas spend for ${budgetScope} (${spent.toFixed(6)} ETH) ` +
            `reached the ${perOrgCap} ETH per-org cap`,
        );
      }
    }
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
