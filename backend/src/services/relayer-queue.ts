/**
 * QT-69: bounded, distributed serialization for relayer transactions.
 *
 * Every write from the relayer EOA must be serialized so two replicas cannot
 * read the same pending account nonce. The local promise chain prevents
 * overlap inside one process; a Redis lease (when shared Redis is configured)
 * extends that serialization across replicas. The queue is bounded: callers
 * fail with a retryable busy error instead of growing an unbounded wait line.
 *
 * Lease safety (review follow-up): the lease is not a fixed-TTL token. While
 * the task runs, a heartbeat atomically extends it (compare-and-pexpire) at
 * one third of its TTL. Broadcast paths receive the lease and call
 * `assertHeld()` immediately before submitting; that call atomically proves
 * ownership and extends the TTL, failing closed with
 * `RelayerLeaseLostError` if the lease expired, was stolen, or Redis could no
 * longer renew it. Release is compare-and-delete, so a stale holder can never
 * remove a successor's lease. Receipt polling and receipt-spend reconciliation
 * stay outside this critical section; they then neither hold nor delay the
 * nonce lease.
 */
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import {
  configuredSharedRedisUrl,
  getSharedRedis,
  isProduction,
  isSharedRedisReady,
  warnProcessLocalFallback,
} from "./shared-redis.js";

export class RelayerBusyError extends Error {
  readonly retryAfterSeconds = 1;
  constructor(
    readonly code:
      | "relayer_queue_full"
      | "relayer_queue_timeout"
      | "relayer_lock_unavailable"
      | "relayer_lease_lost",
    message: string,
  ) {
    super(message);
    this.name = "RelayerBusyError";
  }
}

export class RelayerQueueFullError extends RelayerBusyError {
  constructor(readonly maxPending: number) {
    super(
      "relayer_queue_full",
      `Relayer queue is full (${maxPending} pending transaction requests); retry later`,
    );
    this.name = "RelayerQueueFullError";
  }
}

export class RelayerQueueTimeoutError extends RelayerBusyError {
  constructor(message = "Timed out waiting for the relayer transaction queue") {
    super("relayer_queue_timeout", message);
    this.name = "RelayerQueueTimeoutError";
  }
}

export class RelayerLockUnavailableError extends RelayerBusyError {
  constructor(message = "Relayer nonce coordination lock is unavailable") {
    super("relayer_lock_unavailable", message);
    this.name = "RelayerLockUnavailableError";
  }
}

export class RelayerLeaseLostError extends RelayerBusyError {
  constructor(
    message = "Relayer nonce lease was lost before broadcast; no transaction was submitted, retry later",
  ) {
    super("relayer_lease_lost", message);
    this.name = "RelayerLeaseLostError";
  }
}

export class RelayerReceiptTimeoutError extends Error {
  readonly code = "relayer_receipt_timeout";
  constructor(readonly txHash: `0x${string}`) {
    super(
      `Relayer transaction ${txHash} was broadcast but is not yet confirmed; ` +
        "receipt reconciliation continues in the background",
    );
    this.name = "RelayerReceiptTimeoutError";
  }
}

export interface RelayerSerialQueueOptions {
  maxPending?: number;
  waitTimeoutMs?: number;
  lockKey?: string;
  lockTtlMs?: number;
  lockRetryMs?: number;
  /**
   * Test seam. `undefined` uses the shared Redis client; `null` forces the
   * process-local queue without consulting Redis.
   */
  redis?: Redis | null;
}

const DEFAULT_MAX_PENDING = 32;
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const DEFAULT_LOCK_KEY = "qtrust:relayer:nonce:lock";
const DEFAULT_LOCK_TTL_MS = 60_000;
const DEFAULT_LOCK_RETRY_MS = 50;
const RENEW_LEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then " +
  "redis.call('pexpire', KEYS[1], ARGV[2]) return 1 else return 0 end";
const RELEASE_LEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then " +
  "return redis.call('del', KEYS[1]) else return 0 end";

/**
 * A token-owned lease. `assertHeld()` is the fence a broadcast path must pass
 * immediately before sending; it both re-proves ownership and extends the TTL.
 */
export interface RelayerLease {
  readonly key: string;
  readonly ttlMs: number;
  /** Local view of ownership; false after any failed renewal or ownership loss. */
  isHeld(): boolean;
  /** Atomically extend the lease only if this holder still owns it. */
  renew(): Promise<boolean>;
  /** Throw RelayerLeaseLostError unless this holder still owns the lease. */
  assertHeld(): Promise<void>;
}

class HeldRelayerLease implements RelayerLease {
  private held = true;
  private released = false;

  constructor(
    private readonly redis: Redis,
    readonly key: string,
    private readonly token: string,
    readonly ttlMs: number,
  ) {}

  isHeld(): boolean {
    return this.held && !this.released;
  }

