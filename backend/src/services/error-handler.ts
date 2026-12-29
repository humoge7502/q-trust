import { STATUS_CODES } from "node:http";
import type { FastifyInstance } from "fastify";
import { redactSensitiveText, sanitizeErrorForLog } from "./error-sanitizer.js";

/**
 * One API error boundary: keep Fastify's 4xx validation/auth contract, but
 * replace uncaught 5xx details with a generic body and a request id. Route
 * handlers that intentionally return 4xx responses still bypass this handler.
 */
export function installErrorHandler(server: FastifyInstance): void {
  server.setErrorHandler((error, request, reply) => {
    const statusCode = Number((error as { statusCode?: unknown }).statusCode);
    const status =
      Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599 ? statusCode : 500;
    const requestId = request.id;

    if (status >= 500) {
      request.log.error(
        { err: sanitizeErrorForLog(error), request_id: requestId },
        "request failed",
      );
      return reply.status(status).send({
        statusCode: status,
        error: STATUS_CODES[status] ?? "Internal Server Error",
        message: "Internal server error",
        request_id: requestId,
      });
    }

    const typed = error as { code?: unknown; validation?: unknown };
    const rawMessage = error instanceof Error ? error.message : "Bad Request";
    const body: Record<string, unknown> = {
      statusCode: status,
      error: STATUS_CODES[status] ?? "Error",
      message: redactSensitiveText(rawMessage),
      request_id: requestId,
    };
    if (typeof typed.code === "string") body.code = typed.code;
    if (Array.isArray(typed.validation)) body.validation = typed.validation;
    return reply.status(status).send(body);
  });
}
