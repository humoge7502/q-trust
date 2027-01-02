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
      | "relayer_lease_lost"
      | "relayer_storage_unavailable"
      | "relayer_nonce_pending",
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

/**
 * QT-69 review: shared relayer state (spend, holds, or pending signed-request
 * claims) could not be read/written authoritatively. Refuse the operation
 * rather than falling back to process-local state that could exceed a
 * cross-replica cap or allow an identical signed request to be submitted
 * twice.
 */
export class RelayerStorageUnavailableError extends RelayerBusyError {
  constructor(
    message = "Relayer storage is unavailable; refusing to broadcast until authoritative state can be read",
  ) {
    super("relayer_storage_unavailable", message);
    this.name = "RelayerStorageUnavailableError";
  }
}

/**
 * QT-69 review: a signed EIP-712 request whose identical `(registry, signer,
 * nonce)` transaction is still awaiting its receipt must not be broadcast a
 * second time while the on-chain nonce is unchanged.
 */
export class RelayerNoncePendingError extends RelayerBusyError {
  constructor(message = "An identical signed transaction is already pending confirmation; retry later") {
    super("relayer_nonce_pending", message);
    this.name = "RelayerNoncePendingError";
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
   * Maximum time any single Redis command may wait for its reply. A command
   * whose reply is delayed beyond this is abandoned: acquisition fails closed
   * (and compare-and-deletes a late token), renewal marks the lease lost, and
   * release stops waiting so the local slot is freed.
   */
  commandTimeoutMs?: number;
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
const DEFAULT_COMMAND_TIMEOUT_MS = 5_000;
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
  /**
   * Conservative local deadline for this holder's ownership, measured from
   * the START of the command that proved ownership (SET or renewal) — never
   * from its reply. Redis may have expired the key before a delayed reply
   * arrived.
   */
  private validUntilMs: number;

  constructor(
    private readonly redis: Redis,
    readonly key: string,
    private readonly token: string,
    readonly ttlMs: number,
    startedAtMs: number,
    private readonly commandTimeoutMs: number,
  ) {
    this.validUntilMs = startedAtMs + ttlMs;
  }

  isHeld(): boolean {
    return this.held && !this.released && Date.now() < this.validUntilMs;
  }

  get isReleased(): boolean {
    return this.released;
  }

  async renew(): Promise<boolean> {
    if (this.released || !this.held) return false;
    const startedAt = Date.now();
    // No renewal can prove ownership past the deadline of the previous proof;
    // if that already elapsed the lease is lost (fail closed).
    if (startedAt >= this.validUntilMs) {
      this.held = false;
      return false;
    }
    try {
      const renewed = await withDeadline(
        this.redis.eval(RENEW_LEASE_SCRIPT, 1, this.key, this.token, this.ttlMs),
        this.commandTimeoutMs,
        "Relayer lease renewal timed out",
      );
      if (Number(renewed) !== 1) {
        this.held = false;
        return false;
      }
      const deadline = startedAt + this.ttlMs;
      // Reject a delayed reply: the TTL it was proving may already have
      // elapsed, and another replica may own the key when it lands. Also
      // never restore a lease that was released or failed while awaiting.
      if (this.released || !this.held || Date.now() >= deadline) {
        if (!this.released) this.held = false;
        return false;
      }
      this.validUntilMs = Math.max(this.validUntilMs, deadline);
      return true;
    } catch {
      // An un-renewable (or timed-out) lease is treated as lost: the holder
      // must not submit.
      this.held = false;
      return false;
    }
  }

  async assertHeld(): Promise<void> {
    if (!this.isHeld()) throw new RelayerLeaseLostError();
    const renewed = await this.renew();
    if (!renewed) throw new RelayerLeaseLostError();
  }

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.held = false;
    // Compare-and-delete: a stale holder must not release a successor's lease.
    // Cleanup stops waiting at its deadline — Redis TTL expires the key.
    await releaseLeaseToken(this.redis, this.key, this.token, this.commandTimeoutMs);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Bound a single Redis command's reply wait. A command that has not answered
 * by the deadline is abandoned (its late reply is ignored) so a stalled
 * connection cannot pin a local queue slot forever.
 */
function withDeadline<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  // A late success or rejection after the deadline must not become an
  // unhandled rejection.
  void promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new RelayerLockUnavailableError(message)), Math.max(1, timeoutMs));
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** Compare-and-delete a token, bounded by `timeoutMs`; failures are ignored. */
async function releaseLeaseToken(
  redis: Redis,
  key: string,
  token: string,
  timeoutMs: number,
): Promise<void> {
  try {
    await withDeadline(
      redis.eval(RELEASE_LEASE_SCRIPT, 1, key, token),
      timeoutMs,
      "Relayer lease release timed out",
    );
  } catch {
    // The lease expires by itself; never turn a completed write into a
    // failure because the lock-release round trip failed or stalled.
  }
}

