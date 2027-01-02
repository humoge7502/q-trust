import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";

/**
 * Small ioredis-compatible fake for the subset used by the webhook route:
 * set membership, SCAN, expiring string keys (mutation locks and versions),
 * MULTI/EXEC, and the fenced mutation script.
 */
class FakeWebhookRedis {
  status = "ready";
  failExec = false;
  execDelayMs = 0;
  now = 0;
  beforeCommit?: (context: {
    removals: Array<{ key: string; value: string }>;
    additions: Array<{ key: string; value: string }>;
  }) => Promise<void> | void;
  onGet?: (key: string) => Promise<void> | void;
  private sets = new Map<string, Set<string>>();
  private strings = new Map<string, { value: string; expiresAt: number }>();

  advanceTime(ms: number): void {
    this.now += ms;
  }

  private activeString(key: string): { value: string; expiresAt: number } | undefined {
    const entry = this.strings.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now) {
      this.strings.delete(key);
      return undefined;
    }
    return entry;
  }

  async sadd(key: string, value: string): Promise<number> {
    let set = this.sets.get(key);
    if (!set) {
      set = new Set<string>();
      this.sets.set(key, set);
    }
    if (set.has(value)) return 0;
    set.add(value);
    return 1;
  }

  async srem(key: string, value: string): Promise<number> {
    const set = this.sets.get(key);
    if (!set?.delete(value)) return 0;
    if (set.size === 0) this.sets.delete(key);
    return 1;
  }

  async smembers(key: string): Promise<string[]> {
    return Array.from(this.sets.get(key) ?? []);
  }

  async scan(_cursor: string, _match: string, _pattern: string, _count: string, _size: number): Promise<[string, string[]]> {
    return ["0", Array.from(this.sets.keys()).filter((key) => key.startsWith("subscribers:"))];
  }

  async get(key: string): Promise<string | null> {
    await this.onGet?.(key);
    return this.activeString(key)?.value ?? null;
  }

  async set(key: string, value: string, ...args: string[]): Promise<"OK" | null> {
    if (args.includes("NX") && this.activeString(key)) return null;
    const pxIndex = args.indexOf("PX");
    const ttlMs = pxIndex >= 0 ? Number(args[pxIndex + 1]) : null;
    this.strings.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : this.now + ttlMs,
    });
    return "OK";
  }

  async eval(
    _script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<number> {
    if (numKeys === 1) {
      const key = String(args[0]);
      const token = String(args[1]);
      if (this.activeString(key)?.value !== token) return 0;
      this.strings.delete(key);
      return 1;
    }

    const lockKey = String(args[0]);
    const versionKey = String(args[1]);
    const token = String(args[2]);
    const expectedVersion = String(args[3]);
    const removalCount = Number(args[4]);
    const values = args.slice(5).map(String);
    const removals: Array<{ key: string; value: string }> = [];
    for (let i = 0; i < removalCount; i++) {
      removals.push({ key: values[i * 2], value: values[i * 2 + 1] });
    }
    const additions: Array<{ key: string; value: string }> = [];
    for (let i = removalCount * 2; i + 1 < values.length; i += 2) {
      additions.push({ key: values[i], value: values[i + 1] });
    }

    await this.beforeCommit?.({ removals, additions });
    if (this.execDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.execDelayMs));
    }
    if (this.failExec) throw new Error("Redis connection lost during EVAL");

    if (this.activeString(lockKey)?.value !== token) return -1;
    const currentVersion = this.activeString(versionKey)?.value ?? "0";
    if (currentVersion !== expectedVersion) return -2;

    let removed = 0;
    for (const { key, value } of removals) removed += this.removeSync(key, value);
    for (const { key, value } of additions) this.addSync(key, value);
    this.strings.set(versionKey, {
      value: String(Number(currentVersion) + 1),
      expiresAt: Number.POSITIVE_INFINITY,
    });
    return removed;
  }

  multi() {
    const operations: Array<{
      kind: "srem" | "sadd";
      key: string;
      value: string;
    }> = [];
    const tx = {
      srem: (key: string, value: string) => {
        operations.push({ kind: "srem", key, value });
        return tx;
      },
      sadd: (key: string, value: string) => {
        operations.push({ kind: "sadd", key, value });
        return tx;
      },
      exec: async (): Promise<Array<[Error | null, number]>> => {
        if (this.execDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.execDelayMs));
        }
        if (this.failExec) throw new Error("Redis connection lost during EXEC");
        await this.beforeCommit?.({
          removals: operations
            .filter((operation) => operation.kind === "srem")
            .map(({ key, value }) => ({ key, value })),
          additions: operations
            .filter((operation) => operation.kind === "sadd")
            .map(({ key, value }) => ({ key, value })),
        });
        return operations.map((operation) => {
          const result = operation.kind === "srem"
            ? this.removeSync(operation.key, operation.value)
            : this.addSync(operation.key, operation.value);
          return [null, result] as [null, number];
        });
      },
    };
    return tx;
  }

  private addSync(key: string, value: string): number {
    let set = this.sets.get(key);
    if (!set) {
      set = new Set<string>();
      this.sets.set(key, set);
    }
    if (set.has(value)) return 0;
    set.add(value);
    return 1;
  }

  private removeSync(key: string, value: string): number {
    const set = this.sets.get(key);
    if (!set?.delete(value)) return 0;
    if (set.size === 0) this.sets.delete(key);
    return 1;
  }

  recordCount(): number {
    let total = 0;
    for (const [key, set] of this.sets) {
      if (key.startsWith("subscribers:")) total += set.size;
    }
    return total;
  }
}

