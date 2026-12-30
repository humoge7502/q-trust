/**
 * Postgres indexer — materializes on-chain registry state into a read model.
 *
 * The blockchain stays the source of truth; Postgres enables fast paginated
 * queries, summary endpoints, and catch-up after downtime.
 *
 * Behavior (QT-07/QT-08: single ordered poll loop):
 *   - One loop fetches logs for every event stream over the same block
 *     range, merges them, and applies them in (blockNumber, logIndex)
 *     chain order — never per-stream arrival order, which made
 *     attest→revoke→re-attest end in the wrong state.
 *   - The cursor advances only over fully-applied ranges: a failed log
 *     stops the batch and the cursor stays at the last good block, so the
 *     next poll retries from there instead of skipping the failure.
 *   - There is no backfill-then-subscribe gap (the old watchEvent design
 *     could miss blocks mined between the backfill head and subscription):
 *     polling `cursor → head` is the only path, live and at boot alike.
 *   - A Postgres advisory lock elects a single leader replica; followers
 *     stand by instead of duplicating indexing work and webhook fan-out.
 *   - Upserts are order-guarded by (block_number, log_index) and fill
 *     placeholder columns (org_did etc.) when the canonical event arrives,
 *     so out-of-order first touches cannot strand empty fields or rewind
 *     block_number past a reorg purge.
 *   - If Postgres is unavailable, the API degrades gracefully to direct RPC
 *     reads (see services/verify.ts).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { parseAbiItem, type AbiEvent, type Address, type Log } from "viem";
import { CONTRACTS, INDEXER_FROM_BLOCK, isZeroAddress, PG_URL } from "../config.js";
import { getPublicClient } from "./rpc-pool.js";
import { setIndexerLag } from "../plugins/metrics.js";
import {
  AssetRegistryAbi,
  VendorRegistryAbi,
  MigrationRegistryAbi,
  AuditRegistryAbi,
} from "../lib/abis.js";
import { normalizeWebhookValue } from "./webhook-serialization.js";
import { subjectAddress } from "./org-binding.js";

const { Pool } = pg;

/**
 * Managed Postgres (Neon) closes idle connections on its own schedule. When a
 * pooled client dies while parked, node-postgres emits an `error` event on the
 * Pool; with no listener Node treats it as an uncaught exception and the
 * process exits. That crash-loop is what repeatedly took the local API offline
 * (and with it the scanner/GPU bridge the hosted deployment proxies to).
 *
 * Recycling the dead client is the correct recovery — the pool reconnects on
 * the next query — so log and continue instead of exiting.
 */
export const pool = PG_URL
  ? new Pool({
      connectionString: PG_URL,
      max: 10,
      // Drop idle clients before the pooler does, so we recycle them on our
      // own terms rather than racing the server-side timeout.
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
    })
  : null;

pool?.on("error", (err) => {
  console.error(`[pg] idle client error, recycled by the pool: ${err.message}`);
});

/**
 * Migration-owned indexer objects required by the runtime. Probes use
 * `LIMIT 0` so they validate table/column visibility without reading rows.
 */
const INDEXER_SCHEMA_PROBES: ReadonlyArray<{ name: string; sql: string }> = [
  {
    name: "assets",
    sql: "SELECT asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index FROM assets LIMIT 0",
  },
  {
    name: "attestations",
    sql: "SELECT attestation_id, vendor_did, product_id, version, algorithm, supported, evidence_uri, timestamp, revoked, tx_hash, block_number, log_index FROM attestations LIMIT 0",
  },
  {
    name: "migrations",
    sql: "SELECT migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, evidence_uri, timestamp, verified, tx_hash, block_number, log_index FROM migrations LIMIT 0",
  },
  {
    name: "audits",
    sql: "SELECT audit_id, org_did, auditor_did, result, assets_reviewed, assets_migrated, report_hash, report_uri, timestamp, tx_hash, block_number, log_index FROM audits LIMIT 0",
  },
  {
    name: "indexer_state",
    sql: "SELECT key, block, block_hash, updated_at FROM indexer_state LIMIT 0",
  },
  {
    name: "processed_blocks",
    sql: "SELECT block_number, block_hash, first_seen FROM processed_blocks LIMIT 0",
  },
  {
    name: "indexer_leader_lease",
    sql: "SELECT lease_name, holder_id, lease_epoch, expires_at, updated_at FROM indexer_leader_lease LIMIT 0",
  },
];

export class IndexerSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IndexerSchemaError";
  }
}

/**
 * Validate that the migration-owned indexer schema is ready to use.
 *
 * QT-58 review: the runtime role is DML-only and must never execute schema
 * DDL. Schema creation and upgrades happen in the owner-run migration runner;
 * a missing or stale schema disables indexing (fail closed) until the owner
 * applies the migrations through 017_indexer_leader_leases.sql.
 */
export async function initSchema(): Promise<void> {
  if (!pool) return;
  const failures: string[] = [];
  for (const probe of INDEXER_SCHEMA_PROBES) {
    try {
      await pool.query(probe.sql);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push(`${probe.name}: ${message}`);
    }
  }
  if (failures.length > 0) {
    throw new IndexerSchemaError(
      "Indexer schema is missing, outdated, or not accessible: " +
        failures.join("; ") +
        ". Apply the owner-run database migrations through " +
        "017_indexer_leader_leases.sql (QT-58) before starting the indexer.",
    );
  }
}

