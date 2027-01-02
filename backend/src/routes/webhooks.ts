
import type { FastifyInstance } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { bindingAddress, orgScopeViolation, requireApiKey, subjectAddress } from "../middleware/auth.js";
import { isPublicHttpsUrl, verifyWebhookDestination } from "../services/webhook.js"; // REG-19
import {
  decryptIdentityBoundSecret,
  decryptLegacySecret,
  encryptIdentityBoundSecret,
  encryptionConfigured,
} from "../services/secret-box.js";
import {
  legacyWebhookSubscriptionSecretAad,
  webhookSubscriptionSecretAad,
} from "../services/webhook-secret-identity.js";
import { setSubscriberResolver } from "../services/webhook.js";
import { isValidAddress } from "../config.js";
import { WebhookSubscribeSchema, WebhookUnsubscribeSchema } from "../schemas/index.js";

const SUBSCRIPTION_EVENT_PREFIX = "subscribers:";
const SUBSCRIPTION_ORG_INDEX_PREFIX = "webhook-org:";
const SUBSCRIPTION_ORG_INDEX_MARKER = "__index_v1__";

interface StoredSubscription {
  id?: string;
  url?: string;
  address?: string;
  secret?: string;
  events?: string[];
}

interface OrgSubscriptionRecord {
  raw: string;
  subscription: StoredSubscription;
  events: string[];
}

interface OrgSubscriptionState {
  records: OrgSubscriptionRecord[];
  indexComplete: boolean;
}

interface StoreMutation {
  key: string;
  value: string;
}

interface StorePlan {
  remove: StoreMutation[];
  add: StoreMutation[];
}

function eventBucketKey(event: string): string {
  return `${SUBSCRIPTION_EVENT_PREFIX}${event}`;
}

function orgIndexKey(address: string): string {
  return `${SUBSCRIPTION_ORG_INDEX_PREFIX}${address.toLowerCase()}`;
}

function stringEvents(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  // QT-83: the event buckets are Redis sets (one membership per event), so
  // duplicate names in a stored record must not be counted as separate
  // subscriptions or removals.
  return Array.from(
    new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0)),
  );
}

function parseStoredSubscription(raw: string): StoredSubscription | null {
  try {
    const parsed = JSON.parse(raw) as {
      id?: unknown;
      url?: unknown;
      address?: unknown;
      secret?: unknown;
      events?: unknown;
    };
    if (typeof parsed.url !== "string" || typeof parsed.address !== "string") return null;
    return {
      ...(typeof parsed.id === "string" && parsed.id.length > 0 ? { id: parsed.id } : {}),
      url: parsed.url,
      address: parsed.address,
      ...(typeof parsed.secret === "string" ? { secret: parsed.secret } : {}),
      events: stringEvents(parsed.events),
    };
  } catch {
    return null;
  }
}

function canonicalSubscription(record: OrgSubscriptionRecord): string {
  return JSON.stringify({
    ...(record.subscription.id !== undefined ? { id: record.subscription.id } : {}),
    url: record.subscription.url,
    address: record.subscription.address,
    ...(record.subscription.secret !== undefined ? { secret: record.subscription.secret } : {}),
    events: record.events,
  });
}

class WebhookStoreUnavailableError extends Error {
  constructor(message = "Webhook storage unavailable") {
    super(message);
    this.name = "WebhookStoreUnavailableError";
  }
}

const REDIS_MUTATION_LOCK_PREFIX = "qtrust:webhooks:lock:";
const REDIS_MUTATION_VERSION_PREFIX = "qtrust:webhooks:version:";
const MAX_REDIS_MUTATION_ATTEMPTS = 5;

/**
 * Commit a webhook mutation only if the caller still owns its lease and the
 * subscriber snapshot it planned from is current. Redis executes this script
 * atomically, so a writer paused beyond its lease cannot remove or restore a
 * subscription after a competing commit. The version check makes the read /
 * quota-check / mutation sequence a per-address compare-and-swap even when
 * planning happens before the short commit lease is acquired.
 */
