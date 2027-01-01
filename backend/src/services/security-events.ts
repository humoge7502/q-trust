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
 * Audit-hook writes go through a bounded asynchronous sink (submit() never
 * awaits a database round trip), so a refusal flood or database outage cannot
 * accumulate unbounded waiting work on the request path. The sink drops and
 * reports events over its queue budget and drains/closes the Postgres pool
 * during Fastify shutdown.
 *
 * Invariant: only the fields on SecurityEventRecord are persisted. Credential
 * material and request bodies never reach this API.
 */
import pg from "pg";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { PG_URL } from "../config.js";
import { sanitizeErrorForLog } from "./error-sanitizer.js";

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

export interface SecurityEventStoreOptions {
  /** Durable row retention cap. Default: 10,000. */
  maxEvents?: number;
  /** Run deterministic retention after this many appends. Default: 100. */
  pruneEvery?: number;
  /** Client- and server-side query timeout. Default: 5,000 ms. */
  queryTimeoutMs?: number;
  /** TCP connection establishment timeout. Default: 5,000 ms. */
  connectionTimeoutMs?: number;
  /** Maximum wait for pool.end() before stuck connections are destroyed. Default: 5,000 ms. */
  closeTimeoutMs?: number;
}

export interface SecurityEventStore {
  readonly mode: SecurityEventStoreMode;
  append(event: SecurityEventRecord): Promise<void>;
  /** Most recent events, newest last. */
  list(limit?: number): Promise<SecurityEventRecord[]>;
  count(): Promise<number>;
  /** Drain outstanding work and release the store's database pool. */
  close(): Promise<void>;
}

export interface SecurityEventSinkStats {
  pending: number;
  dropped: number;
  written: number;
  failed: number;
}

export interface SecurityEventSinkOptions {
  /** Maximum queued (not yet in-flight) events. Default: 1,000. */
  maxPending?: number;
  /** Maximum shutdown wait while draining pending events. Default: 5,000 ms. */
  closeTimeoutMs?: number;
}

export interface SecurityEventSink {
  /** Enqueue an event without awaiting durable I/O. Returns false if dropped. */
  submit(event: SecurityEventRecord): boolean;
  stats(): SecurityEventSinkStats;
  /** Wait until every accepted event has been processed. */
  flush(): Promise<void>;
  /** Drain within the close budget, then close the underlying store. */
  close(): Promise<void>;
}

/** Keep in line with the tenant-store security-event cap. */
const MAX_EVENTS = 10_000;
const PRUNE_EVERY = 100;
const TABLE = "security_events";
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const MAX_PENDING = 1_000;
const CLOSE_TIMEOUT_MS = 5_000;
const QUERY_TIMEOUT_MS = 5_000;
const CONNECTION_TIMEOUT_MS = 5_000;

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new Error(`invalid security event ${name}: must be a positive integer`);
  }
  return resolved;
}

/**
 * Convert a database failure into a bounded, stable error. Raw driver messages
 * can echo connection strings or credentials, so they are never returned or
 * logged directly.
 */
function securityEventStorageError(operation: string, error: unknown): Error {
  const rawCode = (error as { code?: unknown } | null)?.code;
  const code = typeof rawCode === "string" ? rawCode : undefined;
  let message: string;
  switch (code) {
    case "42P01":
      message =
        "security event schema is missing; apply migration 008_security_events.sql";
      break;
    case "42501":
      message = "security event store lacks permission for its table";
      break;
    case "57014":
      message = "security event store query timed out";
      break;
    case "53300":
    case "57P01":
    case "08006":
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "ETIMEDOUT":
      message = "security event store is unavailable";
      break;
    default:
      message = `security event ${operation} failed`;
  }
  const wrapped = new Error(message) as Error & { code?: string };
  wrapped.name = "SecurityEventStorageError";
  if (code) wrapped.code = code;
  return wrapped;
}

function logStorageError(context: string, error: unknown): void {
  const safe = sanitizeErrorForLog(error);
  const code = safe.code ? ` (${safe.code})` : "";
  console.error(`[security-events] ${context}: ${safe.name}: ${safe.message}${code}`);
}

function forceCloseClient(client: PoolClient): void {
  // A checked-out pg client can be stuck behind a dead socket even after the
  // client-side query timeout fires. Destroy the transport first so pool.end()
  // cannot wait forever on it, then end the client (bounded by the caller's
  // shutdown budget; the returned promise is deliberately not awaited here).
  const stream = (
    client as unknown as {
      connection?: { stream?: { destroy?: (error?: Error) => void } };
    }
  ).connection?.stream;
  try {
    stream?.destroy?.(new Error("security event pool closed during shutdown"));
  } catch {
    // best-effort transport teardown
  }
  try {
    const ending: unknown = client.end();
    if (typeof (ending as { catch?: unknown } | null | undefined)?.catch === "function") {
      void (ending as Promise<void>).catch(() => undefined);
    }
  } catch {
    // best-effort client teardown
  }
}

