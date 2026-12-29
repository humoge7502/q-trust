/**
 * Webhook delivery service with hardening:
 *  - HTTPS-only URLs (no localhost/private IP exfiltration)
 *  - Strict timeout + response size caps
 *  - Bounded retries with exponential backoff + jitter
 *  - Fan-out to all registered webhooks for an org
 */
import { createHmac, createHash, randomUUID } from "node:crypto";
import * as dns from "node:dns";
import * as https from "node:https";
import { pool as pgPool } from "./indexer.js";
import { decryptSecret, encryptSecret } from "./secret-box.js";
import { stringifyWebhookJson } from "./webhook-serialization.js";
import { setWebhookDeadLetterCount } from "../plugins/metrics.js";

const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;
const TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 256 * 1024;
/** Audit M-9: deliveries expire after 5 minutes — recipients can use this to
 *  reject captured-then-replayed payloads. */
export const DELIVERY_TTL_MS = 5 * 60_000;

interface WebhookEvent {
  type: string;
  orgDid: string;
  payload: Record<string, unknown>;
}

export function isPublicHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    // Audit G-5: only the default HTTPS port. A subscriber-controlled custom
    // port turns delivery into a port-scan/BEACON oracle against the target
    // host; webhook receivers conventionally live on 443.
    if (parsed.port && parsed.port !== "443") return false;
    const host = parsed.hostname.toLowerCase();
    // Block obviously non-routable / private targets. IP literals are judged
    // by the same expanded-hextet rules as DNS answers (isPrivateIp) —
    // string-prefix checks miss spellings like 0:0:0:0:0:0:0:1. Plain DNS
    // names are NOT IP literals: isPrivateIp fails closed on unparseable
    // input, which is correct for addresses but would block every hostname;
    // names are validated later against their resolved addresses.
    const isIpLiteral = host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      (isIpLiteral && isPrivateIp(host))
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------
// SSRF hardening: IP-range checks (applied to ALL resolved addresses)
// ------------------------------------------------------------------

function ipv4ToLong(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc * 256 + Number(octet)) >>> 0, 0) >>> 0;
}

function ipv4InCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split("/");
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToLong(ip) & mask) === (ipv4ToLong(range) & mask);
}

const BLOCKED_IPV4_CIDRS = [
  "0.0.0.0/8", // "this" network
  "10.0.0.0/8", // private
  "100.64.0.0/10", // CGNAT / carrier-grade NAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local (cloud metadata)
  "172.16.0.0/12", // private
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // TEST-NET-1
  "192.88.99.0/24", // 6to4 relay anycast
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // TEST-NET-2
  "203.0.113.0/24", // TEST-NET-3
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved
];

/** Expand an IPv6 address to eight zero-padded hextets, or null if unparseable. */
function expandIpv6(address: string): string[] | null {
  const lower = address.toLowerCase().split("%")[0]; // strip zone id
  const halves = lower.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(":") : []) : [];
  // Embedded IPv4 in the final group, e.g. ::ffff:127.0.0.1
  const last = tail.length ? tail : head;
  if (last.length && last[last.length - 1].includes(".")) {
    const v4 = last[last.length - 1];
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return null;
    const [a, b, c, d] = v4.split(".").map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    last[last.length - 1] = ((a << 8) | b).toString(16);
    last.push(((c << 8) | d).toString(16));
  }
  const missing = 8 - (head.length + tail.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...head, ...Array(Math.max(missing, 0)).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.padStart(4, "0"));
}

export function isPrivateIp(address: string): boolean {
  if (address.includes(":")) {
    const groups = expandIpv6(address);
    if (!groups) return true;
    const g = groups.map((x) => Number.parseInt(x, 16));
    // ::ffff:a.b.c.d — judge by the embedded IPv4 (includes the URL parser's
    // compressed hex form ::ffff:7f00:1).
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
      return isPrivateIp(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    }
    if (g.every((x) => x === 0)) return true; // :: unspecified
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1 loopback
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // 100::/64 discard
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    // 64:ff9b::/96 NAT64 well-known prefix: embedded v4 in the low 32 bits.
    if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
      return isPrivateIp(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    }
    return false;
  }
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return true; // unparseable → treat as unsafe
  return BLOCKED_IPV4_CIDRS.some((cidr) => ipv4InCidr(address, cidr));
}

/**
 * Resolve the hostname ONCE and validate every returned address.
 * Returns the selected address to connect to directly (prevents DNS
 * rebinding: the connection cannot silently re-resolve to another address).
 * `allowPrivate` is reserved for an explicit, operator-configured internal DID
 * allowlist; webhook delivery always uses the default strict mode.
 */