const ADDRESS = `0x${"1".repeat(40)}`;
const API_KEY = "qt103-webhook-operator-key";
const originalEnv = process.env;

async function makeApp(redis: FakeWebhookRedis | null): Promise<FastifyInstance> {
  const Fastify = (await import("fastify")).default;
  const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");
  const app = Fastify({ logger: false });
  await app.register(
    registerWebhookRoutes,
    redis as unknown as Redis,
  );
  await app.ready();
  return app;
}

function subscribe(
  app: FastifyInstance,
  url: string,
  events: string[],
  secret = "qt103-webhook-secret-0123456789",
) {
  return app.inject({
    method: "POST",
    url: "/v1/webhooks/subscribe",
    headers: { "x-api-key": API_KEY },
    payload: { address: ADDRESS, url, events, secret },
  });
}

function listSubscribers(app: FastifyInstance) {
  return app.inject({
    method: "GET",
    url: "/v1/webhooks/subscribers",
    headers: { "x-api-key": API_KEY },
  });
}

function pauseNextCommit(fake: FakeWebhookRedis) {
  let pauseNext = true;
  let signalPaused!: () => void;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    signalPaused = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.beforeCommit = async () => {
    if (!pauseNext) return;
    pauseNext = false;
    signalPaused();
    await gate;
  };
  return { paused, release: () => release() };
}

