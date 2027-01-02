/**
 * Evidence ledger storage.
 *
 * The evidence chain is a SHA-256 hash chain over scan attestations. It used to
 * live in a process-local array backed by a JSONL file, which meant two
 * serverless instances kept two divergent chains: `/v1/evidence/create` could
 * append index 7 on one instance and `/v1/evidence/verify` on another would
 * report `unknown_chain_index` for a perfectly valid ledger.
 *
 * When `QTRUST_PG_URL`/`DATABASE_URL` is configured the chain is stored in
 * Postgres. Appends take a transaction-scoped advisory lock, then read the last
 * link and insert the successor in the same transaction, so concurrent writers
 * across instances cannot fork the chain. Without a database URL (local dev,
 * tests) the original JSONL + in-memory behaviour is preserved.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { PG_URL } from "../config.js";

const { Pool } = pg;

export interface LedgerEntry {
  version: string;
  data: unknown;
  integrityHash: string;
  previousHash: string;
  chainIndex: number;
}

export const GENESIS_HASH = "0".repeat(64);

/**
 * Ledger format version. `1.1` includes `version` in the integrity hash (D-12);
 * `1.0` entries written before that change were hashed without it and remain
 * verifiable through `matchesIntegrityHash` only under the `1.0` marker, so
 * editing `version` on a legacy entry is still detected.
 */
export const CURRENT_LEDGER_VERSION = "1.1";
export const LEGACY_LEDGER_VERSION = "1.0";

/** Hard cap on the JSONL fallback chain length; Postgres keeps full history. */
const MAX_EVIDENCE_CHAIN_LENGTH = 10_000;

export interface EvidenceLimits {
  maxDataBytes: number;
  /**
   * Per-tenant entry cap (`org_total`). PostgreSQL counts every durable row;
   * JSONL rebuilds lifetime totals from every valid persisted line and keeps
   * counting accepted appends independently of the evictable memory window.
   */
  maxOrgEntries: number;
  /** Per-tenant appends per rolling 24h (`org_daily`), authoritative on both stores. */
  maxOrgDailyEntries: number;
  /** Global chain cap keyed by next chain index, authoritative on both stores. */
  maxChainEntries: number;
}

function boundedEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= min && raw <= max ? Math.floor(raw) : fallback;
}

export function evidenceLimitsFromEnv(): EvidenceLimits {
  return {
    maxDataBytes: boundedEnvInt("QTRUST_EVIDENCE_MAX_BYTES", 8 * 1024, 256, 1024 * 1024),
    maxOrgEntries: boundedEnvInt("QTRUST_EVIDENCE_ORG_QUOTA", 5_000, 1, 1_000_000),
    maxOrgDailyEntries: boundedEnvInt("QTRUST_EVIDENCE_ORG_DAILY_QUOTA", 1_000, 1, 1_000_000),
    maxChainEntries: boundedEnvInt("QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES", 100_000, 1, 10_000_000),
  };
}

export class EvidencePayloadTooLargeError extends Error {
  readonly code = "EVIDENCE_PAYLOAD_TOO_LARGE";
  constructor(readonly maxBytes: number) {
    super(`Evidence data exceeds the ${maxBytes}-byte serialized limit`);
    this.name = "EvidencePayloadTooLargeError";
  }
}

export class EvidenceQuotaExceededError extends Error {
  readonly code = "EVIDENCE_QUOTA_EXCEEDED";
  constructor(
    readonly scope: "org_total" | "org_daily" | "global",
    readonly limit: number,
  ) {
    super(`Evidence quota exceeded (${scope}, limit ${limit})`);
    this.name = "EvidenceQuotaExceededError";
  }
}

export class EvidenceSchemaError extends Error {
  readonly code = "EVIDENCE_SCHEMA_OUTDATED";
  constructor(readonly detail: string) {
    super(
      `Evidence ledger schema is missing or outdated (${detail}); apply backend/src/db/migrations/016_evidence_org_id.sql as the database owner`,
    );
    this.name = "EvidenceSchemaError";
  }
}

export function assertEvidencePayloadBounds(
  data: unknown,
  limits: EvidenceLimits = evidenceLimitsFromEnv(),
): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(data);
  } catch {
    throw new EvidencePayloadTooLargeError(limits.maxDataBytes);
  }
  if (
    typeof serialized !== "string" ||
    Buffer.byteLength(serialized, "utf8") > limits.maxDataBytes
  ) {
    throw new EvidencePayloadTooLargeError(limits.maxDataBytes);
  }
}

function orgIdFromData(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const value = (data as Record<string, unknown>).orgDid;
  return typeof value === "string" && value.length > 0 ? value : null;
}

const TABLE = "evidence_chain";

/** Arbitrary constant for `pg_advisory_xact_lock`; scoped to this table. */
const CHAIN_LOCK_KEY = 7_326_001;