export async function resolvePublicAddress(
  hostname: string,
  allowPrivate = false,
): Promise<{ address: string; family: number }> {
  const results = await dns.promises.lookup(hostname, { all: true });
  if (!results.length) {
    throw new Error(`DNS resolution returned no addresses for ${hostname}`);
  }
  for (const { address } of results) {
    if (!allowPrivate && isPrivateIp(address)) {
      throw new Error(`Hostname ${hostname} resolves to a blocked (private/reserved) address`);
    }
  }
  return results[0];
}

export function signWebhookBody(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

// Audit I-2: the unused verifySignature helper was removed (recipients verify
// signatures; this service only signs).

/**
 * QT-09: stable delivery id. Indexer events carry payload.eventId
 * (`<txHash>:<logIndex>`); other callers get a content-derived id. The id
 * is fixed for the whole delivery sequence (all retries, outbox replays,
 * process restarts), so receivers can dedupe on it — previously a fresh
 * randomUUID per attempt made dedupe impossible.
 */
export function stableWebhookEventId(event: WebhookEvent): string {
  const fromPayload = event.payload?.eventId;
  if (typeof fromPayload === "string" && fromPayload.length > 0) return fromPayload;
  return createHash("sha256")
    .update(`${event.type}|${event.orgDid}|${stringifyWebhookJson(event.payload ?? {})}`)
    .digest("hex");
}

/** Build the exact delivery body once per delivery sequence (QT-09). */
export function buildDeliveryBody(event: WebhookEvent): string {
  // Audit M-9: include freshness metadata — HMAC protects integrity but not
  // replay. Recipients SHOULD reject deliveries whose timestamp is older
  // than expires_at.
  const now = Date.now();
  return stringifyWebhookJson({
    id: stableWebhookEventId(event),
    timestamp: now,
    expires_at: now + DELIVERY_TTL_MS,
    ...event,
  });
}

/**
 * QT-56: refresh replay-protection timestamps per delivery attempt while
 * keeping the stable body id. Retries that take longer than DELIVERY_TTL_MS
 * were rejected by receivers as stale even though the delivery was legitimate.
 * Returns null for a malformed body so the worker dead-letters it instead of
 * sending unsigned/unverifiable bytes.
 */
export function refreshDeliveryBody(body: string, now = Date.now()): string | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) return null;
    return JSON.stringify({
      ...record,
      timestamp: now,
      expires_at: now + DELIVERY_TTL_MS,
    });
  } catch {
    return null;
  }
}

function deliverOnce(url: string, body: string, secret?: string, signal?: AbortSignal): Promise<boolean> {
  if (!secret) {
    console.warn("Webhook delivery refused: signing secret required");
    return Promise.resolve(false);
  }
  // Already cancelled (attempt deadline or worker shutdown): never start.
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let req: ReturnType<typeof https.request> | undefined;
    let settled = false;
    // QT-56 review: cancellation must reach the socket, not just the caller's
    // Promise.race. On abort we destroy any active request and refuse to
    // create one afterwards.
    function onAbort(): void {
      req?.destroy(new Error("webhook delivery aborted"));
      finish(false);
    }
    function finish(ok: boolean): void {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    }
    (async () => {
      try {
        const parsed = new URL(url);
        // Resolve once; connect to the validated IP directly so the request
        // cannot be re-bound to a different (internal) address between the
        // SSRF check and the connection.
        const { address } = await resolvePublicAddress(parsed.hostname);
        // A pending DNS lookup cannot be aborted, so the deadline can expire
        // while it is still in flight. Once it resolves, honour the abort:
        // creating the request here would deliver a body the outbox has
        // already rescheduled and may deliver again.
        if (signal?.aborted) {
          finish(false);
          return;
        }
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
          // Pin Host to the original hostname — required for vhost routing
          // since we dial the IP directly. (Audit G-5: hostname only, never
          // the raw host:port — delivery is pinned to port 443 below.)
          host: parsed.hostname,
        };
        if (secret) {
          headers["x-webhook-signature"] = signWebhookBody(body, secret);
        }
        const request = https.request(
          {
            protocol: "https:",
            hostname: address,
            // Audit G-5: pin delivery to 443 (isPublicHttpsUrl rejects any
            // other port at subscribe time; this is the defense-in-depth
            // twin for URLs that entered via other paths).
            port: 443,
            path: `${parsed.pathname}${parsed.search}`,
            method: "POST",
            headers,
            servername: parsed.hostname, // SNI + certificate validation against original hostname
            timeout: TIMEOUT_MS,
          },
          (res) => {
            const status = res.statusCode ?? 0;
            const declaredLen = Number(res.headers["content-length"] ?? 0);
            if (status < 200 || status >= 300 || declaredLen > MAX_BODY_BYTES) {
              res.resume();
              finish(false);
              return;
            }
            let received = 0;
            let ok = true;
            res.on("data", (chunk: Buffer) => {
              received += chunk.length;
              if (received > MAX_BODY_BYTES) {
                ok = false;
                res.destroy();
              }
            });
            res.on("end", () => finish(ok));
            res.on("error", () => finish(false));
          },
        );
        req = request;
        signal?.addEventListener("abort", onAbort, { once: true });
        request.on("timeout", () => {
          request.destroy(new Error("timeout"));
        });
        request.on("error", () => finish(false));
        request.end(body);
      } catch {
        finish(false);
      }
    })();
  });
}