// QT-07: every upsert carries (block_number, log_index) and only applies
// when the incoming event is NEWER than the stored row in chain order:
//   WHERE (EXCLUDED.block_number, EXCLUDED.log_index)
//       > (table.block_number, table.log_index)
// Placeholder columns from out-of-order first touches (org_did='',
// timestamp=0, vendor fields='') are filled from the canonical event via
// COALESCE(NULLIF(...,'') ...) / CASE guards, so a CBOMUpdated that lands
// before its CBOMRegistered cannot strand org_did='' forever.
const EVENTS = [
  {
    key: "assets",
    contract: () => CONTRACTS.assetRegistry,
    abi: AssetRegistryAbi,
    event:
      "event CBOMRegistered(bytes32 indexed assetId, address indexed orgDid, bytes32 cbomHash, string metadataURI, uint256 timestamp)",
    upsert: `
      INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index)
      VALUES ($1,$2,$3,$4,$5,$5,TRUE,$6,$7,$8)
      ON CONFLICT (asset_id) DO UPDATE SET
        org_did=COALESCE(NULLIF(assets.org_did,''), EXCLUDED.org_did),
        cbom_hash=EXCLUDED.cbom_hash, metadata_uri=EXCLUDED.metadata_uri,
        timestamp=CASE WHEN assets.timestamp=0 THEN EXCLUDED.timestamp ELSE assets.timestamp END,
        last_updated=EXCLUDED.last_updated, active=TRUE,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (assets.block_number, assets.log_index)`,
  },
  {
    key: "assets.updated",
    contract: () => CONTRACTS.assetRegistry,
    abi: AssetRegistryAbi,
    event:
      "event CBOMUpdated(bytes32 indexed assetId, bytes32 newCbomHash, string newMetadataURI, uint256 timestamp)",
    upsert: `
      INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index)
      VALUES ($1,'', $2,$3,$4,$4,TRUE,$5,$6,$7)
      ON CONFLICT (asset_id) DO UPDATE SET
        cbom_hash=EXCLUDED.cbom_hash, metadata_uri=EXCLUDED.metadata_uri,
        timestamp=CASE WHEN assets.timestamp=0 THEN EXCLUDED.timestamp ELSE assets.timestamp END,
        last_updated=EXCLUDED.last_updated, active=TRUE,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (assets.block_number, assets.log_index)`,
  },
  {
    key: "assets.retired",
    contract: () => CONTRACTS.assetRegistry,
    abi: AssetRegistryAbi,
    event: "event CBOMRetired(bytes32 indexed assetId, uint256 timestamp)",
    upsert: `
      INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index)
      VALUES ($1,'', '', '', 0, $2, FALSE, $3, $4, $5)
      ON CONFLICT (asset_id) DO UPDATE SET
        last_updated=EXCLUDED.last_updated, active=FALSE,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (assets.block_number, assets.log_index)`,
  },
  {
    key: "attestations",
    contract: () => CONTRACTS.vendorRegistry,
    abi: VendorRegistryAbi,
    event:
      "event ProductAttested(bytes32 indexed attestationId, address indexed vendorDid, string productId, string version, string algorithm, bool supported, string evidenceURI, uint256 timestamp)",
    upsert: `
      INSERT INTO attestations (attestation_id, vendor_did, product_id, version, algorithm, supported, evidence_uri, timestamp, revoked, tx_hash, block_number, log_index)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11)
      ON CONFLICT (attestation_id) DO UPDATE SET
        vendor_did=COALESCE(NULLIF(attestations.vendor_did,''), EXCLUDED.vendor_did),
        product_id=COALESCE(NULLIF(attestations.product_id,''), EXCLUDED.product_id),
        version=COALESCE(NULLIF(attestations.version,''), EXCLUDED.version),
        algorithm=COALESCE(NULLIF(attestations.algorithm,''), EXCLUDED.algorithm),
        supported=EXCLUDED.supported, evidence_uri=EXCLUDED.evidence_uri,
        timestamp=CASE WHEN attestations.timestamp=0 THEN EXCLUDED.timestamp ELSE attestations.timestamp END,
        revoked=FALSE,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (attestations.block_number, attestations.log_index)`,
  },
  {
    key: "attestations.revoked",
    contract: () => CONTRACTS.vendorRegistry,
    abi: VendorRegistryAbi,
    event: "event AttestationRevoked(bytes32 indexed attestationId, uint256 timestamp)",
    upsert: `
      INSERT INTO attestations (attestation_id, vendor_did, product_id, version, algorithm, supported, evidence_uri, timestamp, revoked, tx_hash, block_number, log_index)
      VALUES ($1,'','','','',FALSE,'', $2, TRUE, $3, $4, $5)
      ON CONFLICT (attestation_id) DO UPDATE SET
        revoked=TRUE,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (attestations.block_number, attestations.log_index)`,
  },
  {
    key: "migrations",
    contract: () => CONTRACTS.migrationRegistry,
    abi: MigrationRegistryAbi,
    event:
      "event MigrationRecorded(bytes32 indexed migrationId, bytes32 indexed assetId, address indexed orgDid, string fromAlgorithm, string toAlgorithm, bytes32 evidenceHash, string evidenceURI, uint256 timestamp)",
    upsert: `
      INSERT INTO migrations (migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, evidence_uri, timestamp, verified, tx_hash, block_number, log_index)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11)
      ON CONFLICT (migration_id) DO UPDATE SET
        from_algorithm=EXCLUDED.from_algorithm, to_algorithm=EXCLUDED.to_algorithm,
        evidence_hash=EXCLUDED.evidence_hash, evidence_uri=EXCLUDED.evidence_uri,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (migrations.block_number, migrations.log_index)`,
  },
  {
    key: "migrations.verified",
    contract: () => CONTRACTS.migrationRegistry,
    abi: MigrationRegistryAbi,
    event:
      "event MigrationVerified(bytes32 indexed migrationId, address indexed verifiedBy, uint256 timestamp)",
    // QT-07: an INSERT placeholder (was a bare UPDATE that silently matched
    // 0 rows when the verified event was applied before its recorded event).
    upsert: `
      INSERT INTO migrations (migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, evidence_uri, timestamp, verified, tx_hash, block_number, log_index)
      VALUES ($1,'','','','','','',0,TRUE,$2,$3,$4)
      ON CONFLICT (migration_id) DO UPDATE SET
        verified=TRUE,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (migrations.block_number, migrations.log_index)`,
  },
  {
    key: "audits",
    contract: () => CONTRACTS.auditRegistry,
    abi: AuditRegistryAbi,
    event:
      "event AuditPosted(bytes32 indexed auditId, address indexed orgDid, address indexed auditorDid, uint8 result, uint256 assetsReviewed, uint256 assetsMigrated, bytes32 reportHash, string reportURI, uint256 timestamp)",
    upsert: `
      INSERT INTO audits (audit_id, org_did, auditor_did, result, assets_reviewed, assets_migrated, report_hash, report_uri, timestamp, tx_hash, block_number, log_index)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (audit_id) DO UPDATE SET
        org_did=COALESCE(NULLIF(audits.org_did,''), EXCLUDED.org_did),
        auditor_did=EXCLUDED.auditor_did, result=EXCLUDED.result,
        assets_reviewed=EXCLUDED.assets_reviewed, assets_migrated=EXCLUDED.assets_migrated,
        tx_hash=EXCLUDED.tx_hash, block_number=EXCLUDED.block_number, log_index=EXCLUDED.log_index
      WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (audits.block_number, audits.log_index)`,
  },
] as const;

