import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS = "0x1111111111111111111111111111111111111111";
process.env.QTRUST_RELAYER_PRIVATE_KEY = "0x" + "11".repeat(32);

const { readContract, withRelayerContractWrite } = vi.hoisted(() => ({
  readContract: vi.fn(),
  withRelayerContractWrite: vi.fn(),
}));

const redis = vi.hoisted(() => {
  const state = {
    token: null as string | null,
    expiresAt: 0,
    ready: true,
    configuredUrl: "redis://test" as string | null,
    rejectRenewForToken: null as string | null,
    renewCalls: 0,
  };
  const clearIfExpired = () => {
    if (state.token !== null && Date.now() >= state.expiresAt) {
      state.token = null;
      state.expiresAt = 0;
    }
  };
  const client = {
    set: vi.fn(async (_key: string, token: string, _mode: string, ttl: number, nx: string) => {
      clearIfExpired();
      if (nx === "NX" && state.token) return null;
      state.token = token;
      state.expiresAt = Date.now() + Number(ttl);
      return "OK";
    }),
    eval: vi.fn(
      async (
        script: string,
        _keys: number,
        _key: string,
        token: string,
        ttl?: number,
      ) => {
        clearIfExpired();
        if (script.includes("pexpire")) {
          state.renewCalls += 1;
          if (state.rejectRenewForToken === token) return 0;
          if (state.token === token) {
            state.expiresAt = Date.now() + Number(ttl);
            return 1;
          }
          return 0;
        }
        if (script.includes("del")) {
          if (state.token === token) {
            state.token = null;
            state.expiresAt = 0;
            return 1;
          }
          return 0;
        }
        return 0;
      },
    ),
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
  configuredSharedRedisUrl: () => redis.state.configuredUrl,
  getSharedRedis: () => (redis.state.ready ? redis.client : null),
  isSharedRedisReady: () => redis.state.ready,
}));

const {
  DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS,
  EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS,
  MAX_EVIDENCE_ANCHOR_INTERVAL_MS,
  MAX_EVIDENCE_ANCHOR_LEASE_MS,
  MIN_EVIDENCE_ANCHOR_INTERVAL_MS,
  MIN_EVIDENCE_ANCHOR_LEASE_MS,
  evidenceAnchorLeaderAllowed,
  evidenceAnchorIntervalMs,
  evidenceAnchorLeaseTtlMs,
  startEvidenceAnchorScheduler,
} = await import("../src/services/evidence-anchor.js");

