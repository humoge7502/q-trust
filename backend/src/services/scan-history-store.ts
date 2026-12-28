/**
 * Scan history storage.
 *
 * `/v1/stats` reports how many scans this deployment has served. The history
 * used to live in a process-local array, so on Vercel every cold start reset
 * the counters to zero and two instances disagreed about the totals.
 *
 * With `QTRUST_PG_URL`/`DATABASE_URL` configured the history is stored in
 * Postgres and shared by every instance. Without a database URL (local dev,
 * tests) the in-memory behaviour is preserved.
 *
 * Privacy (Audit M-7): only the keyed target hash, the scan type, the finding
 * count and the timestamp are stored — never the scanned path or repo name.
 */
import { createHash, createHmac } from "node:crypto";
import pg from "pg";
import { PG_URL } from "../config.js";

const { Pool } = pg;

/**
 * Server-side pepper for scan-target labels (QT-35). Mirrors the tenant-key
 * pepper pattern: dedicated env first, then the JWT secret (required >= 32
 * chars in production), then a clearly-marked dev-only constant so local
 * runs stay deterministic. Read per call so rotation takes effect without a
 * restart of the module.
 */
function scanTargetPepper(): string {
  const dedicated = process.env.QTRUST_SCAN_TARGET_PEPPER?.trim();
  if (dedicated && dedicated.length >= 16) return dedicated;
  const jwt = process.env.QTRUST_JWT_SECRET?.trim();
  if (jwt && jwt.length >= 16) return jwt;
  return "qtrust-scan-target-pepper-dev-only";
}

/**
 * Stable, non-reversible label for a scan target (path or repo id).
 * QT-35: keyed HMAC-SHA-256 truncated to 64 bits — a bare SHA-256 of a
 * low-entropy target (path / owner/repo) is dictionary-reversible, so the
 * previous "keyed" comment was wrong. Truncation keeps the stored label
 * shape; the pepper is what makes it non-reversible without the secret.
 */
export function hashScanTarget(value: string): string {
  // codeql[js/insufficient-password-hash] — HMAC of a high-entropy-peppered
  // label, not a password hash; the pepper is the server secret.
  return createHmac("sha256", scanTargetPepper()).update(value).digest("hex").slice(0, 16);
}

export interface ScanHistoryEntry {
  targetHash: string;
  type: string;
  timestamp: string;
  count: number;
}

/**
 * QT-105: an entry may carry the id of the operation that produced it. The
 * store records at most one row per operation id, so a retried scan (for
 * example the hosted proxy replaying a request the origin already applied)
 * cannot inflate the history or the counters.
 */
export interface ScanHistoryAppendOptions {
  operationId?: string;
}

/** Stable, non-secret identifier for an authenticated API-key/session principal. */
export function scanOperationPrincipal(
  auth: { type: string; keyFingerprint: string } | undefined,
): string {
  return auth ? `${auth.type}:${auth.keyFingerprint}` : "anonymous";
}

/**
 * QT-105: operation ids are scoped to the verified principal, HTTP method and
 * route path before they reach the deployment-wide history store. Two callers
 * presenting the same caller-chosen id can therefore never coalesce each
 * other's rows, and the stored value is an opaque digest rather than the raw
 * header or an identifier derived only from a caller-controlled value.
 */
export function bindScanOperationId(
  principal: string,
  method: string,
  path: string,
  operationId: string,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(["qtrust-scan-history-operation-v1", principal, method.toUpperCase(), path, operationId]))
    .digest("hex");
  return `v1:${digest}`;
}

export interface ScanHistoryStats {
  totalScans: number;
  totalFindings: number;
}

/**
 * QT-104: the counters above are computed over the RETAINED rows only; older
 * rows are pruned at `maxEntries`. Callers must not present them as lifetime
 * totals.
 */