export type EvidenceStoreMode = "postgres" | "jsonl";

export interface VerifyBatchedOptions {
  batchSize?: number;
  /**
   * Inclusive terminal chain index for this verification pass. Real stores
   * capture the current head once when this is omitted, so rows appended
   * after the snapshot are left for the next pass. `null` explicitly verifies
   * an empty range.
   */
  throughChainIndex?: number | null;
}

export interface BatchedVerification extends ChainVerification {
  chainLength: number;
  head: LedgerEntry | null;
  /** Fixed inclusive upper bound captured before reading any batch (null: empty). */
  snapshotThroughIndex: number | null;
  /** Highest chain index actually verified in this pass (null when none). */
  verifiedThroughIndex: number | null;
}

export interface EvidenceStore {
  readonly mode: EvidenceStoreMode;
  /**
   * Release store-owned resources (the Postgres pool) on shutdown/tests.
   * Must be safe to call more than once; JSONL owns no external handle.
   */
  close(): Promise<void>;
  append(data: unknown, options?: { orgId?: string | null }): Promise<LedgerEntry>;
  list(): Promise<LedgerEntry[]>;
  /** Tail entries in ascending chain order (QT-05: paginated reads). */
  listRecent(limit: number): Promise<LedgerEntry[]>;
  /** Total retained entries (QT-05: cache key / chain length without loading all rows). */
  count(): Promise<number>;
  find(chainIndex: number): Promise<LedgerEntry | null>;
  /**
   * Entries attributed to an org in the store's counted view. PostgreSQL counts
   * every durable row; JSONL counts every accepted append, reconstructed from
   * the full persisted log on load (see `EvidenceLimits.maxOrgEntries`).
   */
  countForOrg(orgId: string): Promise<number>;
  /** Verify the chain through a fixed snapshot with keyset-paginated reads. */
  verifyBatched(options?: VerifyBatchedOptions): Promise<BatchedVerification>;
  /**
   * Chain head as (chainIndex, integrityHash), or null when empty (QT-20).
   *
   * Returns the INDEX, not the retained-row count: the JSONL backend evicts
   * its oldest entry past MAX_EVIDENCE_CHAIN_LENGTH while chainIndex keeps
   * climbing, so a count-keyed anchor would drift after eviction and match a
   * rewritten chain.
   */
  head(): Promise<{ chainIndex: number; integrityHash: string } | null>;
}

/**
 * Sort object keys recursively before hashing.
 *
 * JSONB does not preserve key order, so hashing `JSON.stringify(data)` as
 * written made a stored entry fail its own integrity check after a round trip
 * through Postgres (`chain_broken_at_index_0` in the production canary).
 * Canonical JSON makes the hash depend on values only, not on storage order
 * or on the order the caller happened to serialize the fields in.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = canonicalize(source[key]);
    return sorted;
  }
  return value;
}

export function computeIntegrityHash(entry: Omit<LedgerEntry, "integrityHash">): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        version: entry.version,
        data: canonicalize(entry.data),
        previousHash: entry.previousHash,
        chainIndex: entry.chainIndex,
      }),
    )
    .digest("hex");
}

/** Pre-D-12 hash (version 1.0 entries only); excludes `version`. */
function computeLegacyIntegrityHash(entry: Omit<LedgerEntry, "integrityHash">): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        data: canonicalize(entry.data),
        previousHash: entry.previousHash,
        chainIndex: entry.chainIndex,
      }),
    )
    .digest("hex");
}

/**
 * Return the formula hash that matches `expectedHash`, or null when neither
 * the current nor the legacy (1.0) formula matches. Current entries hash
 * `version`; legacy `1.0` entries keep verifying via the old formula, but that
 * formula is only accepted while the entry still declares `1.0`, so tampering
 * with the version field cannot fall back to it.
 */
export function matchedIntegrityHash(
  entry: Omit<LedgerEntry, "integrityHash">,
  expectedHash: string,
): string | null {
  const current = computeIntegrityHash(entry);
  if (current === expectedHash) return current;
  if (entry.version === LEGACY_LEDGER_VERSION) {
    const legacy = computeLegacyIntegrityHash(entry);
    if (legacy === expectedHash) return legacy;
  }
  return null;
}

export function matchesIntegrityHash(
  entry: Omit<LedgerEntry, "integrityHash">,
  expectedHash: string,
): boolean {
  return matchedIntegrityHash(entry, expectedHash) !== null;
}

/**
 * Public projection of a ledger entry (QT-05). The evidence ledger is a
 * public-read surface, but entry `data` carries caller-supplied scan targets
 * and risk summaries belonging to other tenants. The public view keeps only
 * the fields that are safe to publish — chain metadata, the scan result
 * hash, finding count, and timestamp — and drops everything else.
 */
export interface PublicLedgerEntry {
  version: string;
  chainIndex: number;
  integrityHash: string;
  previousHash: string;
  data: {
    scanResultHash?: string;
    findingsCount?: number;
    timestamp?: string;
  };
}

