import type { FastifyInstance, FastifyRequest } from "fastify";
import secureJsonParse from "secure-json-parse";

/** Only the billing webhook verifies HMAC over the exact request bytes. */
const RAW_BODY_ROUTES = new Set(["/v1/billing/webhook"]);

export function shouldRetainRawBody(url: string): boolean {
  const path = url.split("?")[0] ?? "";
  return RAW_BODY_ROUTES.has(path);
}

/** Parse JSON with the prototype-pollution protections Fastify's default uses. */
export function parseJsonBody(raw: string): unknown {
  return secureJsonParse(raw, { protoAction: "error", constructorAction: "error" });
}

/**
 * QT-79: custom JSON body parser that preserves exact bytes only where a
 * signature verifier needs them, while keeping secure JSON parsing for every
 * route (the previous parser used raw JSON.parse and retained rawBody on every
 * JSON request).
 */
export function registerJsonBodyParser(server: FastifyInstance): void {
  server.removeContentTypeParser("application/json");
  server.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    const raw = typeof body === "string" ? body : body.toString("utf8");
    if (shouldRetainRawBody(req.url)) {
      (req as FastifyRequest & { rawBody?: string }).rawBody = raw;
    }
    if (raw.length === 0) {
      const err = new Error(
        "Body cannot be empty when content-type is set to application/json",
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 400;
      err.code = "FST_ERR_CTP_EMPTY_JSON_BODY";
      done(err, undefined);
      return;
    }
    try {
      done(null, parseJsonBody(raw));
    } catch {
      // Match Fastify's default parser: malformed or unsafe JSON is a 400.
      const err = new Error(
        "Body is not valid JSON but content-type is set to 'application/json'",
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 400;
      err.code = "FST_ERR_CTP_INVALID_JSON_BODY";
      done(err, undefined);
    }
  });
}
