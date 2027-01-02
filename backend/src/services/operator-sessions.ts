import { createHash, randomBytes, scrypt, scryptSync } from "node:crypto";
import { promisify } from "node:util";
import { Redis } from "ioredis";
import { operatorSessionTtlSeconds } from "../config.js";
import { bindingLabel, parseOrgBinding, type OrgBinding } from "./org-binding.js";
import { configuredSharedRedisUrl } from "./shared-redis.js";
import { isStrictSecurityMode } from "./enterprise-config.js";

/**
 * Server-side operator session tokens.
 *
 * Static API keys are long-lived bearer credentials that get copied into
 * dashboards, scripts and CI. A leaked static key stays valid until every
 * copy is rotated by hand, so write-capable operators can instead mint
 * SHORT-LIVED session tokens (`POST /v1/auth/session`). The blast radius of
 * a leaked token is bounded three ways:
 *
 *   1. Bounded TTL — a token dies on its own after the configured sliding
 *      TTL; it never outlives the store it lives in.
 *   2. Hash-only storage — only SHA-256(token) is ever persisted (as the
 *      record id). A read of the store (Redis dump, process memory) never
 *      yields a usable credential; the raw token exists only in the
 *      createSession return value and on the operator's machine.
 *   3. Individual revocation — a token can be revoked alone, or every token
 *      minted by a key can be revoked at once via the per-key index, without
 *      touching the static keys themselves.
 *
 * Sliding window: every successful validation refreshes the TTL. An idle
 * session dies after the TTL; a session in active use stays alive — which is
 * exactly the semantics an operator wants (a stolen token that is actually
 * being used keeps working, but an abandoned one disappears silently).
 *
 * Storage tiers, checked per operation:
 *   - Redis (QTRUST_REDIS_URL / REDIS_URL) — shared across replicas; the
 *     production path. Redis keys: `qtrust:opsess:<tokenHash>` holds a JSON
 *     record {keyFingerprint, issuedAt}, and the index set
 *     `qtrust:opsess-key:<keyFingerprint>` holds the token hashes of every
 *     live session for that key (revoking a key = draining its index set).
 *   - In-memory Map — dev/local/single-instance fallback with identical
 *     semantics and lazy expiry.
 *   - Fail-closed rule — a strict deployment (production or anything without
 *     the explicit local-dev opt-in) never degrades to the in-memory store.
 *     A session that silently "survives" a Redis outage by living in one
 *     replica's process memory is state a multi-replica deployment cannot
 *     reason about (it would vanish on the next request), so production
 *     without a ready Redis refuses issuance instead. Static API keys keep
 *     working throughout — they never touch this store.
 */

/** sha256 hex of `value` — the full digest used as the token record id. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

// ── Operator-key fingerprints (brute-force hardening) ────────────────────────
// The fingerprint is derived from the RAW API KEY (a password-class secret)
// and is persisted in Redis index sets, route responses and audit logs, so
// the derivation must not be a bare fast hash: SHA-256(key) in a leaked store
// would be brute-forceable if the operator key is low-entropy. The derivation
// is therefore scrypt (adaptive KDF) over a fixed, documented salt — CodeQL
// accepts scrypt as password-safe, and a fixed salt is fine here: it only
// needs to defeat precomputation, and the fingerprint must be deterministic
// and replica-stable for the shared Redis index. Memoized per value because
// scryptSync blocks the event loop (~50ms/call) and static-auth computes the
// fingerprint on every request; the cache holds one entry per configured key.

const FINGERPRINT_SALT = "qtrust:operator-key-fingerprint:v1";
const fingerprintCache = new Map<string, string>();
// QT-90: the memo is keyed by a SHA-256 digest of the credential, never by the
// credential itself, so no plaintext key is retained in this cache.
function fingerprintCacheKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Test seam: the memo's keys, to assert plaintext credentials are not retained. */
export function fingerprintCacheKeysForTests(): string[] {
  return Array.from(fingerprintCache.keys());
}

// QT-97: the cache is a memo, not a registry — bound it so distinct credentials
// (e.g. many tenant keys) cannot grow process memory without limit.
const MAX_FINGERPRINT_CACHE = 4096;

