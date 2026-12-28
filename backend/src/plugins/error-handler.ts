import type { FastifyInstance } from "fastify";
import { STATUS_CODES } from "node:http";

/**
 * QT-68: central place for keeping internal error details out of API
 * responses and telemetry.
 *
 * Provider/RPC client libraries routinely put the full endpoint URL (including
 * API keys) and other internal details in `Error.message`. Those messages must
 * never be echoed to callers and must be redacted before they reach logs or
 * Sentry.
 */

const CREDENTIAL_SCHEME = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
// Any URL-ish scheme (http, https, postgres, redis, ws, ...) is removed
// entirely: the host/path may identify internal infrastructure and the path or
// query may contain a provider key.
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>\])]+/gi;
const SENSITIVE_PARAM =
  /(?<![A-Za-z0-9])(api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|token|secret|signature|auth|password|passwd|private[-_]?key|key)=([^&#\s"'<>]+)/gi;
const SENSITIVE_HEADER =
  /\b(x-api-key|x-qtrust-api-key|authorization|cookie)\s*[:=]\s*[^\s,;]+/gi;
const SECRET_ENV_NAME =
  /(secret|token|password|passwd|pepper|passphrase|private_key|api_key|api_keys|apikey|credential|deployer|relayer|master_key|provider_key)/i;

/**
 * Collect configured secret values (and the key portions of comma-separated
 * API-key lists) so a bare secret echoed in an error message or stack is still
 * redacted, even when it is not part of a URL/key=value pattern.
 */
export function configuredSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length >= 6) values.add(trimmed);
  };
  for (const [name, value] of Object.entries(env)) {
    if (!value || !SECRET_ENV_NAME.test(name)) continue;
    add(value);
    if (/API_KEYS?$/i.test(name)) {
      for (const entry of value.split(",")) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        add(trimmed);
        const eq = trimmed.indexOf("=");
        if (eq > 0) add(trimmed.slice(0, eq));
      }
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** Strip URLs, credentials and key/value secrets from free-form error text. */
export function redactSensitiveText(input: string): string {
  let out = input
    .replace(CREDENTIAL_SCHEME, "$1 [redacted]")
    .replace(URL_PATTERN, "[url]")
    .replace(SENSITIVE_PARAM, (_match, name: string) => `${name}=[redacted]`)
    .replace(SENSITIVE_HEADER, "$1: [redacted]");
  for (const secret of configuredSecretValues()) {
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

/**
 * Pino `err` serializer and safe log record builder.
 *
 * By default Pino serializes the raw `message` and `stack`, so a provider URL
 * inside an exception would land in the log pipeline. Every `{ err }` log
 * call in the API goes through this serializer.
 */
export interface SanitizedErrorLog {
  [key: string]: unknown;
  type: string;
  message: string;
  stack: string;
}

export function sanitizeErrorForLog(error: unknown, depth = 0): SanitizedErrorLog {
  if (depth > 3) return { type: "Error", message: "[truncated]", stack: "" };
  if (typeof error === "string") {
    return { type: "Error", message: redactSensitiveText(error), stack: "" };
  }
  if (!error || typeof error !== "object") {
    return { type: "NonError", message: redactSensitiveText(String(error)), stack: "" };
  }
  const source = error as {
    name?: unknown;
    message?: unknown;
    stack?: unknown;
    code?: unknown;
    statusCode?: unknown;
    cause?: unknown;
  };
  const out: SanitizedErrorLog = {
    type: typeof source.name === "string" ? source.name : "Error",
    message: typeof source.message === "string" ? redactSensitiveText(source.message) : "",
    stack: typeof source.stack === "string" ? redactSensitiveText(source.stack) : "",
  };
  if (typeof source.code === "string") out.code = redactSensitiveText(source.code);
  else if (typeof source.code === "number") out.code = source.code;
  if (typeof source.statusCode === "number") out.statusCode = source.statusCode;
  if (source.cause !== undefined && source.cause !== error) {
    out.cause = sanitizeErrorForLog(source.cause, depth + 1);
  }
  return out;
}

/**
 * QT-68: one error handler for the whole API.
 *
 * 4xx errors keep Fastify's existing typed serialization (validation errors
 * and route-level domain errors depend on it). Every 5xx becomes a generic
 * body with the request id for correlation; the raw exception is never
 * returned to the caller, and only sanitized metadata is logged.
 */
export function registerErrorHandler(server: FastifyInstance): void {
  server.setErrorHandler((error, request, reply) => {
    const rawStatus = (error as { statusCode?: unknown }).statusCode;
    const statusCode =
      typeof rawStatus === "number" && rawStatus >= 400 && rawStatus <= 599
        ? Math.trunc(rawStatus)
        : 500;

    if (statusCode < 500) {
      const source = error as { message?: unknown; code?: unknown };
      const message =
        typeof source.message === "string" && source.message.length > 0
          ? redactSensitiveText(source.message)
          : STATUS_CODES[statusCode] ?? "Request failed";
      return reply.status(statusCode).send({
        statusCode,
        error: STATUS_CODES[statusCode] ?? "Error",
        message,
        ...(typeof source.code === "string" ? { code: source.code } : {}),
      });
    }

    const requestId = String(request.id);
    request.log.error(
      {
        ...sanitizeErrorForLog(error),
        requestId,
        method: request.method,
        route: request.routeOptions?.url ?? null,
      },
      "Unhandled request error",
    );
    return reply.status(statusCode).send({
      error: "Internal server error",
      code: "internal_error",
      requestId,
    });
  });
}