export function projectLedgerEntryForPublic(entry: LedgerEntry): PublicLedgerEntry {
  const data = (entry.data ?? {}) as Record<string, unknown>;
  const projected: PublicLedgerEntry["data"] = {};
  if (typeof data.scanResultHash === "string") projected.scanResultHash = data.scanResultHash;
  if (typeof data.findingsCount === "number") projected.findingsCount = data.findingsCount;
  if (typeof data.timestamp === "string") projected.timestamp = data.timestamp;
  return {
    version: entry.version,
    chainIndex: entry.chainIndex,
    integrityHash: entry.integrityHash,
    previousHash: entry.previousHash,
    data: projected,
  };
}

export type ChainVerification = { valid: boolean; reason?: string; failedIndex?: number };

type CachedChainVerification = ChainVerification & {
  chainLength: number;
  snapshotThroughIndex: number | null;
  verifiedThroughIndex: number | null;
};

const CHAIN_VERIFY_CACHE_TTL_MS = 30_000;
let chainVerifyCache: { key: string; result: CachedChainVerification; at: number } | null = null;

/**
 * verifyChain with a short-lived cache (QT-05). The public ledger endpoints
 * previously re-loaded and re-hashed the entire chain on every anonymous
 * request — O(n) CPU/DB per call, amplifiable by anyone. The cache key is
 * the captured head identity (index + hash) when the store supports
 * snapshots, falling back to (entry count, head hash) for legacy test doubles,
 * so any append invalidates immediately; the TTL only bounds how long a
 * mid-chain tamper (which changes neither count nor head) can go unnoticed by
 * these read endpoints. /v1/evidence/verify does NOT use this cache and
 * always re-verifies fully.
 */
export async function verifyChainCached(
  store: EvidenceStore = evidenceStore,
): Promise<CachedChainVerification> {
  const canPinSnapshot =
    typeof store.head === "function" && typeof store.verifyBatched === "function";
  const snapshotHead = canPinSnapshot ? await store.head() : undefined;
  let key: string;
  let retainedCount: number | undefined;
  if (snapshotHead !== undefined) {
    key = snapshotHead
      ? `head:${snapshotHead.chainIndex}:${snapshotHead.integrityHash}`
      : "empty";
  } else {
    const [chainLength, tail] = await Promise.all([store.count(), store.listRecent(1)]);
    retainedCount = chainLength;
    const headHash = tail.length > 0 ? tail[tail.length - 1].integrityHash : GENESIS_HASH;
    key = `count:${chainLength}:${headHash}`;
  }
  const now = Date.now();
  if (chainVerifyCache && chainVerifyCache.key === key && now - chainVerifyCache.at < CHAIN_VERIFY_CACHE_TTL_MS) {
    return { ...chainVerifyCache.result };
  }
  const verified = await verifyStoreBatched(
    store,
    snapshotHead !== undefined
      ? { throughChainIndex: snapshotHead ? snapshotHead.chainIndex : null }
      : undefined,
  );
  // QT-60 review: `chainLength` is the retained-entry count the public ledger
  // endpoints have always exposed, not verification progress. A failed pass
  // still retains the whole snapshot, so report `count()` here and leave
  // progress to `verifiedThroughIndex`.
  const chainLength = retainedCount ?? (await store.count());
  const result: CachedChainVerification = {
    valid: verified.valid,
    ...(verified.reason ? { reason: verified.reason } : {}),
    ...(verified.failedIndex !== undefined ? { failedIndex: verified.failedIndex } : {}),
    chainLength,
    snapshotThroughIndex: verified.snapshotThroughIndex,
    verifiedThroughIndex: verified.verifiedThroughIndex,
  };
  chainVerifyCache = { key, result, at: now };
  return { ...result };
}

/** Test seam: drop the cached chain verification. */
export function clearChainVerifyCacheForTests(): void {
  chainVerifyCache = null;
}

/** Re-compute every hash and validate the whole chain. Returns a reason on any mismatch/tamper. */
export function verifyChain(entries: LedgerEntry[]): {
  valid: boolean;
  reason?: string;
  failedIndex?: number;
} {
  if (entries.length === 0) return { valid: true };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (typeof entry.chainIndex !== "number" || typeof entry.previousHash !== "string") {
      return { valid: false, reason: "malformed_entry", failedIndex: entry.chainIndex ?? i };
    }
    // The retained view may intentionally start after an evicted prefix. The
    // first retained entry must still point to a valid predecessor; its own
    // predecessor is not available for local verification.
    const expectedPrevious =
      i === 0
        ? entry.chainIndex === 0
          ? GENESIS_HASH
          : entry.previousHash
        : entries[i - 1].integrityHash;
    if (entry.previousHash !== expectedPrevious) {
      return { valid: false, reason: "previous_hash_mismatch", failedIndex: entry.chainIndex };
    }
    if (i > 0 && entry.chainIndex !== entries[i - 1].chainIndex + 1) {
      return { valid: false, reason: "chain_index_mismatch", failedIndex: entry.chainIndex };
    }
    if (!matchesIntegrityHash(entry, entry.integrityHash)) {
      return { valid: false, reason: "integrity_hash_mismatch", failedIndex: entry.chainIndex };
    }
  }
  return { valid: true };
}

