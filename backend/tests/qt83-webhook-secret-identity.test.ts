import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";

const API_KEY = "qt83-identity-operator-key";
const ORG_A = `0x${"a".repeat(40)}`;
const ORG_B = `0x${"b".repeat(40)}`;
const URL_A = "https://hooks.example/shared-endpoint";
const URL_B = "https://hooks.example/other-endpoint";
const SECRET_A = "a".repeat(32);
const SECRET_B = "b".repeat(32);
const SECRET_C = "c".repeat(32);
const ENC_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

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
const { randomUUID } = await import("node:crypto");
const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");
const {
  decryptIdentityBoundSecret,
  decryptLegacySecret,
  encryptSecret,
} = await import("../src/services/secret-box.js");
const {
  legacyWebhookSubscriptionSecretAad,
  webhookSubscriptionSecretAad,
} = await import("../src/services/webhook-secret-identity.js");

interface FakeTransaction {
  srem(key: string, value: string): FakeTransaction;
  sadd(key: string, value: string): FakeTransaction;
  exec(): Promise<Array<[Error | null, unknown]>>;
}

class FakeRedis {
  status = "ready";
  sets = new Map<string, Set<string>>();
  locks = new Map<string, string>();
  versions = new Map<string, string>();

  async set(key: string, value: string, ...args: string[]): Promise<"OK" | null> {
    if (args.includes("NX") && this.locks.has(key)) return null;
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
    return Array.from(this.sets.get(key) ?? []);
  }

