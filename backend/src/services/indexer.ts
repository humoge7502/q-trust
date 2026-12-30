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
import pg from "pg";
import { parseAbiItem, type AbiEvent, type Address, type Log } from "viem";
import { CHAIN_ID, CONTRACTS, INDEXER_FROM_BLOCK, isZeroAddress, PG_URL } from "../config.js";
import { getPublicClient } from "./rpc-pool.js";
import { incrementIndexerDeadLetters, setIndexerLag } from "../plugins/metrics.js";
import {
  AssetRegistryAbi,
  VendorRegistryAbi,
  MigrationRegistryAbi,
  AuditRegistryAbi,
} from "../lib/abis.js";
import { normalizeWebhookValue } from "./webhook-serialization.js";
import { subjectAddress } from "./org-binding.js";

function envInteger(name: string, fallback: number, min: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= min ? Math.floor(raw) : fallback;
}

const INDEXER_STATEMENT_TIMEOUT_MS = envInteger(
  "QTRUST_INDEXER_STATEMENT_TIMEOUT_MS",
  15_000,
  1,
);

function indexerConfirmationDepth(): number {
  return envInteger("QTRUST_INDEXER_CONFIRMATION_DEPTH", 12, 0);
}

function indexerFanOutWindow(): number {
  return envInteger("QTRUST_INDEXER_FANOUT_WINDOW", 12, 0);
}

function indexerMaxApplyAttempts(): number {
  return envInteger("QTRUST_INDEXER_MAX_APPLY_ATTEMPTS", 3, 1);
}

export type IndexerCompletenessReason =
  | "uninitialized"
  | "fresh"
  | "scanning"
  | "dead_letter"
  | "transient_failure"
  | "head_unavailable";

export interface IndexerStatus {
  running: boolean;
  leader: boolean;
  cursorBlock: string | null;
  /** Blocks between the observed raw chain head and the next unscanned block. */
  lagBlocks: number | null;
  observedHeadBlock: string | null;
  /** Highest block that has satisfied the configured confirmation depth. */
  safeHeadBlock: string | null;
  /** Last block contiguous from the stream cursor with no unresolved apply gap. */
  completeThroughBlock: string | null;
  confirmationDepth: number;
  /** True only when cursor > safeHead and no unresolved dead-letter gap is below it. */
  complete: boolean;
  reason: IndexerCompletenessReason;
}

interface OutstandingFailure {
  specKey: string;
  txHash: string;
  logIndex: string;
  blockNumber: bigint | null;
  status: "retrying" | "dead_lettered";
}

function failureKey(specKey: string, txHash: unknown, logIndex: unknown): string {
  return `${specKey}|${String(txHash ?? "").toLowerCase()}|${String(logIndex ?? 0)}`;
}

/**
 * Highest block that satisfies the confirmation policy. A cursor caught up to
 * the *safe* head is next = safeHead + 1, which is intentionally behind the raw
 * chain head whenever confirmation depth is non-zero. Status callers must use
 * `complete`/`safeHeadBlock`, not compare `cursorBlock` with the raw head.
 */
export function indexerSafeHead(
  head: bigint,
  confirmationDepth: bigint = BigInt(indexerConfirmationDepth()),
): bigint {
  return head >= confirmationDepth ? head - confirmationDepth : -1n;
}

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
      statement_timeout: INDEXER_STATEMENT_TIMEOUT_MS,
    })
  : null;

pool?.on("error", (err) => {
  console.error(`[pg] idle client error, recycled by the pool: ${err.message}`);
});

export async function initSchema(): Promise<void> {
  if (!pool) return;
  const sql = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../db/schema.sql", import.meta.url), "utf-8"),
  );
  await pool.query(sql);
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
      INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,$2,$3,$4,$5,$5,TRUE,$6,$7,$8,$7)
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
      INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,'', $2,$3,$4,$4,TRUE,$5,$6,$7,$6)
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
      INSERT INTO assets (asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,'', '', '', 0, $2, FALSE, $3, $4, $5, $4)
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
      INSERT INTO attestations (attestation_id, vendor_did, product_id, version, algorithm, supported, evidence_uri, timestamp, revoked, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11,$10)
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
      INSERT INTO attestations (attestation_id, vendor_did, product_id, version, algorithm, supported, evidence_uri, timestamp, revoked, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,'','','','',FALSE,'', $2, TRUE, $3, $4, $5, $4)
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
      INSERT INTO migrations (migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, evidence_uri, timestamp, verified, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11,$10)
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
      INSERT INTO migrations (migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, evidence_uri, timestamp, verified, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,'','','','','','',0,TRUE,$2,$3,$4,$3)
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
      INSERT INTO audits (audit_id, org_did, auditor_did, result, assets_reviewed, assets_migrated, report_hash, report_uri, timestamp, tx_hash, block_number, log_index, created_block_number)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$11)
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