interface EventSpec {
  key: string;
  contract: () => Address;
  abi: typeof AssetRegistryAbi;
  event: string;
  upsert: string;
}

async function applyLog(spec: EventSpec, log: Log, client: pg.PoolClient): Promise<void> {
  const args = (log as any).args as Record<string, unknown>;
  const row = [log.transactionHash, log.blockNumber?.toString() ?? "0", String(log.logIndex ?? 0)];

  switch (spec.key) {
    case "assets":
      await client.query(spec.upsert, [
        args.assetId, args.orgDid, args.cbomHash, args.metadataURI,
        Number(args.timestamp), ...row,
      ]);
      break;
    case "assets.updated":
      await client.query(spec.upsert, [
        args.assetId, args.newCbomHash, args.newMetadataURI, Number(args.timestamp), ...row,
      ]);
      break;
    case "assets.retired":
      await client.query(spec.upsert, [args.assetId, Number(args.timestamp), ...row]);
      break;
    case "attestations":
      await client.query(spec.upsert, [
        args.attestationId, args.vendorDid, args.productId, args.version,
        args.algorithm, args.supported, args.evidenceURI, Number(args.timestamp), ...row,
      ]);
      break;
    case "attestations.revoked":
      await client.query(spec.upsert, [args.attestationId, Number(args.timestamp), ...row]);
      break;
    case "migrations":
      await client.query(spec.upsert, [
        args.migrationId, args.assetId, args.orgDid, args.fromAlgorithm,
        args.toAlgorithm, args.evidenceHash, args.evidenceURI,
        Number(args.timestamp), ...row,
      ]);
      break;
    case "migrations.verified":
      await client.query(spec.upsert, [args.migrationId, ...row]);
      break;
    case "audits":
      await client.query(spec.upsert, [
        args.auditId, args.orgDid, args.auditorDid, Number(args.result),
        Number(args.assetsReviewed), Number(args.assetsMigrated),
        args.reportHash, args.reportURI, Number(args.timestamp), ...row,
      ]);
      break;
    default:
      break;
  }
}

export async function getCursor(key: string): Promise<bigint> {
  if (!pool) return 0n;
  const res = await pool.query("SELECT block FROM indexer_state WHERE key=$1", [key]);
  return res.rows.length ? BigInt(res.rows[0].block) : BigInt(0);
}

export async function setCursor(key: string, block: bigint, blockHash = ""): Promise<void> {
  if (!pool) return;
  await pool.query(
    `INSERT INTO indexer_state (key, block, block_hash, updated_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (key) DO UPDATE SET block=EXCLUDED.block, block_hash=EXCLUDED.block_hash, updated_at=now()`,
    [key, block.toString(), blockHash],
  );
}

// ------------------------------------------------------------------
// Reorg detection
// ------------------------------------------------------------------

/** Number of recent blocks to keep for reorg verification (≈ one epoch). */
const REORG_CHECK_DEPTH = Number(process.env.QTRUST_INDEXER_REORG_DEPTH ?? 12);

/** Record a processed block number + hash so forks can be detected later. */
async function recordProcessedBlock(
  blockNumber: bigint,
  blockHash: string,
  client: pg.PoolClient,
): Promise<void> {
  if (!blockNumber || !blockHash) return;
  await client.query(
    `INSERT INTO processed_blocks (block_number, block_hash) VALUES ($1,$2)
     ON CONFLICT (block_number) DO UPDATE SET block_hash=EXCLUDED.block_hash`,
    [blockNumber.toString(), blockHash],
  );
}

/**
 * Verify the last REORG_CHECK_DEPTH processed blocks against the canonical
 * chain. On a hash mismatch (reorg), delete all indexed rows from the forked
 * blocks and rewind the cursor so backfill re-indexes from the fork point.
 * Returns the block the cursor was rewound to, or null if no reorg occurred.
 */