export interface ScanHistoryRetention {
  maxEntries: number;
  /** The retention window is bounded: totals describe retained history only. */
  rollingWindow: boolean;
  /** Oldest retained timestamp, or null when nothing is retained. */
  oldestEntryAt: string | null;
}

export type ScanHistoryMode = "postgres" | "memory";

export interface ScanHistoryStore {
  readonly mode: ScanHistoryMode;
  /**
   * Returns true when the row was written and false when this operation id
   * was already recorded (a duplicate that was deliberately ignored).
   */
  append(entry: ScanHistoryEntry, options?: ScanHistoryAppendOptions): Promise<boolean>;
  list(limit?: number): Promise<ScanHistoryEntry[]>;
  stats(): Promise<ScanHistoryStats>;
  retention(): Promise<ScanHistoryRetention>;
}

/** Keep in line with the old in-memory cap; older rows are pruned. */
const MAX_ENTRIES = 10_000;
/** Prune at most once per this many appends to keep the write path cheap. */
const PRUNE_EVERY = 100;

const TABLE = "scan_history";

/** Distinct advisory-lock keys from the evidence chain (7_326_001/2). */
const SCHEMA_LOCK_KEY = 7_326_003;

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function createMemoryStore(): ScanHistoryStore {
  const entries: ScanHistoryEntry[] = [];
  const seenOperations = new Set<string>();
  return {
    mode: "memory",
    async append(entry, options) {
      const operationId = options?.operationId;
      if (operationId) {
        if (seenOperations.has(operationId)) return false;
        seenOperations.add(operationId);
        // Bound the dedupe memory to the number of rows we can retain.
        if (seenOperations.size > MAX_ENTRIES) {
          const oldest = seenOperations.values().next().value;
          if (oldest !== undefined) seenOperations.delete(oldest);
        }
      }
      entries.push(entry);
      if (entries.length > MAX_ENTRIES) entries.shift();
      return true;
    },
    async list(limit = MAX_ENTRIES) {
      return entries.slice(-limit);
    },
    async stats() {
      return {
        totalScans: entries.length,
        totalFindings: entries.reduce((sum, entry) => sum + entry.count, 0),
      };
    },
    async retention() {
      return {
        maxEntries: MAX_ENTRIES,
        rollingWindow: true,
        oldestEntryAt: entries.length > 0 ? entries[0].timestamp : null,
      };
    },
  };
}

interface ScanHistoryRow {
  target_hash: string;
  scan_type: string;
  findings_count: number | string;
  created_at: Date | string;
}

function rowToEntry(row: ScanHistoryRow): ScanHistoryEntry {
  return {
    targetHash: row.target_hash,
    type: row.scan_type,
    timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    count: Number(row.findings_count),
  };
}

