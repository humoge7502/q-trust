/**
 * Sentry error tracking for the Q-Trust backend.
 *
 * Enabled ONLY when QTRUST_SENTRY_DSN is configured; otherwise every call
 * is a no-op so local/dev/test environments stay completely silent and
 * dependency-free at runtime (no network, no timers).
 */
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import * as Sentry from "@sentry/node";
import { redactSensitiveText } from "./error-handler.js";

let initialized = false;

type SentryEventLike = {
  request?: { headers?: Record<string, string>; data?: unknown };
  [key: string]: unknown;
};

const SENSITIVE_HEADERS = new Set([
  "x-api-key",
  "authorization",
  "cookie",
  "x-qtrust-api-key",
  "x-qtrust-session",
]);
// QT-36: the old global /0x[0-9a-f]{64}/ scrub redacted EVERY 32-byte hex
// (tx hashes, asset IDs, manifest digests), destroying the forensic value
// of Sentry events. Scrub by FIELD NAME instead — secret-looking keys and
// known credential headers/bodies — and leave hashes intact.
const SENSITIVE_KEY = /(pass|secret|token|credential|api[-_]?key|private[-_]?key|authorization|cookie|signature)/i;

const scrub = (value: unknown, depth = 0): unknown => {
  if (depth > 8) return "[depth-limit]";
  // QT-68: free-form strings (exception messages, breadcrumbs, extras) can
  // carry RPC provider URLs with API keys.
  if (typeof value === "string") return redactSensitiveText(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SENSITIVE_HEADERS.has(k.toLowerCase()) || SENSITIVE_KEY.test(k)
          ? "[redacted]"
          : scrub(v, depth + 1),
      ]),
    );
  }
  return value;
};

/**
 * QT-68: apply the event scrubber without requiring a live Sentry client so
 * the redaction policy can be unit-tested.
 */
export function sanitizeSentryEvent(event: SentryEventLike): SentryEventLike {
  if (event.request?.headers) {
    for (const header of Object.keys(event.request.headers)) {
      if (SENSITIVE_HEADERS.has(header.toLowerCase())) {
        event.request.headers[header] = "[redacted]";
      }
    }
  }
  // Request bodies may contain signed payloads or relayer secrets —
  // never capture them.
  if (event.request?.data) {
    event.request.data = "[redacted]";
  }
  return scrub(event) as SentryEventLike;
}

/** Release identifier from backend/package.json ("qtrust-backend@x.y.z"). */
function release(): string | undefined {
  try {
    // Resolves to backend/package.json both via tsx (src/) and node (dist/).
    const pkgUrl = new URL("../../package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(pkgUrl, "utf8")) as { name?: string; version?: string };
    return pkg.name && pkg.version ? `${pkg.name}@${pkg.version}` : pkg.version;
  } catch {
    return undefined;
  }
}

/** Initialise Sentry if (and only if) QTRUST_SENTRY_DSN is set. Idempotent. */
export function initSentry(): void {
  const dsn = process.env.QTRUST_SENTRY_DSN;
  if (!dsn || initialized) return;
  initialized = true;

  Sentry.init({
    dsn,
    release: release(),
    tracesSampleRate: 0.1,
    sendDefaultPii: false,
    beforeSend(event) {
      return sanitizeSentryEvent(
        event as unknown as SentryEventLike,
      ) as unknown as typeof event;
    },
  });
}

/** Capture route errors via the Fastify onError hook. No-op without a DSN. */
export function registerSentryHooks(server: FastifyInstance): void {
  server.addHook("onError", async (request, _reply, error) => {
    if (!initialized) return;
    // QT-36: client errors (4xx) are expected traffic, not exceptions —
    // capturing them floods Sentry and hides real 5xx faults.
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) return;
    // QT-68: tag with the request id (and route pattern) so the sanitized
    // telemetry can still be correlated with the generic API error response.
    Sentry.captureException(error, {
      tags: { request_id: String(request.id) },
      extra: { method: request.method, route: request.routeOptions?.url ?? null },
    });
  });
}
