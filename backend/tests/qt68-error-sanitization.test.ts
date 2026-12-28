import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import Fastify from "fastify";
import { installErrorHandler } from "../src/services/error-handler.js";
import { redactSensitiveText, sanitizeErrorForLog } from "../src/services/error-sanitizer.js";

const TEST_KEY = "sk_test_qt68_secret_value_1234567890";
const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  delete process.env.QTRUST_QT68_TEST_API_KEY;
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe("QT-68 error sanitizer", () => {
  it("redacts URLs, bearer tokens, query secrets and configured credential values", () => {
    process.env.QTRUST_QT68_TEST_API_KEY = TEST_KEY;
    const message =
      "RPC https://rpc.provider.test/v1?api_key=query-secret failed; " +
      "Authorization: Bearer bearer-secret; credential=" +
      TEST_KEY;
    const safe = redactSensitiveText(message);

    expect(safe).not.toContain("rpc.provider.test");
    expect(safe).not.toContain("query-secret");
    expect(safe).not.toContain("bearer-secret");
    expect(safe).not.toContain(TEST_KEY);
    expect(safe).toContain("[redacted-url]");
    expect(safe).toContain("[redacted]");
  });

  it("returns a safe structured log object while keeping useful non-secret metadata", () => {
    process.env.QTRUST_QT68_TEST_API_KEY = TEST_KEY;
    const error = Object.assign(
      new Error(`provider failed at https://rpc.provider.test/v1?token=query-secret; ${TEST_KEY}`),
      { code: "RPC_FAILURE" },
    );
    const safe = sanitizeErrorForLog(error);

    expect(safe.name).toBe("Error");
    expect(safe.code).toBe("RPC_FAILURE");
    expect(safe.message).not.toContain("rpc.provider.test");
    expect(safe.message).not.toContain("query-secret");
    expect(safe.message).not.toContain(TEST_KEY);
    expect(JSON.stringify(safe)).not.toContain(TEST_KEY);
  });

  it("redacts credentials carried in custom error name and code fields", () => {
    const fieldSecret = ["qt68", "custom", "field", "secret", "73ad"].join("-");
    process.env.QTRUST_QT68_TEST_API_KEY = fieldSecret;
    try {
      const error = Object.assign(new Error("upstream failed"), {
        name: `UpstreamError ${fieldSecret}`,
        code: `E_PROVIDER_${fieldSecret}`,
      });
      error.stack = `UpstreamError ${fieldSecret}\n    at provider (${fieldSecret})`;

      const safe = sanitizeErrorForLog(error);
      expect(safe.name).toContain("[redacted]");
      expect(safe.name).not.toContain(fieldSecret);
      expect(safe.code).toContain("[redacted]");
      expect(safe.code).not.toContain(fieldSecret);
      expect(safe.stack ?? "").not.toContain(fieldSecret);
      expect(JSON.stringify(safe)).not.toContain(fieldSecret);
    } finally {
      delete process.env.QTRUST_QT68_TEST_API_KEY;
    }
  });

  it("bounds oversized name and code fields before they reach the log pipeline", () => {
    const filler = "x".repeat(20_000);
    const error = Object.assign(new Error(filler), { name: filler, code: filler });
    error.stack = filler;

    const safe = sanitizeErrorForLog(error);
    expect(safe.name.length).toBeLessThanOrEqual(128);
    expect(safe.code?.length ?? 0).toBeLessThanOrEqual(128);
    expect(safe.message.length).toBeLessThanOrEqual(2000);
    expect(safe.stack?.length ?? 0).toBeLessThanOrEqual(4000);
    expect(JSON.stringify(safe).length).toBeLessThan(10_000);
  });

  it("redacts key=binding API keys and purpose peppers from bare messages, logs and 4xx responses", async () => {
    const apiKey = ["qt68", "bound", "api", "value", "83fa"].join("-");
    const pepper = ["qt68", "purpose", "pepper", "value", "9b2c"].join("-");
    const savedApiKeys = process.env.QTRUST_API_KEYS;
    const savedPepper = process.env.QTRUST_TENANT_KEY_PEPPER;
    process.env.QTRUST_API_KEYS = `${apiKey}=did:qtrust:org:qt68`;
    process.env.QTRUST_TENANT_KEY_PEPPER = pepper;
    try {
      const redacted = redactSensitiveText(`bare ${apiKey} and ${pepper}`);
      expect(redacted).not.toContain(apiKey);
      expect(redacted).not.toContain(pepper);
      expect(redacted).toContain("[redacted]");

      const log = sanitizeErrorForLog(new Error(`failure ${apiKey} ${pepper}`));
      expect(log.message).not.toContain(apiKey);
      expect(log.message).not.toContain(pepper);
      expect(log.stack ?? "").not.toContain(apiKey);
      expect(log.stack ?? "").not.toContain(pepper);

      const app = Fastify({ logger: false });
      installErrorHandler(app);
      app.get("/leak", async () => {
        throw Object.assign(new Error(`bad upstream ${apiKey} ${pepper}`), { statusCode: 422 });
      });
      await app.ready();
      const res = await app.inject({ method: "GET", url: "/leak" });
      expect(res.statusCode).toBe(422);
      expect(res.body).not.toContain(apiKey);
      expect(res.body).not.toContain(pepper);
      await app.close();
    } finally {
      if (savedApiKeys === undefined) delete process.env.QTRUST_API_KEYS;
      else process.env.QTRUST_API_KEYS = savedApiKeys;
      if (savedPepper === undefined) delete process.env.QTRUST_TENANT_KEY_PEPPER;
      else process.env.QTRUST_TENANT_KEY_PEPPER = savedPepper;
    }
  });
});

