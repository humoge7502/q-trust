import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";

const API_KEY = "qt83-index-operator-key";
const ORG_A = `0x${"2".repeat(40)}`;
const ORG_B = `0x${"3".repeat(40)}`;
const URL_A = "https://hooks.example/index-a";
const URL_B = "https://hooks.example/index-b";
const SECRET_ONE = "a".repeat(16);
const SECRET_TWO = "b".repeat(16);

const resolverCapture = vi.hoisted(() => ({
  resolver: null as
    | null
    | ((eventType: string, orgDid?: string) => Promise<Array<{ url: string; secret?: string }>>),
}));

vi.mock("../src/services/webhook.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/webhook.js")>();
  return {
    ...actual,
    setSubscriberResolver: (resolver: Parameters<typeof actual.setSubscriberResolver>[0]) => {
      resolverCapture.resolver = resolver;
      actual.setSubscriberResolver(resolver);
    },
  };
});

const { default: Fastify } = await import("fastify");
const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");
const { encryptSecret } = await import("../src/services/secret-box.js");

interface FakeTransaction {
  srem(key: string, value: string): FakeTransaction;
  sadd(key: string, value: string): FakeTransaction;
  exec(): Promise<Array<[Error | null, unknown]>>;
}

class FakeRedis {
  status = "ready";
  sets = new Map<string, Set<string>>();
  calls: string[] = [];
  failNextExec = false;
  pauseNextExec = false;
  execGate: Promise<void> | null = null;
  onExecPaused: (() => void) | null = null;
  locks = new Map<string, string>();
  versions = new Map<string, string>();

  async set(key: string, value: string, ...args: string[]): Promise<"OK" | null> {
    this.calls.push(`set:${key}`);
    const nx = args.includes("NX");
    if (nx && this.locks.has(key)) return null;
    this.locks.set(key, value);
    return "OK";
  }