describe("QT-103 durable webhook subscriptions with configured Redis", () => {
  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QTRUST_API_KEYS: API_KEY,
      QTRUST_WEBHOOK_ENC_KEY: "a".repeat(64),
    };
    delete process.env.QTRUST_WEBHOOK_MAX_PER_ORG;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("fails closed during a configured Redis outage and retains the subscription after reconnect", async () => {
    const fake = new FakeWebhookRedis();
    fake.status = "reconnecting";
    const app = await makeApp(fake);
    try {
      const unavailable = await subscribe(app, "https://example.com/qt103-outage", ["scan.completed"]);
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).not.toHaveProperty("storage");
      expect(fake.recordCount()).toBe(0);

      fake.status = "ready";
      const created = await subscribe(app, "https://example.com/qt103-outage", ["scan.completed"]);
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({ storage: "redis", subscribed: true });
      expect(fake.recordCount()).toBe(1);

      fake.status = "reconnecting";
      const unavailableList = await listSubscribers(app);
      expect(unavailableList.statusCode).toBe(503);
      const secondSubscribe = await subscribe(
        app,
        "https://example.com/qt103-during-outage",
        ["scan.completed"],
      );
      expect(secondSubscribe.statusCode).toBe(503);

      fake.status = "ready";
      const listed = await listSubscribers(app);
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toMatchObject({ storage: "redis" });
      const subscribers = listed.json().subscribers as Array<{ url: string }>;
      expect(subscribers.map((subscriber) => subscriber.url)).toEqual([
        "https://example.com/qt103-outage",
      ]);
      expect(fake.recordCount()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("keeps the previous subscription when the replacement commit fails", async () => {
    const fake = new FakeWebhookRedis();
    const app = await makeApp(fake);
    try {
      const url = "https://example.com/qt103-transaction";
      expect((await subscribe(app, url, ["asset.registered"])).statusCode).toBe(200);
      expect(fake.recordCount()).toBe(1);

      fake.failExec = true;
      const failed = await subscribe(app, url, ["asset.retired"]);
      expect(failed.statusCode).toBe(503);
      expect(fake.recordCount()).toBe(1);

      fake.failExec = false;
      const listed = await listSubscribers(app);
      expect(listed.statusCode).toBe(200);
      expect((listed.json().subscribers as Array<{ events: string[] }>)[0].events).toEqual([
        "asset.registered",
      ]);
    } finally {
      await app.close();
    }
  });

  it("serializes concurrent Redis upserts without duplicate records", async () => {
    const fake = new FakeWebhookRedis();
    fake.execDelayMs = 25;
    const app = await makeApp(fake);
    try {
      const url = "https://example.com/qt103-concurrent";
      const results = await Promise.all([
        subscribe(app, url, ["event.alpha"], "secret-alpha-0123456789"),
        subscribe(app, url, ["event.beta"], "secret-beta-0123456789"),
      ]);
      expect(results.map((result) => result.statusCode)).toEqual([200, 200]);

      const listed = await listSubscribers(app);
      expect(listed.statusCode).toBe(200);
      const subscribers = listed.json().subscribers as Array<{ events: string[] }>;
      expect(subscribers).toHaveLength(1);
      expect(subscribers[0].events).toHaveLength(1);
      expect(["event.alpha", "event.beta"]).toContain(subscribers[0].events[0]);
      // Two raw records would mean an upsert race left both secrets/events behind.
      expect(fake.recordCount()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("retries after a concurrent commit invalidates an unlocked snapshot", async () => {
    const fake = new FakeWebhookRedis();
    const app = await makeApp(fake);
    try {
      let versionReads = 0;
      let releaseBothReads!: () => void;
      const bothReads = new Promise<void>((resolve) => {
        releaseBothReads = resolve;
      });
      fake.onGet = async (key) => {
        if (!key.startsWith("qtrust:webhooks:version:")) return;
        versionReads += 1;
        if (versionReads === 2) releaseBothReads();
        if (versionReads <= 2) await bothReads;
      };

      const url = "https://example.com/qt103-version-race";
      const results = await Promise.all([
        subscribe(app, url, ["event.alpha"], "secret-alpha-0123456789"),
        subscribe(app, url, ["event.beta"], "secret-beta-0123456789"),
      ]);
      expect(results.map((result) => result.statusCode)).toEqual([200, 200]);
      expect(versionReads).toBeGreaterThanOrEqual(3);

      const listed = await listSubscribers(app);
      const subscribers = listed.json().subscribers as Array<{ events: string[] }>;
      expect(subscribers).toHaveLength(1);
      expect(subscribers[0].events).toHaveLength(1);
      expect(fake.recordCount()).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("rejects a paused writer after its lease expires instead of exceeding the quota", async () => {
    process.env.QTRUST_WEBHOOK_MAX_PER_ORG = "2";
    const fake = new FakeWebhookRedis();
    const app = await makeApp(fake);
    try {
      const first = "https://example.com/qt103-paused-first";
      const second = "https://example.com/qt103-paused-second";
      const stale = "https://example.com/qt103-paused-stale";
      expect((await subscribe(app, first, ["event.first"])).statusCode).toBe(200);

      const pause = pauseNextCommit(fake);
      const pausedSubscribe = subscribe(app, stale, ["event.stale"]);
      await pause.paused;
      fake.advanceTime(6000);
      expect((await subscribe(app, second, ["event.second"])).statusCode).toBe(200);
      pause.release();

      const staleResult = await pausedSubscribe;
      expect(staleResult.statusCode).toBe(503);
      const listed = await listSubscribers(app);
      const urls = (listed.json().subscribers as Array<{ url: string }>)
        .map((subscriber) => subscriber.url)
        .sort();
      expect(urls).toEqual([first, second].sort());
      expect(fake.recordCount()).toBe(2);
    } finally {
      await app.close();
    }
  });

  it("does not let a paused writer restore a subscription removed by a newer writer", async () => {
    const fake = new FakeWebhookRedis();
    const app = await makeApp(fake);
    try {
      const url = "https://example.com/qt103-paused-restore";
      expect((await subscribe(app, url, ["event.old"])).statusCode).toBe(200);

      const pause = pauseNextCommit(fake);
      const pausedReplace = subscribe(
        app,
        url,
        ["event.stale"],
        "secret-stale-0123456789",
      );
      await pause.paused;
      fake.advanceTime(6000);
      const removed = await app.inject({
        method: "POST",
        url: "/v1/webhooks/unsubscribe",
        headers: { "x-api-key": API_KEY },
        payload: { address: ADDRESS, url },
      });
      expect(removed.statusCode).toBe(200);
      expect(removed.json()).toMatchObject({ unsubscribed: true, removed: 1 });
      pause.release();

      const staleResult = await pausedReplace;
      expect(staleResult.statusCode).toBe(503);
      const listed = await listSubscribers(app);
      expect(listed.json().subscribers).toEqual([]);
      expect(fake.recordCount()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("leaves subscriptions intact on quota rejection and still allows replacement at the cap", async () => {
    process.env.QTRUST_WEBHOOK_MAX_PER_ORG = "2";
    const fake = new FakeWebhookRedis();
    const app = await makeApp(fake);
    try {
      const first = "https://example.com/qt103-cap-first";
      const second = "https://example.com/qt103-cap-second";
      const rejected = "https://example.com/qt103-cap-rejected";
      expect((await subscribe(app, first, ["event.first"])).statusCode).toBe(200);
      expect((await subscribe(app, second, ["event.second"])).statusCode).toBe(200);

      const capped = await subscribe(app, rejected, ["event.rejected"]);
      expect(capped.statusCode).toBe(429);
      expect(capped.json().code).toBe("subscription_limit");
      const afterRejection = await listSubscribers(app);
      const afterRejectionSubscribers = afterRejection.json().subscribers as Array<{
        url: string;
        events: string[];
      }>;
      expect(afterRejectionSubscribers.map((subscriber) => subscriber.url).sort()).toEqual(
        [first, second].sort(),
      );
      expect(
        afterRejectionSubscribers.find((subscriber) => subscriber.url === first)?.events,
      ).toEqual(["event.first"]);
      expect(fake.recordCount()).toBe(2);

      const replaced = await subscribe(
        app,
        first,
        ["event.replaced", "event.replaced.second"],
        "secret-replaced-0123456789",
      );
      expect(replaced.statusCode).toBe(200);
      const afterReplacement = await listSubscribers(app);
      const afterReplacementSubscribers = afterReplacement.json().subscribers as Array<{
        url: string;
        events: string[];
      }>;
      expect(afterReplacementSubscribers.map((subscriber) => subscriber.url).sort()).toEqual(
        [first, second].sort(),
      );
      expect(
        afterReplacementSubscribers
          .find((subscriber) => subscriber.url === first)
          ?.events.slice()
          .sort(),
      ).toEqual(["event.replaced", "event.replaced.second"]);
      expect(fake.recordCount()).toBe(3);
    } finally {
      await app.close();
    }
  });

  it("serializes concurrent memory-mode upserts without duplicate records", async () => {
    const app = await makeApp(null);
    try {
      const url = "https://example.com/qt103-memory-concurrent";
      const results = await Promise.all([
        subscribe(app, url, ["event.alpha"], "secret-alpha-0123456789"),
        subscribe(app, url, ["event.beta"], "secret-beta-0123456789"),
      ]);
      expect(results.map((result) => result.statusCode)).toEqual([200, 200]);
      const listed = await listSubscribers(app);
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toMatchObject({ storage: "memory" });
      const subscribers = listed.json().subscribers as Array<{ events: string[] }>;
      expect(subscribers).toHaveLength(1);
      expect(subscribers[0].events).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
