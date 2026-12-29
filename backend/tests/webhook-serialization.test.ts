import { describe, expect, it } from "vitest";
import {
  normalizeWebhookValue,
  stringifyWebhookJson,
} from "../src/services/webhook-serialization.js";
import { buildDeliveryBody, stableWebhookEventId } from "../src/services/webhook.js";

describe("QT-54 — webhook JSON serialization of decoded EVM values", () => {
  const huge = (1n << 256n) - 1n;

  it("normalizes nested BigInt values to exact decimal strings", () => {
    const payload = {
      args: {
        timestamp: huge,
        assetsReviewed: 2n ** 200n + 7n,
        nested: [1n, { amount: 9007199254740993n }],
        label: "unchanged",
      },
    };

    expect(normalizeWebhookValue(payload)).toEqual({
      args: {
        timestamp: huge.toString(10),
        assetsReviewed: (2n ** 200n + 7n).toString(10),
        nested: ["1", { amount: "9007199254740993" }],
        label: "unchanged",
      },
    });
    expect(JSON.parse(stringifyWebhookJson(payload)).args.timestamp).toBe(huge.toString(10));
  });

  it("builds a delivery body without throwing or losing integer precision", () => {
    const event = {
      type: "assets",
      orgDid: "0xorg",
      payload: {
        eventId: "0xtx:7",
        args: {
          timestamp: huge,
          assetsReviewed: 9007199254740993n,
          nested: [3n],
        },
      },
    };

    const parsed = JSON.parse(buildDeliveryBody(event)) as {
      id: string;
      payload: {
        args: { timestamp: string; assetsReviewed: string; nested: string[] };
      };
    };
    expect(parsed.id).toBe("0xtx:7");
    expect(parsed.payload.args.timestamp).toBe(huge.toString(10));
    expect(parsed.payload.args.assetsReviewed).toBe("9007199254740993");
    expect(parsed.payload.args.nested).toEqual(["3"]);
  });

  it("computes a stable content id for payloads containing BigInt values", () => {
    const event = {
      type: "assets",
      orgDid: "0xorg",
      payload: { args: { timestamp: huge } },
    };
    expect(stableWebhookEventId(event)).toMatch(/^[0-9a-f]{64}$/);
  });
});
