/**
 * QT-91: durable security-event sink.
 *
 * The audit hook already refuses to log bodies, query strings and headers; it
 * records only request id, method, matched route pattern, status, duration, IP,
 * credential classification and (for resolved credentials) the fingerprint and
 * organisation binding. That stream is stdout-only, so a rejected credential
 * left no durable record once the log pipeline rotated.
 *
 * This module gives security-relevant events a durable home: Postgres when a
 * database is configured (shared by every instance), otherwise a bounded
 * in-memory ring so local runs and tests still work.
 *
 * Invariant: only the fields on SecurityEventRecord are persisted. Credential
 * material and request bodies never reach this API.
 */
import pg from "pg";
import { randomUUID } from "node:crypto";
import { PG_URL } from "../config.js";

const { Pool } = pg;

export interface SecurityEventRecord {
  id: string;
  /** e.g. credential_rejected, request_denied */
  category: string;
  severity: "info" | "warning" | "critical";
  method: string;
  /** Matched route pattern, never the raw URL. */
  route: string;
  status: number;
  /** How the caller authenticated: static | session | tenant | rejected | anonymous | enterprise-jwt */
  auth: string;
  keyFingerprint?: string;
  org?: string;
  ip: string;
  requestId: string;
  timestamp: string;
}

export type SecurityEventStoreMode = "postgres" | "memory";

export interface SecurityEventStore {
  readonly mode: SecurityEventStoreMode;
  append(event: SecurityEventRecord): Promise<void>;
  /** Most recent events, newest last. */
  list(limit?: number): Promise<SecurityEventRecord[]>;
  count(): Promise<number>;
}

/** Keep in line with the tenant-store security-event cap. */
const MAX_EVENTS = 10_000;
const TABLE = "security_events";
/** Distinct advisory-lock key from the evidence/scan-history registries. */
const SCHEMA_LOCK_KEY = 7_326_004;
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function createMemoryStore(): SecurityEventStore {
  const events: SecurityEventRecord[] = [];
  return {
    mode: "memory",
    async append(event) {
      events.push(event);
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
    },
    async list(limit = MAX_EVENTS) {
      return events.slice(-limit);
    },
    async count() {
      return events.length;
    },
  };
}

interface SecurityEventRow {
  id: string;
  category: string;
  severity: string;
  method: string;
  route: string;
  status: number | string;
  auth: string;
  key_fingerprint: string | null;
  org: string | null;
  ip: string;
  request_id: string;
  created_at: Date | string;
}

function rowToRecord(row: SecurityEventRow): SecurityEventRecord {
  return {
    id: row.id,
    category: row.category,
    severity: row.severity as SecurityEventRecord["severity"],
    method: row.method,
    route: row.route,
    status: Number(row.status),
    auth: row.auth,
    ...(row.key_fingerprint ? { keyFingerprint: row.key_fingerprint } : {}),
    ...(row.org ? { org: row.org } : {}),
    ip: row.ip,
    requestId: row.request_id,
    timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function createPostgresStore(connectionString: string, table = TABLE): SecurityEventStore {
  if (!IDENTIFIER.test(table)) {
    throw new Error(`invalid security event table name: ${table}`);
  }
  const pool = new Pool({
    connectionString,
    max: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  pool.on("error", (err) => {
    console.error(`[pg] security event pool recycled an idle client: ${err.message}`);
  });

  let schemaReady: Promise<void> | null = null;
  function ensureSchema(): Promise<void> {
    if (!schemaReady) {
      schemaReady = (async () => {
        // Concurrent cold starts would otherwise race the catalog insert.
        const client = await pool.connect();
        try {
          await client.query("SELECT pg_advisory_lock($1)", [SCHEMA_LOCK_KEY]);
          await client.query(
            `CREATE TABLE IF NOT EXISTS ${table} (
               id              TEXT PRIMARY KEY,
               category        TEXT NOT NULL,
               severity        TEXT NOT NULL,
               method          TEXT NOT NULL,
               route           TEXT NOT NULL,
               status          INTEGER NOT NULL,
               auth            TEXT NOT NULL,
               key_fingerprint TEXT,
               org             TEXT,
               ip              TEXT NOT NULL,
               request_id      TEXT NOT NULL,
               created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
             )`,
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
    await pool.query(
      `DELETE FROM ${table}
       WHERE created_at <= (SELECT created_at FROM ${table} ORDER BY created_at DESC OFFSET $1 LIMIT 1)`,
      [MAX_EVENTS],
    );
  }

  return {
    mode: "postgres",
    async append(event) {
      await ensureSchema();
      const createdAt = new Date(event.timestamp);
      await pool.query(
        `INSERT INTO ${table} (id, category, severity, method, route, status, auth, key_fingerprint, org, ip, request_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO NOTHING`,
        [
          event.id,
          event.category,
          event.severity,
          event.method,
          event.route,
          event.status,
          event.auth,
          event.keyFingerprint ?? null,
          event.org ?? null,
          event.ip,
          event.requestId,
          Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
        ],
      );
      appendsSincePrune += 1;
      if (appendsSincePrune >= 100) {
        appendsSincePrune = 0;
        await prune().catch((err) => {
          console.error(`[pg] security event prune failed: ${err.message}`);
        });
      }
    },
    async list(limit = 200) {
      await ensureSchema();
      const { rows } = await pool.query<SecurityEventRow>(
        `SELECT id, category, severity, method, route, status, auth, key_fingerprint, org, ip, request_id, created_at
         FROM ${table} ORDER BY created_at DESC, id DESC LIMIT $1`,
        [limit],
      );
      return rows.map(rowToRecord).reverse();
    },
    async count() {
      await ensureSchema();
      const { rows } = await pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM ${table}`,
      );
      return Number(rows[0]?.total ?? 0);
    },
  };
}

export function createSecurityEventStore(
  connectionString = PG_URL,
  table = TABLE,
): SecurityEventStore {
  return connectionString ? createPostgresStore(connectionString, table) : createMemoryStore();
}

/** Process-wide store used by the audit hook; Postgres when configured. */
export const securityEventStore = createSecurityEventStore();

/**
 * QT-91: build a durable record from an already-redacted audit event. Returns
 * null for routine traffic so the table holds security signal, not a copy of
 * the access log.
 */
export function securityEventFromAudit(event: {
  auth: string;
  status: number;
  method: string;
  route: string;
  ip: string;
  requestId: string;
  keyFingerprint?: string;
  org?: string;
}): SecurityEventRecord | null {
  const rejected = event.auth === "rejected";
  const denied = event.status === 401 || event.status === 403;
  if (!rejected && !denied) return null;
  return {
    id: randomUUID(),
    category: rejected ? "credential_rejected" : "request_denied",
    severity: rejected ? "warning" : "info",
    method: event.method,
    route: event.route,
    status: event.status,
    auth: event.auth,
    ...(event.keyFingerprint ? { keyFingerprint: event.keyFingerprint } : {}),
    ...(event.org ? { org: event.org } : {}),
    ip: event.ip,
    requestId: event.requestId,
    timestamp: new Date().toISOString(),
  };
}