interface VerificationState {
  first: boolean;
  previousIndex: number;
  previousHash: string;
  chainLength: number;
  head: LedgerEntry | null;
}

function createVerificationState(): VerificationState {
  return {
    first: true,
    previousIndex: -1,
    previousHash: GENESIS_HASH,
    chainLength: 0,
    head: null,
  };
}

function normalizeThroughChainIndex(
  value: number | null | undefined,
): number | null | undefined {
  if (value === undefined || value === null) return value;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("throughChainIndex must be a non-negative safe integer or null");
  }
  return value;
}

function normalizeBatchSize(value: number | undefined): number {
  if (value === undefined) return 500;
  if (!Number.isFinite(value)) return 500;
  return Math.max(1, Math.min(5000, Math.floor(value)));
}

function failedVerification(
  state: VerificationState,
  reason: string,
  failedIndex: number,
  snapshotThroughIndex: number | null,
): BatchedVerification {
  return {
    valid: false,
    reason,
    failedIndex,
    chainLength: state.chainLength,
    head: state.head,
    snapshotThroughIndex,
    verifiedThroughIndex: state.head ? state.head.chainIndex : null,
  };
}

function verifyNextEntry(
  state: VerificationState,
  entry: LedgerEntry,
): { reason: string; failedIndex: number } | null {
  if (
    typeof entry.chainIndex !== "number" ||
    typeof entry.previousHash !== "string" ||
    typeof entry.integrityHash !== "string"
  ) {
    return {
      reason: "malformed_entry",
      failedIndex: typeof entry.chainIndex === "number" ? entry.chainIndex : state.chainLength,
    };
  }
  if (state.first) {
    if (entry.chainIndex === 0 && entry.previousHash !== GENESIS_HASH) {
      return { reason: "previous_hash_mismatch", failedIndex: entry.chainIndex };
    }
  } else {
    if (entry.chainIndex !== state.previousIndex + 1) {
      return { reason: "chain_index_mismatch", failedIndex: entry.chainIndex };
    }
    if (entry.previousHash !== state.previousHash) {
      return { reason: "previous_hash_mismatch", failedIndex: entry.chainIndex };
    }
  }
  if (!matchesIntegrityHash(entry, entry.integrityHash)) {
    return { reason: "integrity_hash_mismatch", failedIndex: entry.chainIndex };
  }
  state.first = false;
  state.previousIndex = entry.chainIndex;
  state.previousHash = entry.integrityHash;
  state.head = entry;
  state.chainLength += 1;
  return null;
}

/**
 * QT-60 snapshot-bounded batched verification primitive.
 *
 * `snapshotThroughIndex` is captured once before the first read. Each read is
 * limited to `batchSize` rows and to `chain_index <= snapshotThroughIndex`, so
 * concurrent appends cannot extend the pass or move its reported head. A
 * non-empty bound that cannot be reached (a gap or a truncated range) fails
 * closed instead of claiming a verified prefix through that index. Rows at or
 * below the bound are append-only and immutable, so the pinned upper index is a
 * stable snapshot without holding a long-lived database transaction.
 */
export async function verifyBatchedEntries(
  snapshotThroughIndex: number | null,
  batchSizeInput: number | undefined,
  readBatch: (after: number, limit: number, throughIndex: number) => Promise<LedgerEntry[]>,
): Promise<BatchedVerification> {
  const batchSize = normalizeBatchSize(batchSizeInput);
  const state = createVerificationState();
  let after = -1;

  if (snapshotThroughIndex !== null) {
    verifyLoop: for (;;) {
      const rows = await readBatch(after, batchSize, snapshotThroughIndex);
      if (rows.length === 0) break;
      let consumed = false;
      for (const entry of rows.slice(0, batchSize)) {
        if (typeof entry.chainIndex === "number" && entry.chainIndex > snapshotThroughIndex) {
          break verifyLoop;
        }
        const failure = verifyNextEntry(state, entry);
        if (failure) {
          return failedVerification(
            state,
            failure.reason,
            failure.failedIndex,
            snapshotThroughIndex,
          );
        }
        after = entry.chainIndex;
        consumed = true;
      }
      if (!consumed || after >= snapshotThroughIndex) break;
    }
    if (after < snapshotThroughIndex) {
      return failedVerification(
        state,
        "chain_index_mismatch",
        snapshotThroughIndex,
        snapshotThroughIndex,
      );
    }
  }

  return {
    valid: true,
    chainLength: state.chainLength,
    head: state.head,
    snapshotThroughIndex,
    verifiedThroughIndex: state.head ? state.head.chainIndex : null,
  };
}

