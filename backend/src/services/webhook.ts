/**
 * Webhook delivery service with hardening:
 *  - HTTPS-only URLs (no localhost/private IP exfiltration)
 *  - Strict timeout + response size caps
 *  - Bounded retries with exponential backoff + jitter
 *  - Fan-out to all registered webhooks for an org
 */
import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as dns from "node:dns";
import * as https from "node:https";
import type { ClientRequest } from "node:http";
import { pool as pgPool } from "./indexer.js";
import {
  decryptIdentityBoundSecret,
  decryptLegacySecret,
  encryptIdentityBoundSecret,
  encryptionConfigured,
  isIdentityBoundSecret,
} from "./secret-box.js";
import {
  legacyWebhookOutboxSecretAad,
  webhookOutboxSecretAad,
} from "./webhook-secret-identity.js";
import { stringifyWebhookJson } from "./webhook-serialization.js";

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

function safeChallengeEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * QT-83: prove that the caller controls a registered HTTPS destination.
 *
 * This uses the same pinned-DNS HTTPS transport as webhook delivery: resolve
 * once, reject private/reserved answers, then connect to the validated IP with
 * SNI/Host bound to the original hostname. The per-request capability must be
 * echoed in the response header or a tiny JSON body.
 */
export async function verifyWebhookDestination(url: string): Promise<boolean> {
  if (!isPublicHttpsUrl(url)) return false;
  const challenge = randomBytes(24).toString("base64url");
  const body = JSON.stringify({
    type: "qtrust.webhook.verification",
    challenge,
  });
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return await new Promise<boolean>((resolve) => {
    // QT-83: one overall deadline covers DNS resolution and the HTTPS
    // exchange; the socket timeout option only detects inactivity and would
    // let a slow-drip receiver hold the subscribe request open indefinitely.
    let settled = false;
    let activeRequest: ClientRequest | null = null;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(value);
    };
    const deadline = setTimeout(() => {
      if (settled) return;
      settled = true;
      activeRequest?.destroy(new Error("Webhook destination verification timed out"));
      resolve(false);
    }, TIMEOUT_MS);
    deadline.unref?.();
    void (async () => {
      try {
        const { address } = await resolvePublicAddress(parsed.hostname);
        if (settled) return;
        activeRequest = https.request(
          {
            protocol: "https:",
            hostname: address,
            port: 443,
            path: `${parsed.pathname}${parsed.search}`,
            method: "POST",
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              "x-qtrust-webhook-challenge": challenge,
              host: parsed.hostname,
            },
            servername: parsed.hostname,
            timeout: TIMEOUT_MS,
          },
          (res) => {
            res.on("error", () => finish(false));
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              res.destroy();
              finish(false);
              return;
            }
            const rawHeader = res.headers["x-qtrust-webhook-challenge"];
            const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
            if (typeof header === "string" && safeChallengeEqual(header.trim(), challenge)) {
              res.destroy();
              finish(true);
              return;
            }
            const declared = Number(res.headers["content-length"] ?? 0);
            if (declared > 4096) {
              res.destroy();
              finish(false);
              return;
            }
            let received = 0;
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => {
              received += chunk.length;
              if (received > 4096) {
                res.destroy();
                finish(false);
                return;
              }
              chunks.push(chunk);
            });
            res.on("end", () => {
              try {
                const parsedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                  challenge?: unknown;
                };
                finish(
                  typeof parsedBody.challenge === "string" &&
                    safeChallengeEqual(parsedBody.challenge, challenge),
                );
              } catch {
                finish(false);
              }
            });
          },
        );
        activeRequest.on("timeout", () =>
          activeRequest?.destroy(new Error("Webhook destination verification timed out")),
        );
        activeRequest.on("error", () => finish(false));
        activeRequest.end(body);
      } catch {
        finish(false);
      }
    })();
  });
}

