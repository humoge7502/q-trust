import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import {
  RelayerLockUnavailableError,
  RelayerQueueFullError,
  RelayerQueueTimeoutError,
  RelayerSerialQueue,
} from "../src/services/relayer-queue.js";

class FakeRedis {
  status = "ready";
  fail = false;
  readonly store = new Map<string, { value: string; expiresAt: number }>();

  private sweep(key: string): void {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt <= Date.now()) this.store.delete(key);
  }

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK" | null> {
    if (this.fail) throw new Error("redis unavailable");
    let ttlMs: number | null = null;
    let nx = false;
    for (let i = 0; i < args.length; i += 1) {
      const token = String(args[i]).toUpperCase();
      if (token === "PX") ttlMs = Number(args[++i]);
      else if (token === "NX") nx = true;
    }
    this.sweep(key);
    if (nx && this.store.has(key)) return null;
    this.store.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : Date.now() + ttlMs,
    });
    return "OK";
  }

  async eval(
    _script: string,
    _numKeys: number,
    key: string,
    token: string,
  ): Promise<number> {
    if (this.fail) throw new Error("redis unavailable");
    this.sweep(key);
    const entry = this.store.get(key);
    if (!entry || entry.value !== token) return 0;
    this.store.delete(key);
    return 1;
  }
}

function ms(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("QT-69 relayer serial queue", () => {
  it("serializes two replicas through one shared Redis lease", async () => {
    const redis = new FakeRedis();
    const a = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 500,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
    });
    const b = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 500,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
    });
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const task = (id: string, delayMs: number) => async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(`start:${id}`);
      await ms(delayMs);
      order.push(`end:${id}`);
      active -= 1;
      return id;
    };

    const first = a.run(task("a", 30));
    await ms(5);
    const second = b.run(task("b", 5));
    expect(await Promise.all([first, second])).toEqual(["a", "b"]);
    expect(maxActive).toBe(1);
    expect(order).toEqual(["start:a", "end:a", "start:b", "end:b"]);
    expect(redis.store.size).toBe(0);
  });

  it("rejects new work with a retryable busy error once the queue is full", async () => {
    const queue = new RelayerSerialQueue({ maxPending: 1, waitTimeoutMs: 500, redis: null });
    let release!: () => void;
    const first = queue.run(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("first");
        }),
    );
    await expect(queue.run(async () => "second")).rejects.toBeInstanceOf(
      RelayerQueueFullError,
    );
    release();
    await expect(first).resolves.toBe("first");
  });

  it("times out a queued request instead of waiting forever behind a stalled broadcast", async () => {
    const queue = new RelayerSerialQueue({ maxPending: 2, waitTimeoutMs: 20, redis: null });
    let release!: () => void;
    const first = queue.run(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("first");
        }),
    );
    await expect(queue.run(async () => "second")).rejects.toBeInstanceOf(
      RelayerQueueTimeoutError,
    );
    release();
    await expect(first).resolves.toBe("first");
  });

  it("fails closed when the configured Redis lock store is unavailable", async () => {
    const redis = new FakeRedis();
    redis.fail = true;
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 100,
      lockRetryMs: 5,
    });
    await expect(queue.run(async () => "never")).rejects.toBeInstanceOf(
      RelayerLockUnavailableError,
    );
  });

  it("fails closed in production when shared Redis is not configured", async () => {
    const previous = process.env.NODE_ENV;
    const previousRedis = process.env.QTRUST_REDIS_URL;
    const previousRedis2 = process.env.REDIS_URL;
    process.env.NODE_ENV = "production";
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    try {
      const queue = new RelayerSerialQueue({ waitTimeoutMs: 100 });
      await expect(queue.run(async () => "never")).rejects.toBeInstanceOf(
        RelayerLockUnavailableError,
      );
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
      if (previousRedis === undefined) delete process.env.QTRUST_REDIS_URL;
      else process.env.QTRUST_REDIS_URL = previousRedis;
      if (previousRedis2 === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousRedis2;
    }
  });
});
