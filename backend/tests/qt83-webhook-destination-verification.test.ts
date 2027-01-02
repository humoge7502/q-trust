import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const API_KEY = "qt83-webhook-test-key";
const ADDRESS = "0x1111111111111111111111111111111111111111";
const URL = "https://hooks.example/verify";
const TEST_SECRET = "a".repeat(16);

const { requestMock, lookupMock } = vi.hoisted(() => ({
  requestMock: vi.fn(),
  lookupMock: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));
vi.mock("node:dns", () => ({ promises: { lookup: lookupMock } }));
vi.mock("node:https", () => ({ request: requestMock }));

const { default: Fastify } = await import("fastify");
const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");
const { verifyWebhookDestination } = await import("../src/services/webhook.js");

interface RequestOptions {
  hostname?: string;
  servername?: string;
  path?: string;
  port?: number;
  method?: string;
  headers?: Record<string, string>;
}

interface FakeResponse extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  resume: () => void;
  destroy: () => void;
}

interface FakeRequest extends EventEmitter {
  end: (body?: string) => void;
  destroy: () => void;
}

describe("QT-83 mandatory secrets and destination verification", () => {
  let captured: Array<{ options: RequestOptions; body: string }> = [];
  const saved = {
    keys: process.env.QTRUST_API_KEYS,
    verify: process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION,
    enc: process.env.QTRUST_WEBHOOK_ENC_KEY,
  };

  beforeEach(() => {
    process.env.QTRUST_API_KEYS = API_KEY;
    process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION = "1";
    process.env.QTRUST_WEBHOOK_ENC_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    captured = [];
    requestMock.mockReset();
    lookupMock.mockReset();
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (saved.keys === undefined) delete process.env.QTRUST_API_KEYS;
    else process.env.QTRUST_API_KEYS = saved.keys;
    if (saved.verify === undefined) delete process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION;
    else process.env.QTRUST_WEBHOOK_REQUIRE_VERIFICATION = saved.verify;
    if (saved.enc === undefined) delete process.env.QTRUST_WEBHOOK_ENC_KEY;
    else process.env.QTRUST_WEBHOOK_ENC_KEY = saved.enc;
  });

  async function subscribe(body: Record<string, unknown>) {
    const app = Fastify({ logger: false });
    await registerWebhookRoutes(app, null);
    try {
      return await app.inject({
        method: "POST",
        url: "/v1/webhooks/subscribe",
        headers: { "x-api-key": API_KEY },
        payload: body,
      });
    } finally {
      await app.close();
    }
  }

  function queueResponse(
    statusCode: number,
    headers: Record<string, string>,
    responseBody?: string,
  ): void {
    requestMock.mockImplementationOnce(
      (options: RequestOptions, callback: (res: FakeResponse) => void) => {
        const req = new EventEmitter() as FakeRequest;
        req.destroy = vi.fn();
        req.end = (body?: string) => {
          captured.push({ options, body: String(body ?? "") });
          const res = new EventEmitter() as FakeResponse;
          res.statusCode = statusCode;
          res.headers = headers;
          res.resume = vi.fn();
          res.destroy = vi.fn();
          callback(res);
          if (responseBody !== undefined) res.emit("data", Buffer.from(responseBody, "utf8"));
          res.emit("end");
        };
        return req;
      },
    );
  }

  it("requires a signing secret in every environment", async () => {
    const res = await subscribe({ address: ADDRESS, url: URL });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("secret_required");
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("stores a subscription only after the destination echoes the challenge", async () => {
    requestMock.mockImplementationOnce(
      (options: RequestOptions, callback: (res: FakeResponse) => void) => {
        const req = new EventEmitter() as FakeRequest;
        req.destroy = vi.fn();
        req.end = (body?: string) => {
          captured.push({ options, body: String(body ?? "") });
          const sent = JSON.parse(String(body)) as { challenge: string };
          const res = new EventEmitter() as FakeResponse;
          res.statusCode = 200;
          res.headers = { "content-type": "application/json" };
          res.resume = vi.fn();
          res.destroy = vi.fn();
          callback(res);
          res.emit("data", Buffer.from(JSON.stringify({ challenge: sent.challenge }), "utf8"));
          res.emit("end");
        };
        return req;
      },
    );
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: TEST_SECRET,
      events: ["assets"],
    });
    expect(res.statusCode).toBe(200);
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(lookupMock).toHaveBeenCalledWith("hooks.example", { all: true });
    const { options, body } = captured[0];
    expect(options.hostname).toBe("93.184.216.34");
    expect(options.servername).toBe("hooks.example");
    expect(options.headers?.host).toBe("hooks.example");
    expect(options.path).toBe("/verify");
    expect(options.port).toBe(443);
    const sent = JSON.parse(body) as { type: string; challenge: string };
    expect(sent.type).toBe("qtrust.webhook.verification");
    expect(sent.challenge.length).toBeGreaterThan(16);
    expect(options.headers?.["x-qtrust-webhook-challenge"]).toBe(sent.challenge);
  });

  it("accepts a challenge echoed in the response header", async () => {
    requestMock.mockImplementationOnce(
      (options: RequestOptions, callback: (res: FakeResponse) => void) => {
        const req = new EventEmitter() as FakeRequest;
        req.destroy = vi.fn();
        req.end = (body?: string) => {
          captured.push({ options, body: String(body ?? "") });
          const sent = JSON.parse(String(body)) as { challenge: string };
          const res = new EventEmitter() as FakeResponse;
          res.statusCode = 200;
          res.headers = { "x-qtrust-webhook-challenge": sent.challenge };
          res.resume = vi.fn();
          res.destroy = vi.fn();
          callback(res);
          res.emit("end");
        };
        return req;
      },
    );
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: TEST_SECRET,
    });
    expect(res.statusCode).toBe(200);
  });

  it("rejects a destination that does not prove control of the challenge", async () => {
    const sent = JSON.stringify({ type: "qtrust.webhook.verification", challenge: "x" });
    requestMock.mockImplementationOnce(
      (options: RequestOptions, callback: (res: FakeResponse) => void) => {
        const req = new EventEmitter() as FakeRequest;
        req.destroy = vi.fn();
        req.end = (body?: string) => {
          captured.push({ options, body: String(body ?? "") });
          const res = new EventEmitter() as FakeResponse;
          res.statusCode = 200;
          res.headers = { "content-type": "application/json" };
          res.resume = vi.fn();
          res.destroy = vi.fn();
          callback(res);
          res.emit("data", Buffer.from(sent, "utf8"));
          res.emit("end");
        };
        return req;
      },
    );
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: TEST_SECRET,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe("webhook_destination_unverified");
  });

  it("does not accept an unavailable or redirecting destination", async () => {
    queueResponse(302, { location: "https://internal.example/admin" });
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: TEST_SECRET,
    });
    expect(res.statusCode).toBe(422);
    expect(captured).toHaveLength(1);
    expect(captured[0].options.hostname).toBe("93.184.216.34");
    expect(captured[0].options.servername).toBe("hooks.example");
  });

  it("rejects private DNS answers before connecting", async () => {
    lookupMock.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: TEST_SECRET,
    });
    expect(res.statusCode).toBe(422);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("destroys the response on terminal verification paths instead of draining it", async () => {
    const cases = [
      {
        name: "non-2xx",
        status: 302,
        headers: { location: "https://internal.example/admin" },
        expected: 422,
        echoHeader: false,
      },
      {
        name: "header challenge",
        status: 200,
        headers: {},
        expected: 200,
        echoHeader: true,
      },
      {
        name: "declared oversized body",
        status: 200,
        headers: { "content-length": "8192" },
        expected: 422,
        echoHeader: false,
      },
    ];
    for (const testCase of cases) {
      const responses: FakeResponse[] = [];
      requestMock.mockImplementationOnce(
        (options: RequestOptions, callback: (res: FakeResponse) => void) => {
          const req = new EventEmitter() as FakeRequest;
          req.destroy = vi.fn();
          req.end = (body?: string) => {
            captured.push({ options, body: String(body ?? "") });
            const sent = JSON.parse(String(body)) as { challenge: string };
            const res = new EventEmitter() as FakeResponse;
            res.statusCode = testCase.status;
            res.headers = testCase.echoHeader
              ? { "x-qtrust-webhook-challenge": sent.challenge }
              : { ...testCase.headers };
            res.resume = vi.fn();
            res.destroy = vi.fn();
            responses.push(res);
            callback(res);
          };
          return req;
        },
      );
      const res = await subscribe({ address: ADDRESS, url: URL, secret: TEST_SECRET });
      expect(res.statusCode, testCase.name).toBe(testCase.expected);
      expect(responses, testCase.name).toHaveLength(1);
      expect(responses[0].destroy, testCase.name).toHaveBeenCalledTimes(1);
      expect(responses[0].resume, testCase.name).not.toHaveBeenCalled();
    }
  });

  it("enforces one overall verification deadline across DNS and clears the timer", async () => {
    vi.useFakeTimers();
    try {
      lookupMock.mockImplementationOnce(() => new Promise(() => undefined));
      const dnsPending = verifyWebhookDestination(URL);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(dnsPending).resolves.toBe(false);

      lookupMock.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
      const destroy = vi.fn();
      requestMock.mockImplementationOnce(() => {
        const req = new EventEmitter() as FakeRequest;
        req.destroy = destroy;
        req.end = () => undefined;
        return req;
      });
      const stalled = verifyWebhookDestination(URL);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(stalled).resolves.toBe(false);
      expect(destroy).toHaveBeenCalledTimes(1);

      lookupMock.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
      requestMock.mockImplementationOnce(
        (options: RequestOptions, callback: (res: FakeResponse) => void) => {
          const req = new EventEmitter() as FakeRequest;
          req.destroy = vi.fn();
          req.end = (body?: string) => {
            captured.push({ options, body: String(body ?? "") });
            const sent = JSON.parse(String(body)) as { challenge: string };
            const res = new EventEmitter() as FakeResponse;
            res.statusCode = 200;
            res.headers = { "x-qtrust-webhook-challenge": sent.challenge };
            res.resume = vi.fn();
            res.destroy = vi.fn();
            callback(res);
          };
          return req;
        },
      );
      const okPending = verifyWebhookDestination(URL);
      await vi.advanceTimersByTimeAsync(0);
      await expect(okPending).resolves.toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