// ------------------------------------------------------------------
// QT-09: durable outbox (Postgres when configured)
// ------------------------------------------------------------------
// Deliveries are persisted BEFORE the first attempt and retried by a
// worker with exponential backoff until success or dead-letter — a process
// restart no longer loses them, and the stable body id lets receivers
// dedupe both retries and replays after a crash between POST and row
// deletion. Without Postgres (local dev), delivery falls back to the
// in-process bounded retry below; that path is explicitly non-durable.

export interface OutboxDb {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

const OUTBOX_MAX_ATTEMPTS = 8;
const OUTBOX_BATCH = 10;
const OUTBOX_POLL_MS = 15_000;
const OUTBOX_LEASE_MS = 30_000;
// Total time allowed for one delivery attempt. It is strictly below the lease
// so a sequential batch row cannot outlive its claim; the lease token still
// fences a slow/expired attempt because another worker may reclaim the row.
// The deadline aborts the attempt's AbortSignal so an expired attempt stops
// using the network instead of lingering behind the Promise.race. Shutdown
// cancels the same signal (see stopOutboxWorker), so the grace period never
// has to wait this deadline out.
const OUTBOX_DELIVERY_TIMEOUT_MS = 20_000;
const OUTBOX_WORKER_ID = `outbox:${process.pid}:${randomUUID()}`;

// The outbox base table and its lease columns/indexes are owned by the
// append-only schema migration (015_webhook_outbox_leases.sql). Runtime
// connections are DML-only: a missing migration fails closed on the first
// statement that needs the lease schema, and the service never self-heals DDL.

type OutboxDeliverer = (
  url: string,
  body: string,
  secret?: string,
  signal?: AbortSignal,
) => Promise<boolean>;

const defaultDeliverer: OutboxDeliverer = (url, body, secret, signal) =>
  deliverOnce(url, body, secret, signal);

function outboxBackoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** attempts, 300_000);
}

/** Enqueue one delivery; duplicate ids are ignored (idempotent producer). */
export async function enqueueWebhook(
  url: string,
  body: string,
  secret?: string,
  db: OutboxDb | null = pgPool as unknown as OutboxDb | null,
): Promise<boolean> {
  if (!db || !secret) return false;
  const id = (JSON.parse(body) as { id?: unknown }).id;
  if (typeof id !== "string" || !id) return false;
  const secretEnc = secret ? encryptSecret(secret) : "";
  // Reference the lease columns on insert as well as during processing. An
  // unmigrated existing outbox table must reject the row instead of accepting
  // work that no worker can claim.
  const res = await db.query(
    `INSERT INTO webhook_outbox (id, url, secret_enc, body, lease_owner, lease_expires_at)
     VALUES ($1,$2,$3,$4,NULL,NULL)
     ON CONFLICT (id) DO NOTHING`,
    [id, url, secretEnc, body],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Process one batch of due outbox rows. Returns deliveries succeeded. */
async function deliverWithTimeout(
  deliver: OutboxDeliverer,
  url: string,
  body: string,
  secret: string,
  cancel?: AbortSignal,
): Promise<boolean> {
  if (cancel?.aborted) return false;
  // QT-56 review: the deadline and worker shutdown both abort this controller
  // so the deliverer can destroy its socket and skip request creation.
  const attempt = new AbortController();
  let onCancel: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      deliver(url, body, secret, attempt.signal).catch(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          attempt.abort();
          resolve(false);
        }, OUTBOX_DELIVERY_TIMEOUT_MS);
        timer.unref?.();
      }),
      // Shutdown settles the attempt immediately instead of waiting out the
      // 20s deadline (longer than the shutdown budget): the signal tears down
      // any socket, and deliverOnce ignores a pending DNS lookup that finishes
      // later.
      new Promise<boolean>((resolve) => {
        if (!cancel) return;
        onCancel = () => {
          attempt.abort();
          resolve(false);
        };
        cancel.addEventListener("abort", onCancel, { once: true });
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel && onCancel) cancel.removeEventListener("abort", onCancel);
  }
}