const REDIS_MUTATION_COMMIT_LUA = `
local lockToken = redis.call('GET', KEYS[1])
if lockToken ~= ARGV[1] then
  return -1
end

local currentVersion = redis.call('GET', KEYS[2]) or '0'
if currentVersion ~= ARGV[2] then
  return -2
end

local versionNumber = tonumber(currentVersion)
local removalCount = tonumber(ARGV[3])
local argumentCount = #ARGV - 3
if not versionNumber
  or not removalCount
  or versionNumber % 1 ~= 0
  or removalCount < 0
  or removalCount % 1 ~= 0
  or argumentCount % 2 ~= 0
  or removalCount > argumentCount / 2
then
  return redis.error_reply('invalid webhook mutation payload')
end

-- Validate key types before any write: a mid-script type error would not roll
-- back writes Redis already applied.
for i = 4, #ARGV, 2 do
  local keyType = redis.call('TYPE', ARGV[i])
  if keyType.ok ~= 'none' and keyType.ok ~= 'set' then
    return redis.error_reply('webhook subscriber bucket is not a set')
  end
end

local removed = 0
for i = 1, removalCount do
  local key = ARGV[2 + (i * 2)]
  local raw = ARGV[3 + (i * 2)]
  removed = removed + redis.call('SREM', key, raw)
end

for i = 4 + (removalCount * 2), #ARGV, 2 do
  redis.call('SADD', ARGV[i], ARGV[i + 1])
end

redis.call('SET', KEYS[2], tostring(versionNumber + 1))
return removed
`;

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

  async function withMemoryMutationLock<T>(
    address: string,
    task: () => Promise<T>,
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
      return await task();
    } finally {
      release();
      if (memoryMutationQueues.get(key) === tail) memoryMutationQueues.delete(key);
    }
  }

  async function withRedisMutationLock<T>(
    address: string,
    task: (handle: { client: Redis; key: string; token: string }) => Promise<T>,
  ): Promise<T> {
    // Only the bounded atomic commit runs under this short lease. Snapshot
    // SCAN/SMEMBERS planning happens before it and is fenced by the version
    // check inside REDIS_MUTATION_COMMIT_LUA.
    const client = redisStore();
    const key = `${REDIS_MUTATION_LOCK_PREFIX}${address.toLowerCase()}`;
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
      return await task({ client, key, token });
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

  function redisVersionKey(address: string): string {
    return `${REDIS_MUTATION_VERSION_PREFIX}${address.toLowerCase()}`;
  }

  // QT-83: subscription mutations read the org index, build a migration plan,
  // and commit it. Redis commits are version-fenced by
  // REDIS_MUTATION_COMMIT_LUA after planning outside the short commit lease;
  // memory mutations hold the per-organisation queue for the whole
  // read-plan-write sequence.

  async function storeMembers(key: string): Promise<string[]> {
    if (redisConfigured()) return redisStore().smembers(key);
    return Array.from(memoryStore.get(key) ?? []);
  }

  async function storeKeysWithPrefix(prefix: string): Promise<string[]> {
    if (redisConfigured()) {
      const client = redisStore();
      // REG-20: SCAN not KEYS (blocking O(N) on live Redis)
      const keys: string[] = [];
      let cursor = "0";
      do {
        const [nextCursor, batch] = await client.scan(
          cursor,
          "MATCH",
          `${prefix}*`,
          "COUNT",
          100,
        );
        cursor = nextCursor;
        keys.push(...batch);
      } while (cursor !== "0");
      return keys;
    }
    return Array.from(memoryStore.keys()).filter((key) => key.startsWith(prefix));
  }

  async function storeKeys(): Promise<string[]> {
    return storeKeysWithPrefix(SUBSCRIPTION_EVENT_PREFIX);
  }

  async function commitMemorySubscriptionPlan(plan: StorePlan): Promise<void> {
    if (!plan.remove.length && !plan.add.length) return;
    // Memory fallback is updated from a detached copy, then swapped in one
    // synchronous step so a failed/partial mutation cannot leak into readers.
    const next = new Map<string, Set<string>>();
    for (const [key, set] of memoryStore) next.set(key, new Set(set));
    for (const { key, value } of plan.remove) {
      const set = next.get(key);
      if (!set) continue;
      set.delete(value);
      if (set.size === 0) next.delete(key);
    }
    for (const { key, value } of plan.add) {
      let set = next.get(key);
      if (!set) {
        set = new Set();
        next.set(key, set);
      }
      set.add(value);
    }
    memoryStore.clear();
    for (const [key, set] of next) memoryStore.set(key, set);
  }

  async function orgSubscriptionState(address: string): Promise<OrgSubscriptionState> {
    const lower = address.toLowerCase();
    const members = await storeMembers(orgIndexKey(address));
    const indexComplete = members.includes(SUBSCRIPTION_ORG_INDEX_MARKER);
    const recordsByRaw = new Map<string, OrgSubscriptionRecord>();
    const addIndexedMember = (raw: string): void => {
      if (raw === SUBSCRIPTION_ORG_INDEX_MARKER) return;
      const parsed = parseStoredSubscription(raw);
      if (!parsed || parsed.address!.toLowerCase() !== lower) return;
      const existing = recordsByRaw.get(raw);
      if (existing) return;
      recordsByRaw.set(raw, {
        raw,
        subscription: parsed,
        events: stringEvents(parsed.events),
      });
    };
    for (const raw of members) addIndexedMember(raw);
    if (indexComplete) {
      return { records: Array.from(recordsByRaw.values()), indexComplete: true };
    }
    // Compatibility path for subscriptions written before the per-org index
    // existed. The first mutation migrates this org's records atomically.
    for (const key of await storeKeys()) {
      const event = key.slice(SUBSCRIPTION_EVENT_PREFIX.length);
      for (const raw of await storeMembers(key)) {
        const parsed = parseStoredSubscription(raw);
        if (!parsed || parsed.address!.toLowerCase() !== lower) continue;
        const explicit = stringEvents(parsed.events);
        const events = explicit.length ? explicit : [event];
        const existing = recordsByRaw.get(raw);
        if (existing) {
          for (const item of events) {
            if (!existing.events.includes(item)) existing.events.push(item);
          }
        } else {
          recordsByRaw.set(raw, {
            raw,
            subscription: parsed,
            events: [...events],
          });
        }
      }
    }
    return { records: Array.from(recordsByRaw.values()), indexComplete: false };
  }

  // QT-24: per-organisation subscription cap. Subscriptions are stored per
  // event bucket, so without a cap one tenant could grow Redis unboundedly
  // (one key + record per event name).
  const MAX_SUBSCRIPTIONS_PER_ORG = (() => {
    const raw = Number(process.env.QTRUST_WEBHOOK_MAX_PER_ORG);
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 25;
  })();

  const onPlaintextFallback = (): void => {
    app.log.warn("QTRUST_WEBHOOK_ENC_KEY not set — webhook secrets are stored UNENCRYPTED");
  };

  function decryptSubscriptionSecret(subscription: StoredSubscription): string | undefined {
    if (!subscription.secret) return undefined;
    if (!subscription.url || !subscription.address) {
      throw new Error("Webhook subscription is missing its address or URL identity");
    }
    if (subscription.id) {
      return decryptIdentityBoundSecret(
        subscription.secret,
        webhookSubscriptionSecretAad({
          address: subscription.address,
          subscriptionId: subscription.id,
          url: subscription.url,
        }),
      );
    }
    // Records written before immutable subscription ids existed remain on the
    // explicit legacy path until a write migrates them. A record that carries
    // an id can never fall back here.
    return decryptLegacySecret(
      subscription.secret,
      legacyWebhookSubscriptionSecretAad(subscription.address, subscription.url),
    );
  }

  function migrateSubscriptionRecord(record: OrgSubscriptionRecord): OrgSubscriptionRecord {
    const subscription = record.subscription;
    if (!subscription.url || !subscription.address) return record;
    if (subscription.id) {
      // An id alone does not prove the secret is encrypted: records created
      // during the non-production plaintext fallback carry an id with a
      // plaintext secret. Once a key is configured, encrypt that secret in
      // place under the existing id so identity-bound decryption stays strict.
      // Non-v3 ciphertext on an id-bearing record is deliberately not migrated
      // here; it is rejected by the resolver instead.
      if (
        !subscription.secret ||
        subscription.secret.startsWith("enc.") ||
        !encryptionConfigured()
      ) {
        return record;
      }
      const secret = encryptIdentityBoundSecret(
        subscription.secret,
        webhookSubscriptionSecretAad({
          address: subscription.address,
          subscriptionId: subscription.id,
          url: subscription.url,
        }),
        onPlaintextFallback,
      );
      const upgraded: StoredSubscription = {
        id: subscription.id,
        url: subscription.url,
        address: subscription.address,
        secret,
        events: record.events,
      };
      return {
        raw: canonicalSubscription({ raw: "", subscription: upgraded, events: record.events }),
        subscription: upgraded,
        events: record.events,
      };
    }
    const subscriptionId = randomUUID();
    let secret = subscription.secret;
    if (secret) {
      try {
        const plaintext = decryptLegacySecret(
          secret,
          legacyWebhookSubscriptionSecretAad(subscription.address, subscription.url),
        );
        secret = encryptIdentityBoundSecret(
          plaintext,
          webhookSubscriptionSecretAad({
            address: subscription.address,
            subscriptionId,
            url: subscription.url,
          }),
          onPlaintextFallback,
        );
      } catch {
        // Keep an undecryptable legacy record and its ciphertext byte-for-byte
        // intact rather than corrupting it or attaching a misleading new id.
        return record;
      }
    }
    const upgraded: StoredSubscription = {
      id: subscriptionId,
      url: subscription.url,
      address: subscription.address,
      ...(secret !== undefined ? { secret } : {}),
      events: record.events,
    };
    return {
      raw: canonicalSubscription({ raw: "", subscription: upgraded, events: record.events }),
      subscription: upgraded,
      events: record.events,
    };
  }

  function planRemoveRecord(plan: StorePlan, record: OrgSubscriptionRecord): void {
    for (const event of record.events) {
      plan.remove.push({ key: eventBucketKey(event), value: record.raw });
    }
    if (record.subscription.address) {
      plan.remove.push({
        key: orgIndexKey(record.subscription.address),
        value: record.raw,
      });
    }
  }

  function planCanonicalizeIndex(plan: StorePlan, record: OrgSubscriptionRecord): void {
    const canonical = canonicalSubscription(record);
    if (canonical !== record.raw) {
      for (const event of record.events) {
        plan.remove.push({ key: eventBucketKey(event), value: record.raw });
        plan.add.push({ key: eventBucketKey(event), value: canonical });
      }
      if (record.subscription.address) {
        plan.remove.push({
          key: orgIndexKey(record.subscription.address),
          value: record.raw,
        });
      }
    }
    if (record.subscription.address) {
      plan.add.push({
        key: orgIndexKey(record.subscription.address),
        value: canonical,
      });
    }
  }

  function planReplaceRecord(
    plan: StorePlan,
    current: OrgSubscriptionRecord,
    replacement: OrgSubscriptionRecord,
  ): void {
    planRemoveRecord(plan, current);
    for (const event of replacement.events) {
      plan.add.push({ key: eventBucketKey(event), value: replacement.raw });
    }
    if (replacement.subscription.address) {
      plan.add.push({
        key: orgIndexKey(replacement.subscription.address),
        value: replacement.raw,
      });
    }
  }

  type RedisMutationOutcome =
    | { status: "committed"; removed: number }
    | { status: "lock_lost" }
    | { status: "version_conflict" };

  async function commitRedisSubscriptionChange(
    client: Redis,
    lockKey: string,
    token: string,
    address: string,
    expectedVersion: string,
    removals: StoreMutation[],
    additions: StoreMutation[],
  ): Promise<RedisMutationOutcome> {
    const args: string[] = [token, expectedVersion, String(removals.length)];
    for (const { key, value } of removals) args.push(key, value);
    for (const { key, value } of additions) args.push(key, value);
    const result = Number(
      await client.eval(
        REDIS_MUTATION_COMMIT_LUA,
        2,
        lockKey,
        redisVersionKey(address),
        ...args,
      ),
    );
    if (result === -1) return { status: "lock_lost" };
    if (result === -2) return { status: "version_conflict" };
    if (!Number.isFinite(result) || result < 0) {
      throw new WebhookStoreUnavailableError("Webhook mutation commit failed");
    }
    return { status: "committed", removed: result };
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
    if (!secret || secret.length < 16) {
      return reply.status(400).send({ error: "secret (>= 16 chars) is required", code: "secret_required" });
    }
    if (
      process.env.NODE_ENV === "production" ||
      process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION === "1"
    ) {
      if (!(await verifyWebhookDestination(url))) {
        return reply.status(422).send({
          error: "Webhook destination ownership verification failed",
          code: "webhook_destination_unverified",
        });
      }
    }
    const eventList = events && events.length ? Array.from(new Set(events)) : ["*"];
    const buildPlan = (
      state: OrgSubscriptionState,
    ): { plan: StorePlan; limitExceeded: boolean } => {
      // QT-24: cap distinct URLs per organisation, and upsert by
      // (address, url): re-subscribing replaces the stored secret/events
      // instead of appending a duplicate record.
      const existingUrls = new Set(
        state.records
          .map((record) => record.subscription.url)
          .filter((item): item is string => typeof item === "string" && item.length > 0),
      );
      if (!existingUrls.has(url) && existingUrls.size >= MAX_SUBSCRIPTIONS_PER_ORG) {
        return { plan: { remove: [], add: [] }, limitExceeded: true };
      }
      const existingSubscription = state.records.find(
        (record) => record.subscription.url === url && record.subscription.id,
      );
      // Rotation updates the secret in place while preserving the immutable
      // subscription id, so the new ciphertext has the same tenant scope.
      const subscriptionId = existingSubscription?.subscription.id ?? randomUUID();
      const plan: StorePlan = { remove: [], add: [] };
      for (const record of state.records) {
        if (record.subscription.url === url) {
          planRemoveRecord(plan, record);
          continue;
        }
        const migrated = migrateSubscriptionRecord(record);
        if (migrated !== record) {
          planReplaceRecord(plan, record, migrated);
        } else if (!state.indexComplete) {
          planCanonicalizeIndex(plan, migrated);
        }
      }
      const subscription: StoredSubscription = {
        id: subscriptionId,
        url,
        address,
        events: eventList,
        secret: encryptIdentityBoundSecret(
          secret,
          webhookSubscriptionSecretAad({ address, subscriptionId, url }),
          onPlaintextFallback,
        ),
      };
      const stored = canonicalSubscription({ raw: "", subscription, events: eventList });
      for (const event of eventList) {
        plan.add.push({ key: eventBucketKey(event), value: stored });
      }
      plan.add.push({ key: orgIndexKey(address), value: stored });
      if (!state.indexComplete) {
        plan.add.push({
          key: orgIndexKey(address),
          value: SUBSCRIPTION_ORG_INDEX_MARKER,
        });
      }
      return { plan, limitExceeded: false };
    };
    let limitExceeded = false;
    try {
      if (redisConfigured()) {
        let committed = false;
        for (let attempt = 0; attempt < MAX_REDIS_MUTATION_ATTEMPTS; attempt++) {
          const client = redisStore();
          // Read the fence before scanning. Any commit after this point
          // advances the version and invalidates this snapshot at commit time.
          const expectedVersion =
            (await client.get(redisVersionKey(address))) ?? "0";
          const state = await orgSubscriptionState(address);
          const { plan, limitExceeded: overLimit } = buildPlan(state);
          if (overLimit) {
            limitExceeded = true;
            committed = true;
            break;
          }
          const outcome = await withRedisMutationLock(
            address,
            ({ client: lockedClient, key, token }) =>
              commitRedisSubscriptionChange(
                lockedClient,
                key,
                token,
                address,
                expectedVersion,
                plan.remove,
                plan.add,
              ),
          );
          if (outcome.status === "lock_lost") {
            throw new WebhookStoreUnavailableError("Webhook mutation lock lost");
          }
          if (outcome.status === "version_conflict") continue;
          committed = true;
          break;
        }
        if (!committed) {
          throw new WebhookStoreUnavailableError("Webhook mutation did not commit");
        }
      } else {
        limitExceeded = await withMemoryMutationLock(address, async () => {
          const state = await orgSubscriptionState(address);
          const { plan, limitExceeded: overLimit } = buildPlan(state);
          if (overLimit) return true;
          await commitMemorySubscriptionPlan(plan);
          return false;
        });
      }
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
    // QT-83: without an explicit event filter, all of the URL's events are
    // removed. With a filter, the record is rewritten to the remaining set.
    const buildPlan = (
      state: OrgSubscriptionState,
    ): { plan: StorePlan; removed: number } => {
      // QT-83: read the org index instead of sweeping every Redis bucket.
      // Removal, partial-event rewrite, and legacy migration share one atomic
      // plan so an omitted event list can never leave a stale membership.
      const filter = events && events.length ? new Set(events) : null;
      const plan: StorePlan = { remove: [], add: [] };
      let removedCount = 0;
      for (const record of state.records) {
        if (record.subscription.url !== url) {
          const migrated = migrateSubscriptionRecord(record);
          if (migrated !== record) {
            planReplaceRecord(plan, record, migrated);
          } else if (!state.indexComplete) {
            planCanonicalizeIndex(plan, migrated);
          }
          continue;
        }
        const matching = filter
          ? record.events.filter((event) => filter.has(event))
          : record.events;
        if (filter && matching.length === 0) {
          const migrated = migrateSubscriptionRecord(record);
          if (migrated !== record) {
            planReplaceRecord(plan, record, migrated);
          } else if (!state.indexComplete) {
            planCanonicalizeIndex(plan, migrated);
          }
          continue;
        }
        // Count distinct set memberships: one event name is one Redis set
        // member even if an older stored record repeated it.
        removedCount += new Set(matching).size;
        planRemoveRecord(plan, record);
        const remaining = filter
          ? record.events.filter((event) => !filter.has(event))
          : [];
        if (remaining.length > 0) {
          const migrated = migrateSubscriptionRecord(record);
          const updatedSubscription: StoredSubscription = {
            ...migrated.subscription,
            events: remaining,
          };
          const updated = canonicalSubscription({
            raw: "",
            subscription: updatedSubscription,
            events: remaining,
          });
          for (const event of remaining) {
            plan.add.push({ key: eventBucketKey(event), value: updated });
          }
          plan.add.push({ key: orgIndexKey(address), value: updated });
        }
      }
      if (!state.indexComplete && state.records.length > 0) {
        plan.add.push({
          key: orgIndexKey(address),
          value: SUBSCRIPTION_ORG_INDEX_MARKER,
        });
      }
      return { plan, removed: removedCount };
    };
    let removed = 0;
    try {
      if (redisConfigured()) {
        let committed = false;
        for (let attempt = 0; attempt < MAX_REDIS_MUTATION_ATTEMPTS; attempt++) {
          const client = redisStore();
          const expectedVersion =
            (await client.get(redisVersionKey(address))) ?? "0";
          const state = await orgSubscriptionState(address);
          const { plan, removed: plannedRemoved } = buildPlan(state);
          const outcome = await withRedisMutationLock(
            address,
            ({ client: lockedClient, key, token }) =>
              commitRedisSubscriptionChange(
                lockedClient,
                key,
                token,
                address,
                expectedVersion,
                plan.remove,
                plan.add,
              ),
          );
          if (outcome.status === "lock_lost") {
            throw new WebhookStoreUnavailableError("Webhook mutation lock lost");
          }
          if (outcome.status === "version_conflict") continue;
          removed = plannedRemoved;
          committed = true;
          break;
        }
        if (!committed) {
          throw new WebhookStoreUnavailableError("Webhook mutation did not commit");
        }
      } else {
        removed = await withMemoryMutationLock(address, async () => {
          const state = await orgSubscriptionState(address);
          const { plan, removed: plannedRemoved } = buildPlan(state);
          await commitMemorySubscriptionPlan(plan);
          return plannedRemoved;
        });
      }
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
    const byId = new Map<string, { id: string; url: string; address: string; events: string[] }>();
    const addToList = (url: string, address: string, events: string[]): void => {
      const id = createHash("sha256").update(url).digest("hex").slice(0, 16);
      const existing = byId.get(id);
      if (existing) {
        for (const event of events) {
          if (!existing.events.includes(event)) existing.events.push(event);
        }
      } else {
        byId.set(id, { id, url, address, events: [...events] });
      }
    };
    try {
      if (scopedAddress !== null) {
        const state = await orgSubscriptionState(scopedAddress);
        for (const record of state.records) {
          const url = record.subscription.url ?? "";
          const address = record.subscription.address ?? "";
          if (!url || address.toLowerCase() !== scopedAddress) continue;
          addToList(url, address, record.events);
        }
      } else {
        for (const key of await storeKeys()) {
          const event = key.slice(SUBSCRIPTION_EVENT_PREFIX.length);
          for (const raw of await storeMembers(key)) {
            const parsed = parseStoredSubscription(raw);
            if (!parsed?.url || !parsed.address) continue;
            addToList(parsed.url, parsed.address, [event]);
          }
        }
      }
    } catch (err) {
      app.log.warn({ err }, "Webhook subscriber listing failed");
      return reply.status(503).send({ error: "Webhook storage unavailable" });
    }
    return { subscribers: Array.from(byId.values()), storage: redisConfigured() ? "redis" : "memory" };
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
    if (eventAddress) {
      // QT-83: an org-targeted event reads only that org's indexed
      // subscriptions, avoiding a scan of every tenant's event bucket.
      const state = await orgSubscriptionState(eventAddress);
      for (const record of state.records) {
        const parsed = record.subscription;
        if (!parsed.url || !parsed.address) continue;
        if (parsed.address.toLowerCase() !== eventAddress) continue;
        if (!record.events.includes(eventType) && !record.events.includes("*")) continue;
        const dedupeKey = `${parsed.address}|${parsed.url}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        let secret: string | undefined;
        try {
          secret = decryptSubscriptionSecret(parsed);
        } catch {
          console.warn(`Webhook subscriber ${parsed.url}: undecryptable secret - delivering unsigned`);
        }
        out.push({ url: parsed.url, secret });
      }
      return out;
    }
    for (const key of keys) {
      const records = await storeMembers(key);
      for (const raw of records) {
        try {
          const parsed = parseStoredSubscription(raw);
          if (!parsed?.url) continue;
          const dedupeKey = `${parsed.address ?? ""}|${parsed.url}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          let secret: string | undefined;
          try {
            secret = decryptSubscriptionSecret(parsed);
          } catch { console.warn(`Webhook subscriber ${parsed.url}: undecryptable secret — delivering unsigned`); }
          out.push({ url: parsed.url, secret });
        } catch { continue; }
      }
    }
    return out;
  });
}