  async get(key: string): Promise<string | null> {
    return this.versions.get(key) ?? null;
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

  async eval(
    _script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<number> {
    if (numKeys === 1) {
      const key = String(args[0]);
      const token = String(args[1]);
      if (this.locks.get(key) === token) {
        this.locks.delete(key);
        return 1;
      }
      return 0;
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

    if (this.pauseNextExec) {
      this.pauseNextExec = false;
      const gate = this.execGate;
      this.execGate = null;
      this.onExecPaused?.();
      if (gate) await gate;
    }
    if (this.failNextExec) {
      this.failNextExec = false;
      throw new Error("injected transaction failure");
    }
    if (this.locks.get(lockKey) !== token) return -1;
    const currentVersion = this.versions.get(versionKey) ?? "0";
    if (currentVersion !== expectedVersion) return -2;

    let removed = 0;
    const next = new Map<string, Set<string>>();
    for (const [key, set] of this.sets) next.set(key, new Set(set));
    for (const { key, value } of removals) {
      const set = next.get(key);
      if (set?.delete(value)) removed += 1;
      if (set && set.size === 0) next.delete(key);
    }
    for (const { key, value } of additions) {
      let set = next.get(key);
      if (!set) {
        set = new Set<string>();
        next.set(key, set);
      }
      set.add(value);
    }
    this.sets = next;
    this.versions.set(versionKey, String(Number(currentVersion) + 1));
    return removed;
  }

  async smembers(key: string): Promise<string[]> {
    this.calls.push(key);
    return Array.from(this.sets.get(key) ?? []);
  }

  async scan(_cursor: string, ...args: string[]): Promise<[string, string[]]> {
    const pattern = args[1] ?? "";
    this.calls.push(`scan:${pattern}`);
    const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
    return ["0", Array.from(this.sets.keys()).filter((key) => key.startsWith(prefix))];
  }

  multi(): FakeTransaction {
    const staged: Array<{ op: "sadd" | "srem"; key: string; value: string }> = [];
    const tx: FakeTransaction = {
      srem: (key, value) => {
        staged.push({ op: "srem", key, value });
        return tx;
      },
      sadd: (key, value) => {
        staged.push({ op: "sadd", key, value });
        return tx;
      },
      exec: async () => {
        if (this.pauseNextExec) {
          this.pauseNextExec = false;
          const gate = this.execGate;
          this.execGate = null;
          this.onExecPaused?.();
          if (gate) await gate;
        }
        if (this.failNextExec) {
          this.failNextExec = false;
          return [[new Error("injected transaction failure"), null]];
        }
        const next = new Map<string, Set<string>>();
        for (const [key, set] of this.sets) next.set(key, new Set(set));
        const results: Array<[Error | null, unknown]> = [];
        for (const operation of staged) {
          let set = next.get(operation.key);
          if (operation.op === "srem") {
            const removed = set?.delete(operation.value) ? 1 : 0;
            if (set && set.size === 0) next.delete(operation.key);
            results.push([null, removed]);
          } else {
            if (!set) {
              set = new Set();
              next.set(operation.key, set);
            }
            const added = set.has(operation.value) ? 0 : 1;
            set.add(operation.value);
            results.push([null, added]);
          }
        }
        this.sets = next;
        return results;
      },
    };
    return tx;
  }
}

function snapshot(fake: FakeRedis): string {
  const entries = Array.from(fake.sets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, set]) => [key, Array.from(set).sort()]);
  return JSON.stringify(entries);
}

describe("QT-83 per-org subscription index and atomic rewrites", () => {
  const saved = {
    keys: process.env.QTRUST_API_KEYS,
    enc: process.env.QTRUST_WEBHOOK_ENC_KEY,
    verify: process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION,
  };
  let fake: FakeRedis;
  let app: Awaited<ReturnType<typeof Fastify>>;

  beforeEach(async () => {
    process.env.QTRUST_API_KEYS = API_KEY;
    process.env.QTRUST_WEBHOOK_ENC_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    delete process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION;
    fake = new FakeRedis();
    app = Fastify({ logger: false });
    await registerWebhookRoutes(app, fake as unknown as Redis);
  });

  afterEach(async () => {
    await app.close();
    resolverCapture.resolver = null;
    if (saved.keys === undefined) delete process.env.QTRUST_API_KEYS;
    else process.env.QTRUST_API_KEYS = saved.keys;
    if (saved.enc === undefined) delete process.env.QTRUST_WEBHOOK_ENC_KEY;
    else process.env.QTRUST_WEBHOOK_ENC_KEY = saved.enc;
    if (saved.verify === undefined) delete process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION;
    else process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION = saved.verify;
  });

  function subscribe(address: string, url: string, secret: string, events: string[]) {
    return app.inject({
      method: "POST",
      url: "/v1/webhooks/subscribe",
      headers: { "x-api-key": API_KEY },
      payload: { address, url, secret, events },
    });
  }

  function unsubscribe(address: string, url: string, events?: string[]) {
    return app.inject({
      method: "POST",
      url: "/v1/webhooks/unsubscribe",
      headers: { "x-api-key": API_KEY },
      payload: { address, url, ...(events ? { events } : {}) },
    });
  }

  function pauseNextExec(): { paused: Promise<void>; release: () => void } {
    let release: () => void = () => undefined;
    fake.execGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.pauseNextExec = true;
    const paused = new Promise<void>((resolve) => {
      fake.onExecPaused = resolve;
    });
    return { paused, release };
  }

  function legacyRecord(url = URL_A): string {
    return JSON.stringify({
      url,
      address: ORG_A,
      secret: encryptSecret(SECRET_ONE, undefined, `${ORG_A}|${url}`),
    });
  }

  it("serves org-targeted delivery from the org index without scanning event buckets", async () => {
    expect((await subscribe(ORG_A, URL_A, SECRET_ONE, ["assets"])).statusCode).toBe(200);
    expect((await subscribe(ORG_B, URL_B, SECRET_TWO, ["assets"])).statusCode).toBe(200);
    const indexA = fake.sets.get(`webhook-org:${ORG_A}`);
    expect(indexA?.has("__index_v1__")).toBe(true);
    expect(indexA?.size).toBe(2);

    fake.calls = [];
    const resolver = resolverCapture.resolver;
    expect(resolver).toBeTypeOf("function");
    const targets = await resolver!("assets", `did:ethr:84532:${ORG_A}`);
    expect(targets.map((target) => target.url)).toEqual([URL_A]);
    expect(targets[0]?.secret).toBe(SECRET_ONE);
    expect(fake.calls).toEqual([`webhook-org:${ORG_A}`]);
    expect(await resolver!("assets", ORG_B)).toEqual([
      { url: URL_B, secret: SECRET_TWO },
    ]);
  });

  it("atomically replaces old event buckets on resubscribe", async () => {
    expect(
      (await subscribe(ORG_A, URL_A, SECRET_ONE, ["assets", "revocations"])).statusCode,
    ).toBe(200);
    expect((await subscribe(ORG_A, URL_A, SECRET_TWO, ["assets"])).statusCode).toBe(200);

    expect(Array.from(fake.sets.get("subscribers:revocations") ?? [])).toEqual([]);
    const assetRecords = Array.from(fake.sets.get("subscribers:assets") ?? []).map(
      (raw) => JSON.parse(raw) as { events: string[]; url: string },
    );
    expect(assetRecords).toHaveLength(1);
    expect(assetRecords[0]?.events).toEqual(["assets"]);
    expect(assetRecords[0]?.url).toBe(URL_A);
    const resolver = resolverCapture.resolver;
    expect(await resolver!("revocations", ORG_A)).toEqual([]);
    expect(await resolver!("assets", ORG_A)).toEqual([{ url: URL_A, secret: SECRET_TWO }]);
  });

  it("leaves the existing subscription intact when the Redis rewrite fails", async () => {
    expect(
      (await subscribe(ORG_A, URL_A, SECRET_ONE, ["assets", "revocations"])).statusCode,
    ).toBe(200);
    const before = snapshot(fake);
    fake.failNextExec = true;
    const failed = await subscribe(ORG_A, URL_A, SECRET_TWO, ["assets"]);
    expect(failed.statusCode).toBe(503);
    expect(snapshot(fake)).toBe(before);

    const resolver = resolverCapture.resolver;
    expect(await resolver!("assets", ORG_A)).toEqual([{ url: URL_A, secret: SECRET_ONE }]);
    expect(await resolver!("revocations", ORG_A)).toEqual([{ url: URL_A, secret: SECRET_ONE }]);
    expect((await subscribe(ORG_A, URL_A, SECRET_TWO, ["assets"])).statusCode).toBe(200);
    expect(await resolver!("revocations", ORG_A)).toEqual([]);
  });

  it("removes only requested events and updates the index atomically", async () => {
    expect(
      (await subscribe(ORG_A, URL_A, SECRET_ONE, ["assets", "revocations"])).statusCode,
    ).toBe(200);
    const partial = await unsubscribe(ORG_A, URL_A, ["assets"]);
    expect(partial.statusCode).toBe(200);
    expect(partial.json()).toMatchObject({ unsubscribed: true, removed: 1 });

    const resolver = resolverCapture.resolver;
    expect(await resolver!("assets", ORG_A)).toEqual([]);
    expect(await resolver!("revocations", ORG_A)).toEqual([{ url: URL_A, secret: SECRET_ONE }]);
    expect(Array.from(fake.sets.get("subscribers:assets") ?? [])).toEqual([]);
    const listed = await app.inject({
      method: "GET",
      url: "/v1/webhooks/subscribers",
      headers: { "x-api-key": API_KEY },
    });
    expect(listed.json().subscribers).toEqual([
      expect.objectContaining({ url: URL_A, events: ["revocations"] }),
    ]);

    const all = await unsubscribe(ORG_A, URL_A);
    expect(all.statusCode).toBe(200);
    expect(all.json()).toMatchObject({ unsubscribed: true, removed: 1 });
    expect(await resolver!("revocations", ORG_A)).toEqual([]);
    expect(Array.from(fake.sets.get(`webhook-org:${ORG_A}`) ?? [])).toEqual(["__index_v1__"]);
  });

  it("migrates legacy bucket-only subscriptions into the canonical org index", async () => {
    const aad = `${ORG_A}|${URL_A}`;
    const legacySecret = "l".repeat(16);
    const legacyRaw = JSON.stringify({
      url: URL_A,
      address: ORG_A,
      secret: encryptSecret(legacySecret, undefined, aad),
    });
    fake.sets.set("subscribers:assets", new Set([legacyRaw]));

    const resolver = resolverCapture.resolver;
    expect(await resolver!("assets", ORG_A)).toEqual([{ url: URL_A, secret: legacySecret }]);
    expect((await subscribe(ORG_A, URL_B, SECRET_TWO, ["billing"])).statusCode).toBe(200);

    const index = fake.sets.get(`webhook-org:${ORG_A}`);
    expect(index?.has("__index_v1__")).toBe(true);
    const indexed = Array.from(index ?? [])
      .filter((raw) => raw !== "__index_v1__")
      .map((raw) => JSON.parse(raw) as { url: string; events: string[] });
    expect(indexed.map((record) => record.url).sort()).toEqual([URL_A, URL_B]);
    const migratedAsset = Array.from(fake.sets.get("subscribers:assets") ?? []).map(
      (raw) => JSON.parse(raw) as { events: string[]; url: string },
    );
    expect(migratedAsset).toEqual([
      expect.objectContaining({ url: URL_A, events: ["assets"] }),
    ]);
    expect(await resolver!("assets", ORG_A)).toEqual([{ url: URL_A, secret: legacySecret }]);
    expect(await resolver!("billing", ORG_A)).toEqual([{ url: URL_B, secret: SECRET_TWO }]);
  });

  it("normalizes duplicate event names and counts a removed membership once", async () => {
    const subscribed = await subscribe(ORG_A, URL_A, SECRET_ONE, ["assets", "assets"]);
    expect(subscribed.statusCode).toBe(200);
    expect(subscribed.json().subscriber.events).toEqual(["assets"]);
    const stored = Array.from(fake.sets.get("subscribers:assets") ?? []).map(
      (raw) => JSON.parse(raw) as { events: string[]; url: string },
    );
    expect(stored).toEqual([expect.objectContaining({ url: URL_A, events: ["assets"] })]);

    const removed = await unsubscribe(ORG_A, URL_A);
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ unsubscribed: true, removed: 1 });
    expect(Array.from(fake.sets.get("subscribers:assets") ?? [])).toEqual([]);
  });