export async function processOutboxOnce(
  db: OutboxDb | null = pgPool as unknown as OutboxDb | null,
  deliver: OutboxDeliverer = defaultDeliverer,
  cancel?: AbortSignal,
): Promise<number> {
  if (!db) return 0;
  let delivered = 0;
  // Claim ONE row per transaction/delivery, so each row gets a fresh lease
  // and its own unique token. The token fences completion/release updates:
  // an expired attempt cannot delete or release a newer worker's claim.
  for (let processed = 0; processed < OUTBOX_BATCH; processed += 1) {
    // Shutdown/abort: stop claiming new work. The in-flight attempt has
    // already been cancelled through the same signal.
    if (cancel?.aborted) break;
    const claimToken = `${OUTBOX_WORKER_ID}:${randomUUID()}`;
    const { rows } = await db.query(
      `WITH due AS (
         SELECT id FROM webhook_outbox
         WHERE (status = 'pending' AND next_attempt_at <= now())
            OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= now())
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE webhook_outbox AS w
       SET status = 'processing',
           lease_owner = $1,
           lease_expires_at = now() + ($2::text || ' milliseconds')::interval
       FROM due
       WHERE w.id = due.id
       RETURNING w.id, w.url, w.secret_enc, w.body, w.attempts`,
      [claimToken, OUTBOX_LEASE_MS],
    );
    const row = rows[0];
    if (!row) break;
    const id = String(row.id);
    const url = String(row.url);
    const body = String(row.body);
    const attempts = Number(row.attempts ?? 0);
    let secret: string | undefined;
    try {
      secret = row.secret_enc ? decryptSecret(String(row.secret_enc)) : undefined;
    } catch {
      secret = undefined;
    }
    const attemptBody = refreshDeliveryBody(body);
    const failureReason = !secret
      ? "missing signing secret"
      : attemptBody === null
        ? "invalid delivery body"
        : "delivery failed";
    let ok = false;
    if (attemptBody && secret) {
      ok = await deliverWithTimeout(deliver, url, attemptBody, secret, cancel);
    }
    if (ok) {
      const res = await db.query(
        "DELETE FROM webhook_outbox WHERE id = $1 AND lease_owner = $2",
        [id, claimToken],
      );
      if ((res.rowCount ?? 0) > 0) delivered += 1;
    } else if (failureReason !== "delivery failed" || attempts + 1 >= OUTBOX_MAX_ATTEMPTS) {
      const res = await db.query(
        `UPDATE webhook_outbox
         SET status = 'dead', attempts = attempts + 1, last_error = $2,
             lease_owner = NULL, lease_expires_at = NULL
         WHERE id = $1 AND lease_owner = $3`,
        [id, failureReason, claimToken],
      );
      if ((res.rowCount ?? 0) > 0) {
        console.warn("Webhook delivery dead-lettered after", attempts + 1, "attempts:", url, id, failureReason);
      }
    } else {
      await db.query(
        `UPDATE webhook_outbox
         SET status = 'pending', attempts = attempts + 1,
             next_attempt_at = now() + ($2::text || ' milliseconds')::interval,
             last_error = $3, lease_owner = NULL, lease_expires_at = NULL
         WHERE id = $1 AND lease_owner = $4`,
        [id, outboxBackoffMs(attempts), failureReason, claimToken],
      );
      // QT-56 review: do NOT end the cycle here. The failed row is already
      // scheduled for its backoff and is no longer due, so continuing lets
      // unrelated due deliveries proceed instead of waiting a poll interval.
    }
  }
  // QT-56 review: always reload the persisted dead-letter count so the gauge
  // reports an existing backlog after a restart (or an operator requeue), not
  // only when this process dead-letters a new row. Best-effort: delivery
  // state has already been persisted.
  try {
    const count = await db.query("SELECT COUNT(*)::int AS count FROM webhook_outbox WHERE status = 'dead'");
    setWebhookDeadLetterCount(Number(count.rows[0]?.count ?? 0));
  } catch {
    // Metrics must never fail a delivery cycle.
  }
  return delivered;
}