async function detectAndHandleReorg(spec: EventSpec): Promise<bigint | null> {
  if (!pool) return null;
  const res = await pool.query(
    `SELECT block_number, block_hash FROM processed_blocks ORDER BY block_number DESC LIMIT $1`,
    [REORG_CHECK_DEPTH],
  );
  for (const row of res.rows) {
    const storedNumber = BigInt(row.block_number);
    let canonical;
    try {
      canonical = await getPublicClient().getBlock({ blockNumber: storedNumber });
    } catch {
      continue; // transient RPC error — retry on next poll
    }
    if (canonical.hash.toLowerCase() !== String(row.block_hash).toLowerCase()) {
      // Fork detected at this block: purge everything at/after it.
      console.warn(
        `Indexer: reorg detected at block ${storedNumber} (stored ${row.block_hash}, canonical ${canonical.hash}) — rewinding ${spec.key}`,
      );
      // QT-58: run the purge under the leader lease fence. The lease row lock
      // serializes a takeover against this transaction, and the epoch check
      // rejects a stale leader before it can delete canonical rows.
      await withLeaderLease(async (client) => {
        await client.query("DELETE FROM assets WHERE block_number >= $1", [storedNumber]);
        await client.query("DELETE FROM attestations WHERE block_number >= $1", [storedNumber]);
        await client.query("DELETE FROM migrations WHERE block_number >= $1", [storedNumber]);
        await client.query("DELETE FROM audits WHERE block_number >= $1", [storedNumber]);
        await client.query("DELETE FROM processed_blocks WHERE block_number >= $1", [storedNumber]);
        // B-6 remediation: the purge above wipes every spec's data, so every
        // spec cursor must rewind to the fork point — not just the caller's.
        // Otherwise the other streams resume past the fork and permanently
        // miss the re-executed events.
        for (const s of EVENTS as unknown as EventSpec[]) {
          await client.query(
            `INSERT INTO indexer_state (key, block, block_hash, updated_at) VALUES ($1, $2, '', now())
             ON CONFLICT (key) DO UPDATE SET block = EXCLUDED.block, block_hash = '', updated_at = now()`,
            [s.key, storedNumber.toString()],
          );
        }
      });
      lastCursorBlock = storedNumber;
      return storedNumber;
    }
  }
  return null;
}

// ------------------------------------------------------------------
// QT-07/QT-08: unified chain-ordered poll loop with leader election
// ------------------------------------------------------------------

/** Sort logs into canonical chain order: block number, then log index. */
export function sortLogsByChainOrder<T extends { blockNumber?: bigint | null; logIndex?: number | null }>(
  logs: T[],
): T[] {
  return [...logs].sort((a, b) => {
    const ab = a.blockNumber ?? 0n;
    const bb = b.blockNumber ?? 0n;
    if (ab !== bb) return ab < bb ? -1 : 1;
    return (a.logIndex ?? 0) - (b.logIndex ?? 0);
  });
}

const INDEXER_LEASE_NAME = "primary";

function boundedMsEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0
    ? Math.min(max, Math.max(min, Math.floor(raw)))
    : fallback;
}

const INDEXER_LEASE_TTL_MS = boundedMsEnv(
  "QTRUST_INDEXER_LEASE_TTL_MS",
  15_000,
  500,
  300_000,
);
const INDEXER_HEARTBEAT_MS = boundedMsEnv(
  "QTRUST_INDEXER_HEARTBEAT_MS",
  Math.max(100, Math.floor(INDEXER_LEASE_TTL_MS / 3)),
  50,
  100_000,
);
const INDEXER_FOLLOWER_RETRY_MS = boundedMsEnv(
  "QTRUST_INDEXER_FOLLOWER_RETRY_MS",
  2_000,
  25,
  60_000,
);

let leaseToken: string | null = null;
let leaseEpoch: bigint | null = null;
let leaseExpiresAt = 0;
let heartbeatTimer: NodeJS.Timeout | null = null;
let wakeLeadershipLoop: (() => void) | null = null;
let leaderHeld = false;
let indexerGeneration = 0;
let lastCursorBlock: bigint | null = null;
let lastLagBlocks: number | null = null;

class LostIndexerLeaseError extends Error {
  constructor(message = "Indexer leader lease is no longer held") {
    super(message);
    this.name = "LostIndexerLeaseError";
  }
}

function waitForNextTick(ms: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (wakeLeadershipLoop === finish) wakeLeadershipLoop = null;
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    wakeLeadershipLoop = finish;
  });
}

function clearHeartbeat(): void {
  if (heartbeatTimer) {
    clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  }
}

async function releaseLease(token: string, epoch: bigint): Promise<void> {
  if (!pool) return;
  try {
    await pool.query(
      "UPDATE indexer_leader_lease SET expires_at=now(), updated_at=now() " +
        "WHERE lease_name=$1 AND holder_id=$2 AND lease_epoch=$3",
      [INDEXER_LEASE_NAME, token, epoch.toString()],
    );
  } catch {
    // best-effort: the lease expires on its own if this connection is gone
  }
}

function demoteLeader(reason: string): void {
  if (!leaderHeld) return;
  const token = leaseToken;
  const epoch = leaseEpoch;
  leaderHeld = false;
  leaseToken = null;
  leaseEpoch = null;
  leaseExpiresAt = 0;
  clearHeartbeat();
  wakeLeadershipLoop?.();
  console.warn(`Indexer: lost leadership (${reason}) — retrying as follower`);
  if (token && epoch !== null) void releaseLease(token, epoch);
}

