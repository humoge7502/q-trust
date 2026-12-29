import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const API_KEY = "qt83-webhook-test-key";
const ADDRESS = "0x1111111111111111111111111111111111111111";
const URL = "https://hooks.example/verify";

const { default: Fastify } = await import("fastify");
const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");

describe("QT-83 mandatory secrets and destination verification", () => {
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

  it("requires a signing secret in every environment", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await subscribe({ address: ADDRESS, url: URL });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("secret_required");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores a subscription only after the destination echoes the challenge", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { challenge: string };
      return new Response(JSON.stringify({ challenge: body.challenge }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: "whsec_destination_secret_123456",
      events: ["assets"],
    });
    expect(res.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(URL);
    const sent = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit)?.body)) as {
      type: string;
      challenge: string;
    };
    expect(sent.type).toBe("qtrust.webhook.verification");
    expect(sent.challenge.length).toBeGreaterThan(16);
  });

  it("rejects a destination that does not prove control of the challenge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ challenge: "not-the-challenge" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: "whsec_destination_reject_123456",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe("webhook_destination_unverified");
  });

  it("does not follow redirects or accept an unavailable destination", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 302 })));
    const res = await subscribe({
      address: ADDRESS,
      url: URL,
      secret: "whsec_destination_redirect_123456",
    });
    expect(res.statusCode).toBe(422);
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });
});
