import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS = "0x1111111111111111111111111111111111111111";
process.env.QTRUST_RELAYER_PRIVATE_KEY = "0x" + "11".repeat(32);

const { readContract, withRelayerContractWrite } = vi.hoisted(() => ({
  readContract: vi.fn(),
  withRelayerContractWrite: vi.fn(),
}));

const redis = vi.hoisted(() => {
  const state: { lock: { token: string } | null } = { lock: null };
  const client = {
    set: vi.fn(async (_key: string, token: string, _mode: string, _ttl: number, nx: string) => {
      if (nx === "NX" && state.lock) return null;
      state.lock = { token };
      return "OK";
    }),
    eval: vi.fn(async (_script: string, _keys: number, _key: string, token: string) => {
      if (state.lock?.token === token) {
        state.lock = null;
        return 1;
      }
      return 0;
    }),
  };
  return { state, client };
});

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({ readContract }),
  getWalletClient: () => ({ writeContract: vi.fn() }),
  getPooledClient: () => ({ readContract }),
}));

vi.mock("../src/services/attestation.js", () => ({
  relayerAddress: () => "0x1111111111111111111111111111111111111111",
  withRelayerContractWrite,
}));

vi.mock("../src/services/shared-redis.js", () => ({
  configuredSharedRedisUrl: () => "redis://test",
  getSharedRedis: () => redis.client,
  isSharedRedisReady: () => true,
}));

const {
  DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS,
  MAX_EVIDENCE_ANCHOR_INTERVAL_MS,
  evidenceAnchorLeaderAllowed,
  evidenceAnchorIntervalMs,
  startEvidenceAnchorScheduler,
} = await import("../src/services/evidence-anchor.js");

describe("QT-59 scheduled evidence anchoring", () => {
  beforeEach(() => {
    readContract.mockReset();
    withRelayerContractWrite.mockReset();
    redis.state.lock = null;
    redis.client.set.mockClear();
    redis.client.eval.mockClear();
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
    expect(
      evidenceAnchorIntervalMs({
        QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: String(Number.MAX_SAFE_INTEGER),
      } as NodeJS.ProcessEnv),
    ).toBe(MAX_EVIDENCE_ANCHOR_INTERVAL_MS);
  });

  it("does not schedule when the interval is disabled", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValue(null);
    const stop = startEvidenceAnchorScheduler({ intervalMs: 0, run });
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    stop();
  });

  it("clamps an oversized explicit interval instead of creating a 1ms timer", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValue(null);
    const stop = startEvidenceAnchorScheduler({
      intervalMs: Number.MAX_SAFE_INTEGER,
      run,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(run).not.toHaveBeenCalled();
    stop();
  });

  it("requires an explicit leader in production when shared coordination is unavailable", () => {
    expect(
      evidenceAnchorLeaderAllowed({ NODE_ENV: "production" } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      evidenceAnchorLeaderAllowed({
        NODE_ENV: "production",
        QTRUST_EVIDENCE_ANCHOR_LEADER: "1",
      } as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      evidenceAnchorLeaderAllowed({
        NODE_ENV: "production",
        QTRUST_EVIDENCE_ANCHOR_LEADER: "0",
      } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(evidenceAnchorLeaderAllowed({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toBe(true);
  });

  it("stops gracefully while an anchor tick is still in flight", async () => {
    vi.useFakeTimers();
    let resolveTick!: (value: null) => void;
    const run = vi.fn().mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          resolveTick = resolve;
        }),
    );
    const stop = startEvidenceAnchorScheduler({ intervalMs: 1000, run });

    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);

    stop();
    resolveTick(null);
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("uses the shared lease so concurrent ticks across instances do not both anchor", async () => {
    vi.useFakeTimers();
    let resolveA!: (value: null) => void;
    const runA = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<null>((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockResolvedValue(null);
    const runB = vi.fn().mockResolvedValue(null);
    const stopA = startEvidenceAnchorScheduler({ intervalMs: 1000, run: runA });
    const stopB = startEvidenceAnchorScheduler({ intervalMs: 1000, run: runB });

    await vi.advanceTimersByTimeAsync(1000);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();
    expect(redis.client.set).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1000);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();

    resolveA(null);
    await vi.advanceTimersByTimeAsync(0);
    stopA();
    stopB();
  });
});