/**
 * QT-60: use the streaming keyset verifier on real stores, while retaining
 * compatibility with older/custom EvidenceStore test doubles that only
 * implement list(). Real deployments always take the batched path.
 */
export async function verifyStoreBatched(
  store: EvidenceStore,
  options?: VerifyBatchedOptions,
): Promise<BatchedVerification> {
  if (typeof store.verifyBatched === "function") return store.verifyBatched(options);
  const entries = await store.list();
  const explicitBound = normalizeThroughChainIndex(options?.throughChainIndex);
  const last = entries[entries.length - 1];
  const snapshotThroughIndex =
    explicitBound !== undefined
      ? explicitBound
      : last && typeof last.chainIndex === "number"
        ? last.chainIndex
        : null;
  return verifyBatchedEntries(
    snapshotThroughIndex,
    options?.batchSize,
    (after, limit, throughIndex) => {
      const batch: LedgerEntry[] = [];
      for (const entry of entries) {
        if (typeof entry.chainIndex === "number") {
          if (entry.chainIndex <= after || entry.chainIndex > throughIndex) continue;
        }
        batch.push(entry);
        if (batch.length >= limit) break;
      }
      return Promise.resolve(batch);
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Postgres backend                                                            */
/* -------------------------------------------------------------------------- */

interface EvidenceRow {
  chain_index: string | number;
  version: string;
  data: unknown;
  previous_hash: string;
  integrity_hash: string;
}

function rowToEntry(row: EvidenceRow): LedgerEntry {
  return {
    version: row.version,
    data: row.data,
    integrityHash: row.integrity_hash,
    previousHash: row.previous_hash,
    chainIndex: Number(row.chain_index),
  };
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function createPostgresStore(connectionString: string, table = TABLE): EvidenceStore {
  if (!IDENTIFIER.test(table)) {
    throw new Error(`invalid evidence table name: ${table}`);
  }
  const pool = new Pool({
    connectionString,
    max: 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  let closePromise: Promise<void> | null = null;
  pool.on("error", (err) => {
    if (!closePromise) {
      console.error(`[pg] evidence pool recycled an idle client: ${err.message}`);
    }
  });

  let schemaReady: Promise<void> | null = null;
  function requireSchema(): Promise<void> {
    if (!schemaReady) {
      schemaReady = (async () => {
        // The runtime role is DML-only (#373), so this function must never
        // execute DDL. Migration 016 owns the evidence table, org_id/index and
        // append-only triggers; fail closed if an operator has not applied it.
        const { rows } = await pool.query<{
          table_exists: boolean;
          has_org_id: boolean;
          has_org_index: boolean;
          has_append_only_triggers: boolean;
        }>(
          `WITH target AS (
             SELECT c.oid, c.relnamespace
             FROM pg_class c
             WHERE c.oid = to_regclass($1)
           )
           SELECT
             EXISTS (SELECT 1 FROM target) AS table_exists,
             EXISTS (
               SELECT 1
               FROM target t
               JOIN pg_attribute a ON a.attrelid = t.oid
               WHERE a.attname = 'org_id' AND a.attnum > 0 AND NOT a.attisdropped
             ) AS has_org_id,
             EXISTS (
               SELECT 1
               FROM target t
               JOIN pg_class idx ON idx.relnamespace = t.relnamespace
               WHERE idx.relname = $2 AND idx.relkind = 'i'
             ) AS has_org_index,
             (
               SELECT COUNT(*)
               FROM target t
               JOIN pg_trigger g ON g.tgrelid = t.oid
               WHERE g.tgname = ANY($3::text[]) AND NOT g.tgisinternal
             ) = 3 AS has_append_only_triggers`,
          [
            table,
            `${table}_org_idx`,
            [`${table}_no_update`, `${table}_no_delete`, `${table}_no_truncate`],
          ],
        );
        const state = rows[0];
        const missing: string[] = [];
        if (!state?.table_exists) {
          missing.push(`table ${table}`);
        } else {
          if (!state.has_org_id) missing.push("org_id column");
          if (!state.has_org_index) missing.push(`${table}_org_idx index`);
          if (!state.has_append_only_triggers) missing.push("append-only triggers");
        }
        if (missing.length > 0) {
          throw new EvidenceSchemaError(missing.join(", "));
        }
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function readHead(): Promise<{ chainIndex: number; integrityHash: string } | null> {
    const { rows } = await pool.query<{ chain_index: string; integrity_hash: string }>(
      `SELECT chain_index, integrity_hash FROM ${table} ORDER BY chain_index DESC LIMIT 1`,
    );
    const row = rows[0];
    if (!row) return null;
    return { chainIndex: Number(row.chain_index), integrityHash: row.integrity_hash };
  }

  return {
    mode: "postgres",

    async close() {
      if (!closePromise) closePromise = pool.end();
      await closePromise;
    },

    async append(data, options) {
      const limits = evidenceLimitsFromEnv();
      assertEvidencePayloadBounds(data, limits);
      const orgId = options?.orgId ?? orgIdFromData(data);
      await requireSchema();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1)", [CHAIN_LOCK_KEY]);
        if (orgId) {
          const usage = await client.query<{ total: string; daily: string }>(
            `SELECT COUNT(*)::text AS total,
                    COUNT(*) FILTER (WHERE created_at > now() - interval '24 hours')::text AS daily
             FROM ${table}
             WHERE org_id=$1 OR (org_id IS NULL AND data->>'orgDid'=$1)`,
            [orgId],
          );
          if (Number(usage.rows[0]?.total ?? 0) >= limits.maxOrgEntries) {
            throw new EvidenceQuotaExceededError("org_total", limits.maxOrgEntries);
          }
          if (Number(usage.rows[0]?.daily ?? 0) >= limits.maxOrgDailyEntries) {
            throw new EvidenceQuotaExceededError("org_daily", limits.maxOrgDailyEntries);
          }
        }
        const { rows } = await client.query<{ chain_index: string; integrity_hash: string }>(
          `SELECT chain_index, integrity_hash FROM ${table} ORDER BY chain_index DESC LIMIT 1`,
        );
        const last = rows[0] ?? null;
        const chainIndex = last ? Number(last.chain_index) + 1 : 0;
        if (chainIndex >= limits.maxChainEntries) {
          throw new EvidenceQuotaExceededError("global", limits.maxChainEntries);
        }
        const entry: Omit<LedgerEntry, "integrityHash"> = {
          version: CURRENT_LEDGER_VERSION,
          data,
          previousHash: last ? last.integrity_hash : GENESIS_HASH,
          chainIndex,
        };
        const full: LedgerEntry = { ...entry, integrityHash: computeIntegrityHash(entry) };
        await client.query(
          `INSERT INTO ${table} (chain_index, version, data, previous_hash, integrity_hash, org_id)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [full.chainIndex, full.version, data, full.previousHash, full.integrityHash, orgId],
        );
        await client.query("COMMIT");
        return full;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async list() {
      await requireSchema();
      const { rows } = await pool.query<EvidenceRow>(
        `SELECT chain_index, version, data, previous_hash, integrity_hash
         FROM ${table} ORDER BY chain_index ASC`,
      );
      return rows.map(rowToEntry);
    },

    async listRecent(limit) {
      await requireSchema();
      const bounded = Math.max(0, Math.floor(limit));
      if (bounded === 0) return [];
      const { rows } = await pool.query<EvidenceRow>(
        `SELECT chain_index, version, data, previous_hash, integrity_hash
         FROM ${table} ORDER BY chain_index DESC LIMIT $1`,
        [bounded],
      );
      return rows.map(rowToEntry).reverse();
    },

    async count() {
      await requireSchema();
      const { rows } = await pool.query<{ n: string }>(`SELECT COUNT(*) AS n FROM ${table}`);
      return Number(rows[0]?.n ?? 0);
    },

    async find(chainIndex) {
      await requireSchema();
      const { rows } = await pool.query<EvidenceRow>(
        `SELECT chain_index, version, data, previous_hash, integrity_hash
         FROM ${table} WHERE chain_index = $1`,
        [chainIndex],
      );
      return rows[0] ? rowToEntry(rows[0]) : null;
    },

    async countForOrg(orgId) {
      await requireSchema();
      const { rows } = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM ${table}
         WHERE org_id=$1 OR (org_id IS NULL AND data->>'orgDid'=$1)`,
        [orgId],
      );
      return Number(rows[0]?.n ?? 0);
    },

    async verifyBatched(options = {}) {
      await requireSchema();
      const explicitBound = normalizeThroughChainIndex(options.throughChainIndex);
      const snapshotThroughIndex =
        explicitBound !== undefined
          ? explicitBound
          : (await readHead())?.chainIndex ?? null;
      return verifyBatchedEntries(
        snapshotThroughIndex,
        options.batchSize,
        async (after, limit, throughIndex) => {
          const { rows } = await pool.query<EvidenceRow>(
            `SELECT chain_index, version, data, previous_hash, integrity_hash
             FROM ${table}
             WHERE chain_index > $1 AND chain_index <= $2
             ORDER BY chain_index ASC LIMIT $3`,
            [after, throughIndex, limit],
          );
          return rows.map(rowToEntry);
        },
      );
    },

    async head() {
      await requireSchema();
      return readHead();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* JSONL backend (local dev / no database)                                     */
/* -------------------------------------------------------------------------- */

/**
 * Store-owned metadata persisted alongside a JSONL ledger line (QT-60 review).
 * It lives outside the hashed `data` payload and is stripped on load, so the
 * submitted payload and the chain hash are unchanged.
 */
interface JsonlEntryMeta {
  orgId?: string;
  appendedAt?: number;
}

type PersistedJsonlEntry = LedgerEntry & { meta?: JsonlEntryMeta };

/** Rolling window for the per-org daily append quota. */
const DAILY_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;

function parseJsonlEntryMeta(value: unknown): JsonlEntryMeta {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const meta: JsonlEntryMeta = {};
  if (typeof raw.orgId === "string" && raw.orgId.length > 0) meta.orgId = raw.orgId;
  if (typeof raw.appendedAt === "number" && Number.isFinite(raw.appendedAt)) {
    meta.appendedAt = raw.appendedAt;
  }
  return meta;
}

/** Legacy fallback only: payload timestamp for lines written without store metadata. */
function payloadTimestampMs(data: unknown): number | null {
  const timestamp =
    data && typeof data === "object"
      ? (data as Record<string, unknown>).timestamp
      : undefined;
  const parsed = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function createJsonlStore(): EvidenceStore {
  const filePath =
    process.env.QTRUST_EVIDENCE_DB_PATH ||
    path.join(process.env.QTRUST_DATA_DIR || "/var/lib/qtrust", "evidence_chain.jsonl");

  const chain: LedgerEntry[] = [];
  // Lifetime accepted entries per org, rebuilt from the full persisted JSONL
  // log on load. Independent of the retained memory window, so eviction can
  // never reset `org_total`.
  const orgTotals = new Map<string, number>();
  // Rolling daily append usage per org, keyed by store-owned append time.
  // Independent of the retained (evictable) memory window; rebuilt from the
  // append log on load and expired by time on each quota check.
  const dailyAppends = new Map<string, number[]>();

  function recentDailyAppends(orgId: string, now: number): number[] {
    const cutoff = now - DAILY_QUOTA_WINDOW_MS;
    const recorded = dailyAppends.get(orgId);
    if (!recorded) return [];
    const recent = recorded.filter((at) => at > cutoff);
    if (recent.length === 0) dailyAppends.delete(orgId);
    else if (recent.length !== recorded.length) dailyAppends.set(orgId, recent);
    return recent;
  }

  function recordDailyAppend(orgId: string, at: number): void {
    const recorded = dailyAppends.get(orgId);
    if (recorded) recorded.push(at);
    else dailyAppends.set(orgId, [at]);
  }

  function recordOrgTotal(orgId: string): void {
    orgTotals.set(orgId, (orgTotals.get(orgId) ?? 0) + 1);
  }

  function push(entry: LedgerEntry): void {
    chain.push(entry);
    if (chain.length > MAX_EVIDENCE_CHAIN_LENGTH) {
      console.warn(
        `Evidence chain exceeded ${MAX_EVIDENCE_CHAIN_LENGTH} entries — oldest entry evicted from memory (file log retains full history)`,
      );
      chain.shift();
    }
  }

  function load(): void {
    if (!existsSync(filePath)) return;
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (err) {
      console.warn(
        "Evidence chain unreadable at",
        filePath,
        "— starting empty:",
        err instanceof Error ? err.message : err,
      );
      return;
    }
    const lines = raw.split("\n");
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    const loadedAt = Date.now();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const persisted = JSON.parse(line) as PersistedJsonlEntry;
        if (
          typeof persisted.chainIndex !== "number" ||
          typeof persisted.previousHash !== "string" ||
          typeof persisted.integrityHash !== "string"
        ) {
          throw new Error("entry missing chain metadata");
        }
        // Strip the store metadata so callers only ever see ledger fields.
        const entry: LedgerEntry = {
          version: persisted.version,
          data: persisted.data,
          integrityHash: persisted.integrityHash,
          previousHash: persisted.previousHash,
          chainIndex: persisted.chainIndex,
        };
        const meta = parseJsonlEntryMeta(persisted.meta);
        const orgId = meta.orgId ?? orgIdFromData(entry.data) ?? undefined;
        push(entry);
        if (orgId) {
          recordOrgTotal(orgId);
          // Lines written before store metadata existed fall back to their
          // payload timestamp; new lines always carry the store-owned time.
          const appendedAt = meta.appendedAt ?? payloadTimestampMs(entry.data);
          if (
            appendedAt !== null &&
            appendedAt > loadedAt - DAILY_QUOTA_WINDOW_MS &&
            appendedAt <= loadedAt
          ) {
            recordDailyAppend(orgId, appendedAt);
          }
        }
      } catch {
        // A torn final write (crash mid-append) leaves a partial trailing line —
        // skip it quietly-ish; corruption elsewhere is worth a louder warning.
        if (i === lines.length - 1) {
          console.warn(`Evidence chain: skipping incomplete trailing line in ${filePath}`);
        } else {
          console.warn(`Evidence chain: skipping corrupt line ${i + 1} in ${filePath}`);
        }
      }
    }
  }

  function persist(entry: LedgerEntry, meta: JsonlEntryMeta): void {
    try {
      mkdirSync(path.dirname(filePath), { recursive: true });
      const persisted: PersistedJsonlEntry = { ...entry, meta };
      appendFileSync(filePath, `${JSON.stringify(persisted)}\n`, "utf8");
    } catch (err) {
      console.warn(
        "Evidence chain persistence failed at",
        filePath,
        "— continuing in memory only:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  load();

  function readHead(): { chainIndex: number; integrityHash: string } | null {
    const last = chain.length ? chain[chain.length - 1] : null;
    return last ? { chainIndex: last.chainIndex, integrityHash: last.integrityHash } : null;
  }

  return {
    mode: "jsonl",
    async close() {
      // JSONL appends are synchronous; there is no owned handle to release.
    },
    async append(data, options) {
      // Keep validation/storage failures asynchronous like the Postgres store.
      await Promise.resolve();
      const limits = evidenceLimitsFromEnv();
      assertEvidencePayloadBounds(data, limits);
      const orgId = options?.orgId ?? orgIdFromData(data);
      const last = chain.length ? chain[chain.length - 1] : null;
      const nextChainIndex = last ? last.chainIndex + 1 : 0;
      // QT-60 review: the memory window evicts above MAX_EVIDENCE_CHAIN_LENGTH,
      // so `chain.length` never reaches the configured cap. Bound the next
      // chain index instead, matching the PostgreSQL store.
      if (nextChainIndex >= limits.maxChainEntries) {
        throw new EvidenceQuotaExceededError("global", limits.maxChainEntries);
      }
      const appendedAt = Date.now();
      if (orgId) {
        // Lifetime per-org usage is tracked independently of the evictable
        // retained window, matching PostgreSQL's full-chain `org_total`.
        if ((orgTotals.get(orgId) ?? 0) >= limits.maxOrgEntries) {
          throw new EvidenceQuotaExceededError("org_total", limits.maxOrgEntries);
        }
        // QT-60 review: daily usage comes from the store-owned rolling append
        // log, not payload timestamps or the evictable retained window.
        if (recentDailyAppends(orgId, appendedAt).length >= limits.maxOrgDailyEntries) {
          throw new EvidenceQuotaExceededError("org_daily", limits.maxOrgDailyEntries);
        }
      }
      const entry: Omit<LedgerEntry, "integrityHash"> = {
        version: CURRENT_LEDGER_VERSION,
        data,
        previousHash: last ? last.integrityHash : GENESIS_HASH,
        chainIndex: nextChainIndex,
      };
      const full: LedgerEntry = { ...entry, integrityHash: computeIntegrityHash(entry) };
      push(full);
      if (orgId) {
        recordOrgTotal(orgId);
        recordDailyAppend(orgId, appendedAt);
      }
      persist(full, { ...(orgId ? { orgId } : {}), appendedAt });
      return full;
    },
    async list() {
      return [...chain];
    },
    async listRecent(limit) {
      const bounded = Math.max(0, Math.floor(limit));
      return bounded === 0 ? [] : chain.slice(-bounded);
    },
    async count() {
      return chain.length;
    },
    async find(chainIndex) {
      return chain.find((entry) => entry.chainIndex === chainIndex) ?? null;
    },
    countForOrg(orgId) {
      return Promise.resolve(orgTotals.get(orgId) ?? 0);
    },
    async verifyBatched(options = {}) {
      const explicitBound = normalizeThroughChainIndex(options.throughChainIndex);
      const snapshotThroughIndex =
        explicitBound !== undefined
          ? explicitBound
          : readHead()?.chainIndex ?? null;
      return verifyBatchedEntries(
        snapshotThroughIndex,
        options.batchSize,
        (after, limit, throughIndex) => {
          let low = 0;
          let high = chain.length;
          while (low < high) {
            const mid = (low + high) >>> 1;
            const entry = chain[mid];
            if (typeof entry.chainIndex === "number" && entry.chainIndex <= after) {
              low = mid + 1;
            } else {
              high = mid;
            }
          }
          const batch: LedgerEntry[] = [];
          for (let i = low; i < chain.length && batch.length < limit; i += 1) {
            const entry = chain[i];
            if (typeof entry.chainIndex === "number" && entry.chainIndex > throughIndex) break;
            batch.push(entry);
          }
          return Promise.resolve(batch);
        },
      );
    },
    async head() {
      return readHead();
    },
  };
}

/* -------------------------------------------------------------------------- */

export function createEvidenceStore(connectionString = PG_URL, table = TABLE): EvidenceStore {
  return connectionString ? createPostgresStore(connectionString, table) : createJsonlStore();
}

/** Process-wide store used by the routes; Postgres when configured. */
export const evidenceStore = createEvidenceStore();
