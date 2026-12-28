import { afterAll, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  withScope: vi.fn(),
}));

vi.mock("@sentry/node", () => ({
  init: sentry.init,
  captureException: sentry.captureException,
  withScope: sentry.withScope,
}));

const TEST_KEY = "sk_test_qt68_sentry_secret_1234567890";
const ORIGINAL_ENV = { ...process.env };
process.env.QTRUST_QT68_TEST_API_KEY = TEST_KEY;
process.env.QTRUST_SENTRY_DSN = "https://public@example.invalid/1";

const { initSentry, registerSentryHooks } = await import("../src/plugins/sentry.js");
initSentry();
const sentryOptions = sentry.init.mock.calls[0]?.[0] as {
  beforeSend: (event: Record<string, unknown>) => Record<string, unknown>;
};

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe("QT-68 Sentry telemetry redaction", () => {
  it("scrubs credentials and URLs from event messages and fields", () => {
    const event = {
      message: "upstream https://rpc.provider.test/v1?api_key=query-secret failed",
      request: {
        url: "https://rpc.provider.test/path?token=query-secret",
        headers: {
          authorization: `Bearer ${TEST_KEY}`,
          "x-api-key": "header-secret",
          "x-safe": "kept",
        },
        data: { password: "body-secret" },
      },
      exception: {
        values: [{ value: `failed ${TEST_KEY} at https://rpc.provider.test/v1` }],
      },
      extra: {
        tx: `0x${"ab".repeat(32)}`,
        note: "Bearer abc.def",
        token: "field-secret",
      },
    };

    const sanitized = sentryOptions.beforeSend(event);
    const raw = JSON.stringify(sanitized);
    expect(raw).not.toContain("rpc.provider.test");
    expect(raw).not.toContain("query-secret");
    expect(raw).not.toContain("header-secret");
    expect(raw).not.toContain("body-secret");
    expect(raw).not.toContain("field-secret");
    expect(raw).not.toContain(TEST_KEY);
    expect(raw).not.toContain("abc.def");
    expect(sanitized.request).toMatchObject({ data: "[redacted]" });
    expect((sanitized.request as { headers: Record<string, string> }).headers.authorization).toBe(
      "[redacted]",
    );
    expect((sanitized.extra as { token: string }).token).toBe("[redacted]");
    expect((sanitized.extra as { tx: string }).tx).toBe(`0x${"ab".repeat(32)}`);
  });

  it("attaches the incoming Fastify request id to the captured Sentry scope", async () => {
    const tags: Record<string, unknown> = {};
    const contexts: Record<string, unknown> = {};
    sentry.withScope.mockReset().mockImplementation((callback: (scope: unknown) => void) => {
      callback({
        setTag: (key: string, value: unknown) => {
          tags[key] = value;
        },
        setContext: (key: string, value: unknown) => {
          contexts[key] = value;
        },
      });
    });
    sentry.captureException.mockClear();

    const app = Fastify({ logger: false });
    registerSentryHooks(app);
    app.get("/__test/telemetry-boom", async () => {
      throw new Error(`provider ${TEST_KEY} failed`);
    });
    const res = await app.inject({ method: "GET", url: "/__test/telemetry-boom" });

    expect(res.statusCode).toBe(500);
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(typeof tags.request_id).toBe("string");
    expect(tags.request_id).toBeTruthy();
    expect(contexts.http_request).toMatchObject({
      request_id: tags.request_id,
      method: "GET",
      route: "/__test/telemetry-boom",
    });
    await app.close();
  });
});