function scheduleHeartbeat(gen: number, token: string, epoch: bigint): void {
  clearHeartbeat();
  const tick = () => {
    void (async () => {
      if (
        !pool ||
        !started ||
        gen !== indexerGeneration ||
        !leaderHeld ||
        leaseToken !== token
      ) {
        return;
      }
      try {
        const res = await pool.query(
          "UPDATE indexer_leader_lease SET expires_at=now() + ($4::bigint * interval '1 millisecond'), " +
            "updated_at=now() WHERE lease_name=$1 AND holder_id=$2 AND lease_epoch=$3 " +
            "AND expires_at > now() RETURNING lease_epoch",
          [INDEXER_LEASE_NAME, token, epoch.toString(), INDEXER_LEASE_TTL_MS],
        );
        if (!res.rowCount) {
          demoteLeader("lease expired or was taken over");
          return;
        }
        leaseExpiresAt = Date.now() + INDEXER_LEASE_TTL_MS;
      } catch (err) {
        if (Date.now() >= leaseExpiresAt) {
          demoteLeader("heartbeat failed beyond lease expiry");
          return;
        }
        console.warn("Indexer: leader lease heartbeat failed (will retry):", err);
      }
      if (started && gen === indexerGeneration && leaderHeld && leaseToken === token) {
        heartbeatTimer = setTimeout(tick, INDEXER_HEARTBEAT_MS);
        heartbeatTimer.unref?.();
      }
    })();
  };
  heartbeatTimer = setTimeout(tick, INDEXER_HEARTBEAT_MS);
  heartbeatTimer.unref?.();
}

async function acquireLeader(gen: number): Promise<boolean> {
  if (!pool || !started || gen !== indexerGeneration) return false;
  const token = randomUUID();
  const res = await pool.query(
    "INSERT INTO indexer_leader_lease (lease_name, holder_id, lease_epoch, expires_at, updated_at) " +
      "VALUES ($1, $2, 1, now() + ($3::bigint * interval '1 millisecond'), now()) " +
      "ON CONFLICT (lease_name) DO UPDATE SET " +
      "holder_id=EXCLUDED.holder_id, lease_epoch=indexer_leader_lease.lease_epoch + 1, " +
      "expires_at=EXCLUDED.expires_at, updated_at=now() " +
      "WHERE indexer_leader_lease.expires_at <= now() " +
      "RETURNING lease_epoch",
    [INDEXER_LEASE_NAME, token, INDEXER_LEASE_TTL_MS],
  );
  if (!res.rowCount) return false;
  const epoch = BigInt(res.rows[0]?.lease_epoch ?? 1);
  if (!started || gen !== indexerGeneration) {
    await releaseLease(token, epoch);
    return false;
  }
  leaseToken = token;
  leaseEpoch = epoch;
  leaseExpiresAt = Date.now() + INDEXER_LEASE_TTL_MS;
  leaderHeld = true;
  scheduleHeartbeat(gen, token, epoch);
  return true;
}

async function releaseLeader(): Promise<void> {
  const token = leaseToken;
  const epoch = leaseEpoch;
  leaderHeld = false;
  leaseToken = null;
  leaseEpoch = null;
  leaseExpiresAt = 0;
  clearHeartbeat();
  if (token && epoch !== null) await releaseLease(token, epoch);
}

/**
 * QT-58 fencing: every read-model write transaction locks the lease row and
 * verifies this instance still owns the current epoch and it has not expired.
 * A paused/stale leader therefore cannot write after a follower takes over.
 */
async function withLeaderLease<T>(
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const activePool = pool;
  const token = leaseToken;
  const epoch = leaseEpoch;
  if (!activePool || !leaderHeld || !token || epoch === null) {
    throw new LostIndexerLeaseError();
  }
  const client = await activePool.connect();
  try {
    await client.query("BEGIN");
    const held = await client.query(
      "SELECT lease_epoch FROM indexer_leader_lease WHERE lease_name=$1 " +
        "AND holder_id=$2 AND lease_epoch=$3 AND expires_at > now() FOR UPDATE",
      [INDEXER_LEASE_NAME, token, epoch.toString()],
    );
    if (!held.rowCount) throw new LostIndexerLeaseError("lease expired before write");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // preserve the original failure
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Cluster readiness: true when any replica currently owns an unexpired lease. */
export async function checkIndexerLeaseAlive(): Promise<boolean> {
  if (!pool) return false;
  const res = await pool.query(
    "SELECT 1 FROM indexer_leader_lease WHERE lease_name=$1 AND expires_at > now()",
    [INDEXER_LEASE_NAME],
  );
  return Boolean(res.rowCount);
}

/**
 * Unified cursor: the minimum stored per-spec cursor (next unscanned
 * block). Legacy rows written by the old per-stream backfill are compatible:
 * re-scanning their boundary block is idempotent under the ordered upserts.
 */
async function getUnifiedCursor(): Promise<{ cursor: bigint; hasStored: boolean }> {
  const fallback = Number.isFinite(INDEXER_FROM_BLOCK) && INDEXER_FROM_BLOCK > 0
    ? BigInt(Math.floor(INDEXER_FROM_BLOCK))
    : 0n;
  if (!pool) return { cursor: fallback, hasStored: false };
  const res = await pool.query("SELECT MIN(block) AS min_block, COUNT(*)::int AS n FROM indexer_state");
  const n = Number(res.rows[0]?.n ?? 0);
  if (n === 0) return { cursor: fallback, hasStored: false };
  return { cursor: BigInt(res.rows[0]?.min_block ?? 0), hasStored: true };
}

async function setAllCursors(block: bigint, client?: pg.PoolClient): Promise<void> {
  const db = client ?? pool;
  if (!db) return;
  for (const s of EVENTS as unknown as EventSpec[]) {
    await db.query(
      `INSERT INTO indexer_state (key, block, block_hash, updated_at) VALUES ($1,$2,'',now())
       ON CONFLICT (key) DO UPDATE SET block=EXCLUDED.block, block_hash=EXCLUDED.block_hash, updated_at=now()`,
      [s.key, block.toString()],
    );
  }
}

/** Minimum interval between reorg checks in the poll loop (ms). */
const REORG_CHECK_INTERVAL_MS = Number(process.env.QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS ?? 30_000);
let lastReorgCheckAt = 0;

/** Prune processed-block hashes far behind the reorg-check window (QT-19). */
async function pruneProcessedBlocks(head: bigint): Promise<void> {
  if (!pool) return;
  const keepFrom = head > BigInt(REORG_CHECK_DEPTH + 1000) ? head - BigInt(REORG_CHECK_DEPTH + 1000) : 0n;
  if (keepFrom === 0n) return;
  await withLeaderLease(async (client) => {
    await client.query("DELETE FROM processed_blocks WHERE block_number < $1", [keepFrom.toString()]);
  });
}

interface SpecLog {
  spec: EventSpec;
  log: Log;
}

let webhookModulePromise: Promise<typeof import("./webhook.js")> | null = null;

function loadWebhookModule(): Promise<typeof import("./webhook.js")> {
  webhookModulePromise ??= import("./webhook.js");
  return webhookModulePromise;
}

function dispatchIndexerWebhook(spec: EventSpec, log: Log, orgDid: string | null): void {
  if (!log.blockNumber) return;
  if (!orgDid) {
    console.warn("Indexer: webhook skipped; owner unresolved:", {
      event: spec.key,
      block: log.blockNumber.toString(),
    });
    return;
  }
  const logArgs = (log as unknown as { args?: Record<string, unknown> }).args ?? {};
  const eventId = `${log.transactionHash}:${log.logIndex ?? 0}`;
  const payload = {
    event: spec.key,
    eventId,
    blockNumber: Number(log.blockNumber),
    txHash: log.transactionHash,
    // QT-54: viem decodes uint256 values as bigint. Normalize them
    // at the indexing boundary so webhook JSON is lossless and the
    // stable event id can be computed without throwing.
    args: normalizeWebhookValue(logArgs) as Record<string, unknown>,
  };
  void loadWebhookModule()
    .then((m) => m.fanOut(orgDid, spec.key, payload))
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : "unknown error";
      console.error(
        `Indexer webhook dispatch failed for ${spec.key} (${eventId}) at block ${log.blockNumber}: ${message}`,
      );
    });
}

