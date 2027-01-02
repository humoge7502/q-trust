import { Redis } from "ioredis";
import { isStrictSecurityMode } from "./enterprise-config.js";

/**
 * Lazily created Redis client shared by small stateful security primitives
 * (enterprise JWT revocation, billing webhook replay protection).
 *
 * server.ts creates its own client for rate limiting; those services are also
 * reachable from bare-app tests and entrypoints, so they own this singleton
 * keyed off the same `QTRUST_REDIS_URL` / `REDIS_URL` variables. When no URL
 * is configured callers fall back to their in-memory store and, outside
 * explicit local development, emit a once-per-feature warning that the
 * fallback is process-local (the security checks themselves fail closed).
 */

let cachedUrl: string | null = null;
let cachedClient: Redis | null = null;
let testOverride: Redis | null | undefined;

export function isProduction(): boolean {
  // Read per call: tests juggle the environment after module load. A bare
  // NODE_ENV=staging/test/development is not trusted as an opt-in; only
  // QTRUST_LOCAL_DEV=1 outside production gets the local fallbacks.
  return isStrictSecurityMode(process.env);
}

export function configuredSharedRedisUrl(): string | null {
  // QT-69 review: treat a blank primary (`QTRUST_REDIS_URL=""`) as unset so
  // the valid `REDIS_URL` fallback is used — the same rule runtime-config
  // applies at startup (`!QTRUST_REDIS_URL?.trim() && !REDIS_URL?.trim()`).
  const primary = process.env.QTRUST_REDIS_URL?.trim();
  if (primary) return primary;
  const fallback = process.env.REDIS_URL?.trim();
  return fallback && fallback.length > 0 ? fallback : null;
}

export function getSharedRedis(): Redis | null {
  if (testOverride !== undefined) return testOverride;
  const url = configuredSharedRedisUrl();
  if (!url) return null;
  if (cachedClient !== null && cachedUrl === url) return cachedClient;
  try {
    const client = new Redis(url, {
      // Same tolerant profile as server.ts / operator-sessions.ts: an outage
      // must never surface as an uncaught process error.
      lazyConnect: true,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (attempt) => Math.min(attempt * 250, 5_000),
    });
    client.on("error", () => {
      // Swallowed: each op checks readiness and handles the outage itself.
    });
    client.connect().catch(() => {});
    cachedUrl = url;
    cachedClient = client;
    return client;
  } catch {
    cachedUrl = null;
    cachedClient = null;
    return null;
  }
}

export function isSharedRedisReady(client: Redis | null): client is Redis {
  return client !== null && client.status === "ready";
}

const warnedFeatures = new Set<string>();

/**
 * Document (once per feature) that a production process is using a
 * process-local fallback because no shared Redis is configured. Multi-replica
 * deployments need QTRUST_REDIS_URL; single-instance deployments remain
 * correct but lose cross-replica state.
 */
export function warnProcessLocalFallback(feature: string): void {
  if (!isProduction() || warnedFeatures.has(feature)) return;
  warnedFeatures.add(feature);
  process.emitWarning(
    `${feature} is process-local because Redis is not configured; configure QTRUST_REDIS_URL for multi-instance deployments`,
    { code: "QTRUST_PROCESS_LOCAL_FALLBACK" },
  );
}

/** Test seam: inject a fake/null client; pass undefined to restore env lookup. */
export function setSharedRedisForTests(client: Redis | null | undefined): void {
  testOverride = client;
}
