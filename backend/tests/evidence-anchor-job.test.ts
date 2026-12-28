import { afterEach, describe, expect, it, vi } from "vitest";
import {
  evidenceAnchorIntervalMs,
  startEvidenceAnchorJob,
} from "../src/services/evidence-anchor-job.js";

describe("evidence anchor scheduled job (QT-59)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is opt-in, bounded, and ignores invalid or tiny intervals", () => {
    expect(evidenceAnchorIntervalMs({})).toBe(0);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "9999" }),
    ).toBe(0);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "60000" }),
    ).toBe(60_000);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "999999999" }),
    ).toBe(86_400_000);
  });

  it("runs on schedule without overlapping submissions and stops cleanly", async () => {
    vi.useFakeTimers();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startEvidenceAnchorJob({
      intervalMs: 1000,
      anchor: async () => {
        calls += 1;
        await gate;
      },
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(1);

    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    job.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(2);
  });

  it("reports errors and keeps scheduling later ticks", async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    let calls = 0;
    const job = startEvidenceAnchorJob({
      intervalMs: 1000,
      anchor: async () => {
        calls += 1;
        if (calls === 1) throw new Error("rpc down");
      },
      onError,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    job.stop();
  });
});
