import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  keyFingerprint,
  keyFingerprintAsync,
} from "../src/services/operator-sessions.js";

describe("QT-61 non-blocking operator key fingerprinting", () => {
  it("lets the event loop run while a first-seen fingerprint is derived", async () => {
    const key = `qt61-fingerprint-${randomUUID()}`;
    const order: string[] = [];
    const pending = keyFingerprintAsync(key).then((fingerprint) => {
      order.push("fingerprint");
      return fingerprint;
    });

    await new Promise<void>((resolve) => {
      setTimeout(() => {
        order.push("timer");
        resolve();
      }, 0);
    });
    const fingerprint = await pending;

    // If scrypt ran inline, the already-resolved fingerprint microtask would
    // run before a timer queued after the call.
    expect(order).toEqual(["timer", "fingerprint"]);
    expect(fingerprint).toBe(keyFingerprint(key));
  });
});