function createMemoryStore(maxEvents = MAX_EVENTS): SecurityEventStore {
  const events: SecurityEventRecord[] = [];
  return {
    mode: "memory",
    append(event) {
      events.push(event);
      if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
      return Promise.resolve();
    },
    list(limit = maxEvents) {
      return Promise.resolve(events.slice(-limit));
    },
    count() {
      return Promise.resolve(events.length);
    },
    async close() {
      // Process-local ring has no external resources.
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

function createPostgresStore(
  connectionString: string,
  table = TABLE,
  options: SecurityEventStoreOptions = {},
): SecurityEventStore {
  if (!IDENTIFIER.test(table)) {
    throw new Error(`invalid security event table name: ${table}`);
  }
  const maxEvents = positiveInteger(options.maxEvents, MAX_EVENTS, "maxEvents");
  const pruneEvery = positiveInteger(options.pruneEvery, PRUNE_EVERY, "pruneEvery");
  const queryTimeoutMs = positiveInteger(
    options.queryTimeoutMs,
    QUERY_TIMEOUT_MS,
    "queryTimeoutMs",
  );
  const connectionTimeoutMs = positiveInteger(
    options.connectionTimeoutMs,
    CONNECTION_TIMEOUT_MS,
    "connectionTimeoutMs",
  );
  const closeTimeoutMs = positiveInteger(options.closeTimeoutMs, CLOSE_TIMEOUT_MS, "closeTimeoutMs");

  function openPool() {
    const clients = new Set<PoolClient>();
    const instance = new Pool({
      connectionString,
      max: 2,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: connectionTimeoutMs,
      // query_timeout bounds the client wait; statement_timeout cancels the
      // server-side query; idle_in_transaction_session_timeout prevents a
      // leaked transaction from keeping a connection checked out forever.
      query_timeout: queryTimeoutMs,
      statement_timeout: queryTimeoutMs,
      idle_in_transaction_session_timeout: queryTimeoutMs,
      keepAlive: true,
    });
    instance.on("connect", (client: PoolClient) => {
      clients.add(client);
    });
    instance.on("remove", (client: PoolClient) => {
      clients.delete(client);
    });
    instance.on("error", (err: Error) => {
      logStorageError("pool recycled an idle client", err);
    });
    return { instance, clients };
  }

  // The pool is created lazily and can be closed/reopened: Fastify shutdown
  // closes it, while a subsequent process-lifetime use (tests, serverless warm
  // reuse) gets a fresh pool rather than an already-ended one.
  let pool: ReturnType<typeof openPool> | null = null;
  function getPool(): ReturnType<typeof openPool>["instance"] {
    if (!pool) pool = openPool();
    return pool.instance;
  }

  let appendsSincePrune = 0;
  async function prune(): Promise<void> {
    // Deterministic row order: created_at with id as the tie-breaker. Keep the
    // newest maxEvents rows and remove strictly older (created_at, id) tuples.
    await getPool().query(
      `DELETE FROM ${table}
       WHERE (created_at, id) <= (
         SELECT created_at, id FROM ${table}
         ORDER BY created_at DESC, id DESC OFFSET $1 LIMIT 1
       )`,
      [maxEvents],
    );
  }

  return {
    mode: "postgres",
    async append(event) {
      const createdAt = new Date(event.timestamp);
      try {
        await getPool().query(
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
      } catch (err) {
        throw securityEventStorageError("append", err);
      }
      appendsSincePrune += 1;
      if (appendsSincePrune >= pruneEvery) {
        appendsSincePrune = 0;
        await prune().catch((err) => {
          logStorageError("prune failed", err);
        });
      }
    },
    async list(limit = 200) {
      try {
        const { rows } = await getPool().query<SecurityEventRow>(
          `SELECT id, category, severity, method, route, status, auth, key_fingerprint, org, ip, request_id, created_at
           FROM ${table} ORDER BY created_at DESC, id DESC LIMIT $1`,
          [limit],
        );
        return rows.map(rowToRecord).reverse();
      } catch (err) {
        throw securityEventStorageError("read", err);
      }
    },
    async count() {
      try {
        const { rows } = await getPool().query<{ total: string }>(
          `SELECT COUNT(*)::text AS total FROM ${table}`,
        );
        return Number(rows[0]?.total ?? 0);
      } catch (err) {
        throw securityEventStorageError("count", err);
      }
    },
    async close() {
      const current = pool;
      pool = null;
      if (!current) return;
      let timer: NodeJS.Timeout | undefined;
      let ended = false;
      const ending = current.instance.end().then(
        () => true,
        (err: unknown) => {
          logStorageError("pool close failed", err);
          return true;
        },
      );
      try {
        ended = await Promise.race([
          ending,
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), closeTimeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (!ended) {
        const stuck = current.clients.size;
        for (const client of current.clients) forceCloseClient(client);
        current.clients.clear();
        console.error(
          `[security-events] database pool close timed out after ${closeTimeoutMs}ms; forced ${stuck} stuck connection(s) closed`,
        );
      }
    },
  };
}

export function createSecurityEventStore(
  connectionString = PG_URL,
  table = TABLE,
  options: SecurityEventStoreOptions = {},
): SecurityEventStore {
  return connectionString
    ? createPostgresStore(connectionString, table, options)
    : createMemoryStore(positiveInteger(options.maxEvents, MAX_EVENTS, "maxEvents"));
}

/** Process-wide store used by the audit hook; Postgres when configured. */
export const securityEventStore = createSecurityEventStore();

function reportDropped(totalDropped: number, reason: string): void {
  // First drop and every 100th thereafter: visible telemetry without turning a
  // refusal flood into an unbounded log flood of its own.
  if (totalDropped === 1 || totalDropped % 100 === 0) {
    console.warn(`[security-events] ${reason}; total dropped=${totalDropped}`);
  }
}

/**
 * Bounded single-worker sink for audit-hook writes. The request path only
 * enqueues; durable Postgres work happens asynchronously at most one event at
 * a time with a fixed pending capacity.
 */
export function createSecurityEventSink(
  store: SecurityEventStore,
  options: SecurityEventSinkOptions = {},
): SecurityEventSink {
  const maxPending = positiveInteger(options.maxPending, MAX_PENDING, "maxPending");
  const closeTimeoutMs = positiveInteger(options.closeTimeoutMs, CLOSE_TIMEOUT_MS, "closeTimeoutMs");
  const queue: SecurityEventRecord[] = [];
  let active = false;
  let closing = false;
  let closed = false;
  let dropped = 0;
  let written = 0;
  let failed = 0;
  let closeInFlight: Promise<void> | null = null;
  const idleWaiters: Array<() => void> = [];

  function isIdle(): boolean {
    return !active && queue.length === 0;
  }

  function settleIdle(): void {
    while (idleWaiters.length > 0) idleWaiters.shift()?.();
  }

  function startWorker(): void {
    if (active || closing) return;
    active = true;
    void (async () => {
      try {
        while (queue.length > 0) {
          const next = queue.shift();
          if (!next) break;
          try {
            await store.append(next);
            written += 1;
          } catch (err) {
            failed += 1;
            logStorageError("durable write failed", err);
          }
        }
      } finally {
        active = false;
        if (queue.length > 0 && !closing) startWorker();
        else if (isIdle()) settleIdle();
      }
    })();
  }

  function submit(event: SecurityEventRecord): boolean {
    if (closing) {
      dropped += 1;
      reportDropped(dropped, "sink is shutting down");
      return false;
    }
    if (queue.length >= maxPending) {
      dropped += 1;
      reportDropped(dropped, "pending queue full");
      return false;
    }
    queue.push(event);
    startWorker();
    return true;
  }

  function waitForIdle(): Promise<void> {
    if (isIdle()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      idleWaiters.push(resolve);
    });
  }

  return {
    submit,
    stats() {
      return { pending: queue.length + (active ? 1 : 0), dropped, written, failed };
    },
    async flush() {
      await waitForIdle();
    },
    async close() {
      if (closed) return;
      if (closeInFlight) return closeInFlight;
      closing = true;
      const run = (async () => {
        const deadline = Date.now() + closeTimeoutMs;
        let timer: NodeJS.Timeout | undefined;
        let drained = false;
        try {
          drained = await Promise.race([
            waitForIdle().then(() => true),
            new Promise<boolean>((resolve) => {
              timer = setTimeout(() => resolve(false), closeTimeoutMs);
              timer.unref?.();
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (!drained) {
          const remaining = queue.length;
          if (remaining > 0) {
            queue.splice(0, remaining);
            dropped += remaining;
            console.warn(
              `[security-events] shutdown drain timed out with ${remaining} pending event(s) dropped; total dropped=${dropped}`,
            );
          } else {
            console.warn(
              "[security-events] shutdown drain timed out while a write was still in flight",
            );
          }
        }

        // Never let a stuck pool.end() outlive the sink's shutdown budget. The
        // close is still started so the store can clean up on its own bounded
        // schedule, but shutdown does not await it past the deadline.
        const remainingBudget = Math.max(0, deadline - Date.now());
        let storeClose: Promise<void>;
        try {
          storeClose = Promise.resolve(store.close());
        } catch (err) {
          logStorageError("store close failed", err);
          storeClose = Promise.resolve();
        }
        const closeObserved = storeClose.then(
          () => true,
          (err: unknown) => {
            logStorageError("store close failed", err);
            return true;
          },
        );
        let storeClosed = false;
        if (remainingBudget > 0) {
          let closeTimer: NodeJS.Timeout | undefined;
          try {
            storeClosed = await Promise.race([
              closeObserved,
              new Promise<boolean>((resolve) => {
                closeTimer = setTimeout(() => resolve(false), remainingBudget);
                closeTimer.unref?.();
              }),
            ]);
          } finally {
            if (closeTimer) clearTimeout(closeTimer);
          }
        }
        if (!storeClosed) {
          console.error(
            `[security-events] store close did not finish within the ${closeTimeoutMs}ms shutdown budget; continuing shutdown`,
          );
        }
        closed = true;
        if (isIdle()) settleIdle();
      })();
      closeInFlight = run;
      try {
        await run;
      } finally {
        closeInFlight = null;
      }
    },
  };
}

/** Process-wide bounded sink used by the audit hook. */
export const securityEventSink = createSecurityEventSink(securityEventStore);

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