function createPostgresStore(connectionString: string, table = TABLE): ScanHistoryStore {
  if (!IDENTIFIER.test(table)) {
    throw new Error(`invalid scan history table name: ${table}`);
  }
  const pool = new Pool({
    connectionString,
    max: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  pool.on("error", (err) => {
    console.error(`[pg] scan history pool recycled an idle client: ${err.message}`);
  });

  let schemaReady: Promise<void> | null = null;
  function ensureSchema(): Promise<void> {
    if (!schemaReady) {
      schemaReady = (async () => {
        // Concurrent cold starts would otherwise race the catalog insert and
        // one of them would fail with a duplicate pg_type error.
        const client = await pool.connect();
        try {
          await client.query("SELECT pg_advisory_lock($1)", [SCHEMA_LOCK_KEY]);
          await client.query(
            `CREATE TABLE IF NOT EXISTS ${table} (
               id             BIGSERIAL PRIMARY KEY,
               target_hash    TEXT NOT NULL,
               scan_type      TEXT NOT NULL,
               findings_count INTEGER NOT NULL,
               created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
             )`,
          );
          // QT-105: existing deployments already have the table, so the
          // operation id is added in place. Nullable, because rows written
          // before this change (and scans without an id) have none.
          await client.query(
            `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS operation_id TEXT`,
          );
          // A partial unique index lets many NULLs coexist while making the
          // same operation id collide — the insert then becomes a no-op.
          await client.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS ${table}_operation_idx
             ON ${table} (operation_id) WHERE operation_id IS NOT NULL`,
          );
          await client.query(
            `CREATE INDEX IF NOT EXISTS ${table}_created_idx ON ${table} (created_at DESC, id DESC)`,
          );
        } finally {
          await client
            .query("SELECT pg_advisory_unlock($1)", [SCHEMA_LOCK_KEY])
            .catch(() => undefined);
          client.release();
        }
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  let appendsSincePrune = 0;

  async function prune(): Promise<void> {
    // Skip when the table is at or below the cap: the subselect returns no row
    // and the delete is a no-op anyway, so this only fires once there is work.
    await pool.query(
      `DELETE FROM ${table}
       WHERE id <= (SELECT id FROM ${table} ORDER BY id DESC OFFSET $1 LIMIT 1)`,
      [MAX_ENTRIES],
    );
  }

  return {
    mode: "postgres",

    async append(entry, options) {
      await ensureSchema();
      const createdAt = new Date(entry.timestamp);
      // QT-105: ON CONFLICT DO NOTHING makes the append idempotent per
      // operation id; rowCount tells the caller whether it was a duplicate.
      const result = await pool.query(
        `INSERT INTO ${table} (target_hash, scan_type, findings_count, created_at, operation_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (operation_id) WHERE operation_id IS NOT NULL DO NOTHING`,
        [
          entry.targetHash,
          entry.type,
          entry.count,
          Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
          options?.operationId ?? null,
        ],
      );
      if (result.rowCount === 0) return false;
      appendsSincePrune += 1;
      if (appendsSincePrune >= PRUNE_EVERY) {
        appendsSincePrune = 0;
        await prune().catch((err) => {
          console.error(`[pg] scan history prune failed: ${err.message}`);
        });
      }
      return true;
    },

    async list(limit = 500) {
      await ensureSchema();
      const { rows } = await pool.query<ScanHistoryRow>(
        `SELECT target_hash, scan_type, findings_count, created_at
         FROM ${table} ORDER BY id DESC LIMIT $1`,
        [limit],
      );
      return rows.map(rowToEntry).reverse();
    },

    async stats() {
      await ensureSchema();
      const { rows } = await pool.query<{ total: string; findings: string | null }>(
        `SELECT COUNT(*)::text AS total, COALESCE(SUM(findings_count), 0)::text AS findings FROM ${table}`,
      );
      return {
        totalScans: Number(rows[0]?.total ?? 0),
        totalFindings: Number(rows[0]?.findings ?? 0),
      };
    },

    async retention() {
      await ensureSchema();
      const { rows } = await pool.query<{ oldest: Date | string | null }>(
        `SELECT MIN(created_at) AS oldest FROM ${table}`,
      );
      const oldest = rows[0]?.oldest ?? null;
      return {
        maxEntries: MAX_ENTRIES,
        rollingWindow: true,
        oldestEntryAt:
          oldest === null
            ? null
            : oldest instanceof Date
              ? oldest.toISOString()
              : String(oldest),
      };
    },
  };
}

export function createScanHistoryStore(
  connectionString = PG_URL,
  table = TABLE,
): ScanHistoryStore {
  return connectionString
    ? createPostgresStore(connectionString, table)
    : createMemoryStore();
}

/** Process-wide store used by the routes; Postgres when configured. */
export const scanHistoryStore = createScanHistoryStore();

/**
 * Append without letting history I/O stall the scan response it belongs to.
 * The write still completes in the background if it outlives the wait.
 */
export async function appendScanHistory(
  entry: ScanHistoryEntry,
  timeoutMs = 2_000,
  options?: ScanHistoryAppendOptions,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      scanHistoryStore.append(entry, options),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`scan history append timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