function signPayload(body: string, secret: string): string {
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

function deliverOnce(url: string, body: string, secret?: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    (async () => {
      try {
        const parsed = new URL(url);
        // Resolve once; connect to the validated IP directly so the request
        // cannot be re-bound to a different (internal) address between the
        // SSRF check and the connection.
        const { address } = await resolvePublicAddress(parsed.hostname);
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
          // Pin Host to the original hostname — required for vhost routing
          // since we dial the IP directly. (Audit G-5: hostname only, never
          // the raw host:port — delivery is pinned to port 443 below.)
          host: parsed.hostname,
        };
        if (secret) {
          headers["x-webhook-signature"] = signPayload(body, secret);
        }
        const req = https.request(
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
              res.destroy();
              resolve(false);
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
            res.on("end", () => resolve(ok));
            res.on("error", () => resolve(false));
          },
        );
        req.on("timeout", () => {
          req.destroy(new Error("timeout"));
        });
        req.on("error", () => resolve(false));
        req.end(body);
      } catch {
        resolve(false);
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

const OUTBOX_DDL = `CREATE TABLE IF NOT EXISTS webhook_outbox (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret_enc TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_outbox_due ON webhook_outbox (status, next_attempt_at);`;

let outboxSchemaReady: Promise<void> | null = null;
let outboxSchemaDb: OutboxDb | null = null;
function ensureOutboxSchema(db: OutboxDb): Promise<void> {
  if (outboxSchemaDb !== db) {
    outboxSchemaDb = db;
    outboxSchemaReady = null;
  }
  outboxSchemaReady ??= db.query(OUTBOX_DDL).then(() => undefined).catch((err) => {
    outboxSchemaReady = null;
    throw err;
  });
  return outboxSchemaReady;
}

type OutboxDeliverer = (url: string, body: string, secret?: string) => Promise<boolean>;

const defaultDeliverer: OutboxDeliverer = (url, body, secret) => deliverOnce(url, body, secret);

function outboxBackoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** attempts, 300_000);
}

function outboxTenantFromBody(body: string): string {
  try {
    const parsedBody = JSON.parse(body) as { orgDid?: unknown };
    return typeof parsedBody.orgDid === "string" ? parsedBody.orgDid : "";
  } catch {
    return "";
  }
}

/** Enqueue one delivery; duplicate ids are ignored (idempotent producer). */
export async function enqueueWebhook(
  url: string,
  body: string,
  secret?: string,
  db: OutboxDb | null = pgPool as unknown as OutboxDb | null,
): Promise<boolean> {
  if (!db) return false;
  await ensureOutboxSchema(db);
  const parsedBody = JSON.parse(body) as { id?: unknown; orgDid?: unknown };
  const id = parsedBody.id;
  if (typeof id !== "string" || !id) return false;
  const orgDid = typeof parsedBody.orgDid === "string" ? parsedBody.orgDid : "";
  const secretEnc = secret
    ? encryptIdentityBoundSecret(
        secret,
        webhookOutboxSecretAad({ orgDid, deliveryId: id, url }),
      )
    : "";
  const res = await db.query(
    `INSERT INTO webhook_outbox (id, url, secret_enc, body) VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO NOTHING`,
    [id, url, secretEnc, body],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Process one batch of due outbox rows. Returns deliveries succeeded. */
export async function processOutboxOnce(
  db: OutboxDb | null = pgPool as unknown as OutboxDb | null,
  deliver: OutboxDeliverer = defaultDeliverer,
): Promise<number> {
  if (!db) return 0;
  await ensureOutboxSchema(db);
  const { rows } = await db.query(
    `SELECT id, url, secret_enc, body, attempts FROM webhook_outbox
     WHERE status = 'pending' AND next_attempt_at <= now()
     ORDER BY created_at ASC LIMIT $1`,
    [OUTBOX_BATCH],
  );
  let delivered = 0;
  for (const row of rows) {
    const id = String(row.id);
    const url = String(row.url);
    const body = String(row.body);
    const attempts = Number(row.attempts ?? 0);
    let secret: string | undefined;
    let decryptError: string | null = null;
    const stored = row.secret_enc ? String(row.secret_enc) : "";
    if (stored) {
      try {
        if (isIdentityBoundSecret(stored)) {
          secret = decryptIdentityBoundSecret(
            stored,
            webhookOutboxSecretAad({
              orgDid: outboxTenantFromBody(body),
              deliveryId: id,
              url,
            }),
          );
        } else if (stored.startsWith("enc.")) {
          if (process.env.QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT === "1") {
            // Explicit, operator-gated migration window for rows written
            // before identity binding: v1 had no AAD and the earlier outbox v2
            // AAD covered only the URL. Outside this window non-v3 ciphertext
            // fails closed instead of being relocated into a new row.
            secret = decryptLegacySecret(stored, legacyWebhookOutboxSecretAad(url));
          } else {
            throw new Error(
              "legacy webhook outbox ciphertext requires QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT=1 migration window",
            );
          }
        } else if (!encryptionConfigured() && process.env.NODE_ENV !== "production") {
          // Dev-only plaintext fallback matching encryptIdentityBoundSecret;
          // once a key is configured, plaintext stored secrets fail closed.
          secret = stored;
        } else {
          throw new Error(
            "Cannot decrypt webhook secret: identity-bound enc.v3 ciphertext required",
          );
        }
      } catch (err) {
        decryptError = err instanceof Error ? err.message : "webhook secret decryption failed";
      }
    }
    if (decryptError) {
      // Never deliver a stored-secret row unsigned: a 2xx would delete it and
      // lose the subscription secret. Retain with backoff (and eventually
      // dead-letter) with the decryption error recorded.
      if (attempts + 1 >= OUTBOX_MAX_ATTEMPTS) {
        await db.query(
          "UPDATE webhook_outbox SET status = 'dead', attempts = attempts + 1, last_error = $2 WHERE id = $1",
          [id, decryptError],
        );
        console.warn(`Webhook delivery dead-lettered after ${attempts + 1} attempts: ${url} (${id})`);
      } else {
        await db.query(
          "UPDATE webhook_outbox SET attempts = attempts + 1, next_attempt_at = now() + ($2::text || ' milliseconds')::interval, last_error = $3 WHERE id = $1",
          [id, outboxBackoffMs(attempts), decryptError],
        );
      }
      continue;
    }
    let ok = false;
    try {
      ok = await deliver(url, body, secret);
    } catch {
      ok = false;
    }
    if (ok) {
      await db.query("DELETE FROM webhook_outbox WHERE id = $1", [id]);
      delivered += 1;
    } else if (attempts + 1 >= OUTBOX_MAX_ATTEMPTS) {
      await db.query(
        "UPDATE webhook_outbox SET status = 'dead', attempts = attempts + 1, last_error = 'delivery failed' WHERE id = $1",
        [id],
      );
      console.warn(`Webhook delivery dead-lettered after ${attempts + 1} attempts: ${url} (${id})`);
    } else {
      await db.query(
        "UPDATE webhook_outbox SET attempts = attempts + 1, next_attempt_at = now() + ($2::text || ' milliseconds')::interval, last_error = 'delivery failed' WHERE id = $1",
        [id, outboxBackoffMs(attempts)],
      );
    }
  }
  return delivered;
}

/**
 * Explicit operator migration for outbox rows written before identity binding:
 * re-encrypt legacy v1/v2 ciphertext as tenant+delivery-bound v3. Undecryptable
 * rows are counted and left untouched. The conditional update avoids clobbering
 * a concurrent worker's replacement.
 */
export async function migrateLegacyOutboxSecrets(
  db: OutboxDb | null = pgPool as unknown as OutboxDb | null,
): Promise<{ migrated: number; skipped: number }> {
  if (!db) return { migrated: 0, skipped: 0 };
  await ensureOutboxSchema(db);
  const { rows } = await db.query(
    "SELECT id, url, secret_enc, body FROM webhook_outbox WHERE secret_enc <> ''",
  );
  let migrated = 0;
  let skipped = 0;
  const keyConfigured = encryptionConfigured();
  for (const row of rows) {
    const id = String(row.id);
    const url = String(row.url);
    const stored = String(row.secret_enc);
    if (!stored || isIdentityBoundSecret(stored)) continue;
    // A plaintext fallback row (no key at write time) would decrypt and
    // "re-encrypt" to the same plaintext without a configured key and be
    // counted as migrated. Require a key and only count rows that actually
    // receive identity-bound v3 ciphertext.
    if (!keyConfigured) {
      skipped += 1;
      continue;
    }
    try {
      const secret = decryptLegacySecret(stored, legacyWebhookOutboxSecretAad(url));
      const next = encryptIdentityBoundSecret(
        secret,
        webhookOutboxSecretAad({
          orgDid: outboxTenantFromBody(String(row.body)),
          deliveryId: id,
          url,
        }),
      );
      if (!isIdentityBoundSecret(next)) {
        skipped += 1;
        continue;
      }
      const result = await db.query(
        "UPDATE webhook_outbox SET secret_enc = $2 WHERE id = $1 AND secret_enc = $3",
        [id, next, stored],
      );
      if ((result.rowCount ?? 0) > 0) migrated += 1;
    } catch {
      skipped += 1;
    }
  }
  return { migrated, skipped };
}

let outboxTimer: NodeJS.Timeout | null = null;
let outboxProcessing = false;

/** Start the background outbox worker (idempotent; no-op without Postgres). */
export function startOutboxWorker(): void {
  if (!pgPool || outboxTimer) return;
  outboxTimer = setInterval(() => {
    if (outboxProcessing) return;
    outboxProcessing = true;
    void processOutboxOnce()
      .catch((err) => console.warn("Webhook outbox processing failed:", err))
      .finally(() => {
        outboxProcessing = false;
      });
  }, OUTBOX_POLL_MS);
  outboxTimer.unref?.();
}

export async function deliverWebhook(url: string, event: WebhookEvent, secret?: string): Promise<boolean> {
  if (!isPublicHttpsUrl(url)) {
    console.warn(`Webhook delivery blocked: non-HTTPS or private URL (${url})`);
    return false;
  }
  const body = buildDeliveryBody(event);
  if (pgPool) {
    // Durable path: persist first, attempt within the worker immediately
    // (fire-and-forget wake), retries survive restarts.
    try {
      const enqueued = await enqueueWebhook(url, body, secret);
      startOutboxWorker();
      void processOutboxOnce().catch(() => undefined);
      return enqueued;
    } catch (err) {
      console.warn("Webhook outbox enqueue failed; falling back to inline delivery:", err);
    }
  }
  // In-process fallback (no Postgres configured — local dev): bounded
  // retries with the SAME body/id across attempts.
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (await deliverOnce(url, body, secret)) return true;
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
 * per-subscriber endpoints. Without it, deliveries stay unsigned but a
 * warning is logged once per process so the gap is visible in ops logs.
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
      "QTRUST_WEBHOOKS deliveries are UNSIGNED; set QTRUST_STATIC_WEBHOOK_SECRET to enable HMAC signing",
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
