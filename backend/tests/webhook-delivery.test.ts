import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as https from "node:https";

vi.mock("node:https", () => ({ request: vi.fn() }));
vi.mock("node:dns", () => ({
  promises: {
    lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
  },
}));

import { fanOut, setSubscriberResolver } from "../src/services/webhook.js";
import { normalizeWebhookValue } from "../src/services/webhook-serialization.js";

interface MockResponse extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  resume: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

interface MockRequest extends EventEmitter {
  end: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

describe("QT-54 — subscriber delivery of normalized blockchain event payloads", () => {
  const originalEnv = process.env;
  const received: { body: string; options?: { headers?: Record<string, string> } } = { body: "" };

  beforeEach(() => {
    process.env = { ...originalEnv, QTRUST_PG_URL: "", QTRUST_WEBHOOKS: "" };
    received.body = "";
    received.options = undefined;
    setSubscriberResolver(async () => [
      {
        url: "https://hooks.example.com/qtrust",
        secret: "test-webhook-secret-at-least-16-chars",
      },
    ]);
  });

  afterEach(() => {
    process.env = originalEnv;
    setSubscriberResolver(null);
    vi.mocked(https.request).mockReset();
  });

  it("delivers the normalized body with a fresh HMAC signature", async () => {
    const timestamp = (1n << 256n) - 1n;
    const response = new EventEmitter() as MockResponse;
    response.statusCode = 200;
    response.headers = {};
    response.resume = vi.fn();
    response.destroy = vi.fn();

    let requestCallback: (res: MockResponse) => void = () => {
      throw new Error("mock request callback was not installed");
    };
    const request = new EventEmitter() as MockRequest;
    request.end = vi.fn((body?: string) => {
      received.body = String(body ?? "");
      requestCallback(response);
      response.emit("end");
      return request;
    });
    request.destroy = vi.fn((error?: Error) => {
      if (error) request.emit("error", error);
      return request;
    });

    vi.mocked(https.request).mockImplementation(((
      options: { headers?: Record<string, string> },
      callback: (res: MockResponse) => void,
    ) => {
      received.options = options;
      requestCallback = callback;
      return request;
    }) as never);

    const decodedArgs = normalizeWebhookValue({
      timestamp,
      nested: [2n, { assetsReviewed: 9007199254740993n }],
    });
    await fanOut("did:example:org", "assets", {
      eventId: "0xtx:7",
      args: decodedArgs as Record<string, unknown>,
    });

    const parsed = JSON.parse(received.body) as {
      id: string;
      payload: { args: { timestamp: string; nested: unknown[] } };
    };
    expect(parsed.id).toBe("0xtx:7");
    expect(parsed.payload.args.timestamp).toBe(timestamp.toString(10));
    expect(parsed.payload.args.nested).toEqual(["2", { assetsReviewed: "9007199254740993" }]);
    expect(received.options?.headers?.["x-webhook-signature"]).toMatch(/^[0-9a-f]{64}$/);
  });
});