  it("serialises subscribe and unsubscribe so a stale migration plan cannot restore a removed record", async () => {
    fake.sets.set("subscribers:assets", new Set([legacyRecord()]));
    const { paused, release } = pauseNextExec();
    const subscribePromise = subscribe(ORG_A, URL_B, SECRET_TWO, ["billing"]);
    await paused;
    const unsubscribePromise = unsubscribe(ORG_A, URL_A);
    // Let the unsubscribe request reach the per-org lock while subscribe's
    // transaction is still uncommitted.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    release();

    const [subscribed, unsubscribed] = await Promise.all([
      subscribePromise,
      unsubscribePromise,
    ]);
    expect(subscribed.statusCode).toBe(200);
    expect(unsubscribed.statusCode).toBe(200);
    expect(unsubscribed.json()).toMatchObject({ unsubscribed: true, removed: 1 });

    const resolver = resolverCapture.resolver!;
    expect(await resolver!("assets", ORG_A)).toEqual([]);
    expect(await resolver!("billing", ORG_A)).toEqual([{ url: URL_B, secret: SECRET_TWO }]);
  });

  it("serialises unsubscribe and subscribe so a concurrent subscribe cannot resurrect a removed record", async () => {
    fake.sets.set("subscribers:assets", new Set([legacyRecord()]));
    const { paused, release } = pauseNextExec();
    const unsubscribePromise = unsubscribe(ORG_A, URL_A);
    await paused;
    const subscribePromise = subscribe(ORG_A, URL_B, SECRET_TWO, ["billing"]);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    release();

    const [unsubscribed, subscribed] = await Promise.all([
      unsubscribePromise,
      subscribePromise,
    ]);
    expect(unsubscribed.statusCode).toBe(200);
    expect(subscribed.statusCode).toBe(200);

    const resolver = resolverCapture.resolver!;
    expect(await resolver!("assets", ORG_A)).toEqual([]);
    expect(await resolver!("billing", ORG_A)).toEqual([{ url: URL_B, secret: SECRET_TWO }]);
  });

