import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fastify, { type FastifyInstance } from "fastify";
import pino from "pino";
import { Writable } from "node:stream";
import {
  configuredSecretValues,
  registerErrorHandler,
  redactSensitiveText,
  sanitizeErrorForLog,
} from "../src/plugins/error-handler.js";
import { sanitizeSentryEvent } from "../src/plugins/sentry.js";

// Composed at runtime so secret scanners never see a credential-shaped literal.
const SECRET = ["qt68", "fake", "key", "9f8e7d"].join("-");
const PROVIDER_URL = `https://rpc.example.invalid/v2/${SECRET}?api_key=${SECRET}`;

function capturePino() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  const logger = pino({ level: "error", serializers: { err: sanitizeErrorForLog } }, stream);
  return { logger, lines };
}

describe("QT-68 error sanitization", () => {
  it("redacts provider URLs, query keys, bearer tokens and header secrets", () => {
    const text = `RPC failed at ${PROVIDER_URL} with Authorization: Bearer ${SECRET} and x-api-key: ${SECRET}`;
    const redacted = redactSensitiveText(text);
    expect(redacted).not.toContain(SECRET);
    expect(redacted).not.toContain("rpc.example.invalid");
    expect(redacted).toContain("[url]");
    expect(redacted).toContain("Authorization: [redacted]");
    // Non-URL key=value pairs (for example echoed config lines) are redacted too.
    expect(redactSensitiveText(`api_key=${SECRET}&network=base`)).not.toContain(SECRET);
    expect(redactSensitiveText(`postgres://user:${SECRET}@db.internal:5432/prod`)).toContain("[url]");
  });

  it("sanitizes Pino err records for both { err } and Error-first log calls", () => {
    const { logger, lines } = capturePino();
    const err = new Error(`RPC failed at ${PROVIDER_URL}`);
    logger.error({ err }, "request failed");
    logger.error(err, "request failed directly");

    const output = lines.join("");
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain("rpc.example.invalid");
    expect(output).toContain("[url]");
    expect(output).toContain("request failed");
  });

  it("returns a generic 500 body with a request id and logs only sanitized metadata", async () => {
    const { logger, lines } = capturePino();
    const app = fastify({ loggerInstance: logger });
    registerErrorHandler(app);
    app.get("/boom", async () => {
      throw new Error(`upstream failure calling ${PROVIDER_URL}`);
    });
    app.get("/unavailable", async () => {
      throw Object.assign(new Error(`bridge unavailable at ${PROVIDER_URL}`), { statusCode: 503 });
    });
    await app.ready();

    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(500);
    const body = res.json() as { error?: string; code?: string; requestId?: string };
    expect(body.error).toBe("Internal server error");
    expect(body.code).toBe("internal_error");
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId?.length).toBeGreaterThan(0);
    expect(res.body).not.toContain(SECRET);
    expect(res.body).not.toContain("rpc.example.invalid");
    expect(res.body).not.toContain("upstream failure");

    const records = lines
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const record = records.find((entry) => entry.msg === "Unhandled request error");
    expect(record).toBeDefined();
    expect(record?.requestId).toBe(body.requestId);
    expect(record?.route).toBe("/boom");
    expect(JSON.stringify(record)).not.toContain(SECRET);
    expect(JSON.stringify(record)).not.toContain("rpc.example.invalid");

    const unavailable = await app.inject({ method: "GET", url: "/unavailable" });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().code).toBe("internal_error");
    expect(unavailable.body).not.toContain(SECRET);
    await app.close();
  });

  it("preserves typed 4xx responses and validation errors", async () => {
    const app = fastify({ logger: false });
    registerErrorHandler(app);
    app.get("/teapot", async () => {
      throw Object.assign(new Error("teapot"), { statusCode: 418 });
    });
    app.get(
      "/validate",
      {
        schema: {
          querystring: {
            type: "object",
            properties: { limit: { type: "integer" } },
            required: ["limit"],
          },
        },
      },
      // Validation rejects non-integers before this handler runs. Returning a
      // constant (not request.query) keeps the test free of tainted-response
      // false positives in CodeQL.
      async () => ({ ok: true }),
    );
    await app.ready();

    const typed = await app.inject({ method: "GET", url: "/teapot" });
    expect(typed.statusCode).toBe(418);
    expect(typed.json().message).toBe("teapot");

    const invalid = await app.inject({ method: "GET", url: "/validate?limit=nope" });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().message).toContain("limit");
    await app.close();
  });

  it("scrubs Sentry exception messages, extras, headers and request bodies", () => {
    const event = sanitizeSentryEvent({
      message: `RPC failed at ${PROVIDER_URL}`,
      exception: { values: [{ type: "Error", value: `provider error at ${PROVIDER_URL}` }] },
      request: {
        headers: {
          authorization: "Bearer abcdef",
          "x-api-key": "short-key",
          accept: "application/json",
        },
        data: { signedPayload: "sensitive" },
      },
      extra: { token: "secret-token", note: `GET ${PROVIDER_URL}` },
    });

    const json = JSON.stringify(event);
    expect(json).not.toContain(SECRET);
    expect(json).not.toContain("rpc.example.invalid");
    expect(json).not.toContain("secret-token");
    expect(json).toContain("[url]");
    expect(json).toContain("[redacted]");
    expect((event.request?.data as unknown)).toBe("[redacted]");
    expect((event.request?.headers as Record<string, string>).authorization).toBe("[redacted]");
    expect((event.extra as Record<string, unknown>).token).toBe("[redacted]");
  });

  it("redacts bare configured secrets outside URL/key=value shapes", () => {
    const apiKey = ["qt68", "bare", "api", "value", "71ac"].join("-");
    const jwt = ["qt68", "bare", "jwt", "value", "93ef"].join("-");
    const pepper = ["qt68", "bare", "pepper", "value", "c05d"].join("-");
    const saved = {
      api: process.env.QTRUST_API_KEYS,
      jwt: process.env.QTRUST_JWT_SECRET,
      pepper: process.env.QTRUST_TENANT_KEY_PEPPER,
    };
    process.env.QTRUST_API_KEYS = `${apiKey}=did:qtrust:org:qt68`;
    process.env.QTRUST_JWT_SECRET = jwt;
    process.env.QTRUST_TENANT_KEY_PEPPER = pepper;
    try {
      expect(configuredSecretValues()).toContain(apiKey);
      const redacted = redactSensitiveText(`failed with ${apiKey} and ${jwt} and ${pepper}`);
      expect(redacted).not.toContain(apiKey);
      expect(redacted).not.toContain(jwt);
      expect(redacted).not.toContain(pepper);
      expect(redacted).toContain("[redacted]");

      const sentry = sanitizeSentryEvent({ message: `error ${jwt}`, extra: { cause: `x ${pepper}` } });
      expect(JSON.stringify(sentry)).not.toContain(jwt);
      expect(JSON.stringify(sentry)).not.toContain(pepper);
    } finally {
      if (saved.api === undefined) delete process.env.QTRUST_API_KEYS;
      else process.env.QTRUST_API_KEYS = saved.api;
      if (saved.jwt === undefined) delete process.env.QTRUST_JWT_SECRET;
      else process.env.QTRUST_JWT_SECRET = saved.jwt;
      if (saved.pepper === undefined) delete process.env.QTRUST_TENANT_KEY_PEPPER;
      else process.env.QTRUST_TENANT_KEY_PEPPER = saved.pepper;
    }
  });

  it("sanitizes untrusted 4xx errors while keeping validation messages", async () => {
    const secret = ["qt68", "untrusted", "four", "hundred", "4c1f"].join("-");
    const saved = process.env.QTRUST_BILLING_WEBHOOK_SECRET;
    process.env.QTRUST_BILLING_WEBHOOK_SECRET = secret;
    try {
      const app = fastify({ logger: false });
      registerErrorHandler(app);
      app.get("/provider-error", async () => {
        throw Object.assign(
          new Error(`provider rejected ${secret} at https://provider.example.invalid/v1`),
          { statusCode: 422, code: "provider_rejected" },
        );
      });
      await app.ready();
      const res = await app.inject({ method: "GET", url: "/provider-error" });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ statusCode: 422, code: "provider_rejected" });
      expect(res.body).not.toContain(secret);
      expect(res.body).not.toContain("provider.example.invalid");
      await app.close();

      const validationApp = fastify({ logger: false });
      registerErrorHandler(validationApp);
      validationApp.get(
        "/validate",
        {
          schema: {
            querystring: {
              type: "object",
              properties: { limit: { type: "integer" } },
              required: ["limit"],
            },
          },
        },
        async () => ({ ok: true }),
      );
      await validationApp.ready();
      const invalid = await validationApp.inject({ method: "GET", url: "/validate?limit=nope" });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().message).toContain("limit");
      await validationApp.close();
    } finally {
      if (saved === undefined) delete process.env.QTRUST_BILLING_WEBHOOK_SECRET;
      else process.env.QTRUST_BILLING_WEBHOOK_SECRET = saved;
    }
  });
});

describe("QT-68 real server wiring", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    delete process.env.QTRUST_RATE_LIMIT_MAX;
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    server.get("/__qt68/boom", async () => {
      throw new Error(`internal failure ${PROVIDER_URL}`);
    });
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  it("uses the central handler for routes registered by buildServer", async () => {
    const res = await server.inject({ method: "GET", url: "/__qt68/boom" });
    expect(res.statusCode).toBe(500);
    const body = res.json() as { error?: string; code?: string; requestId?: string };
    expect(body.error).toBe("Internal server error");
    expect(body.code).toBe("internal_error");
    expect(body.requestId).toBeTruthy();
    expect(res.body).not.toContain(SECRET);
    expect(res.body).not.toContain("rpc.example.invalid");
  });
});
