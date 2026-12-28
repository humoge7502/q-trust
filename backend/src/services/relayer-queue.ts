/**
 * QT-69: bounded, distributed serialization for relayer transactions.
 *
 * Every write from the relayer EOA must be serialized so two replicas cannot
 * read the same pending account nonce. The local promise chain prevents
 * overlap inside one process; a Redis lease (when shared Redis is configured)
 * extends that serialization across replicas. The queue is bounded: callers
 * fail with a retryable busy error instead of growing an unbounded wait line.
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
    readonly code: "relayer_queue_full" | "relayer_queue_timeout" | "relayer_lock_unavailable",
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

  async run<T>(task: () => Promise<T>): Promise<T> {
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
    let lease: { redis: Redis; token: string } | null = null;
    try {
      await waitWithTimeout(previous, this.waitTimeoutMs, "Timed out waiting for the relayer queue");
      lease = await this.acquireLease();
      return await task();
    } finally {
      if (lease) await this.releaseLease(lease.redis, lease.token);
      release();
      this.pending -= 1;
    }
  }

  private resolveRedis(): { redis: Redis | null; shared: boolean } {
    if (this.redisOverride !== undefined) {
      return { redis: this.redisOverride, shared: false };
    }
    return { redis: getSharedRedis(), shared: true };
  }

  private async acquireLease(): Promise<{ redis: Redis; token: string } | null> {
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
        if (result === "OK") return { redis, token };
      } catch {
        throw new RelayerLockUnavailableError();
      }
      await delay(this.lockRetryMs);
    }
    throw new RelayerQueueTimeoutError("Timed out waiting for the distributed relayer nonce lock");
  }

  private async releaseLease(redis: Redis, token: string): Promise<void> {
    try {
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then " +
          "return redis.call('del', KEYS[1]) else return 0 end",
        1,
        this.lockKey,
        token,
      );
    } catch {
      // The lease expires by itself; never turn a completed write into a
      // failure because the lock-release round trip failed.
    }
  }
}
