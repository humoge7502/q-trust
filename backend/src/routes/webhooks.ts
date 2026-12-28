
import type { FastifyInstance } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { bindingAddress, orgScopeViolation, requireApiKey, subjectAddress } from "../middleware/auth.js";
import { isPublicHttpsUrl } from "../services/webhook.js"; // REG-19
import { encryptSecret, decryptSecret } from "../services/secret-box.js";
import { setSubscriberResolver } from "../services/webhook.js";
import { isValidAddress } from "../config.js";
import { WebhookSubscribeSchema, WebhookUnsubscribeSchema } from "../schemas/index.js";

class WebhookStoreUnavailableError extends Error {
  constructor(message = "Webhook storage unavailable") {
    super(message);
    this.name = "WebhookStoreUnavailableError";
  }
}

/**
 * Subscriber storage is Redis-backed whenever Redis is configured. Every
 * operation requires that connection to be ready; a configured-but-unavailable
 * Redis fails closed (503) instead of silently writing to process-local memory,
 * where records would disappear on reconnect. The in-memory store is used only
 * when no Redis client is configured (serverless deployments without Redis) and
 * is reported as `storage: "memory"` so callers know it is not durable.
 */
export async function registerWebhookRoutes(app: FastifyInstance, redis: Redis | null): Promise<void> {
  // Fastify may pass a plugin-options object (or undefined) as the second
  // argument when this plugin is registered via app.register(). Only a real
  // client exposing the storage API counts as Redis; anything else keeps the
  // intentional no-Redis (serverless) memory mode.
  const redisClient: Redis | null =
    redis &&
    typeof (redis as Partial<Redis>).sadd === "function" &&
    typeof (redis as Partial<Redis>).smembers === "function"
      ? redis
      : null;
  const redisConfigured = (): boolean => redisClient !== null;
  const redisStore = (): Redis => {
    if (!redisClient) throw new WebhookStoreUnavailableError("Redis is not configured");
    if (redisClient.status !== "ready") throw new WebhookStoreUnavailableError();
    return redisClient;
  };

  /** Fallback store: key -> raw JSON records, mirroring Redis sets. */
  const memoryStore = new Map<string, Set<string>>();
  const memoryMutationQueues = new Map<string, Promise<void>>();

  type StoredSubscriptionRemoval = { key: string; raw: string };
  type MutationFence = { key: string; token: string } | null;

  async function withMemoryMutationLock<T>(
    address: string,
    task: (fence: MutationFence) => Promise<T>,
  ): Promise<T> {
    const key = address.toLowerCase();
    const previous = memoryMutationQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => gate);
    memoryMutationQueues.set(key, tail);
    await previous.catch(() => undefined);
    try {
      return await task(null);
    } finally {
      release();
      if (memoryMutationQueues.get(key) === tail) memoryMutationQueues.delete(key);
    }
  }

  async function withRedisMutationLock<T>(
    address: string,
    task: (fence: MutationFence) => Promise<T>,
  ): Promise<T> {
    const client = redisStore();
    const key = `qtrust:webhooks:lock:${address.toLowerCase()}`;
    const token = randomUUID();
    let acquired = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await client.set(key, token, "PX", 5000, "NX");
      if (result === "OK") {
        acquired = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (!acquired) {
      throw new WebhookStoreUnavailableError("Webhook mutation lock timeout");
    }
    try {
      return await task({ key, token });
    } finally {
      try {
        await client.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          key,
          token,
        );
      } catch {
        // The lock TTL expires on its own if Redis is unreachable during release.
      }
    }
  }

  async function withMutationLock<T>(
    address: string,
    task: (fence: MutationFence) => Promise<T>,
  ): Promise<T> {
    return redisConfigured()
      ? withRedisMutationLock(address, task)
      : withMemoryMutationLock(address, task);
  }

  async function storeMembers(key: string): Promise<string[]> {
    if (redisConfigured()) return redisStore().smembers(key);
    return Array.from(memoryStore.get(key) ?? []);
  }

  async function storeKeys(): Promise<string[]> {
    if (redisConfigured()) {
      const client = redisStore();
      // REG-20: SCAN not KEYS (blocking O(N) on live Redis)
      const keys: string[] = [];
      let cursor = "0";
      do {
        const [nextCursor, batch] = await client.scan(
          cursor,
          "MATCH",
          "subscribers:*",
          "COUNT",
          100,
        );
        cursor = nextCursor;
        keys.push(...batch);
      } while (cursor !== "0");
      return keys;
    }
    return Array.from(memoryStore.keys());
  }

  // QT-24: per-organisation subscription cap. Subscriptions are stored per
  // event bucket, so without a cap one tenant could grow Redis unboundedly
  // (one key + record per event name).
  const MAX_SUBSCRIPTIONS_PER_ORG = (() => {
    const raw = Number(process.env.QTRUST_WEBHOOK_MAX_PER_ORG);
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 25;
  })();

  async function planSubscriptionUpsert(
    address: string,
    url: string,
  ): Promise<{ limitExceeded: boolean; removals: StoredSubscriptionRemoval[] }> {
    const normalizedAddress = address.toLowerCase();
    const existingUrls = new Set<string>();
    const removals: StoredSubscriptionRemoval[] = [];
    for (const key of await storeKeys()) {
      for (const raw of await storeMembers(key)) {
        let parsed: { url?: unknown; address?: unknown };
        try {
          parsed = JSON.parse(raw) as { url?: unknown; address?: unknown };
        } catch {
          continue;
        }
        if (
          typeof parsed.address !== "string" ||
          parsed.address.toLowerCase() !== normalizedAddress
        ) {
          continue;
        }
        if (typeof parsed.url === "string") existingUrls.add(parsed.url);
        if (parsed.url === url) removals.push({ key, raw });
      }
    }
    return {
      limitExceeded: !existingUrls.has(url) && existingUrls.size >= MAX_SUBSCRIPTIONS_PER_ORG,
      removals,
    };
  }

  async function collectSubscriptionRemovals(
    keys: string[],
    address: string,
    url: string,
  ): Promise<StoredSubscriptionRemoval[]> {
    const normalizedAddress = address.toLowerCase();
    const removals: StoredSubscriptionRemoval[] = [];
    for (const key of keys) {
      for (const raw of await storeMembers(key)) {
        let parsed: { url?: unknown; address?: unknown };
        try {
          parsed = JSON.parse(raw) as { url?: unknown; address?: unknown };
        } catch {
          continue;
        }
        if (
          parsed.url === url &&
          typeof parsed.address === "string" &&
          parsed.address.toLowerCase() === normalizedAddress
        ) {
          removals.push({ key, raw });
        }
      }
    }
    return removals;
  }

  async function commitSubscriptionChange(
    removals: StoredSubscriptionRemoval[],
    additions: Array<{ key: string; value: string }>,
    fence: MutationFence,
  ): Promise<number> {
    if (redisConfigured()) {
      if (!fence) throw new WebhookStoreUnavailableError("Webhook mutation lock missing");
      // Fenced atomic commit: verify the caller still owns the mutation lock
      // before changing anything, then apply all removals/additions in one
      // Lua invocation. A writer whose lease expired while planning cannot
      // overwrite a newer subscription plan or race quota checks.
      const args: string[] = [fence.token, String(removals.length)];
      for (const { key, raw } of removals) args.push(key, raw);
      for (const { key, value } of additions) args.push(key, value);
      const removed = await redisStore().eval(
        `if redis.call('get', KEYS[1]) ~= ARGV[1] then
           return redis.error_reply('WEBHOOK_LOCK_LOST')
         end
         local removed = 0
         local rem = tonumber(ARGV[2])
         local i = 3
         for _ = 1, rem do
           removed = removed + redis.call('srem', ARGV[i], ARGV[i + 1])
           i = i + 2
         end
         while i <= #ARGV do
           redis.call('sadd', ARGV[i], ARGV[i + 1])
           i = i + 2
         end
         return removed`,
        1,
        fence.key,
        ...args,
      );
      return Number(removed ?? 0);
    }

    let removed = 0;
    for (const { key, raw } of removals) {
      const set = memoryStore.get(key);
      if (set?.delete(raw)) removed += 1;
      if (set && set.size === 0) memoryStore.delete(key);
    }
    for (const { key, value } of additions) {
      let set = memoryStore.get(key);
      if (!set) {
        set = new Set();
        memoryStore.set(key, set);
      }
      set.add(value);
    }
    return removed;
  }

  app.post("/v1/webhooks/subscribe", {
    preHandler: requireApiKey,
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: { body: WebhookSubscribeSchema },
  }, async (request, reply) => {
    const { address, url, secret, events } = request.body as { address: string; url: string; secret?: string; events?: string[] };
    if (!address || !url) {
      return reply.status(400).send({ error: "address and url are required" });
    }
    if (!isValidAddress(address)) {
      return reply.status(400).send({ error: "Invalid address format" });
    }
    // A tenant key manages its own organisation's subscriptions only.
    const scopeError = orgScopeViolation(request.operatorAuth, { address });
    if (scopeError) {
      return reply.status(403).send({ error: scopeError, code: "org_scope_mismatch" });
    }
    try { new URL(url); } catch { return reply.status(400).send({ error: "Invalid url format" }); }
    if (!isPublicHttpsUrl(url)) {
      return reply.status(400).send({ error: "URL must be public HTTPS (no localhost/private)" });
    }
    // QT-24: unsigned deliveries are not acceptable in production — a
    // receiver cannot authenticate origin without the HMAC secret.
    if (process.env.NODE_ENV === "production" && (!secret || secret.length < 16)) {
      return reply.status(400).send({ error: "secret (>= 16 chars) is required in production", code: "secret_required" });
    }
    const eventList = events && events.length ? events : ["*"];
    const stored = JSON.stringify({
      url,
      address,
      secret: encryptSecret(secret ?? "", () =>
        app.log.warn("QTRUST_WEBHOOK_ENC_KEY not set — webhook secrets are stored UNENCRYPTED"),
      ),
    });
    try {
      // QT-24: cap distinct URLs per organisation, and upsert by
      // (address, url): re-subscribing replaces the stored secret/events
      // instead of appending a duplicate record. QT-103: serialized per
      // address and committed atomically, so a failed or concurrent mutation
      // cannot lose the previously acknowledged subscription.
      const limitExceeded = await withMutationLock(address, async (fence) => {
        const plan = await planSubscriptionUpsert(address, url);
        if (plan.limitExceeded) return true;
        await commitSubscriptionChange(
          plan.removals,
          eventList.map((event) => ({
            key: event === "*" ? "subscribers:*" : `subscribers:${event}`,
            value: stored,
          })),
          fence,
        );
        return false;
      });
      if (limitExceeded) {
        return reply.status(429).send({
          error: `Subscription limit reached (${MAX_SUBSCRIPTIONS_PER_ORG} per organisation)`,
          code: "subscription_limit",
        });
      }
    } catch (err) {
      request.log.warn({ err }, "Webhook subscription storage failed");
      return reply.status(503).send({ error: "Webhook subscription storage unavailable" });
    }
    return {
      subscribed: true,
      storage: redisConfigured() ? "redis" : "memory",
      subscriber: { address, url, events: eventList, secret: secret ? "•••" : "" },
    };
  });

  app.post("/v1/webhooks/unsubscribe", {
    preHandler: requireApiKey,
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    schema: { body: WebhookUnsubscribeSchema },
  }, async (request, reply) => {
    const { address, url, events } = request.body as { address: string; url: string; events?: string[] };
    if (!address || !url) {
      return reply.status(400).send({ error: "address and url are required" });
    }
    // A tenant key manages its own organisation's subscriptions only.
    const scopeError = orgScopeViolation(request.operatorAuth, { address });
    if (scopeError) {
      return reply.status(403).send({ error: scopeError, code: "org_scope_mismatch" });
    }
    // A subscription is stored under one key per event (`subscribers:<event>`),
    // so an unsubscribe that omits `events` must sweep every bucket. Touching
    // only the wildcard key left the real subscription behind and returned
    // 200 with removed=0 — a silent no-op for any caller that did not echo the
    // exact event list back.
    let removed = 0;
    try {
      removed = await withMutationLock(address, async (fence) => {
        const keys = events && events.length
          ? events.map((event) => (event === "*" ? "subscribers:*" : `subscribers:${event}`))
          : await storeKeys();
        const removals = await collectSubscriptionRemovals(keys, address, url);
        return commitSubscriptionChange(removals, [], fence);
      });
    } catch (err) {
      request.log.warn({ err }, "Webhook unsubscription storage failed");
      return reply.status(503).send({ error: "Webhook storage unavailable" });
    }
    return { unsubscribed: removed > 0, removed };
  });

  app.get("/v1/webhooks/subscribers", { preHandler: requireApiKey }, async (request, reply) => {
    // A tenant key sees its own organisation's subscriptions only. Operator
    // keys (no binding) see every subscription, as before.
    const scope = request.operatorAuth?.org;
    const scopedAddress = scope ? (bindingAddress(scope) ?? "") : null;
    try {
      const keys = await storeKeys();
      const byId = new Map<string, { id: string; url: string; address: string; events: string[] }>();
      for (const key of keys) {
        const event = key.replace("subscribers:", "");
        const records = await storeMembers(key);
        for (const raw of records) {
          let url = "";
          let address = "";
          try {
            const parsed = JSON.parse(raw) as { url?: string; address?: string; secret?: string };
            url = typeof parsed.url === "string" ? parsed.url : "";
            address = typeof parsed.address === "string" ? parsed.address : "";
          } catch { continue; }
          if (!url) continue;
          if (scopedAddress !== null && address.toLowerCase() !== scopedAddress) continue;
          const id = createHash("sha256").update(url).digest("hex").slice(0, 16);
          const existing = byId.get(id);
          if (existing) {
            if (!existing.events.includes(event)) existing.events.push(event);
          } else {
            byId.set(id, { id, url, address, events: [event] });
          }
        }
      }
      return { subscribers: Array.from(byId.values()), storage: redisConfigured() ? "redis" : "memory" };
    } catch (err) {
      app.log.warn({ err }, "Webhook subscriber listing failed");
      return reply.status(503).send({ error: "Webhook storage unavailable" });
    }
  });

  // Delivery fan-out consults the same store the routes write to, so
  // subscriptions work with or without Redis.
  setSubscriberResolver(async (eventType: string, orgDid?: string) => {
    const keys = [`subscribers:${eventType}`, "subscribers:*"];
    // An event that names an organisation address goes only to that
    // organisation's subscriptions. Events without one, and subscriptions
    // without an address, keep the previous broadcast behaviour.
    const eventAddress = orgDid ? subjectAddress(orgDid) : null;
    const seen = new Set<string>();
    const out: Array<{ url: string; secret?: string }> = [];
    for (const key of keys) {
      const records = await storeMembers(key);
      for (const raw of records) {
        try {
          const parsed = JSON.parse(raw) as { url?: string; address?: string; secret?: string };
          if (!parsed.url || seen.has(`${parsed.address ?? ""}|${parsed.url}`)) continue;
          if (eventAddress && typeof parsed.address === "string" && parsed.address.toLowerCase() !== eventAddress) continue;
          seen.add(`${parsed.address ?? ""}|${parsed.url}`);
          let secret: string | undefined;
          try { secret = parsed.secret ? decryptSecret(parsed.secret) : undefined; } catch { console.warn(`Webhook subscriber ${parsed.url}: undecryptable secret — delivering unsigned`); }
          out.push({ url: parsed.url, secret });
        } catch { continue; }
      }
    }
    return out;
  });
}