function boundFingerprintCache(): void {
  if (fingerprintCache.size < MAX_FINGERPRINT_CACHE) return;
  const oldest = fingerprintCache.keys().next().value;
  if (oldest !== undefined) fingerprintCache.delete(oldest);
}

/**
 * First 16 hex chars of the scrypt-derived digest of `value`: a stable,
 * non-reversible identifier for the per-key revoke index, route responses
 * and audit logs. 16 hex chars (64 bits) is enough to make collision and
 * reconstruction of the underlying credential impractical while never
 * persisting the secret.
 */
export function keyFingerprint(value: string): string {
  const cacheKey = fingerprintCacheKey(value);
  let fp = fingerprintCache.get(cacheKey);
  if (fp === undefined) {
    fp = scryptSync(value, FINGERPRINT_SALT, 32).toString("hex").slice(0, 16);
    boundFingerprintCache();
    fingerprintCache.set(cacheKey, fp);
  }
  return fp;
}

/**
 * Async variant (QT-40): scryptSync blocks the event loop ~50ms on first
 * sight of a value. Async callers (session minting) use this instead; the
 * result is memoized identically, so sync/async fingerprints always agree.
 */
const scryptAsync = promisify(scrypt);
export async function keyFingerprintAsync(value: string): Promise<string> {
  const cacheKey = fingerprintCacheKey(value);
  let fp = fingerprintCache.get(cacheKey);
  if (fp === undefined) {
    const derived = (await scryptAsync(value, FINGERPRINT_SALT, 32)) as Buffer;
    fp = derived.toString("hex").slice(0, 16);
    boundFingerprintCache();
    fingerprintCache.set(cacheKey, fp);
  }
  return fp;
}

/**
 * Absolute session lifetime cap (QT-10), seconds. The sliding TTL alone
 * means an actively-used stolen token lives forever; sessions now also die
 * at issuedAt + maxAge regardless of activity. Default 24h, clamped to
 * [60s, 7d] so a mistyped env cannot mint immortal sessions.
 */
export function operatorSessionMaxAgeSeconds(): number {
  const raw = Number(process.env.QTRUST_OPERATOR_SESSION_MAX_AGE_SECONDS);
  if (!Number.isFinite(raw) || raw <= 0) return 86_400;
  return Math.min(604_800, Math.max(60, Math.floor(raw)));
}

function sessionExceededMaxAge(issuedAtMs: number | null | undefined): boolean {
  if (issuedAtMs === null || issuedAtMs === undefined || !Number.isFinite(issuedAtMs)) return false;
  return Date.now() - issuedAtMs > operatorSessionMaxAgeSeconds() * 1000;
}

const TOKEN_PREFIX = "qtrust:opsess:";
const INDEX_PREFIX = "qtrust:opsess-key:";
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * QT-97: session tokens are 32 random bytes encoded as unpadded base64url
 * (always 43 characters). The rate limiter uses this cheap shape check to
 * avoid sending arbitrary unknown API-key traffic through session storage.
 */
export function isOperatorSessionToken(value: string): boolean {
  return SESSION_TOKEN_PATTERN.test(value);
}

function requiresSharedSessions(): boolean {
  // Read per call, not at module load: the environment is juggled in tests and
  // a module-load capture would freeze whichever mode booted first.
  return isStrictSecurityMode(process.env);
}

// ── Redis client (lazy module singleton) ─────────────────────────────────────
// server.ts builds its own Redis client for webhooks/rate-limiting, but this
// service is also reachable from bare-app tests and other entrypoints, so it
// owns a lazily created singleton keyed off the same env vars. One client per
// process — repeated createSession calls must not open a new connection each.

let cachedClient: Redis | null | undefined;

function getRedis(): Redis | null {
  if (cachedClient !== undefined) return cachedClient;
  const url = configuredSharedRedisUrl();
  if (!url) {
    cachedClient = null;
    return null;
  }
  try {
    const client = new Redis(url, {
      // Same tolerant profile as server.ts: a Redis outage must never become
      // an uncaught exception — session operations degrade per-call instead.
      lazyConnect: true,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (attempt) => Math.min(attempt * 250, 5_000),
    });
    // ioredis emits connection errors asynchronously; without a listener a
    // transient outage crashes the process.
    client.on("error", () => {
      // Swallowed deliberately: every operation re-checks `status` and
      // falls back (or fails closed in production) on its own.
    });
    // Connect eagerly so the first session op after boot finds a warm
    // connection. A failed connect keeps retrying in the background while
    // individual ops treat "not ready" as "no Redis".
    client.connect().catch(() => {});
    cachedClient = client;
    return client;
  } catch {
    // Malformed URL etc. — permanently fall back (or fail closed).
    cachedClient = null;
    return null;
  }
}