async function applyOrderedChunk(
  ordered: SpecLog[],
  startCursor: bigint,
  chunkEnd: bigint,
  gen: number,
): Promise<{ failed: boolean; cursor: bigint; applied: Array<SpecLog & { orgDid: string | null }> }> {
  const result = await withLeaderLease(async (client) => {
    let lastGoodBlock: bigint | null = null;
    let failed = false;
    const applied: Array<SpecLog & { orgDid: string | null }> = [];
    for (const entry of ordered) {
      if (gen !== indexerGeneration || !started || !leaderHeld) {
        throw new LostIndexerLeaseError();
      }
      await client.query("SAVEPOINT qt_indexer_log");
      try {
        await applyLog(entry.spec, entry.log, client);
        if (entry.log.blockNumber && entry.log.blockHash) {
          await recordProcessedBlock(entry.log.blockNumber, entry.log.blockHash, client);
        }
        await client.query("RELEASE SAVEPOINT qt_indexer_log");
        lastGoodBlock = entry.log.blockNumber ?? lastGoodBlock;
        const logArgs = (entry.log as unknown as { args?: Record<string, unknown> }).args ?? {};
        const orgDid = entry.log.blockNumber
          ? await resolveEventOwner(entry.spec.key, logArgs, client)
          : null;
        applied.push({ ...entry, orgDid });
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT qt_indexer_log");
        await client.query("RELEASE SAVEPOINT qt_indexer_log");
        console.error(
          "Indexer applyLog failed for",
          entry.spec.key,
          "at block",
          entry.log.blockNumber,
          ":",
          err,
        );
        failed = true;
        break;
      }
    }
    let nextCursor: bigint;
    if (failed) {
      nextCursor = lastGoodBlock ?? startCursor;
      if (nextCursor !== startCursor) await setAllCursors(nextCursor, client);
    } else {
      nextCursor = chunkEnd + 1n;
      await setAllCursors(nextCursor, client);
    }
    return { failed, cursor: nextCursor, applied };
  });
  // Fan-out is fire-and-forget and only after the read-model transaction
  // committed, so a rolled-back write cannot emit a webhook.
  for (const entry of result.applied) {
    dispatchIndexerWebhook(entry.spec, entry.log, entry.orgDid);
  }
  return result;
}

async function fetchSpecLogs(spec: EventSpec, fromBlock: bigint, toBlock: bigint): Promise<Log[]> {
  const address = spec.contract();
  if (isZeroAddress(address)) return [];
  const eventItem = parseAbiItem(spec.event) as AbiEvent;
  const logs = await getPublicClient().getLogs({
    address,
    event: eventItem,
    fromBlock,
    toBlock,
  });
  return logs as Log[];
}

/**
 * QT-55: resolve the organisation (or vendor) that owns an indexed event.
 * Several registry events carry only an object id; their owner is the canonical
 * row written by applyLog. Returning null must suppress fan-out entirely —
 * calling fanOut with an empty orgDid would broadcast tenant events to every
 * dynamic subscriber instead of failing safe.
 */
