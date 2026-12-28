import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";

/**
 * Small ioredis-compatible fake for the subset used by the webhook route:
 * set membership, SCAN, the per-address mutation lock and MULTI/EXEC.
 */
class FakeWebhookRedis {
  status = "ready";
  failExec = false;
  execDelayMs = 0;
  private sets = new Map<string, Set<string>>();
  private locks = new Map<string, string>();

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

  async set(key: string, value: string, ...args: string[]): Promise<"OK" | null> {
    if (args.includes("NX") && this.locks.has(key)) return null;
    this.locks.set(key, value);
    return "OK";
  }

  async eval(_script: string, _numKeys: number, key: string, token: string): Promise<number> {
    if (this.locks.get(key) !== token) return 0;
    this.locks.delete(key);
    return 1;
  }

  multi() {
    const operations: Array<() => number> = [];
    const tx = {
      srem: (key: string, value: string) => {
        operations.push(() => this.removeSync(key, value));
        return tx;
      },
      sadd: (key: string, value: string) => {
        operations.push(() => this.addSync(key, value));
        return tx;
      },
      exec: async (): Promise<Array<[Error | null, number]>> => {
        if (this.execDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.execDelayMs));
        }
        if (this.failExec) throw new Error("Redis connection lost during EXEC");
        return operations.map((operation) => [null, operation()] as [null, number]);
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
    return Array.from(this.sets.values()).reduce((total, set) => total + set.size, 0);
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

  it("keeps the previous subscription when the replacement transaction fails", async () => {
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