describe("QT-68 central Fastify error handler", () => {
  it("returns a generic 500 with a request id and sanitized logs", async () => {
    process.env.QTRUST_QT68_TEST_API_KEY = TEST_KEY;
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(chunk.toString());
        callback();
      },
    });
    const app = Fastify({ logger: { level: "error", stream: logStream } });
    installErrorHandler(app);
    app.get("/__test/boom", async () => {
      throw new Error(
        `upstream https://rpc.provider.test/v1?api_key=query-secret failed with ${TEST_KEY}`,
      );
    });

    const res = await app.inject({ method: "GET", url: "/__test/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({
      statusCode: 500,
      error: "Internal Server Error",
      message: "Internal server error",
    });
    expect(typeof res.json().request_id).toBe("string");
    expect(res.json().request_id.length).toBeGreaterThan(0);
    expect(res.body).not.toContain("rpc.provider.test");
    expect(res.body).not.toContain("query-secret");
    expect(res.body).not.toContain(TEST_KEY);

    const logs = logLines.join("\n");
    expect(logs).toContain("request_id");
    expect(logs).not.toContain("rpc.provider.test");
    expect(logs).not.toContain("query-secret");
    expect(logs).not.toContain(TEST_KEY);
    await app.close();
  });

  it("preserves Fastify 4xx validation responses and adds a request id", async () => {
    const app = Fastify({ logger: false });
    installErrorHandler(app);
    app.post(
      "/__test/validate",
      {
        schema: {
          body: {
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" } },
            additionalProperties: false,
          },
        },
      },
      async () => ({ ok: true }),
    );

    const res = await app.inject({ method: "POST", url: "/__test/validate", payload: {} });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body).toMatchObject({
      statusCode: 400,
      error: "Bad Request",
      code: "FST_ERR_VALIDATION",
    });
    expect(body.message).toContain("name");
    expect(Array.isArray(body.validation)).toBe(true);
    expect(typeof body.request_id).toBe("string");
    await app.close();
  });

  it("does not alter explicit route-level 4xx responses", async () => {
    const app = Fastify({ logger: false });
    installErrorHandler(app);
    app.get("/__test/manual", async (_request, reply) =>
      reply.status(400).send({ error: "Custom validation error", code: "custom_bad" }),
    );

    const res = await app.inject({ method: "GET", url: "/__test/manual" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "Custom validation error", code: "custom_bad" });
    await app.close();
  });

  it("buildServer installs the request-id error handler", async () => {
    process.env.QTRUST_SERVERLESS = "1";
    process.env.QTRUST_STANDALONE = "0";
    process.env.QTRUST_RATE_LIMIT_MAX = "0";
    const { buildServer } = await import("../src/server.js");
    const app = await buildServer();
    try {
      const res = await app.inject({ method: "POST", url: "/v1/billing/onboard", payload: {} });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ statusCode: 400, error: "Bad Request" });
      expect(typeof res.json().request_id).toBe("string");
    } finally {
      await app.close();
    }
  });
});