interface SlotWaiter {
  grant: () => void;
}

export class RelayerSerialQueue {
  private readonly maxPending: number;
  private readonly waitTimeoutMs: number;
  private readonly lockKey: string;
  private readonly lockTtlMs: number;
  private readonly lockRetryMs: number;
  private readonly commandTimeoutMs: number;
  private readonly redisOverride: Redis | null | undefined;
  private readonly processLocalLease: RelayerLease = {
    key: "",
    ttlMs: 0,
    isHeld: () => true,
    renew: async () => true,
    assertHeld: async () => undefined,
  };
  private pending = 0;
  private active = false;
  private readonly waiters: SlotWaiter[] = [];

  constructor(options: RelayerSerialQueueOptions = {}) {
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    this.lockKey = options.lockKey ?? DEFAULT_LOCK_KEY;
    this.lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
    this.lockRetryMs = options.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS;
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.redisOverride = options.redis;
  }

  async run<T>(task: (lease: RelayerLease) => Promise<T>): Promise<T> {
    if (this.pending >= this.maxPending) {
      throw new RelayerQueueFullError(this.maxPending);
    }
    this.pending += 1;
    try {
      await this.acquireSlot();
    } catch (err) {
      // Timed-out waiter was already removed from the retained list.
      this.pending -= 1;
      throw err;
    }
    let lease: HeldRelayerLease | null = null;
    let renewalTimer: ReturnType<typeof setInterval> | undefined;
    const renewalState: { inFlight: Promise<void> | null } = { inFlight: null };
    try {
      lease = await this.acquireLease();
      if (lease) {
        const heldLease = lease;
        let renewing = false;
        renewalTimer = setInterval(() => {
          if (renewing || heldLease.isReleased) return;
          renewing = true;
          renewalState.inFlight = heldLease
            .renew()
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              renewing = false;
              renewalState.inFlight = null;
            });
        }, this.renewalIntervalMs());
        renewalTimer.unref?.();
      }
      return await task(lease ?? this.processLocalLease);
    } finally {
      if (renewalTimer) clearInterval(renewalTimer);
      if (renewalState.inFlight) await renewalState.inFlight;
      if (lease) await lease.release();
      this.releaseSlot();
      this.pending -= 1;
    }
  }

  /** Callers currently queued for a slot (diagnostics/tests). */
  waitingCount(): number {
    return this.waiters.length;
  }

  /**
   * FIFO slot handoff with removable waiters. A timed-out waiter is spliced
   * out of the list, so `maxPending` bounds retained queue state; only the
   * head waiter is granted, so later callers never overtake the active task.
   */
  private acquireSlot(): Promise<void> {
    if (!this.active) {
      this.active = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: SlotWaiter = {
        grant: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) this.waiters.splice(index, 1);
        reject(new RelayerQueueTimeoutError("Timed out waiting for the relayer queue"));
      }, this.waitTimeoutMs);
      timer.unref?.();
      this.waiters.push(waiter);
    });
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) next.grant();
    else this.active = false;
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
      const startedAt = Date.now();
      const attemptTimeoutMs = Math.max(1, Math.min(this.commandTimeoutMs, deadline - startedAt));
      let pending: Promise<"OK" | null>;
      try {
        pending = redis.set(this.lockKey, token, "PX", this.lockTtlMs, "NX");
      } catch {
        throw new RelayerLockUnavailableError();
      }
      let result: "OK" | null;
      try {
        result = await withDeadline(pending, attemptTimeoutMs, "Relayer lease acquisition timed out");
      } catch {
        // Abandon this attempt (fail closed). If the delayed SET lands later,
        // compare-and-delete our token so it cannot pin the lock until TTL.
        void pending.then(
          (late) => {
            if (late === "OK") {
              void releaseLeaseToken(redis, this.lockKey, token, this.commandTimeoutMs);
            }
          },
          () => undefined,
        );
        throw new RelayerLockUnavailableError("Relayer lease acquisition timed out");
      }
      if (result === "OK") {
        // The TTL starts when Redis executes SET, which is somewhere between
        // the request start and this reply. Treat the request start as the
        // conservative validity boundary.
        const validUntil = startedAt + this.lockTtlMs;
        if (Date.now() < validUntil) {
          return new HeldRelayerLease(
            redis,
            this.lockKey,
            token,
            this.lockTtlMs,
            startedAt,
            this.commandTimeoutMs,
          );
        }
        // The reply arrived after the TTL it proved elapsed; the key may
        // already belong to another replica. Drop our token and fail closed.
        await releaseLeaseToken(redis, this.lockKey, token, this.commandTimeoutMs);
        throw new RelayerLockUnavailableError("Relayer lease reply arrived after its TTL elapsed");
      }
      await delay(this.lockRetryMs);
    }
    throw new RelayerQueueTimeoutError("Timed out waiting for the distributed relayer nonce lock");
  }
}