// ── In-memory fallback (dev / local / single-instance) ───────────────────────
// Mirrors the Redis layout token-hash -> record + fingerprint -> token-hashes
// index. Expiry is lazy: dead entries are swept when touched rather than by a
// timer, which keeps the fallback dependency-free.

/**
 * QT-50: which class of credential minted a session.
 *
 * The two classes are revoked by different mechanisms, and conflating them is
 * what let an org-bound static key's sessions survive its rotation:
 *
 *  - `static`   — minted from a `QTRUST_API_KEYS` entry. Its fingerprint DOES
 *                 match a configured key, so removing that key must kill the
 *                 session on the next request.
 *  - `tenant-key` — minted from a customer `qt_ent_` key. Its fingerprint
 *                 matches no static entry by design; revocation is handled by
 *                 `revokeSessionsForKey`, and the org binding is what scopes it.
 *
 * Records written before this field existed carry no `issuer` and are treated
 * as `static`: that is the fail-closed reading, since a static session whose
 * key is gone must die rather than linger.
 */
export type SessionIssuer = "static" | "tenant-key";

/** A validated session record, as returned by `validateSession`. */
export interface StoredSession {
  keyFingerprint: string;
  org?: OrgBinding;
  issuer: SessionIssuer;
  issuedAtMs?: number;
}

interface MemorySession {
  keyFingerprint: string;
  /** Organisation binding of the issuing key, when it is a tenant key. */
  org?: OrgBinding;
  /** QT-50: which class of credential minted this session. */
  issuer: SessionIssuer;
  issuedAt: string;
  /** Epoch ms after which the session is dead (sliding — refreshed on use). */
  expiresAt: number;
}

const memorySessions = new Map<string, MemorySession>();
const memoryIndex = new Map<string, Set<string>>();

// QT-97: the in-memory fallback is unbounded by default. Cap it and evict the
// oldest session when full (Map preserves insertion order). Env override exists
// for tests; production never uses this store (it fails closed without Redis).
function operatorSessionMemoryCap(): number {
  const raw = Number(process.env.QTRUST_OPERATOR_SESSION_MEMORY_MAX);
  if (!Number.isFinite(raw) || raw <= 0) return 10_000;
  return Math.min(1_000_000, Math.max(1, Math.floor(raw)));
}