  get isReleased(): boolean {
    return this.released;
  }

  async renew(): Promise<boolean> {
    if (this.released || !this.held) return false;
    try {
      const renewed = await this.redis.eval(
        RENEW_LEASE_SCRIPT,
        1,
        this.key,
        this.token,
        this.ttlMs,
      );
      this.held = Number(renewed) === 1;
    } catch {
      // An un-renewable lease is treated as lost: the holder must not submit.
      this.held = false;
    }
    return this.held;
  }

  async assertHeld(): Promise<void> {
    if (!this.held) throw new RelayerLeaseLostError();
    const renewed = await this.renew();
    if (!renewed) throw new RelayerLeaseLostError();
  }

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.held = false;
    try {
      // Compare-and-delete: a stale holder must not release a successor's lease.
      await this.redis.eval(RELEASE_LEASE_SCRIPT, 1, this.key, this.token);
    } catch {
      // The lease expires by itself; never turn a completed write into a
      // failure because the lock-release round trip failed.
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

async function waitWithTimeout(
  promise: Promise<void>,
  timeoutMs: number,
  message: string,
): Promise<void> {
  if (timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new RelayerQueueTimeoutError(message)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class RelayerSerialQueue {
  private readonly maxPending: number;
  private readonly waitTimeoutMs: number;
  private readonly lockKey: string;
  private readonly lockTtlMs: number;
  private readonly lockRetryMs: number;
  private readonly redisOverride: Redis | null | undefined;
  private readonly processLocalLease: RelayerLease = {
    key: "",
    ttlMs: 0,
    isHeld: () => true,
    renew: async () => true,
    assertHeld: async () => undefined,
  };
  private pending = 0;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: RelayerSerialQueueOptions = {}) {
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    this.lockKey = options.lockKey ?? DEFAULT_LOCK_KEY;
    this.lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
    this.lockRetryMs = options.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS;
    this.redisOverride = options.redis;
  }

  async run<T>(task: (lease: RelayerLease) => Promise<T>): Promise<T> {
    if (this.pending >= this.maxPending) {
      throw new RelayerQueueFullError(this.maxPending);
    }
    this.pending += 1;
    const previous = this.tail;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tail = previous.then(
      () => gate,
      () => gate,
    );
    let lease: HeldRelayerLease | null = null;
    let renewalTimer: ReturnType<typeof setInterval> | undefined;
    let renewalInFlight: Promise<void> | null = null;
    try {
      await waitWithTimeout(previous, this.waitTimeoutMs, "Timed out waiting for the relayer queue");
      lease = await this.acquireLease();
      if (lease) {
        const heldLease = lease;
        let renewing = false;
        renewalTimer = setInterval(() => {
          if (renewing || heldLease.isReleased) return;
          renewing = true;
          renewalInFlight = heldLease
            .renew()
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              renewing = false;
              renewalInFlight = null;
            });
        }, this.renewalIntervalMs());
        renewalTimer.unref?.();
      }
      return await task(lease ?? this.processLocalLease);
    } finally {
      if (renewalTimer) clearInterval(renewalTimer);
      if (renewalInFlight) await renewalInFlight;
      if (lease) await lease.release();
      release();
      this.pending -= 1;
    }
  }

  private renewalIntervalMs(): number {
    return Math.max(10, Math.min(60_000, Math.floor(this.lockTtlMs / 3)));
  }

  private resolveRedis(): { redis: Redis | null; shared: boolean } {
    if (this.redisOverride !== undefined) {
      return { redis: this.redisOverride, shared: false };
    }
    return { redis: getSharedRedis(), shared: true };
  }

  private async acquireLease(): Promise<HeldRelayerLease | null> {
    const { redis, shared } = this.resolveRedis();
    if (!redis) {
      if (shared && (configuredSharedRedisUrl() !== null || isProduction())) {
        throw new RelayerLockUnavailableError(
          "Shared Redis is required for relayer nonce coordination in production",
        );
      }
      warnProcessLocalFallback("Relayer nonce coordination");
      return null;
    }
    if (!isSharedRedisReady(redis)) {
      if (shared && (configuredSharedRedisUrl() !== null || isProduction())) {
        throw new RelayerLockUnavailableError();
      }
      warnProcessLocalFallback("Relayer nonce coordination");
      return null;
    }
    const token = randomUUID();
    const deadline = Date.now() + this.waitTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const result = await redis.set(
          this.lockKey,
          token,
          "PX",
          this.lockTtlMs,
          "NX",
        );
        if (result === "OK") {
          return new HeldRelayerLease(redis, this.lockKey, token, this.lockTtlMs);
        }
      } catch {
        throw new RelayerLockUnavailableError();
      }
      await delay(this.lockRetryMs);
    }
    throw new RelayerQueueTimeoutError("Timed out waiting for the distributed relayer nonce lock");
  }
}
