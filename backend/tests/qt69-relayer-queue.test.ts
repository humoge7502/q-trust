import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";
import {
  RelayerLeaseLostError,
  RelayerLockUnavailableError,
  RelayerQueueFullError,
  RelayerQueueTimeoutError,
  RelayerSerialQueue,
  type RelayerLease,
} from "../src/services/relayer-queue.js";

class FakeRedis {
  status = "ready";
  fail = false;
  failRenew = false;
  renewCount = 0;
  renewReplyDelayMs = 0;
  hangRenew = false;
  hangRelease = false;
  setDelayMs = 0;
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
    if (this.setDelayMs > 0) await ms(this.setDelayMs);
    this.sweep(key);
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
    if (this.fail) throw new Error("redis unavailable");
    if (script.includes("pexpire")) {
      if (this.hangRenew) return new Promise<number>(() => undefined);
      if (this.failRenew) throw new Error("redis renewal failed");
      this.sweep(key);
      const entry = this.store.get(key);
      if (!entry || entry.value !== token) return 0;
      this.renewCount += 1;
      entry.expiresAt = Date.now() + Number(args[0]);
      // Simulate a reply that is delayed after Redis executed the script.
      if (this.renewReplyDelayMs > 0) await ms(this.renewReplyDelayMs);
      return 1;
    }
    if (script.includes("del")) {
      if (this.hangRelease) return new Promise<number>(() => undefined);
      this.sweep(key);
      const entry = this.store.get(key);
      if (!entry || entry.value !== token) return 0;
      this.store.delete(key);
      return 1;
    }
    return 0;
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