async function applyLog(spec: EventSpec, log: Log): Promise<void> {
  if (!pool) return;
  const args = (log as any).args as Record<string, unknown>;
  const row = [log.transactionHash, log.blockNumber?.toString() ?? "0", String(log.logIndex ?? 0)];

  switch (spec.key) {
    case "assets":
      await pool.query(spec.upsert, [
        args.assetId, args.orgDid, args.cbomHash, args.metadataURI,
        Number(args.timestamp), ...row,
      ]);
      break;
    case "assets.updated":
      await pool.query(spec.upsert, [
        args.assetId, args.newCbomHash, args.newMetadataURI, Number(args.timestamp), ...row,
      ]);
      break;
    case "assets.retired":
      await pool.query(spec.upsert, [args.assetId, Number(args.timestamp), ...row]);
      break;
    case "attestations":
      await pool.query(spec.upsert, [
        args.attestationId, args.vendorDid, args.productId, args.version,
        args.algorithm, args.supported, args.evidenceURI, Number(args.timestamp), ...row,
      ]);
      break;
    case "attestations.revoked":
      await pool.query(spec.upsert, [args.attestationId, Number(args.timestamp), ...row]);
      break;
    case "migrations":
      await pool.query(spec.upsert, [
        args.migrationId, args.assetId, args.orgDid, args.fromAlgorithm,
        args.toAlgorithm, args.evidenceHash, args.evidenceURI,
        Number(args.timestamp), ...row,
      ]);
      break;
    case "migrations.verified":
      await pool.query(spec.upsert, [args.migrationId, ...row]);
      break;
    case "audits":
      await pool.query(spec.upsert, [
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

export async function setCursor(
  key: string,
  block: bigint,
  blockHash = "",
  scanComplete = false,
): Promise<void> {
  if (!pool) return;
  await pool.query(
    `INSERT INTO indexer_state (key, block, block_hash, chain_id, scan_complete, updated_at)
     VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (key) DO UPDATE SET block=EXCLUDED.block, block_hash=EXCLUDED.block_hash,
       chain_id=EXCLUDED.chain_id, scan_complete=EXCLUDED.scan_complete, updated_at=now()`,
    [key, block.toString(), blockHash, CHAIN_ID, scanComplete],
  );
}

// ------------------------------------------------------------------
// Reorg detection
// ------------------------------------------------------------------

/** Number of recent blocks to keep for reorg verification (≈ one epoch). */
const REORG_CHECK_DEPTH = Number(process.env.QTRUST_INDEXER_REORG_DEPTH ?? 12);

/** Record a processed block number + hash so forks can be detected later. */
async function recordProcessedBlock(blockNumber: bigint, blockHash: string): Promise<void> {
  if (!pool || !blockNumber || !blockHash) return;
  await pool.query(
    `INSERT INTO processed_blocks (block_number, block_hash) VALUES ($1,$2)
     ON CONFLICT (block_number) DO UPDATE SET block_hash=EXCLUDED.block_hash`,
    [blockNumber.toString(), blockHash],
  );
}

/** Claim the right to fan out one canonical event; replays return false. */
async function claimIndexerEvent(spec: EventSpec, log: Log): Promise<boolean> {
  if (!pool) return false;
  if (log.blockNumber == null || !log.blockHash || !log.transactionHash) return false;
  const res = await pool.query(
    `INSERT INTO indexer_events (spec_key, block_hash, tx_hash, log_index, block_number)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (spec_key, tx_hash, log_index) DO NOTHING
     RETURNING 1`,
    [
      spec.key,
      String(log.blockHash).toLowerCase(),
      String(log.transactionHash).toLowerCase(),
      String(log.logIndex ?? 0),
      log.blockNumber.toString(),
    ],
  );
  return (res.rowCount ?? res.rows.length) > 0;
}

/**
 * QT-84: persist a failed apply attempt. The full normalized log is retained
 * so a poison event can be investigated and replayed after the failure is
 * fixed. Once attempts reach the configured threshold the log is marked
 * dead-lettered and the poll loop may continue without blocking the cursor.
 */
async function recordApplyFailure(
  spec: EventSpec,
  log: Log,
  err: unknown,
): Promise<{ attempts: number; deadLettered: boolean }> {
  if (!pool) return { attempts: 0, deadLettered: false };
  const rawArgs = (log as unknown as { args?: unknown }).args;
  const payload = JSON.stringify({
    spec: spec.key,
    blockNumber: log.blockNumber?.toString() ?? null,
    blockHash: log.blockHash ?? "",
    transactionHash: log.transactionHash ?? "",
    logIndex: log.logIndex ?? 0,
    args: normalizeWebhookValue(rawArgs && typeof rawArgs === "object" ? rawArgs : {}),
  });
  const message = err instanceof Error ? err.message : String(err);
  const res = await pool.query(
    `INSERT INTO indexer_dead_letters
       (spec_key, block_hash, tx_hash, log_index, block_number, payload, error, attempts, status, last_seen)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,1,'retrying',now())
     ON CONFLICT (spec_key, tx_hash, log_index) DO UPDATE SET
       attempts = indexer_dead_letters.attempts + 1,
       error = EXCLUDED.error,
       payload = EXCLUDED.payload,
       block_number = EXCLUDED.block_number,
       last_seen = now(),
       status = CASE WHEN indexer_dead_letters.attempts + 1 >= $8
                     THEN 'dead_lettered' ELSE 'retrying' END
     RETURNING attempts, status`,
    [
      spec.key,
      String(log.blockHash ?? "").toLowerCase(),
      String(log.transactionHash ?? "").toLowerCase(),
      String(log.logIndex ?? 0),
      String(log.blockNumber ?? 0),
      payload,
      message.slice(0, 2000),
      indexerMaxApplyAttempts(),
    ],
  );
  const row = res.rows[0] as { attempts?: unknown; status?: unknown } | undefined;
  return {
    attempts: row ? Number(row.attempts) : 0,
    deadLettered: row?.status === "dead_lettered",
  };
}

/**
 * Load unresolved apply failures once per poll so a successful retry can
 * clear its row without issuing an extra DELETE for every healthy event.
 */
async function loadOutstandingFailures(): Promise<Map<string, OutstandingFailure>> {
  const failures = new Map<string, OutstandingFailure>();
  if (!pool) return failures;
  const res = await pool.query(
    `SELECT spec_key, tx_hash, log_index, block_number, status
       FROM indexer_dead_letters
      WHERE status IN ('retrying', 'dead_lettered')`,
  );
  for (const row of res.rows) {
    const specKey = String(row.spec_key ?? "");
    const txHash = String(row.tx_hash ?? "").toLowerCase();
    const logIndex = String(row.log_index ?? 0);
    let blockNumber: bigint | null = null;
    try {
      blockNumber = row.block_number == null ? null : BigInt(String(row.block_number));
    } catch {
      blockNumber = null;
    }
    failures.set(failureKey(specKey, txHash, logIndex), {
      specKey,
      txHash,
      logIndex,
      blockNumber,
      status: row.status === "dead_lettered" ? "dead_lettered" : "retrying",
    });
  }
  return failures;
}

/** A retried event succeeded: remove its retry/dead-letter row. */
async function clearApplyFailure(spec: EventSpec, log: Log): Promise<void> {
  if (!pool || !log.transactionHash) return;
  await pool.query(
    `DELETE FROM indexer_dead_letters
      WHERE spec_key = $1 AND lower(tx_hash) = lower($2) AND log_index = $3`,
    [spec.key, String(log.transactionHash).toLowerCase(), String(log.logIndex ?? 0)],
  );
}

/**
 * Publish the confirmed read-model watermark. `cursor` is the next block to
 * scan. The read model is complete only through the last contiguous block
 * before any unresolved failure (dead-lettered or still retrying), and never
 * beyond the confirmation-safe head. A skipped poison event therefore keeps
 * the scanning cursor moving but cannot make the read model look complete.
 */
function publishIndexerCompleteness(
  cursor: bigint,
  safeHead: bigint,
  outstanding: Map<string, OutstandingFailure>,
  failedAtBlock: bigint | null,
): void {
  let gapBlock: bigint | null = null;
  let hasDeadLetter = false;
  for (const failure of outstanding.values()) {
    if (failure.blockNumber === null || failure.blockNumber > safeHead) continue;
    if (gapBlock === null || failure.blockNumber < gapBlock) gapBlock = failure.blockNumber;
    if (failure.status === "dead_lettered") hasDeadLetter = true;
  }

  const knownPrefix =
    failedAtBlock !== null && failedAtBlock > cursor ? failedAtBlock - 1n : cursor - 1n;
  let completeThrough = knownPrefix < safeHead ? knownPrefix : safeHead;
  let complete = false;
  let reason: IndexerCompletenessReason;

  if (gapBlock !== null) {
    const beforeGap = gapBlock - 1n;
    if (beforeGap < completeThrough) completeThrough = beforeGap;
    reason = hasDeadLetter ? "dead_letter" : "transient_failure";
  } else if (failedAtBlock !== null) {
    reason = "transient_failure";
  } else if (cursor > safeHead) {
    complete = true;
    completeThrough = safeHead;
    reason = "fresh";
  } else {
    reason = "scanning";
  }

  lastCompleteThrough = completeThrough >= 0n ? completeThrough : null;
  lastComplete = complete;
  lastReason = reason;
}

class ReorgUnknownCreationError extends Error {
  constructor(table: string) {
    super(
      `reorg purge touched ${table} rows with unknown created_block_number; a canonical rebuild is required`,
    );
    this.name = "ReorgUnknownCreationError";
  }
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
  let forkBlock: bigint | null = null;
  let forkStoredHash = "";
  let forkCanonicalHash = "";
  for (const row of res.rows) {
    const storedNumber = BigInt(row.block_number);
    let canonical;
    try {
      canonical = await getPublicClient().getBlock({ blockNumber: storedNumber });
    } catch {
      continue; // transient RPC error — retry on next poll
    }
    if (canonical.hash.toLowerCase() !== String(row.block_hash).toLowerCase()) {
      // A reorg changes every block from the fork point through the tip.
      // Keep checking the window so the purge starts at the EARLIEST mismatch,
      // not merely the first mismatch encountered from the tip.
      if (forkBlock === null || storedNumber < forkBlock) {
        forkBlock = storedNumber;
        forkStoredHash = String(row.block_hash);
        forkCanonicalHash = canonical.hash;
      }
    }
  }
  if (forkBlock === null) return null;
  console.warn(
    `Indexer: reorg detected at block ${forkBlock} (stored ${forkStoredHash}, canonical ${forkCanonicalHash}) — rewinding ${spec.key}`,
  );
  // B-5 remediation: pool.query("BEGIN") does NOT pin a connection — each
  // statement may land on a different pooled connection and autocommit,
  // leaving a partially-purged read model. Pin one client for the whole
  // transaction instead.
  let rewindTo = forkBlock;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const table of ["assets", "attestations", "migrations", "audits"]) {
      const purged = await client.query(
        `DELETE FROM ${table} WHERE block_number >= $1 RETURNING created_block_number`,
        [forkBlock],
      );
      for (const purgedRow of purged.rows) {
        const rawCreated = purgedRow.created_block_number;
        if (rawCreated === null || rawCreated === undefined) {
          throw new ReorgUnknownCreationError(table);
        }
        const created = BigInt(rawCreated);
        if (created <= 0n) throw new ReorgUnknownCreationError(table);
        if (created < rewindTo) rewindTo = created;
      }
    }
    await client.query("DELETE FROM processed_blocks WHERE block_number >= $1", [forkBlock]);
    // Retry/dead-letter state for orphaned blocks belongs to the fork and must
    // not keep readiness blocked after the canonical replay.
    await client.query("DELETE FROM indexer_dead_letters WHERE block_number >= $1", [forkBlock]);
    // B-6 remediation: the purge above wipes every spec's data, so every
    // spec cursor must rewind to the fork point — not just the caller's.
    // Otherwise the other streams resume past the fork and permanently
    // miss the re-executed events.
    for (const s of EVENTS as unknown as EventSpec[]) {
      await client.query(
        `INSERT INTO indexer_state (key, block, block_hash, chain_id, scan_complete, updated_at)
         VALUES ($1, $2, '', $3, FALSE, now())
         ON CONFLICT (key) DO UPDATE SET block = EXCLUDED.block, block_hash = '',
           chain_id = EXCLUDED.chain_id, scan_complete = FALSE, updated_at = now()`,
        [s.key, rewindTo.toString(), CHAIN_ID],
      );
    }
    await client.query("COMMIT");
    console.warn(`Indexer: reorg purge complete — rewound all streams to block ${rewindTo}`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  for (const s of EVENTS as unknown as EventSpec[]) {
    await setCursor(s.key, rewindTo);
  }
  return rewindTo;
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

/** Distinct advisory-lock key (evidence chain uses 7_326_001/2, scan history 7_326_003). */
const INDEXER_LOCK_KEY = 7_326_010;

let leaderClient: pg.PoolClient | null = null;
let leaderHeld = false;
let indexerGeneration = 0;
let lastCursorBlock: bigint | null = null;
let lastLagBlocks: number | null = null;
let lastObservedHead: bigint | null = null;
let lastSafeHead: bigint | null = null;
let lastCompleteThrough: bigint | null = null;
let lastComplete = false;
let lastReason: IndexerCompletenessReason = "uninitialized";
let lastConfirmationDepth = indexerConfirmationDepth();

async function acquireLeader(): Promise<boolean> {
  if (!pool) return false;
  leaderClient = await pool.connect();
  const res = await leaderClient.query("SELECT pg_try_advisory_lock($1) AS locked", [INDEXER_LOCK_KEY]);
  leaderHeld = res.rows[0]?.locked === true;
  if (!leaderHeld) {
    leaderClient.release();
    leaderClient = null;
  }
  return leaderHeld;
}

async function releaseLeader(): Promise<void> {
  if (!leaderClient) return;
  const client = leaderClient;
  leaderClient = null;
  leaderHeld = false;
  try {
    await client.query("SELECT pg_advisory_unlock($1)", [INDEXER_LOCK_KEY]);
  } catch {
    // best-effort: session end releases the lock anyway
  }
  client.release();
}

/**
 * Unified cursor: the shared per-stream cursor (next unscanned block).
 *
 * Only a coherent full row set can prove historical coverage: every stream
 * must be present for this chain, at the same block, with the same completion
 * flag. Missing streams (for example an old partial suffix scan), rows from
 * another chain, or mixed/divergent state are rebuilt from the configured
 * deployment block before any stream is marked scan_complete. A coherent
 * all-in-progress set (all present, same cursor, all scan_complete=false) is
 * resumed so a multi-chunk initial scan can continue across polls.
 */
async function getUnifiedCursor(): Promise<{ cursor: bigint; hasStored: boolean }> {
  const fallback = Number.isFinite(INDEXER_FROM_BLOCK) && INDEXER_FROM_BLOCK > 0
    ? BigInt(Math.floor(INDEXER_FROM_BLOCK))
    : 0n;
  if (!pool) return { cursor: fallback, hasStored: false };
  const res = await pool.query(
    "SELECT key, block, chain_id, scan_complete FROM indexer_state",
  );
  if (res.rows.length === 0) return { cursor: fallback, hasStored: false };
  const byKey = new Map(res.rows.map((row) => [String(row.key), row] as const));
  const expected = EVENTS as unknown as EventSpec[];
  const blocks = new Set<string>();
  let scanComplete: boolean | null = null;
  for (const spec of expected) {
    const row = byKey.get(spec.key);
    if (!row) return { cursor: fallback, hasStored: false };
    if (Number(row.chain_id) !== CHAIN_ID) return { cursor: fallback, hasStored: false };
    blocks.add(String(row.block));
    const complete = row.scan_complete === true;
    if (scanComplete === null) scanComplete = complete;
    else if (scanComplete !== complete) return { cursor: fallback, hasStored: false };
  }
  if (blocks.size !== 1) return { cursor: fallback, hasStored: false };
  let cursor: bigint;
  try {
    cursor = BigInt([...blocks][0]!);
  } catch {
    return { cursor: fallback, hasStored: false };
  }
  return { cursor, hasStored: true };
}

async function setAllCursors(block: bigint, scanComplete = false): Promise<void> {
  for (const s of EVENTS as unknown as EventSpec[]) {
    await setCursor(s.key, block, "", scanComplete);
  }
  lastCursorBlock = block;
}

const REBUILD_READ_MODEL_TABLES = [
  "assets",
  "attestations",
  "migrations",
  "audits",
  "processed_blocks",
] as const;

/**
 * QT-102 follow-up: unverified history may contain suffix-scan placeholder
 * rows whose order guard rejects the older event that would fill their owner
 * fields. Delete rows in the replay window and reset all stream cursors to the
 * deployment block in one transaction, so replay rebuilds them from scratch.
 */
async function rebuildReadModelFrom(fromBlock: bigint): Promise<void> {
  if (!pool) return;
  // Drop any completeness claim before the destructive repair. If the
  // transaction below fails or the DB connection drops, every read model must
  // stay non-authoritative until a later retry successfully rebuilds it.
  await pool.query(
    "UPDATE indexer_state SET scan_complete=FALSE WHERE key = ANY($1::text[])",
    [(EVENTS as unknown as EventSpec[]).map((spec) => spec.key)],
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const table of REBUILD_READ_MODEL_TABLES) {
      await client.query(`DELETE FROM ${table} WHERE block_number >= $1`, [
        fromBlock.toString(),
      ]);
    }
    for (const spec of EVENTS as unknown as EventSpec[]) {
      await client.query(
        `INSERT INTO indexer_state (key, block, block_hash, chain_id, scan_complete, updated_at)
         VALUES ($1, $2, '', $3, FALSE, now())
         ON CONFLICT (key) DO UPDATE SET block = EXCLUDED.block, block_hash = '',
           chain_id = EXCLUDED.chain_id, scan_complete = FALSE, updated_at = now()`,
        [spec.key, fromBlock.toString(), CHAIN_ID],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  lastCursorBlock = fromBlock;
}

/** Minimum interval between reorg checks in the poll loop (ms). */
const REORG_CHECK_INTERVAL_MS = Number(process.env.QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS ?? 30_000);
let lastReorgCheckAt = 0;

/** Prune processed-block hashes far behind the reorg-check window (QT-19). */
async function pruneProcessedBlocks(head: bigint): Promise<void> {
  if (!pool) return;
  const keepFrom = head > BigInt(REORG_CHECK_DEPTH + 1000) ? head - BigInt(REORG_CHECK_DEPTH + 1000) : 0n;
  if (keepFrom === 0n) return;
  await pool.query("DELETE FROM processed_blocks WHERE block_number < $1", [keepFrom.toString()]);
  await pool.query("DELETE FROM indexer_events WHERE block_number < $1", [keepFrom.toString()]);
}

interface SpecLog {
  spec: EventSpec;
  log: Log;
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
  if (!pool || typeof id !== "string" || !id) return null;
  try {
    const res = await pool.query(sql, [id]);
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
  if (!pool) return;
  const firstSpec = EVENTS[0] as unknown as EventSpec;

  let head: bigint;
  try {
    head = await getPublicClient().getBlockNumber({ cacheTime: 0 });
  } catch (err) {
    console.warn("Indexer: chain head read failed:", err);
    lastObservedHead = null;
    lastSafeHead = null;
    lastCompleteThrough = null;
    lastComplete = false;
    lastReason = "head_unavailable";
    return;
  }
  lastObservedHead = head;
  const confirmationDepth = BigInt(indexerConfirmationDepth());
  lastConfirmationDepth = Number(confirmationDepth);
  const safeHead = indexerSafeHead(head, confirmationDepth);
  lastSafeHead = safeHead;

  const preReorg = await getUnifiedCursor();
  const now = Date.now();
  if (now - lastReorgCheckAt >= REORG_CHECK_INTERVAL_MS) {
    lastReorgCheckAt = now;
    try {
      await detectAndHandleReorg(firstSpec);
      await pruneProcessedBlocks(head);
    } catch (err) {
      if (err instanceof ReorgUnknownCreationError) {
        console.error(
          `Indexer disabled: ${err.message}. Rebuild the indexed read model before restarting; API reads will use direct RPC.`,
        );
        stopIndexer();
        return;
      }
      console.warn("Indexer: reorg check failed:", err);
    }
  }

  if (!preReorg.hasStored) {
    console.warn(
      "Indexer: unverified or missing stream history; rebuilding read model from block",
      preReorg.cursor.toString(),
    );
    await rebuildReadModelFrom(preReorg.cursor);
  }

  let { cursor } = await getUnifiedCursor();
  lastCursorBlock = cursor;
  const CHUNK = 2000n;
  let outstanding: Map<string, OutstandingFailure>;
  try {
    outstanding = await loadOutstandingFailures();
  } catch (err) {
    console.warn("Indexer: could not load dead-letter state; not advancing:", err);
    lastComplete = false;
    lastReason = "transient_failure";
    lastCompleteThrough = cursor > 0n ? cursor - 1n : null;
    return;
  }
  publishIndexerCompleteness(cursor, safeHead, outstanding, null);
  const fanOutWindow = BigInt(indexerFanOutWindow());
  const liveFanOutFrom =
    safeHead >= fanOutWindow ? safeHead - fanOutWindow + 1n : 0n;

  while (cursor <= safeHead && gen === indexerGeneration && started) {
    const chunkEnd = cursor + CHUNK - 1n > safeHead ? safeHead : cursor + CHUNK - 1n;
    const merged: SpecLog[] = [];
    for (const spec of EVENTS as unknown as EventSpec[]) {
      const logs = await fetchSpecLogs(spec, cursor, chunkEnd);
      for (const log of logs) merged.push({ spec, log });
      if (gen !== indexerGeneration || !started) {
        publishIndexerCompleteness(cursor, safeHead, outstanding, null);
        return;
      }
    }
    const byLog = new Map<Log, SpecLog>();
    for (const item of merged) byLog.set(item.log, item);
    const ordered = sortLogsByChainOrder(merged.map((m) => m.log)).map(
      (log) => byLog.get(log) as SpecLog,
    );

    let lastGoodBlock: bigint | null = null;
    let failed = false;
    let failedAtBlock: bigint | null = null;
    for (const { spec, log } of ordered) {
      if (gen !== indexerGeneration || !started) {
        publishIndexerCompleteness(cursor, safeHead, outstanding, null);
        return;
      }
      try {
        await applyLog(spec, log);
      } catch (err) {
        console.error("Indexer applyLog failed for", spec.key, "at block", log.blockNumber, ":", err);
        let outcome = { attempts: 0, deadLettered: false };
        try {
          outcome = await recordApplyFailure(spec, log, err);
        } catch (deadLetterErr) {
          console.error("Indexer: failed to persist dead-letter attempt:", deadLetterErr);
        }
        if (outcome.attempts > 0) {
          outstanding.set(failureKey(spec.key, log.transactionHash, log.logIndex ?? 0), {
            specKey: spec.key,
            txHash: String(log.transactionHash ?? "").toLowerCase(),
            logIndex: String(log.logIndex ?? 0),
            blockNumber: log.blockNumber ?? null,
            status: outcome.deadLettered ? "dead_lettered" : "retrying",
          });
        }
        if (outcome.deadLettered) {
          incrementIndexerDeadLetters(spec.key);
          console.error(
            `Indexer: dead-lettered poison event ${spec.key} at block ${log.blockNumber?.toString() ?? "?"} (tx ${log.transactionHash ?? "?"}, log ${log.logIndex ?? 0}) after ${outcome.attempts} attempts`,
          );
          continue;
        }
        failedAtBlock = log.blockNumber ?? null;
        failed = true;
        break;
      }
      try {
        const key = failureKey(spec.key, log.transactionHash, log.logIndex ?? 0);
        if (outstanding.has(key)) {
          await clearApplyFailure(spec, log);
          outstanding.delete(key);
        }
        if (log.blockNumber != null && log.blockHash) {
          await recordProcessedBlock(log.blockNumber, log.blockHash);
        }
        lastGoodBlock = log.blockNumber ?? lastGoodBlock;
        if (log.blockNumber != null) {
          const claimed = await claimIndexerEvent(spec, log);
          if (claimed && log.blockNumber >= liveFanOutFrom) {
            const logArgs = (log as unknown as { args?: Record<string, unknown> }).args ?? {};
            const orgDid = await resolveEventOwner(spec.key, logArgs);
            if (orgDid) {
              const eventId = `${log.transactionHash}:${log.logIndex ?? 0}`;
              const payload = {
                event: spec.key,
                eventId,
                blockNumber: Number(log.blockNumber),
                txHash: log.transactionHash,
                args: normalizeWebhookValue(logArgs) as Record<string, unknown>,
              };
              // Fire-and-forget: delivery latency must never stall indexing
              // (QT-09). The stable eventId lets receivers dedupe retries.
              void import("./webhook.js")
                .then((m) => m.fanOut(orgDid, spec.key, payload))
                .catch((err: unknown) => {
                  const message = err instanceof Error ? err.message : "unknown error";
                  console.error(
                    `Indexer webhook dispatch failed for ${spec.key} (${eventId}) at block ${log.blockNumber}: ${message}`,
                  );
                });
            } else {
              console.warn("Indexer: webhook skipped; owner unresolved:", {
                event: spec.key,
                block: log.blockNumber.toString(),
              });
            }
          }
        }
      } catch (bookkeepingErr) {
        console.error(
          "Indexer bookkeeping failed for",
          spec.key,
          "at block",
          log.blockNumber,
          ":",
          bookkeepingErr,
        );
        failedAtBlock = log.blockNumber ?? null;
        failed = true;
        break;
      }
    }

    if (failed) {
      const advanceTo = lastGoodBlock ?? cursor;
      // A failed batch is never authoritative, even when the cursor did not
      // move. Clear scan_complete so a later equal-head/freshness check cannot
      // treat a previously completed scan as current.
      await setAllCursors(advanceTo, false);
      lastLagBlocks = Number(head - advanceTo > 0n ? head - advanceTo : 0n);
      setIndexerLag(lastLagBlocks);
      publishIndexerCompleteness(advanceTo, safeHead, outstanding, failedAtBlock);
      return;
    }

    cursor = chunkEnd + 1n;
    await setAllCursors(cursor, cursor > safeHead);
    lastLagBlocks = cursor > head ? 0 : Number(head - cursor);
    setIndexerLag(lastLagBlocks);
    publishIndexerCompleteness(cursor, safeHead, outstanding, null);
  }
  if (cursor > head) {
    lastLagBlocks = 0;
    setIndexerLag(0);
  }
  publishIndexerCompleteness(cursor, safeHead, outstanding, null);
}

let started = false;

function pollIntervalMs(): number {
  const raw = Number(process.env.QTRUST_INDEXER_POLL_MS ?? 4000);
  return Number.isFinite(raw) && raw >= 250 ? Math.floor(raw) : 4000;
}

async function indexerLoop(gen: number): Promise<void> {
  while (started && gen === indexerGeneration && leaderHeld) {
    try {
      await runPollIteration(gen);
    } catch (err) {
      console.warn("Indexer poll iteration failed (will retry):", err);
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs()));
  }
}

/** Observable indexer state for /ready (QT-16). */
export function getIndexerStatus(): IndexerStatus {
  return {
    running: started,
    leader: leaderHeld,
    cursorBlock: lastCursorBlock !== null ? lastCursorBlock.toString() : null,
    lagBlocks: lastLagBlocks,
    observedHeadBlock: lastObservedHead !== null ? lastObservedHead.toString() : null,
    safeHeadBlock: lastSafeHead !== null && lastSafeHead >= 0n ? lastSafeHead.toString() : null,
    completeThroughBlock:
      lastCompleteThrough !== null ? lastCompleteThrough.toString() : null,
    confirmationDepth: lastConfirmationDepth,
    complete: lastComplete,
    reason: lastReason,
  };
}

/** Stop the poll loop and release leader election (graceful shutdown). */
export function stopIndexer(): void {
  started = false;
  indexerGeneration += 1;
  void releaseLeader();
}

/** Start the indexer (idempotent). Call once at server boot. */
export async function startIndexer(): Promise<void> {
  if (!pool || started) return;
  started = true;
  const gen = ++indexerGeneration;
  try {
    await initSchema();
    // QT-84/QT-102/QT-57 integration: required tables, readiness columns and
    // reorg creation-block columns are migration-owned. Fail closed until all
    // required migrations have been applied.
    try {
      await pool.query("SELECT key, chain_id, scan_complete FROM indexer_state LIMIT 0");
      await pool.query("SELECT spec_key FROM indexer_events LIMIT 0");
      await pool.query("SELECT spec_key FROM indexer_dead_letters LIMIT 0");
      for (const table of ["assets", "attestations", "migrations", "audits"]) {
        await pool.query(`SELECT created_block_number FROM ${table} LIMIT 0`);
      }
    } catch (err) {
      console.warn(
        "Indexer disabled: required schema migration(s) missing or partial (009_indexer_readiness.sql / 018_indexer_dead_letters.sql / 019_indexer_reorg_reconstruction.sql); API reads will use direct RPC:",
        err,
      );
      started = false;
      return;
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
    if (!(await acquireLeader())) {
      console.warn("Indexer: leader lock held by another replica — this instance will not index");
      started = false;
      return;
    }
    // Initial catch-up is awaited (parity with the old backfill-before-listen
    // boot), then the poll loop continues in the background.
    // Every fresh start must validate the chain immediately: a quick retry
    // after a fail-closed legacy-row reorg must not let the periodic check
    // interval skip the guard and resume polling over unknown creation blocks.
    lastReorgCheckAt = 0;
    await runPollIteration(gen);
    if (!started || gen !== indexerGeneration) return;
    console.log("Indexer started (chain-ordered poll loop, leader-elected)");
    void indexerLoop(gen);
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

/**
 * True only when the read model has both schema and a complete, fresh cursor
 * set. A pool connection alone is not readiness: bootstrap may have failed
 * (no tables) or the indexer may never have completed a first scan (no
 * cursor), in which case an empty query result must not be treated as an
 * authoritative empty chain state.
 *
 * QT-102: readiness is per read model. Every required event stream for that
 * read model must have a cursor recorded for the selected chain, all those
 * cursors must agree on the same unified block, the initial scan must have
 * caught up to the confirmation-safe head (scan_complete), and the persisted
 * cursor must be exactly one past that safe head. Equal complete cursors
 * alone prove only where indexing stopped, not that it is still caught up
 * after downtime; `getIndexerReadiness` exposes the observed-vs-safe-head
 * comparison for freshness-aware consumers.
 */
export const INDEXER_STREAM_KEYS = {
  assets: ["assets", "assets.updated", "assets.retired"],
  attestations: ["attestations", "attestations.revoked"],
  migrations: ["migrations", "migrations.verified"],
  audits: ["audits"],
  summary: [
    "assets",
    "assets.updated",
    "assets.retired",
    "migrations",
    "migrations.verified",
    "audits",
  ],
} as const;

const ALL_STREAM_KEYS = (EVENTS as unknown as EventSpec[]).map((spec) => spec.key);

export type IndexerReadinessReason =
  | "fresh"
  | "stale"
  | "cursor_ahead_of_head"
  | "head_unavailable"
  | "incomplete_streams"
  | "wrong_chain"
  | "scan_incomplete"
  | "cursor_mismatch"
  | "unavailable";

/**
 * Persisted read-model freshness at the moment of the check.
 *
 * `observedCursor` is the persisted unified cursor (the next block the
 * indexer will scan); with confirmation depth D a caught-up indexer stores
 * `safeHead + 1` (which is 0 when no block is confirmed yet).
 * `currentHead` comes from a fresh RPC head read. Consumers must treat
 * `stale: true` (including head-unavailable) as non-authoritative and fall
 * back to direct RPC / fail closed.
 */
export interface IndexerReadiness {
  /** Required streams are present on the selected chain with equal cursors and completed scans. */
  complete: boolean;
  /** Complete and the persisted cursor is exactly one past the confirmation-safe head. */
  fresh: boolean;
  /** Explicit stale marker: true whenever the read model must not be presented as fresh. */
  stale: boolean;
  /** Persisted unified cursor (next unscanned block), or null when streams disagree. */
  observedCursor: string | null;
  /** Chain head observed from RPC for this check, or null when unavailable. */
  currentHead: string | null;
  /** Unindexed confirmation-safe blocks (0 when fresh), or null when not comparable. */
  lagBlocks: number | null;
  reason: IndexerReadinessReason;
}

function unavailableReadiness(
  reason: IndexerReadinessReason,
  observedCursor: string | null = null,
): IndexerReadiness {
  return {
    complete: false,
    fresh: false,
    stale: true,
    observedCursor,
    currentHead: null,
    lagBlocks: null,
    reason,
  };
}

export async function getIndexerReadiness(
  streams: readonly string[] = ALL_STREAM_KEYS,
): Promise<IndexerReadiness> {
  if (!pool) return unavailableReadiness("unavailable");
  const required = [...new Set(streams)];
  if (required.length === 0) return unavailableReadiness("incomplete_streams");

  let res: pg.QueryResult<Record<string, unknown>>;
  try {
    // Select the readiness columns explicitly so a missing/partial schema
    // (migration 009 not applied) throws and fails closed.
    res = await pool.query(
      `SELECT key, block, chain_id, scan_complete FROM indexer_state
       WHERE key = ANY($1::text[])`,
      [required],
    );
  } catch (err) {
    console.warn("Indexer readiness check failed; falling back to direct RPC reads:", err);
    return unavailableReadiness("unavailable");
  }
  if (res.rows.length !== required.length) {
    return unavailableReadiness("incomplete_streams");
  }

  const rows = res.rows as Array<{
    key?: unknown;
    block?: unknown;
    chain_id?: unknown;
    scan_complete?: unknown;
  }>;
  const blocks = new Set(rows.map((row) => String(row.block)));
  const observedCursor = blocks.size === 1 ? String(rows[0]?.block) : null;
  if (rows.some((row) => Number(row.chain_id) !== CHAIN_ID)) {
    return unavailableReadiness("wrong_chain", observedCursor);
  }
  if (rows.some((row) => row.scan_complete !== true)) {
    return unavailableReadiness("scan_incomplete", observedCursor);
  }
  if (observedCursor === null) {
    return unavailableReadiness("cursor_mismatch");
  }

  let cursor: bigint;
  try {
    cursor = BigInt(observedCursor);
  } catch {
    return unavailableReadiness("unavailable", observedCursor);
  }

  let head: bigint;
  try {
    head = await getPublicClient().getBlockNumber({ cacheTime: 0 });
  } catch (err) {
    console.warn(
      "Indexer freshness check failed: chain head unavailable; falling back to direct RPC reads:",
      err,
    );
    return {
      complete: true,
      fresh: false,
      stale: true,
      observedCursor,
      currentHead: null,
      lagBlocks: null,
      reason: "head_unavailable",
    };
  }

  const currentHead = head.toString();
  const confirmationDepth = BigInt(indexerConfirmationDepth());
  const safeHead = indexerSafeHead(head, confirmationDepth);
  const expectedCursor = safeHead + 1n;
  if (cursor === expectedCursor) {
    return {
      complete: true,
      fresh: true,
      stale: false,
      observedCursor,
      currentHead,
      lagBlocks: 0,
      reason: "fresh",
    };
  }
  if (cursor > expectedCursor) {
    // The stored cursor is ahead of the confirmation-safe target (for example
    // legacy head-based indexing or a check against a lagging RPC endpoint).
    // Never call it fresh.
    return {
      complete: true,
      fresh: false,
      stale: true,
      observedCursor,
      currentHead,
      lagBlocks: 0,
      reason: "cursor_ahead_of_head",
    };
  }
  return {
    complete: true,
    fresh: false,
    stale: true,
    observedCursor,
    currentHead,
    lagBlocks: Number(expectedCursor - cursor),
    reason: "stale",
  };
}

export async function isIndexerReadable(
  streams: readonly string[] = ALL_STREAM_KEYS,
): Promise<boolean> {
  return (await getIndexerReadiness(streams)).fresh;
}

/**
 * Any unresolved retry/dead-letter row means the materialized read model has
 * a gap, even when the scanning cursor has moved past the poison event. Do not
 * serve that incomplete model as authoritative; callers fall back to direct
 * RPC (or fail closed when the chain read is unavailable).
 */
async function indexerHasUnresolvedFailure(): Promise<boolean> {
  if (!pool) return true;
  try {
    const res = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM indexer_dead_letters
          WHERE status IN ('retrying', 'dead_lettered')
       ) AS has_gap`,
    );
    return res.rows[0]?.has_gap !== false;
  } catch (err) {
    console.warn("Indexer completeness check failed; falling back to direct RPC reads:", err);
    return true;
  }
}

export async function querySummary(org: string) {
  if (
    !pool ||
    !(await isIndexerReadable(INDEXER_STREAM_KEYS.summary)) ||
    (await indexerHasUnresolvedFailure())
  ) {
    return null;
  }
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
  if (
    !pool ||
    !(await isIndexerReadable(INDEXER_STREAM_KEYS.assets)) ||
    (await indexerHasUnresolvedFailure())
  ) {
    return null;
  }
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
  if (
    !pool ||
    !(await isIndexerReadable(INDEXER_STREAM_KEYS.attestations)) ||
    (await indexerHasUnresolvedFailure())
  ) {
    return null;
  }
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
  if (
    !pool ||
    !(await isIndexerReadable(INDEXER_STREAM_KEYS.migrations)) ||
    (await indexerHasUnresolvedFailure())
  ) {
    return null;
  }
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