describe("QT-59 scheduled evidence anchoring", () => {
  beforeEach(() => {
    readContract.mockReset();
    withRelayerContractWrite.mockReset();
    redis.state.token = null;
    redis.state.expiresAt = 0;
    redis.state.ready = true;
    redis.state.configuredUrl = "redis://test";
    redis.state.rejectRenewForToken = null;
    redis.state.renewCalls = 0;
    redis.client.set.mockClear();
    redis.client.eval.mockClear();
    delete process.env.QTRUST_EVIDENCE_ANCHOR_LEADER;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.QTRUST_EVIDENCE_ANCHOR_LEADER;
  });

  it("is explicitly opt-in and bounds interval and lease values", () => {
    expect(DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS).toBe(0);
    expect(evidenceAnchorIntervalMs({} as NodeJS.ProcessEnv)).toBe(0);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "9999" } as NodeJS.ProcessEnv),
    ).toBe(0);
    expect(
      evidenceAnchorIntervalMs({ QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS: "10000" } as NodeJS.ProcessEnv),
    ).toBe(MIN_EVIDENCE_ANCHOR_INTERVAL_MS);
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

    expect(evidenceAnchorLeaseTtlMs(10_000)).toBe(MIN_EVIDENCE_ANCHOR_LEASE_MS);
    expect(evidenceAnchorLeaseTtlMs(120_000)).toBe(240_000);
    expect(evidenceAnchorLeaseTtlMs(Number.MAX_SAFE_INTEGER)).toBe(MAX_EVIDENCE_ANCHOR_LEASE_MS);
    expect(evidenceAnchorLeaseTtlMs(Number.POSITIVE_INFINITY)).toBe(MAX_EVIDENCE_ANCHOR_LEASE_MS);
  });

  it("periodically publishes the chain head through the queued relayer write and stops cleanly", async () => {
    vi.useFakeTimers();
    readContract.mockRejectedValue({ shortMessage: "EvidenceNotFound" });
    withRelayerContractWrite.mockResolvedValue("0x" + "ab".repeat(32));
    const head = vi.fn().mockResolvedValue({
      chainIndex: 5,
      integrityHash: "cc".repeat(32),
    });
    const store = { head } as never;

    const stop = startEvidenceAnchorScheduler({ intervalMs: 10_000, store });
    expect(head).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(9_999);
    expect(head).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(head).toHaveBeenCalledTimes(1);
    expect(withRelayerContractWrite).toHaveBeenCalledTimes(1);
    expect(withRelayerContractWrite).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      "registerEvidence",
      expect.any(Array),
      expect.objectContaining({ beforeBroadcast: expect.any(Function) }),
    );

    await vi.advanceTimersByTimeAsync(10_000);
    expect(head).toHaveBeenCalledTimes(2);
    expect(withRelayerContractWrite).toHaveBeenCalledTimes(2);

    await stop();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(head).toHaveBeenCalledTimes(2);
  });

  it("reports a failed tick and continues scheduling later ticks", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockRejectedValueOnce(new Error("rpc down")).mockResolvedValue(null);
    const onError = vi.fn();

    const stop = startEvidenceAnchorScheduler({ intervalMs: 10_000, run, onError });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);
    await stop();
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

    const stop = startEvidenceAnchorScheduler({ intervalMs: 10_000, run });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(1);

    resolveFirst(null);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);
    await stop();
  });

  it("does not schedule when the interval is disabled", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValue(null);
    const stop = startEvidenceAnchorScheduler({ intervalMs: 0, run });
    await vi.advanceTimersByTimeAsync(50_000);
    expect(run).not.toHaveBeenCalled();
    await stop();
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
    await stop();
  });

  it("requires an explicit single leader when shared Redis is unavailable", async () => {
    expect(evidenceAnchorLeaderAllowed({} as NodeJS.ProcessEnv)).toBe(false);
    expect(evidenceAnchorLeaderAllowed({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toBe(false);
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

    vi.useFakeTimers();
    redis.state.ready = false;
    redis.state.configuredUrl = null;
    const blocked = vi.fn().mockResolvedValue(null);
    const stopBlocked = startEvidenceAnchorScheduler({ intervalMs: 10_000, run: blocked });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(blocked).not.toHaveBeenCalled();
    await stopBlocked();

    process.env.QTRUST_EVIDENCE_ANCHOR_LEADER = "1";
    const allowed = vi.fn().mockResolvedValue(null);
    const stopAllowed = startEvidenceAnchorScheduler({ intervalMs: 10_000, run: allowed });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(allowed).toHaveBeenCalledTimes(1);
    await stopAllowed();
  });

  it("renews a lease while a long anchor operation is paused past the lease TTL", async () => {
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
    const stopA = startEvidenceAnchorScheduler({ intervalMs: 10_000, run: runA });
    const stopB = startEvidenceAnchorScheduler({ intervalMs: 10_000, run: runB });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();
    expect(redis.state.token).not.toBeNull();

    // Twice the 60s lease TTL: periodic atomic renewal keeps A's lease alive.
    await vi.advanceTimersByTimeAsync(130_000);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();
    expect(redis.state.renewCalls).toBeGreaterThan(0);
    expect(redis.state.token).not.toBeNull();

    const stoppingA = stopA();
    resolveA(null);
    await stoppingA;
    expect(redis.state.token).toBeNull();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(runB).toHaveBeenCalledTimes(1);
    await stopB();
  });

  it("takes over an expired lease and rejects the stale paused holder before commit", async () => {
    vi.useFakeTimers();
    readContract
      .mockImplementationOnce(
        () =>
          new Promise<null>((resolve) => {
            resolveReadA = resolve;
          }),
      )
      .mockRejectedValue({ shortMessage: "EvidenceNotFound" });
    let resolveReadA!: (value: null) => void;
    // Model the real relayer write: the ownership fence runs inside the write
    // (after queue/preflight), so a stale caller rejects before submission.
    withRelayerContractWrite.mockImplementation(
      async (_a: unknown, _b: unknown, _f: unknown, _args: unknown, options?: { beforeBroadcast?: () => Promise<void> }) => {
        await options?.beforeBroadcast?.();
        return "0x" + "ab".repeat(32);
      },
    );
    const head = vi.fn().mockResolvedValue({
      chainIndex: 5,
      integrityHash: "cc".repeat(32),
    });
    const store = { head } as never;
    const onError = vi.fn();

    const stopA = startEvidenceAnchorScheduler({ intervalMs: 10_000, store, onError });
    const stopB = startEvidenceAnchorScheduler({ intervalMs: 10_000, store, onError });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(readContract).toHaveBeenCalledTimes(1);
    expect(redis.state.token).not.toBeNull();

    // A's lease stops renewing and expires at t=70s. B acquires the expired key
    // and anchors; A is still paused inside its pre-write RPC read.
    redis.state.rejectRenewForToken = redis.state.token;
    await vi.advanceTimersByTimeAsync(65_000);
    expect(withRelayerContractWrite).toHaveBeenCalledTimes(1);

    // A resumes. Its beforeBroadcast fence sees the expired/overwritten lease
    // and must reject before the mock can resolve a second transaction.
    resolveReadA(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(withRelayerContractWrite).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));

    await stopA();
    await stopB();
  });

  it("stop awaits the active tick and releases the lease only after it settles", async () => {
    vi.useFakeTimers();
    let resolveTick!: (value: null) => void;
    const run = vi.fn().mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          resolveTick = resolve;
        }),
    );
    const stop = startEvidenceAnchorScheduler({ intervalMs: 10_000, run });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(redis.state.token).not.toBeNull();

    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    expect(redis.state.token).not.toBeNull();

    resolveTick(null);
    await stopping;
    expect(stopped).toBe(true);
    expect(redis.state.token).toBeNull();

    await vi.advanceTimersByTimeAsync(50_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("bounds stalled anchor Redis acquisition so shutdown drains", async () => {
    vi.useFakeTimers();
    redis.client.set.mockImplementationOnce(() => new Promise<"OK" | null>(() => {}));
    const onError = vi.fn();
    const run = vi.fn().mockResolvedValue(null);
    const stop = startEvidenceAnchorScheduler({ intervalMs: 10_000, run, onError });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).not.toHaveBeenCalled();
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS);
    await stopping;
    expect(stopped).toBe(true);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it("bounds stalled anchor Redis renewal during shutdown", async () => {
    vi.useFakeTimers();
    redis.client.eval.mockImplementationOnce(() => new Promise<number>(() => {}));
    const onError = vi.fn();
    const stop = startEvidenceAnchorScheduler({
      intervalMs: 10_000,
      run: async (lease) => {
        await lease.assertHeld();
        return null;
      },
      onError,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS);
    await stopping;
    expect(stopped).toBe(true);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it("bounds stalled anchor Redis release during shutdown", async () => {
    vi.useFakeTimers();
    redis.client.eval.mockImplementationOnce(() => new Promise<number>(() => {}));
    const run = vi.fn().mockResolvedValue(null);
    const stop = startEvidenceAnchorScheduler({ intervalMs: 10_000, run });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS);
    await stopping;
    expect(stopped).toBe(true);
  });
});