export interface DeadLetterSummary {
  id: string;
  url: string;
  attempts: number;
  lastError: string | null;
  createdAt: string | null;
}

/** QT-56: operator-visible dead-letter listing (no body or secret exposed). */
export async function listDeadLetters(
  db: OutboxDb | null = pgPool as unknown as OutboxDb | null,
  limit = 100,
): Promise<DeadLetterSummary[]> {
  if (!db) return [];
  const safeLimit = Math.min(500, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 100));
  const { rows } = await db.query(
    `SELECT id, url, attempts, last_error, created_at FROM webhook_outbox
     WHERE status = 'dead' ORDER BY created_at DESC LIMIT $1`,
    [safeLimit],
  );
  return rows.map((row) => ({
    id: String(row.id),
    url: String(row.url),
    attempts: Number(row.attempts ?? 0),
    lastError: typeof row.last_error === "string" ? row.last_error : null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : typeof row.created_at === "string"
          ? row.created_at
          : null,
  }));
}

let outboxTimer: NodeJS.Timeout | null = null;
let outboxProcessing = false;
let outboxActive: Promise<void> | null = null;
// QT-56 review: shutdown barrier + cancellation. Once stopOutboxWorker runs,
// no interval/cycle may start again (a delivery that lands during SIGTERM must
// not restart the worker against a closing pool), and the in-flight claim loop
// and HTTP attempt are cancelled through this controller instead of being
// drained inside the shutdown grace period. Reset only by an explicit boot
// reset in startOutboxWorker.
let outboxStopping = false;
let outboxAbort = new AbortController();

function runOutboxCycle(): void {
  if (outboxStopping || outboxProcessing) return;
  outboxProcessing = true;
  outboxActive = processOutboxOnce(undefined, defaultDeliverer, outboxAbort.signal)
    .then(() => undefined)
    .catch((err) => console.warn("Webhook outbox processing failed:", err))
    .finally(() => {
      outboxProcessing = false;
      outboxActive = null;
    });
}

/** Start the background outbox worker (idempotent; no-op without Postgres). */
export function startOutboxWorker(options: { resetStopping?: boolean } = {}): void {
  if (options.resetStopping) {
    // Explicit boot reset (server start): allow the worker to run again with
    // a fresh cancellation signal.
    outboxStopping = false;
    if (outboxAbort.signal.aborted) outboxAbort = new AbortController();
  }
  if (outboxStopping || !pgPool || outboxTimer) return;
  outboxTimer = setInterval(runOutboxCycle, OUTBOX_POLL_MS);
  outboxTimer.unref?.();
  // QT-56: process pending/expired-lease rows immediately on boot, not after
  // the first 15s interval, so restart recovery does not add another delay.
  runOutboxCycle();
}

export async function stopOutboxWorker(): Promise<void> {
  // Set the barrier before awaiting anything: deliverWebhook() wakes the
  // worker after enqueueing (wakeOutboxWorker), and that must become a no-op
  // the moment shutdown begins.
  outboxStopping = true;
  const active = outboxActive;
  if (outboxTimer) {
    clearInterval(outboxTimer);
    outboxTimer = null;
  }
  // Cancel the in-flight delivery attempt as well as further claims. The
  // attempt deadline (20s) outlives the default 10s shutdown budget, so
  // waiting for it could force-exit before the pool cleanup runs and leave
  // the row leased; aborting reschedules it for the next start instead.
  outboxAbort.abort();
  // Drain the in-flight cycle before the caller closes Postgres; otherwise its
  // final lease update would race the pool shutdown and could be lost.
  if (active) await active.catch(() => undefined);
}

/** Wake the worker after an enqueue without bypassing shutdown. */
function wakeOutboxWorker(): void {
  if (outboxStopping) return;
  startOutboxWorker();
  runOutboxCycle();
}