  it("serializes concurrent subscribe requests for the same org and URL", async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => subscribe(ORG_A, URL_A, SECRET_ONE, ["assets"])),
    );
    expect(responses.every((response) => response.statusCode === 200)).toBe(true);

    const index = fake.sets.get(`webhook-org:${ORG_A}`) ?? new Set<string>();
    const records = Array.from(index).filter((raw) => raw !== "__index_v1__");
    expect(records).toHaveLength(1);
    expect(Array.from(fake.sets.get("subscribers:assets") ?? [])).toEqual(records);
  });

  it("keeps the org index and event buckets consistent under concurrent subscribe/unsubscribe", async () => {
    const responses = await Promise.all([
      subscribe(ORG_A, URL_A, SECRET_ONE, ["assets", "revocations"]),
      unsubscribe(ORG_A, URL_A, ["assets"]),
      subscribe(ORG_A, URL_A, SECRET_TWO, ["assets", "billing"]),
      unsubscribe(ORG_A, URL_A),
      subscribe(ORG_A, URL_A, SECRET_ONE, ["revocations"]),
    ]);
    expect(responses.every((response) => response.statusCode === 200)).toBe(true);

    const index = fake.sets.get(`webhook-org:${ORG_A}`) ?? new Set<string>();
    const records = Array.from(index).filter((raw) => raw !== "__index_v1__");
    expect(new Set(records.map((raw) => (JSON.parse(raw) as { url: string }).url)).size).toBe(
      records.length,
    );

    const indexedRaw = new Set(records);
    for (const raw of records) {
      const parsed = JSON.parse(raw) as { events: string[] };
      for (const event of parsed.events) {
        expect(fake.sets.get(`subscribers:${event}`)?.has(raw)).toBe(true);
      }
    }
    for (const [key, set] of fake.sets) {
      if (!key.startsWith("subscribers:")) continue;
      for (const raw of set) {
        const parsed = JSON.parse(raw) as { address?: string };
        if (parsed.address?.toLowerCase() === ORG_A.toLowerCase()) {
          expect(indexedRaw.has(raw)).toBe(true);
        }
      }
    }
  });
});
