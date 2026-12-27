import type { FastifyInstance } from "fastify";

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

/** Strip URLs, credentials and key/value secrets from free-form error text. */
export function redactSensitiveText(input: string): string {
  return input
    .replace(CREDENTIAL_SCHEME, "$1 [redacted]")
    .replace(URL_PATTERN, "[url]")
    .replace(SENSITIVE_PARAM, (_match, name: string) => `${name}=[redacted]`)
    .replace(SENSITIVE_HEADER, "$1: [redacted]");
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
      return reply.status(statusCode).send(error);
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