export async function resolveEventOwner(
  specKey: string,
  args: Record<string, unknown>,
  client?: Pick<pg.PoolClient, "query">,
): Promise<string | null> {
  let sql: string | null = null;
  let id: unknown;
  let column: "org_did" | "vendor_did" = "org_did";
  switch (specKey) {
    case "assets.updated":
    case "assets.retired":
      sql = "SELECT org_did FROM assets WHERE asset_id=$1";
      id = args.assetId;
      break;
    case "attestations.revoked":
      sql = "SELECT vendor_did FROM attestations WHERE attestation_id=$1";
      column = "vendor_did";
      id = args.attestationId;
      break;
    case "migrations.verified":
      sql = "SELECT org_did FROM migrations WHERE migration_id=$1";
      id = args.migrationId;
      break;
    default: {
      const direct =
        typeof args.orgDid === "string"
          ? args.orgDid
          : typeof args.vendorDid === "string"
            ? args.vendorDid
            : "";
      return direct.trim() ? direct : null;
    }
  }
  const db = client ?? pool;
  if (!db || typeof id !== "string" || !id) return null;
  try {
    const res = await db.query(sql, [id]);
    const value = res.rows[0]?.[column];
    if (typeof value !== "string") return null;
    const owner = value.trim();
    return owner && subjectAddress(owner) ? owner : null;
  } catch (err) {
    console.warn("Indexer: owner lookup failed; webhook skipped:", specKey, err);
    return null;
  }
}

/**
 * One poll iteration: (optionally) reorg-check, then fetch every stream over
 * [cursor, head] in chunks, merge, sort by (block, logIndex), and apply in
 * order. On the first apply failure the batch stops and the cursor advances
 * only to the last successfully applied log's block (re-scanned next poll;
 * upserts are idempotent), so a failed log is never skipped past.
 */
async function runPollIteration(gen: number): Promise<void> {
  if (!pool || !leaderHeld) return;
  const firstSpec = EVENTS[0] as unknown as EventSpec;

  let head: bigint;
  try {
    head = await getPublicClient().getBlockNumber();
  } catch (err) {
    console.warn("Indexer: chain head read failed:", err);
    return;
  }
  if (gen !== indexerGeneration || !started || !leaderHeld) return;

  const now = Date.now();
  if (now - lastReorgCheckAt >= REORG_CHECK_INTERVAL_MS) {
    lastReorgCheckAt = now;
    try {
      await detectAndHandleReorg(firstSpec);
      await pruneProcessedBlocks(head);
    } catch (err) {
      if (err instanceof LostIndexerLeaseError) throw err;
      console.warn("Indexer: reorg check failed:", err);
    }
  }

  let { cursor } = await getUnifiedCursor();
  lastCursorBlock = cursor;
  const CHUNK = 2000n;

  while (cursor <= head && gen === indexerGeneration && started && leaderHeld) {
    const chunkEnd = cursor + CHUNK - 1n > head ? head : cursor + CHUNK - 1n;
    const merged: SpecLog[] = [];
    for (const spec of EVENTS as unknown as EventSpec[]) {
      const logs = await fetchSpecLogs(spec, cursor, chunkEnd);
      for (const log of logs) merged.push({ spec, log });
      if (gen !== indexerGeneration || !started || !leaderHeld) return;
    }
    const ordered = sortLogsByChainOrder(merged.map((m) => m.log)).map((log) => {
      // find() is O(n) per log — fine for chunk sizes, and keeps the sort a
      // pure, testable function. Duplicate identical logs cannot occur:
      // each (spec, tx, logIndex) appears once.
      return merged.find((m) => m.log === log) as SpecLog;
    });

    const outcome = await applyOrderedChunk(ordered, cursor, chunkEnd, gen);
    lastCursorBlock = outcome.cursor;
    if (outcome.failed) {
      const advanceTo = outcome.cursor;
      lastLagBlocks = Number(head - advanceTo > 0n ? head - advanceTo : 0n);
      setIndexerLag(lastLagBlocks);
      return;
    }

    cursor = outcome.cursor;
    lastLagBlocks = cursor > head ? 0 : Number(head - cursor);
    setIndexerLag(lastLagBlocks);
  }
  if (cursor > head) {
    lastLagBlocks = 0;
    setIndexerLag(0);
  }
}

let started = false;

function pollIntervalMs(): number {
  const raw = Number(process.env.QTRUST_INDEXER_POLL_MS ?? 4000);
  return Number.isFinite(raw) && raw >= 250 ? Math.floor(raw) : 4000;
}

async function indexerLoop(gen: number, waitBeforeFirstPoll = false): Promise<void> {
  let waitBefore = waitBeforeFirstPoll;
  while (started && gen === indexerGeneration) {
    if (waitBefore) {
      await waitForNextTick(leaderHeld ? pollIntervalMs() : INDEXER_FOLLOWER_RETRY_MS);
      waitBefore = false;
      continue;
    }
    if (!leaderHeld) {
      try {
        if (await acquireLeader(gen)) {
          console.log("Indexer: acquired leader lease");
        } else {
          await waitForNextTick(INDEXER_FOLLOWER_RETRY_MS);
          continue;
        }
      } catch (err) {
        console.warn("Indexer: leader lease acquisition failed (will retry):", err);
        await waitForNextTick(INDEXER_FOLLOWER_RETRY_MS);
        continue;
      }
    }
    try {
      await runPollIteration(gen);
    } catch (err) {
      if (err instanceof LostIndexerLeaseError) {
        demoteLeader(err.message);
        continue;
      }
      console.warn("Indexer poll iteration failed (will retry):", err);
    }
    await waitForNextTick(leaderHeld ? pollIntervalMs() : INDEXER_FOLLOWER_RETRY_MS);
  }
}