  it("renews the lease while a slow transaction outlives its TTL so a second replica cannot enter", async () => {
    const redis = new FakeRedis();
    const a = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 3_000,
      lockTtlMs: 200,
      lockRetryMs: 5,
    });
    const b = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 3_000,
      lockTtlMs: 200,
      lockRetryMs: 5,
    });
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const first = a.run(async (lease) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("start:a");
      await ms(50);
      await lease.assertHeld();
      // Longer than the 200 ms lease TTL: only renewal keeps replica B out.
      await ms(400);
      order.push("end:a");
      active -= 1;
      return "a";
    });
    await ms(30);
    const second = b.run(async (lease) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("start:b");
      await lease.assertHeld();
      order.push("end:b");
      active -= 1;
      return "b";
    });
    expect(await Promise.all([first, second])).toEqual(["a", "b"]);
    expect(maxActive).toBe(1);
    expect(order).toEqual(["start:a", "end:a", "start:b", "end:b"]);
    expect(redis.renewCount).toBeGreaterThan(0);
    expect(redis.store.size).toBe(0);
  });

  it("rejects a broadcast after a lease takeover and lets only the new holder submit", async () => {
    const redis = new FakeRedis();
    const key = "qtrust:relayer:nonce:lock";
    const a = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      lockKey: key,
      waitTimeoutMs: 1_000,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
    });
    const b = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      lockKey: key,
      waitTimeoutMs: 1_000,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
    });
    let releaseA!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const submitted: string[] = [];
    const first = a.run(async (lease) => {
      await gate;
      await lease.assertHeld();
      submitted.push("a");
      return "a";
    });
    await vi.waitFor(() => expect(redis.store.has(key)).toBe(true));

    // Simulate expiry/takeover while replica A is paused in preflight.
    redis.store.delete(key);
    const second = b.run(async (lease) => {
      await lease.assertHeld();
      submitted.push("b");
      return "b";
    });
    await expect(second).resolves.toBe("b");
    releaseA();
    await expect(first).rejects.toBeInstanceOf(RelayerLeaseLostError);
    expect(submitted).toEqual(["b"]);
    expect(redis.store.size).toBe(0);
  });

  it("does not let a stale holder release a successor's lease", async () => {
    const redis = new FakeRedis();
    const key = "qtrust:relayer:nonce:lock";
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      lockKey: key,
      waitTimeoutMs: 1_000,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
    });
    let releaseTask!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTask = resolve;
    });
    const running = queue.run(async () => {
      await gate;
      return "done";
    });
    await vi.waitFor(() => expect(redis.store.has(key)).toBe(true));
    // Successor takes the key after the original lease expired.
    redis.store.set(key, {
      value: "successor-token",
      expiresAt: Date.now() + 5_000,
    });
    releaseTask();
    await expect(running).resolves.toBe("done");
    expect(redis.store.get(key)?.value).toBe("successor-token");
  });

  it("marks the lease lost when renewal fails and frees the queue for a later retry", async () => {
    const redis = new FakeRedis();
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 1_000,
      lockTtlMs: 150,
      lockRetryMs: 5,
    });
    let releaseTask!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTask = resolve;
    });
    const running = queue.run(async (lease) => {
      await gate;
      await lease.assertHeld();
      return "never";
    });
    await vi.waitFor(() => expect(redis.store.size).toBe(1));
    redis.failRenew = true;
    await ms(180);
    releaseTask();
    await expect(running).rejects.toBeInstanceOf(RelayerLeaseLostError);
    redis.failRenew = false;
    await expect(
      queue.run(async (lease) => {
        await lease.assertHeld();
        return "next";
      }),
    ).resolves.toBe("next");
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

  it("rejects a renewal reply that arrives after the TTL it proved elapsed", async () => {
    const redis = new FakeRedis();
    // Redis executes the renewal immediately but the reply arrives 260 ms
    // later, well past the 120 ms TTL measured from the renewal start.
    redis.renewReplyDelayMs = 260;
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 1_000,
      lockTtlMs: 120,
      lockRetryMs: 5,
      commandTimeoutMs: 600,
    });
    const running = queue.run(async (lease) => {
      await ms(60);
      await lease.assertHeld();
      return "submitted";
    });
    await expect(running).rejects.toBeInstanceOf(RelayerLeaseLostError);
    expect(redis.renewCount).toBeGreaterThan(0);
  });

  it("does not let a delayed renewal completion restore a released lease", async () => {
    const redis = new FakeRedis();
    redis.renewReplyDelayMs = 120;
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 1_000,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
      commandTimeoutMs: 1_000,
    });
    let leaseRef: RelayerLease | null = null;
    let renewal: Promise<boolean> | null = null;
    const result = await queue.run(async (lease) => {
      leaseRef = lease;
      renewal = lease.renew();
      return "done";
    });
    expect(result).toBe("done");
    // The queue released the lease when the task returned; the delayed
    // renewal reply lands afterwards and must not resurrect ownership.
    expect(await renewal!).toBe(false);
    expect(leaseRef!.isHeld()).toBe(false);
    expect(redis.store.size).toBe(0);
  });

  it("removes timed-out waiters from the retained queue state", async () => {
    const queue = new RelayerSerialQueue({ maxPending: 3, waitTimeoutMs: 15, redis: null });
    let release!: () => void;
    const first = queue.run(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("first");
        }),
    );
    for (let i = 0; i < 30; i += 1) {
      await expect(queue.run(async () => "late")).rejects.toBeInstanceOf(
        RelayerQueueTimeoutError,
      );
    }
    // Every timed-out waiter detached itself; retained state stays bounded.
    expect(queue.waitingCount()).toBe(0);
    release();
    await expect(first).resolves.toBe("first");
  });

  it("keeps FIFO order so later waiters cannot overtake the active task", async () => {
    const queue = new RelayerSerialQueue({ maxPending: 3, waitTimeoutMs: 500, redis: null });
    const order: string[] = [];
    let release!: () => void;
    const first = queue.run(async () => {
      order.push("start:1");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push("end:1");
      return 1;
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    const second = queue.run(async () => {
      order.push("start:2");
      return 2;
    });
    const third = queue.run(async () => {
      order.push("start:3");
      return 3;
    });
    expect(queue.waitingCount()).toBe(2);
    release();
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(order).toEqual(["start:1", "end:1", "start:2", "start:3"]);
  });

  it("bounds the lease acquisition wait when Redis stops replying and cleans up a late token", async () => {
    const redis = new FakeRedis();
    redis.setDelayMs = 200;
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 150,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
      commandTimeoutMs: 30,
    });
    const startedAt = Date.now();
    await expect(queue.run(async () => "never")).rejects.toBeInstanceOf(
      RelayerLockUnavailableError,
    );
    expect(Date.now() - startedAt).toBeLessThan(150);
    // The abandoned SET eventually returns OK; the late token is
    // compare-and-deleted instead of pinning the lock until its TTL.
    await ms(260);
    expect(redis.store.size).toBe(0);
  });

  it("bounds the lease release wait so a stalled release still frees the local slot", async () => {
    const redis = new FakeRedis();
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 100,
      lockTtlMs: 5_000,
      lockRetryMs: 5,
      commandTimeoutMs: 40,
    });
    const startedAt = Date.now();
    const result = await queue.run(async () => {
      redis.hangRelease = true;
      return "ok";
    });
    expect(result).toBe("ok");
    expect(Date.now() - startedAt).toBeLessThan(300);
  });

  it("marks the lease lost when renewal stops replying and frees the queue for a later retry", async () => {
    const redis = new FakeRedis();
    const queue = new RelayerSerialQueue({
      redis: redis as unknown as Redis,
      waitTimeoutMs: 200,
      lockTtlMs: 2_000,
      lockRetryMs: 5,
      commandTimeoutMs: 30,
    });
    const running = queue.run(async (lease) => {
      redis.hangRenew = true;
      await ms(80);
      await lease.assertHeld();
      return "never";
    });
    await expect(running).rejects.toBeInstanceOf(RelayerLeaseLostError);
    redis.hangRenew = false;
    await expect(
      queue.run(async (lease) => {
        await lease.assertHeld();
        return "next";
      }),
    ).resolves.toBe("next");
  });
});