  async scan(_cursor: string, ...args: string[]): Promise<[string, string[]]> {
    const pattern = args[1] ?? "";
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

interface StoredRecord {
  id?: string;
  url: string;
  address: string;
  secret?: string;
  events?: string[];
}

describe("QT-83 tenant and immutable subscription secret identity", () => {
  const saved = {
    keys: process.env.QTRUST_API_KEYS,
    enc: process.env.QTRUST_WEBHOOK_ENC_KEY,
    verify: process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION,
  };
  let fake: FakeRedis;
  let app: Awaited<ReturnType<typeof Fastify>>;

  beforeEach(async () => {
    process.env.QTRUST_API_KEYS = API_KEY;
    process.env.QTRUST_WEBHOOK_ENC_KEY = ENC_KEY;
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

  function orgRecords(org: string): StoredRecord[] {
    return Array.from(fake.sets.get(`webhook-org:${org.toLowerCase()}`) ?? [])
      .filter((raw) => raw !== "__index_v1__")
      .map((raw) => JSON.parse(raw) as StoredRecord);
  }

  function recordFor(org: string, url: string): StoredRecord {
    const record = orgRecords(org).find((item) => item.url === url);
    if (!record) throw new Error(`missing subscription ${org} ${url}`);
    return record;
  }

  function replaceRaw(oldRaw: string, newRaw: string): void {
    for (const set of fake.sets.values()) {
      if (set.delete(oldRaw)) set.add(newRaw);
    }
  }

  it("separates same-URL subscriptions for two tenants and rejects cross-tenant substitution", async () => {
    expect((await subscribe(ORG_A, URL_A, SECRET_A, ["assets"])).statusCode).toBe(200);
    expect((await subscribe(ORG_B, URL_A, SECRET_B, ["assets"])).statusCode).toBe(200);

    const a = recordFor(ORG_A, URL_A);
    const b = recordFor(ORG_B, URL_A);
    expect(a.id).toBeTruthy();
    expect(b.id).toBeTruthy();
    expect(a.id).not.toBe(b.id);
    expect(a.secret?.startsWith("enc.v3.")).toBe(true);
    expect(b.secret?.startsWith("enc.v3.")).toBe(true);
    expect(a.secret).not.toBe(b.secret);

    const aadA = webhookSubscriptionSecretAad({
      address: ORG_A,
      subscriptionId: a.id!,
      url: URL_A,
    });
    const aadB = webhookSubscriptionSecretAad({
      address: ORG_B,
      subscriptionId: b.id!,
      url: URL_A,
    });
    expect(decryptIdentityBoundSecret(a.secret!, aadA)).toBe(SECRET_A);
    expect(decryptIdentityBoundSecret(b.secret!, aadB)).toBe(SECRET_B);
    expect(() => decryptIdentityBoundSecret(a.secret!, aadB)).toThrow();

    const resolver = resolverCapture.resolver;
    expect(resolver).toBeTypeOf("function");
    expect(await resolver!("assets", ORG_A)).toEqual([
      { url: URL_A, secret: SECRET_A },
    ]);
    expect(await resolver!("assets", ORG_B)).toEqual([
      { url: URL_A, secret: SECRET_B },
    ]);

    replaceRaw(
      JSON.stringify(a),
      JSON.stringify({ ...a, secret: b.secret }),
    );
    const targets = await resolver!("assets", ORG_A);
    expect(targets[0]?.secret).toBeUndefined();
  });

  it("rejects ciphertext substitution between subscriptions in the same tenant", async () => {
    expect((await subscribe(ORG_A, URL_A, SECRET_A, ["assets"])).statusCode).toBe(200);
    expect((await subscribe(ORG_A, URL_B, SECRET_B, ["assets"])).statusCode).toBe(200);
    const a = recordFor(ORG_A, URL_A);
    const b = recordFor(ORG_A, URL_B);
    replaceRaw(JSON.stringify(a), JSON.stringify({ ...a, secret: b.secret }));
    replaceRaw(JSON.stringify(b), JSON.stringify({ ...b, secret: a.secret }));

    const resolver = resolverCapture.resolver;
    const targets = await resolver!("assets", ORG_A);
    expect(targets.map((target) => target.url).sort()).toEqual([URL_A, URL_B].sort());
    expect(targets.every((target) => target.secret === undefined)).toBe(true);
  });

  it("preserves the immutable subscription id across secret rotation and delivers the new secret", async () => {
    expect((await subscribe(ORG_A, URL_A, SECRET_A, ["assets"])).statusCode).toBe(200);
    const before = recordFor(ORG_A, URL_A);
    expect((await subscribe(ORG_A, URL_A, SECRET_B, ["assets"])).statusCode).toBe(200);
    const after = recordFor(ORG_A, URL_A);

    expect(after.id).toBe(before.id);
    expect(after.secret).not.toBe(before.secret);
    const aad = webhookSubscriptionSecretAad({
      address: ORG_A,
      subscriptionId: after.id!,
      url: URL_A,
    });
    expect(decryptIdentityBoundSecret(after.secret!, aad)).toBe(SECRET_B);
    expect(await resolverCapture.resolver!("assets", ORG_A)).toEqual([
      { url: URL_A, secret: SECRET_B },
    ]);
    expect(Array.from(fake.sets.get("subscribers:assets") ?? [])).toHaveLength(1);
  });

  it("migrates legacy v1 bucket-only records to v3 with an immutable id without losing the secret", async () => {
    const legacyRaw = JSON.stringify({
      url: URL_A,
      address: ORG_A,
      events: ["assets"],
      secret: encryptSecret(SECRET_A),
    });
    fake.sets.set("subscribers:assets", new Set([legacyRaw]));

    const resolver = resolverCapture.resolver;
    expect(await resolver!("assets", ORG_A)).toEqual([
      { url: URL_A, secret: SECRET_A },
    ]);
    expect((await subscribe(ORG_A, URL_B, SECRET_B, ["billing"])).statusCode).toBe(200);

    const migrated = recordFor(ORG_A, URL_A);
    expect(migrated.id).toBeTruthy();
    expect(migrated.secret?.startsWith("enc.v3.")).toBe(true);
    const aad = webhookSubscriptionSecretAad({
      address: ORG_A,
      subscriptionId: migrated.id!,
      url: URL_A,
    });
    expect(decryptIdentityBoundSecret(migrated.secret!, aad)).toBe(SECRET_A);
    expect(await resolver!("assets", ORG_A)).toEqual([
      { url: URL_A, secret: SECRET_A },
    ]);
    expect(Array.from(fake.sets.get("subscribers:assets") ?? [])).toEqual([
      expect.any(String),
    ]);
  });

  it("does not accept legacy v1 ciphertext on a record that already has an id", async () => {
    const identified = JSON.stringify({
      id: randomUUID(),
      url: URL_A,
      address: ORG_A,
      events: ["assets"],
      secret: encryptSecret(SECRET_A),
    });
    fake.sets.set("subscribers:assets", new Set([identified]));
    fake.sets.set(`webhook-org:${ORG_A}`, new Set([identified, "__index_v1__"]));

    const targets = await resolverCapture.resolver!("assets", ORG_A);
    expect(targets[0]?.secret).toBeUndefined();
  });

  it("migrates id-bearing plaintext fallback records in place once encryption is configured", async () => {
    delete process.env.QTRUST_WEBHOOK_ENC_KEY;
    expect((await subscribe(ORG_A, URL_A, SECRET_A, ["assets"])).statusCode).toBe(200);
    const fallback = recordFor(ORG_A, URL_A);
    expect(fallback.id).toBeTruthy();
    expect(fallback.secret).toBe(SECRET_A);

    process.env.QTRUST_WEBHOOK_ENC_KEY = ENC_KEY;
    const resolver = resolverCapture.resolver!;
    expect((await resolver("assets", ORG_A))[0]?.secret).toBeUndefined();

    expect((await subscribe(ORG_A, URL_B, SECRET_B, ["billing"])).statusCode).toBe(200);
    const migrated = recordFor(ORG_A, URL_A);
    expect(migrated.id).toBe(fallback.id);
    expect(migrated.secret?.startsWith("enc.v3.")).toBe(true);
    expect(
      decryptIdentityBoundSecret(
        migrated.secret!,
        webhookSubscriptionSecretAad({
          address: ORG_A,
          subscriptionId: migrated.id!,
          url: URL_A,
        }),
      ),
    ).toBe(SECRET_A);
    expect(await resolver("assets", ORG_A)).toEqual([
      { url: URL_A, secret: SECRET_A },
    ]);
  });

  it("keeps an undecryptable legacy record intact instead of silently replacing its ciphertext", async () => {
    process.env.QTRUST_WEBHOOK_ENC_KEY =
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    const wrongKeyCiphertext = encryptSecret(SECRET_A);
    process.env.QTRUST_WEBHOOK_ENC_KEY = ENC_KEY;
    const legacyRaw = JSON.stringify({
      url: URL_A,
      address: ORG_A,
      events: ["assets"],
      secret: wrongKeyCiphertext,
    });
    fake.sets.set("subscribers:assets", new Set([legacyRaw]));
    expect((await subscribe(ORG_A, URL_B, SECRET_B, ["billing"])).statusCode).toBe(200);

    const preserved = JSON.parse(legacyRaw) as StoredRecord;
    expect(preserved.secret).toBe(wrongKeyCiphertext);
    const bucketRecords = Array.from(fake.sets.get("subscribers:assets") ?? []).map(
      (raw) => JSON.parse(raw) as StoredRecord,
    );
    expect(
      bucketRecords.some(
        (record) => record.url === URL_A && record.secret === wrongKeyCiphertext,
      ),
    ).toBe(true);
    expect(bucketRecords.find((record) => record.url === URL_A)?.id).toBeUndefined();
    expect(orgRecords(ORG_A).find((item) => item.url === URL_A)?.secret).toBe(
      wrongKeyCiphertext,
    );
    // The legacy v2 helper remains available for the pre-identity subscription AAD.
    expect(legacyWebhookSubscriptionSecretAad(ORG_A, URL_A)).toBe(
      `${ORG_A.toLowerCase()}|${URL_A}`,
    );
  });
});