/** Observable indexer state for /ready (QT-16). */
export function getIndexerStatus(): {
  running: boolean;
  leader: boolean;
  cursorBlock: string | null;
  lagBlocks: number | null;
  leaseEpoch: string | null;
} {
  return {
    running: started,
    leader: leaderHeld,
    cursorBlock: lastCursorBlock !== null ? lastCursorBlock.toString() : null,
    lagBlocks: lastLagBlocks,
    leaseEpoch: leaseEpoch !== null ? leaseEpoch.toString() : null,
  };
}

/** Stop the poll loop and release leader election (graceful shutdown). */
export async function stopIndexer(): Promise<void> {
  started = false;
  indexerGeneration += 1;
  wakeLeadershipLoop?.();
  await releaseLeader();
}

/** Start the indexer (idempotent). Call once at server boot. */
export async function startIndexer(): Promise<void> {
  if (!pool || started) return;
  started = true;
  const gen = ++indexerGeneration;
  try {
    try {
      await initSchema();
    } catch (err) {
      if (err instanceof IndexerSchemaError) {
        console.warn(
          `Indexer disabled: ${err.message} API reads will use direct RPC.`,
        );
        started = false;
        return;
      }
      throw err;
    }
    const { hasStored } = await getUnifiedCursor();
    // QT-08: in production a fresh indexer must declare its start block —
    // silently scanning from genesis can take days and hammer the RPC.
    if (
      !hasStored &&
      process.env.QTRUST_INDEXER_FROM_BLOCK === undefined &&
      process.env.NODE_ENV === "production"
    ) {
      console.error(
        "Indexer: QTRUST_INDEXER_FROM_BLOCK is required in production with no stored cursor — indexer disabled (API uses direct RPC reads)",
      );
      started = false;
      return;
    }
    if (!(await acquireLeader(gen))) {
      console.warn("Indexer: leader lease held by another replica — standing by and retrying");
      void indexerLoop(gen, true);
      return;
    }
    // Initial catch-up is awaited (parity with the old backfill-before-listen
    // boot), then the poll loop continues in the background.
    await runPollIteration(gen);
    console.log("Indexer started (chain-ordered poll loop, leader-elected)");
    void indexerLoop(gen, true);
  } catch (err) {
    // A transient Postgres/RPC failure must not permanently disable indexing.
    // Release the lock and allow the next supervised retry or explicit
    // startIndexer() call to initialize again.
    started = false;
    indexerGeneration += 1;
    await releaseLeader().catch(() => undefined);
    console.warn("Indexer failed to start — API will use direct RPC reads and may retry:", err);
  }
}

// ------------------------------------------------------------------
// Query helpers (used by verify.ts when Postgres is available)
// ------------------------------------------------------------------

export async function querySummary(org: string) {
  if (!pool) return null;
  const [assets, migrations, audits] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS count FROM assets WHERE lower(org_did)=lower($1)", [org]),
    pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE verified)::int AS verified,
              COUNT(*) FILTER (WHERE NOT verified)::int AS unverified
       FROM migrations WHERE lower(org_did)=lower($1)`,
      [org],
    ),
    pool.query(
      "SELECT result, timestamp FROM audits WHERE lower(org_did)=lower($1) ORDER BY timestamp DESC LIMIT 1",
      [org],
    ),
  ]);
  return {
    asset_count: assets.rows[0].count,
    migration_counts: migrations.rows[0],
    latest_audit: audits.rows[0] ?? null,
  };
}

export async function queryAssets(
  org?: string,
  offset = 0,
  limit = 50,
): Promise<{ rows: unknown[]; total: number } | null> {
  if (!pool) return null;
  const where = org ? "WHERE lower(org_did)=lower($1)" : "";
  const params = org ? [org, limit, offset] : [limit, offset];
  const [rows, total] = await Promise.all([
    pool.query(
      `SELECT asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active
       FROM assets ${where} ORDER BY timestamp DESC LIMIT $${org ? 2 : 1} OFFSET $${org ? 3 : 2}`,
      params,
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM assets ${where}`, org ? [org] : []),
  ]);
  return { rows: rows.rows, total: total.rows[0].count };
}

export async function queryAttestations(
  vendor?: string,
  offset = 0,
  limit = 50,
): Promise<{ rows: unknown[]; total: number } | null> {
  if (!pool) return null;
  const where = vendor ? "WHERE lower(vendor_did)=lower($1)" : "";
  const params = vendor ? [vendor, limit, offset] : [limit, offset];
  const [rows, total] = await Promise.all([
    pool.query(
      `SELECT attestation_id, vendor_did, product_id, version, algorithm, supported, evidence_uri, timestamp, revoked
       FROM attestations ${where} ORDER BY timestamp DESC LIMIT $${vendor ? 2 : 1} OFFSET $${vendor ? 3 : 2}`,
      params,
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM attestations ${where}`, vendor ? [vendor] : []),
  ]);
  return { rows: rows.rows, total: total.rows[0].count };
}

export async function queryMigrations(
  org?: string,
  offset = 0,
  limit = 50,
): Promise<{ rows: unknown[]; total: number } | null> {
  if (!pool) return null;
  const where = org ? "WHERE lower(org_did)=lower($1)" : "";
  const params = org ? [org, limit, offset] : [limit, offset];
  const [rows, total] = await Promise.all([
    pool.query(
      `SELECT migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, evidence_uri, timestamp, verified
       FROM migrations ${where} ORDER BY timestamp DESC LIMIT $${org ? 2 : 1} OFFSET $${org ? 3 : 2}`,
      params,
    ),
    pool.query(`SELECT COUNT(*)::int AS count FROM migrations ${where}`, org ? [org] : []),
  ]);
  return { rows: rows.rows, total: total.rows[0].count };
}
