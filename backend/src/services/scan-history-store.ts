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
import {
  DEV_JWT_SECRET,
  DEV_SCAN_TARGET_PEPPER,
  LOCAL_DEV_ENV,
  isExplicitLocalDevelopment,
} from "./enterprise-config.js";

const { Pool } = pg;

/**
 * Server-side pepper for scan-target labels (QT-35). Mirrors the tenant-key
 * pepper pattern: dedicated env first, then the previous effective pepper
 * (the JWT secret, required >= 32 chars in production) so existing labels
 * keep their continuity during the QT-90 transition, then a clearly-marked
 * dev-only constant so local runs stay deterministic. Read per call so
 * rotation takes effect without a restart of the module.
 */
function scanTargetPepper(): string {
  const localDev = isExplicitLocalDevelopment();
  const dedicated = process.env.QTRUST_SCAN_TARGET_PEPPER?.trim() ?? "";
  if (dedicated.length > 0) {
    if (dedicated.length < 16) {
      throw new Error("QTRUST_SCAN_TARGET_PEPPER must be at least 16 characters when set");
    }
    if (!localDev && dedicated === DEV_SCAN_TARGET_PEPPER) {
      throw new Error("QTRUST_SCAN_TARGET_PEPPER must not use the known development placeholder");
    }
    return dedicated;
  }
  const jwt = process.env.QTRUST_JWT_SECRET?.trim() ?? "";
  if (jwt.length >= 16) {
    if (!localDev && jwt === DEV_JWT_SECRET) {
      throw new Error("QTRUST_JWT_SECRET must not use the known development placeholder");
    }
    return jwt;
  }
  if (localDev) return DEV_SCAN_TARGET_PEPPER;
  throw new Error(
    `QTRUST_SCAN_TARGET_PEPPER (>= 16 chars) or QTRUST_JWT_SECRET must be configured outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
  );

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
  /**
   * Canonical request fingerprint (method + path + canonical body hash). It
   * lets the store reject a reused operation namespace when the request body
   * differs instead of silently suppressing the second scan's history row.
   */
  requestHash?: string;
  /**
   * Unique claim for the caller-supplied operation id before it is bound to
   * the request identity. Kept separate from `operationId` so conflicting
   * reuse of the same id can be detected and rejected.
   */
  operationNamespace?: string;
}

export interface ScanOperationIdentity {
  /** Full key: principal + method/path + raw id + canonical request hash. */
  operationId: string;
  /** Principal + method/path + raw id without the request body hash. */
  operationNamespace: string;
  /** Canonical request fingerprint bound to the operation. */
  requestHash: string;
}

export type ScanOperationState = "new" | "duplicate" | "conflict";

/** The scan-history table/schema has not been migrated by the DB owner. */
export class ScanHistorySchemaError extends Error {
  readonly code = "SCAN_HISTORY_SCHEMA_OUTDATED";
  constructor(readonly detail: string) {
    super(
      `Scan history schema is missing or outdated (${detail}); apply backend/src/db/migrations/020_scan_history_operation_id.sql as the database owner`,
    );
    this.name = "ScanHistorySchemaError";
  }
}

/** A caller reused an operation id for a different canonical scan request. */
export class ScanHistoryOperationConflictError extends Error {
  readonly code = "scan_operation_conflict";
  readonly statusCode = 409;

  constructor() {
    super("Operation id was already used for a different scan request");
    this.name = "ScanHistoryOperationConflictError";
  }
}

/** Stable, non-secret identifier for an authenticated API-key/session principal. */
export function scanOperationPrincipal(
  auth: { type: string; keyFingerprint: string } | undefined,
): string {
  return auth ? `${auth.type}:${auth.keyFingerprint}` : "anonymous";
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const item = source[key];
      if (item !== undefined) sorted[key] = canonicalJsonValue(item);
    }
    return sorted;
  }
  return value;
}

/** Deterministic JSON for a parsed request body (sorted object keys). */
export function canonicalScanRequestBody(body: unknown): string {
  const canonical = canonicalJsonValue(body);
  return canonical === undefined ? "" : JSON.stringify(canonical) ?? "";
}

/**
 * Canonical request identity for idempotency: the method and route path are
 * fixed per operation, and the body is hashed after canonicalising key order
 * so an equivalent retry cannot manufacture a conflict, while a different
 * body can never reuse the same operation identity.
 */
export function scanRequestFingerprint(method: string, path: string, body: unknown): string {
  const bodyHash = createHash("sha256").update(canonicalScanRequestBody(body)).digest("hex");
  return createHash("sha256")
    .update(JSON.stringify(["qtrust-scan-request-v1", method.toUpperCase(), path, bodyHash]))
    .digest("hex");
}

/** Fallback identity for direct store callers that do not have an HTTP body. */
export function scanHistoryEntryFingerprint(entry: ScanHistoryEntry): string {
  return createHash("sha256")
    .update(JSON.stringify(["qtrust-scan-history-entry-v1", entry.targetHash, entry.type, entry.count]))
    .digest("hex");
}

/**
 * QT-105: operation ids are scoped to the verified principal, HTTP method and
 * route path before they reach the deployment-wide history store, and the
 * full operation key also includes the canonical request identity. Two callers
 * presenting the same caller-chosen id can therefore never coalesce each
 * other's rows, and the stored value is an opaque digest rather than the raw
 * header or an identifier derived only from a caller-controlled value.
 */
export function bindScanOperationId(
  principal: string,
  method: string,
  path: string,
  operationId: string,
  requestHash?: string,
): string {
  const identity = ["qtrust-scan-history-operation-v1", principal, method.toUpperCase(), path, operationId];
  if (requestHash) identity.push(requestHash);
  const digest = createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex");
  return `v1:${digest}`;
}

/** Claim key for the caller-supplied id, independent of the request body. */
export function bindScanOperationNamespace(
  principal: string,
  method: string,
  path: string,
  operationId: string,
): string {
  return bindScanOperationId(principal, method, path, operationId);
}

/** Derive the complete operation identity for one authenticated request. */
export function resolveScanOperationIdentity(
  principal: string,
  method: string,
  path: string,
  operationId: string,
  body: unknown,
): ScanOperationIdentity {
  const requestHash = scanRequestFingerprint(method, path, body);
  return {
    operationNamespace: bindScanOperationNamespace(principal, method, path, operationId),
    operationId: bindScanOperationId(principal, method, path, operationId, requestHash),
    requestHash,
  };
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
  /** Release store-owned resources (the Postgres pool) on shutdown/tests. */
  close?(): Promise<void>;
  /**
   * Returns true when the row was written and false when this operation id
   * was already recorded (a duplicate that was deliberately ignored).
   */
  append(entry: ScanHistoryEntry, options?: ScanHistoryAppendOptions): Promise<boolean>;
  /**
   * Classify an operation against retained history before executing the scan:
   * `new` can proceed, `duplicate` is a same-request retry, and `conflict`
   * means the caller reused its id for a different canonical request.
   */
  checkOperation(options: ScanHistoryAppendOptions): Promise<ScanOperationState>;
  list(limit?: number): Promise<ScanHistoryEntry[]>;
  stats(): Promise<ScanHistoryStats>;
  retention(): Promise<ScanHistoryRetention>;
}

/** Keep in line with the old in-memory cap; older rows are pruned. */
const MAX_ENTRIES = 10_000;
/** Prune at most once per this many appends to keep the write path cheap. */
const PRUNE_EVERY = 100;

const TABLE = "scan_history";

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * Columns created by migration 020 (or the legacy base table). The runtime role
 * is DML-only, so ensureSchema verifies these exist and fails closed with
 * migration guidance instead of issuing any DDL.
 */
const REQUIRED_SCHEMA_COLUMNS = [
  "id",
  "target_hash",
  "scan_type",
  "findings_count",
  "created_at",
  "operation_id",
  "operation_namespace",
  "request_hash",
] as const;

function createMemoryStore(): ScanHistoryStore {
  const entries: ScanHistoryEntry[] = [];
  const seenOperations = new Map<string, { requestHash: string }>();
  return {
    mode: "memory",
    async append(entry, options) {
      const operationId = options?.operationId;
      const namespace = options?.operationNamespace ?? operationId;
      if (namespace) {
        const requestHash = options?.requestHash ?? scanHistoryEntryFingerprint(entry);
        const existing = seenOperations.get(namespace);
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new ScanHistoryOperationConflictError();
          }
          return false;
        }
        seenOperations.set(namespace, { requestHash });
        // Bound the dedupe memory to the number of rows we can retain.
        if (seenOperations.size > MAX_ENTRIES) {
          const oldest = seenOperations.keys().next().value;
          if (oldest !== undefined) seenOperations.delete(oldest);
        }
      }
      entries.push(entry);
      if (entries.length > MAX_ENTRIES) entries.shift();
      return true;
    },
    async checkOperation(options) {
      const operationId = options.operationId;
      const namespace = options.operationNamespace ?? operationId;
      if (!namespace) return "new";
      const existing = seenOperations.get(namespace);
      if (!existing) return "new";
      if (options.requestHash && existing.requestHash !== options.requestHash) {
        return "conflict";
      }
      return "duplicate";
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
        // Migration-only schema (QT-105 review): runtime roles are DML-only,
        // so verify the migrated columns exist and fail closed otherwise. The
        // table, operation columns and partial unique indexes are owned by
        // migrations/020_scan_history_operation_id.sql.
        const { rows } = await pool.query<{ n: number | string }>(
          `SELECT COUNT(*)::int AS n
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace ns ON ns.oid = c.relnamespace
            WHERE ns.nspname = current_schema()
              AND c.relname = $1
              AND a.attnum > 0
              AND NOT a.attisdropped
              AND a.attname = ANY($2::text[])`,
          [table, [...REQUIRED_SCHEMA_COLUMNS]],
        );
        const present = Number(rows[0]?.n ?? 0);
        if (present !== REQUIRED_SCHEMA_COLUMNS.length) {
          throw new ScanHistorySchemaError(
            `expected ${REQUIRED_SCHEMA_COLUMNS.length} columns, found ${present}`,
          );
        }
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  let appendsSincePrune = 0;

  async function findOperation(
    namespace: string,
    operationId: string | null,
  ): Promise<{ request_hash: string | null } | null> {
    const { rows } = await pool.query<{ request_hash: string | null }>(
      `SELECT request_hash FROM ${table}
       WHERE operation_namespace = $1 OR operation_id = $2
       LIMIT 1`,
      [namespace, operationId ?? namespace],
    );
    return rows[0] ?? null;
  }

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

    async close() {
      await pool.end();
    },

    async append(entry, options) {
      await ensureSchema();
      const operationId = options?.operationId ?? null;
      const namespace = options?.operationNamespace ?? operationId;
      const hasIdentity = Boolean(namespace || operationId);
      const requestHash = hasIdentity
        ? (options?.requestHash ?? scanHistoryEntryFingerprint(entry))
        : null;
      if (namespace) {
        const existing = await findOperation(namespace, operationId);
        if (existing) {
          if (
            requestHash &&
            existing.request_hash !== requestHash
          ) {
            throw new ScanHistoryOperationConflictError();
          }
          return false;
        }
      }
      const createdAt = new Date(entry.timestamp);
      // QT-105: ON CONFLICT DO NOTHING makes the append idempotent per
      // operation id; rowCount tells the caller whether it was a duplicate.
      const insert = () =>
        pool.query(
          `INSERT INTO ${table}
             (target_hash, scan_type, findings_count, created_at, operation_id, operation_namespace, request_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT DO NOTHING`,
          [
            entry.targetHash,
            entry.type,
            entry.count,
            Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
            operationId,
            namespace,
            requestHash,
          ],
        );
      let result = await insert();
      if (result.rowCount === 0) {
        if (namespace) {
          const existing = await findOperation(namespace, operationId);
          if (existing) {
            if (
              requestHash &&
              existing.request_hash !== requestHash
            ) {
              throw new ScanHistoryOperationConflictError();
            }
            return false;
          }
          // The conflicting row may have been pruned between the insert and
          // the read. Retry once so a genuinely new request is not dropped.
          result = await insert();
        }
        if (result.rowCount === 0) return false;
      }
      appendsSincePrune += 1;
      if (appendsSincePrune >= PRUNE_EVERY) {
        appendsSincePrune = 0;
        await prune().catch((err) => {
          console.error(`[pg] scan history prune failed: ${err.message}`);
        });
      }
      return true;
    },

    async checkOperation(options) {
      const operationId = options.operationId ?? null;
      const namespace = options.operationNamespace ?? operationId;
      if (!namespace) return "new";
      await ensureSchema();
      const existing = await findOperation(namespace, operationId);
      if (!existing) return "new";
      if (
        options.requestHash &&
        existing.request_hash !== options.requestHash
      ) {
        return "conflict";
      }
      return "duplicate";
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
