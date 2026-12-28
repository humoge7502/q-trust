import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS = "0x1111111111111111111111111111111111111111";
process.env.QTRUST_RELAYER_PRIVATE_KEY = "0x" + "11".repeat(32);

const { readContract, withRelayerContractWrite } = vi.hoisted(() => ({
  readContract: vi.fn(),
  withRelayerContractWrite: vi.fn(),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({ readContract }),
  getWalletClient: () => ({ writeContract: vi.fn() }),
  getPooledClient: () => ({ readContract }),
}));

vi.mock("../src/services/attestation.js", () => ({
  relayerAddress: () => "0x1111111111111111111111111111111111111111",
  withRelayerContractWrite,
}));

const {
  DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS,
  evidenceAnchorIntervalMs,
  startEvidenceAnchorScheduler,
} = await import("../src/services/evidence-anchor.js");

describe("QT-59 scheduled evidence anchoring", () => {
  beforeEach(() => {
    readContract.mockReset();
    withRelayerContractWrite.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("periodically publishes the chain head through the queued relayer write and stops cleanly", async () => {
    vi.useFakeTimers();
    readContract.mockRejectedValue({ shortMessage: "EvidenceNotFound" });
    withRelayerContractWrite.mockResolvedValue({ transactionHash: "0x" + "ab".repeat(32) });
    const head = vi.fn().mockResolvedValue({
      chainIndex: 5,
      integrityHash: "cc".repeat(32),
    });
    const store = { head } as never;

    const stop = startEvidenceAnchorScheduler({ intervalMs: 1000, store });
    expect(head).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(999);
    expect(head).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(head).toHaveBeenCalledTimes(1);
    expect(withRelayerContractWrite).toHaveBeenCalledTimes(1);
    expect(withRelayerContractWrite).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      "registerEvidence",
      expect.any(Array),
    );

    await vi.advanceTimersByTimeAsync(1000);
    expect(head).toHaveBeenCalledTimes(2);
    expect(withRelayerContractWrite).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(head).toHaveBeenCalledTimes(2);
  });

  it("reports a failed tick and continues scheduling later ticks", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockRejectedValueOnce(new Error("rpc down")).mockResolvedValue(null);
    const onError = vi.fn();

    const stop = startEvidenceAnchorScheduler({ intervalMs: 1000, run, onError });
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it("skips a tick while the previous anchor write is still in flight", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (value: null) => void;
    const run = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<null>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(null);

    const stop = startEvidenceAnchorScheduler({ intervalMs: 1000, run });
    await vi.advanceTimersByTimeAsync(3000);
    expect(run).toHaveBeenCalledTimes(1);

    resolveFirst(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it("parses the interval and treats zero/invalid values as disabled", () => {
    expect(evidenceAnchorIntervalMs({} as NodeJS.ProcessEnv)).toBe(
      DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS,
    );
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "60000" } as NodeJS.ProcessEnv),
    ).toBe(60000);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "0" } as NodeJS.ProcessEnv),
    ).toBe(0);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "nope" } as NodeJS.ProcessEnv),
    ).toBe(0);
  });

  it("does not schedule when the interval is disabled", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValue(null);
    const stop = startEvidenceAnchorScheduler({ intervalMs: 0, run });
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    stop();
  });
});