export async function deliverWebhook(url: string, event: WebhookEvent, secret?: string): Promise<boolean> {
  if (!isPublicHttpsUrl(url)) {
    console.warn(`Webhook delivery blocked: non-HTTPS or private URL (${url})`);
    return false;
  }
  if (!secret) {
    console.warn("Webhook delivery refused: signing secret required");
    return false;
  }
  const body = buildDeliveryBody(event);
  if (pgPool) {
    // Durable path: persist first, attempt within the worker immediately
    // (fire-and-forget wake), retries survive restarts.
    try {
      const enqueued = await enqueueWebhook(url, body, secret);
      wakeOutboxWorker();
      return enqueued;
    } catch (err) {
      // This also covers a missing migration 015: the row was not persisted,
      // so the inline retry below is explicitly non-durable and cannot produce
      // a dead letter. Apply migration 015 before relying on durable delivery.
      console.warn("Webhook outbox enqueue failed; falling back to inline delivery:", err);
    }
  }
  // In-process fallback (no Postgres configured — local dev): bounded
  // retries with a stable id and fresh timestamps/signatures per attempt.
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const attemptBody = refreshDeliveryBody(body);
    if (attemptBody && (await deliverOnce(url, attemptBody, secret))) return true;
    if (attempt < MAX_ATTEMPTS - 1) {
      const jitter = Math.random() * 250;
      const delay = Math.min(BASE_BACKOFF_MS * 2 ** attempt + jitter, MAX_BACKOFF_MS);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  console.warn(`Webhook delivery failed after ${MAX_ATTEMPTS} attempts: ${url}`);
  return false;
}

/**
 * Resolver for dynamically-subscribed webhook endpoints (Redis-backed
 * subscriptions created via POST /v1/webhooks/subscribe).
 *
 * Audit B-4: subscriptions were stored but never consulted — delivery only
 * ever used the static QTRUST_WEBHOOKS environment list.
 */
export interface StoredSubscriber {
  url: string;
  secret?: string;
}
/**
 * `orgDid` is the organisation the event belongs to, so a resolver can keep
 * dynamic subscriptions to that organisation's own endpoints.
 */
export type SubscriberResolver = (eventType: string, orgDid?: string) => Promise<StoredSubscriber[]>;

let subscriberResolver: SubscriberResolver | null = null;

/**
 * S-7 fix: static QTRUST_WEBHOOKS receivers now get HMAC-signed deliveries.
 *
 * The static list had no per-endpoint secret, so those receivers previously
 * got unsigned deliveries and could not authenticate origin. Operators who
 * need origin verification set QTRUST_STATIC_WEBHOOK_SECRET (>= 16 chars);
 * every static endpoint then receives the same x-webhook-signature header as
 * per-subscriber endpoints. Without it, unsigned static deliveries are refused;
 * a warning is logged once per process so the gap is visible in ops logs.
 */
let staticSecretWarned = false;
export function staticWebhookSecret(): string | undefined {
  const secret = process.env.QTRUST_STATIC_WEBHOOK_SECRET?.trim();
  if (secret && secret.length >= 16) return secret;
  if (secret) {
    console.warn(
      "QTRUST_STATIC_WEBHOOK_SECRET is set but shorter than 16 chars; ignoring it for webhook signing",
    );
    return undefined;
  }
  if (!staticSecretWarned) {
    staticSecretWarned = true;
    console.warn(
      "QTRUST_STATIC_WEBHOOK_SECRET is not configured; unsigned static webhook deliveries are refused",
    );
  }
  return undefined;
}

export function setSubscriberResolver(resolver: SubscriberResolver | null): void {
  subscriberResolver = resolver;
}

async function resolveSubscribers(eventType: string, orgDid?: string): Promise<StoredSubscriber[]> {
  if (!subscriberResolver) return [];
  try {
    return await subscriberResolver(eventType, orgDid);
  } catch (err) {
    console.warn("Webhook subscriber lookup failed:", err);
    return [];
  }
}

/**
 * Fan out one event to every statically configured endpoint and to the
 * subscriptions belonging to the event's organisation.
 */
export async function fanOut(orgDid: string, type: string, payload: Record<string, unknown>): Promise<void> {
  const staticUrls = (process.env.QTRUST_WEBHOOKS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((url) => ({ url, secret: staticWebhookSecret() }));

  const subscribed = await resolveSubscribers(type, orgDid);

  // Merge both sources, deduping by URL so a target registered twice is not
  // notified twice for one event.
  const byUrl = new Map<string, { url: string; secret?: string }>();
  for (const entry of [...staticUrls, ...subscribed]) {
    const existing = byUrl.get(entry.url);
    if (!existing || (!existing.secret && entry.secret)) {
      byUrl.set(entry.url, entry);
    }
  }
  if (byUrl.size === 0) return;

  const event: WebhookEvent = { type, orgDid, payload };
  await Promise.all(
    Array.from(byUrl.values()).map(({ url, secret }) => deliverWebhook(url, event, secret))
  );
}
