import type { FastifyInstance } from "fastify";
import {
  CHAIN_ID,
  CONTRACTS,
  PACKAGE_VERSION,
  PG_URL,
  isZeroAddress,
} from "../config.js";
import { relayerAddress, relayerConfigured } from "../services/attestation.js";
import { checkIndexerLeaseAlive, getIndexerStatus, pool } from "../services/indexer.js";
import { configuredSharedRedisUrl, getSharedRedis } from "../services/shared-redis.js";
import { getPublicClient } from "../services/rpc-pool.js";

/**
 * Liveness (`/health`, must stay dependency-free) vs readiness (`/ready`,
 * QT-16). The Docker HEALTHCHECK targets /health (QT-77): a liveness probe
 * must not restart a live process because a dependency (Postgres/Redis/RPC/
 * indexer) is briefly unavailable — /ready is for orchestrator readiness.
 * Unconfigured optional dependencies report "not_configured"/"disabled"
 * and do not gate readiness; the relayer gates only in production, where
 * write routes are part of the advertised service.
 */

export type DepStatus = "ok" | "down" | "not_configured" | "disabled";

export interface ReadinessDeps {
  checkPostgres: () => Promise<DepStatus>;
  checkRedis: () => Promise<DepStatus>;
  checkRpc: () => Promise<number | null>;
  indexerStatus: () => {
    running: boolean;
    leader?: boolean;
    lagBlocks: number | null;
    complete?: boolean;
    reason?: string;
    cursorBlock?: string | null;
    observedHeadBlock?: string | null;
    safeHeadBlock?: string | null;
    completeThroughBlock?: string | null;
    confirmationDepth?: number;
  };
  indexerRequired?: () => boolean;
  checkIndexerLease?: () => Promise<boolean>;
  relayerConfigured: () => boolean;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([
      promise.catch(() => null),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const defaultDeps: ReadinessDeps = {
  async checkPostgres() {
    if (!pool) return "not_configured";
    const res = await withTimeout(pool.query("SELECT 1"), 2000);
    return res ? "ok" : "down";
  },
  async checkRedis() {
    if (!configuredSharedRedisUrl()) return "not_configured";
    const client = getSharedRedis();
    if (!client) return "down";
    const pong = await withTimeout(client.ping(), 2000);
    return pong === "PONG" ? "ok" : "down";
  },
  async checkRpc() {
    return withTimeout(getPublicClient().getChainId(), 3000);
  },
  indexerStatus: () => getIndexerStatus(),
  indexerRequired: () =>
    Object.values(CONTRACTS).some((address) => !isZeroAddress(address)),
  async checkIndexerLease() {
    if (!pool) return false;
    const alive = await withTimeout(checkIndexerLeaseAlive(), 2000);
    return alive === true;
  },
  relayerConfigured: () => relayerConfigured(),
};

function indexerMaxLagBlocks(): number {
  const raw = Number(process.env.QTRUST_INDEXER_MAX_LAG_BLOCKS);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 500;
}

/**
 * QT-77: /ready is unauthenticated and every uncached call runs three
 * outbound dependency probes. Cache the computed readiness for a few seconds
 * so repeated probes (and cheap unauthenticated callers) cannot amplify into
 * a dependency load. QTRUST_READY_CACHE_MS overrides the window (tests).
 */
function readyCacheTtlMs(): number {
  const raw = Number(process.env.QTRUST_READY_CACHE_MS);
  if (Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
  return 5_000;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  deps: ReadinessDeps = defaultDeps,
): Promise<void> {
  app.get("/health", { config: { rateLimit: false } }, async () => {
    // Liveness must remain useful before signing credentials are configured.
    // Transaction routes still fail closed on first use; exposing a null
    // relayer here avoids turning local startup probes into 500 responses.
    let relayer: string | null = null;
    try {
      relayer = relayerAddress();
    } catch {
      // Deliberately omit credential details from health responses.
    }
    return { status: "ok", version: PACKAGE_VERSION, chain_id: CHAIN_ID, relayer };
  });

  let readyCache: { at: number; code: number; body: unknown } | null = null;
  let readyInFlight: Promise<{ code: number; body: unknown }> | null = null;

  const computeReadiness = async (): Promise<{ code: number; body: unknown }> => {
    const indexerRequired = deps.indexerRequired?.() ?? false;
    const [postgres, redis, rpcChainId, leaderLeaseAlive] = await Promise.all([
      deps.checkPostgres().catch(() => "down" as DepStatus),
      deps.checkRedis().catch(() => "down" as DepStatus),
      deps.checkRpc().catch(() => null),
      indexerRequired
        ? (deps.checkIndexerLease?.().catch(() => false) ?? Promise.resolve(false))
        : Promise.resolve(true),
    ]);
    const indexer = deps.indexerStatus();
    const maxLag = indexerMaxLagBlocks();
    const indexerExcessiveLag =
      indexer.lagBlocks !== null && indexer.lagBlocks > maxLag;
    const indexerStatus: DepStatus = !indexerRequired
      ? !indexer.running
        ? "disabled"
        : indexerExcessiveLag
          ? "down"
          : "ok"
      : !leaderLeaseAlive
        ? "down"
        : indexer.leader === true && indexerExcessiveLag
          ? "down"
          : "ok";
    const relayerOk = deps.relayerConfigured();
    const relayerStatus: DepStatus = relayerOk ? "ok" : "not_configured";

    const checks = {
      postgres: { status: postgres },
      redis: { status: redis },
      rpc: {
        status: rpcChainId === CHAIN_ID ? "ok" : "down",
        chain_id: rpcChainId,
        expected_chain_id: CHAIN_ID,
      },
      indexer: {
        status: indexerStatus,
        lag_blocks: indexer.lagBlocks,
        leader_here: indexer.leader,
        cluster_lease_active: indexerRequired ? leaderLeaseAlive : null,
        complete: indexer.complete ?? null,
        reason: indexer.reason ?? null,
        cursor_block: indexer.cursorBlock ?? null,
        observed_head_block: indexer.observedHeadBlock ?? null,
        safe_head_block: indexer.safeHeadBlock ?? null,
        complete_through_block: indexer.completeThroughBlock ?? null,
        confirmation_depth: indexer.confirmationDepth ?? null,
      },
      relayer: { status: relayerStatus },
    };

    const isProduction = process.env.NODE_ENV === "production";
    const ready =
      postgres !== "down" &&
      redis !== "down" &&
      rpcChainId === CHAIN_ID &&
      indexerStatus !== "down" &&
      (!isProduction || relayerOk) &&
      // PG_URL set but indexer pool missing would be a wiring bug; the
      // postgres check above already covers reachability when configured.
      (!PG_URL || postgres === "ok");

    const body = {
      status: ready ? "ready" : "not_ready",
      version: PACKAGE_VERSION,
      chain_id: CHAIN_ID,
      checks,
    };
    const code = ready ? 200 : 503;
    return { code, body };
  };

  const readyHandler = async (_request: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    const now = performance.now();
    const ttl = readyCacheTtlMs();
    if (ttl > 0 && readyCache && now - readyCache.at < ttl) {
      return reply.code(readyCache.code).send(readyCache.body);
    }
    if (!readyInFlight) {
      readyInFlight = computeReadiness()
        .then((result) => {
          readyCache = { at: performance.now(), ...result };
          return result;
        })
        .finally(() => {
          // A rejected probe must not leave a permanently poisoned in-flight
          // promise; the next request retries after this failure settles.
          readyInFlight = null;
        });
    }
    const result = await readyInFlight;
    return reply.code(result.code).send(result.body);
  };

  app.get("/ready", readyHandler);
  app.get("/v1/ready", readyHandler);
}