function memorySet(
  tokenHash: string,
  fingerprint: string,
  ttlSeconds: number,
  org?: OrgBinding,
  issuer: SessionIssuer = "static",
): void {
  if (memorySessions.size >= operatorSessionMemoryCap()) {
    const oldest = memorySessions.keys().next().value;
    if (oldest !== undefined) memoryDrop(oldest);
  }
  memorySessions.set(tokenHash, {
    keyFingerprint: fingerprint,
    ...(org ? { org } : {}),
    issuer,
    issuedAt: new Date().toISOString(),
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
  let set = memoryIndex.get(fingerprint);
  if (!set) {
    set = new Set();
    memoryIndex.set(fingerprint, set);
  }
  set.add(tokenHash);
}

/** Remove a session from both maps; returns the removed record or null. */
function memoryDrop(tokenHash: string): MemorySession | null {
  const entry = memorySessions.get(tokenHash);
  if (!entry) return null;
  memorySessions.delete(tokenHash);
  const set = memoryIndex.get(entry.keyFingerprint);
  if (set) {
    set.delete(tokenHash);
    if (set.size === 0) memoryIndex.delete(entry.keyFingerprint);
  }
  return entry;
}

function memoryValidate(tokenHash: string): StoredSession | null {
  const entry = memorySessions.get(tokenHash);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now() || sessionExceededMaxAge(Date.parse(entry.issuedAt))) {
    memoryDrop(tokenHash);
    return null;
  }
  // Sliding window — the same refresh the Redis path performs.
  entry.expiresAt = Date.now() + operatorSessionTtlSeconds() * 1000;
  return {
    keyFingerprint: entry.keyFingerprint,
    ...(entry.org ? { org: entry.org } : {}),
    issuer: entry.issuer,
  };
}

function memoryRevoke(tokenHash: string): boolean {
  return memoryDrop(tokenHash) !== null;
}

function memoryRevokeForKey(fingerprint: string): number {
  const hashes = memoryIndex.get(fingerprint);
  if (!hashes) return 0;
  let revoked = 0;
  for (const hash of hashes) {
    if (memorySessions.delete(hash)) revoked++;
  }
  memoryIndex.delete(fingerprint);
  return revoked;
}

// ── Shared helpers ───────────────────────────────────────────────────────────

function parseStoredSession(
  raw: string,
): StoredSession | null {
  try {
    const parsed = JSON.parse(raw) as {
      keyFingerprint?: unknown;
      org?: unknown;
      issuedAt?: unknown;
      issuer?: unknown;
    };
    if (typeof parsed?.keyFingerprint !== "string" || !parsed.keyFingerprint) {
      return null;
    }
    const issuedAtMs =
      typeof parsed.issuedAt === "string" ? Date.parse(parsed.issuedAt) : Number.NaN;
    const issued = Number.isFinite(issuedAtMs) ? { issuedAtMs } : {};
    // QT-50: records written before this field existed are treated as "static".
    // That is the fail-closed reading — a static session whose key has been
    // rotated out must die, and assuming "tenant-key" would keep exactly the
    // hole this fix closes alive until the token expired on its own.
    const issuer: SessionIssuer = parsed.issuer === "tenant-key" ? "tenant-key" : "static";
    // Records written before tenant keys existed carry no binding.
    if (parsed.org === undefined) {
      return { keyFingerprint: parsed.keyFingerprint, issuer, ...issued };
    }
    // A stored binding that no longer parses is a corrupt record, not an
    // unbound session: accepting it would widen a tenant token to operator scope.
    const org = parseOrgBinding(parsed.org);
    return org ? { keyFingerprint: parsed.keyFingerprint, org, issuer, ...issued } : null;
  } catch {
    return null;
  }
}

function isoIn(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Mint a session token bound to `key` (the presented static API credential).
 * Returns null — not a degraded in-memory session — when production runs
 * without a ready Redis: silently issuing process-local sessions in a
 * multi-replica deployment would create auth that works on one replica and
 * 401s on the next. Callers map null to 503 session_unavailable.
 *
 * A tenant key's organisation binding travels with the session, so a token
 * minted from one is scoped exactly like the key that minted it.
 */
export async function createSession(
  key: string,
  org?: OrgBinding,
  issuer: SessionIssuer = "static",
): Promise<{ token: string; expiresAt: string; ttlSeconds: number } | null> {
  const ttl = operatorSessionTtlSeconds();
  const fingerprint = await keyFingerprintAsync(key);
  const redis = getRedis();
  const redisReady = redis !== null && redis.status === "ready";

  // Fail-closed production rule: no ready Redis => no issuance. Static keys
  // are unaffected (they never consult this store).
  if (requiresSharedSessions() && !redisReady) {
    return null;
  }

  // The token is generated once and returned once; everything persisted from
  // here on is hashes and fingerprints only.
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(token);
  const payload = JSON.stringify({
    keyFingerprint: fingerprint,
    issuer,
    issuedAt: new Date().toISOString(),
    ...(org ? { org: bindingLabel(org) } : {}),
  });

  if (redisReady) {
    try {
      // QT-40: one pipeline instead of three sequential round trips (the
      // token key, index membership, and index expiry must land together —
      // a crash between them previously left half-written state).
      // The index outlives its newest member by 60s so a token expiring
      // mid-revoke-all is still listed when its key asks for revocation;
      // it is refreshed alongside the token key on every validation.
      const pipe = redis!.pipeline();
      pipe.set(TOKEN_PREFIX + tokenHash, payload, "EX", ttl);
      pipe.sadd(INDEX_PREFIX + fingerprint, tokenHash);
      pipe.expire(INDEX_PREFIX + fingerprint, ttl + 60);
      await pipe.exec();
      return { token, expiresAt: isoIn(ttl), ttlSeconds: ttl };
    } catch {
      if (requiresSharedSessions()) {
        // A half-written session (token key without index entry) is worse
        // than no session — refuse instead of degrading.
        return null;
      }
      // Dev: fall through to the in-memory store so local flows keep
      // working through a laptop Redis outage.
    }
  }

  memorySet(tokenHash, fingerprint, ttl, org, issuer);
  return { token, expiresAt: isoIn(ttl), ttlSeconds: ttl };
}

/**
 * Validate a presented credential as a session token. On a hit the TTL is
 * refreshed (sliding window) and the issuing key's fingerprint is returned;
 * on a miss, an expired token, or an unusable store, returns null. The raw
 * token is hashed before lookup — the store never sees it.
 */
export async function validateSession(
  token: string,
): Promise<StoredSession | null> {
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const redis = getRedis();
  const redisReady = redis !== null && redis.status === "ready";

  if (redisReady) {
    try {
      const raw = await redis!.get(TOKEN_PREFIX + tokenHash);
      if (raw === null) {
        // Redis is authoritative while it is reachable — a miss here is a
        // real miss (or an expired key), not a reason to probe the fallback.
        return null;
      }
      const parsed = parseStoredSession(raw);
      if (parsed === null) {
        // Corrupt record: treat as invalid rather than trust it.
        return null;
      }
      if (sessionExceededMaxAge(parsed.issuedAtMs)) {
        // QT-10 absolute cap: kill the session outright (index cleanup is
        // best-effort; a stale index entry is harmless).
        await redis!.del(TOKEN_PREFIX + tokenHash).catch(() => undefined);
        return null;
      }
      const ttl = operatorSessionTtlSeconds();
      const pipe = redis!.pipeline();
      pipe.expire(TOKEN_PREFIX + tokenHash, ttl);
      pipe.expire(INDEX_PREFIX + parsed.keyFingerprint, ttl + 60);
      await pipe.exec();
      return parsed;
    } catch {
      if (requiresSharedSessions()) {
        // An unusable store in production means no provable session —
        // fail closed (static keys remain unaffected).
        return null;
      }
      // Dev: Redis errored mid-read — fall back below.
    }
  } else if (requiresSharedSessions()) {
    return null;
  }
  return memoryValidate(tokenHash);
}

/**
 * Revoke one session by its raw token. Returns true when a live session was
 * removed. Revoking a credential that was never a session (a static key,
 * garbage) is a no-op returning false.
 */
export async function revokeSession(token: string): Promise<boolean> {
  if (!token) return false;
  const tokenHash = sha256Hex(token);
  const redis = getRedis();
  const redisReady = redis !== null && redis.status === "ready";

  if (redisReady) {
    try {
      const raw = await redis!.get(TOKEN_PREFIX + tokenHash);
      if (raw === null) return false;
      const parsed = parseStoredSession(raw);
      const deleted = await redis!.del(TOKEN_PREFIX + tokenHash);
      if (parsed !== null) {
        // Keep the per-key index honest so revoke-all counts stay accurate.
        await redis!.srem(INDEX_PREFIX + parsed.keyFingerprint, tokenHash);
      }
      return deleted > 0;
    } catch {
      if (requiresSharedSessions()) return false;
      // Dev: fall back below.
    }
  } else if (requiresSharedSessions()) {
    return false;
  }
  return memoryRevoke(tokenHash);
}

/**
 * Revoke every live session minted by the key with fingerprint
 * `keyFingerprint` (keyed/scrypt fingerprint of the raw key, first 16 chars —
 * as returned by keyFingerprint()). Returns the number of sessions actually
 * revoked.
 */
export async function revokeSessionsForKey(keyFingerprint: string): Promise<number> {
  const redis = getRedis();
  const redisReady = redis !== null && redis.status === "ready";

  if (redisReady) {
    try {
      const hashes = await redis!.smembers(INDEX_PREFIX + keyFingerprint);
      // QT-40: single batched DEL instead of one round trip per token.
      let revoked = 0;
      if (hashes.length > 0) {
        revoked = await redis!.del(...hashes.map((h) => TOKEN_PREFIX + h));
      }
      await redis!.del(INDEX_PREFIX + keyFingerprint);
      return revoked;
    } catch {
      if (requiresSharedSessions()) return 0;
      // Dev: fall back below.
    }
  } else if (requiresSharedSessions()) {
    return 0;
  }
  return memoryRevokeForKey(keyFingerprint);
}
