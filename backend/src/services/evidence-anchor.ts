/**
 * Evidence-chain head anchoring (QT-20, part 2).
 *
 * Part 1 made `evidence_chain` append-only with BEFORE UPDATE/DELETE/TRUNCATE
 * triggers, which stops in-place edits. It does not stop a DB-level principal
 * rewriting the tail and recomputing a self-consistent hash chain: nothing
 * outside the database knows what the head is supposed to be. This module
 * publishes (chainIndex, integrityHash) to EvidenceRegistry so an external
 * observer can tell a rewritten chain from an intact one.
 *
 * The identity is the chain INDEX, never the retained-row count. The JSONL
 * backend evicts its oldest entry once the chain exceeds
 * MAX_EVIDENCE_CHAIN_LENGTH while chainIndex keeps climbing, so a
 * count-keyed anchor would drift after eviction and then happily match a
 * rewritten chain — exactly the failure an anchor exists to catch.
 */
import { randomUUID } from "node:crypto";
import { encodeAbiParameters, keccak256 } from "viem";
import { CONTRACTS, isZeroAddress } from "../config.js";
import { EvidenceRegistryAbi } from "../lib/abis.js";
import { getPublicClient } from "./rpc-pool.js";
import { relayerAddress, withRelayerContractWrite } from "./attestation.js";
import { evidenceStore, type EvidenceStore } from "./evidence-store.js";
import {
  configuredSharedRedisUrl,
  getSharedRedis,
  isSharedRedisReady,
} from "./shared-redis.js";

/**
 * Sentinel scan target for an anchor record. `StringBounds.checkDID` is a
 * length check only (DID_MAX = 128), so this passes without being a DID.
 */
export const ANCHOR_SCAN_TARGET = "evidence-chain-head";

/** riskSummaryHash is unvalidated on-chain; an anchor record carries nothing. */
const ZERO_BYTES32 = `0x${"0".repeat(64)}` as const;

export interface AnchorRecord {
  evidenceId: `0x${string}`;
  chainIndex: number;
  integrityHash: string;
  /** False when this (index, hash) pair was already anchored. */
  submitted: boolean;
}

/** True when the evidence registry is deployed/configured. */
export function anchorConfigured(): boolean {
  return !isZeroAddress(CONTRACTS.evidenceRegistry);
}

/**
 * Anchor the current chain head. Returns null when there is nothing to anchor
 * (registry not configured, or the chain is empty).
 */
export async function anchorEvidenceHead(
  store: EvidenceStore = evidenceStore,
  options: {
    /**
     * Called after the local head has been read and immediately before the
     * only on-chain commit. The scheduler uses this to prove it still owns
     * the shared anchor lease after a potentially long RPC read.
     */
    beforeBroadcast?: () => Promise<void>;
  } = {},
): Promise<AnchorRecord | null> {
  const registry = CONTRACTS.evidenceRegistry;
  if (isZeroAddress(registry)) return null;

  const head = await store.head();
  if (!head) return null;

  const evidenceRoot: `0x${string}` = `0x${head.integrityHash}`;
  const entryCount = BigInt(head.chainIndex);
  const owner = relayerAddress();

  // Mirrors EvidenceRegistry._registerEvidence:
  //   evidenceId = keccak256(abi.encode(owner_, evidenceRoot, entryCount))
  const evidenceId = keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "bytes32" }, { type: "uint256" }],
      [owner, evidenceRoot, entryCount],
    ),
  );

  // _registerEvidence REVERTS DuplicateEvidence on a repeat — it is not an
  // idempotent no-op. Retrying that revert would burn gas on every tick, so
  // existence is checked first. An RPC failure falls through to the write,
  // where a duplicate surfaces as a receipt revert.
  const existing = await getPublicClient()
    .readContract({
      address: registry,
      abi: EvidenceRegistryAbi,
      functionName: "getEvidence",
      args: [evidenceId],
    })
    .catch((err: unknown) => {
      const e = err as { shortMessage?: unknown; message?: unknown } | null | undefined;
      const message =
        typeof e?.shortMessage === "string"
          ? e.shortMessage
          : typeof e?.message === "string"
            ? e.message
            : "";
      // A revert here means "not found"; treat it as absent. Anything else is
      // genuinely unknown, so let it propagate rather than anchoring blindly.
      if (message.includes("EvidenceNotFound")) return null;
      throw err;
    });
  if (existing) return { evidenceId, chainIndex: head.chainIndex, integrityHash: head.integrityHash, submitted: false };

  // A lease renewed while the read was in flight can still be lost before the
  // broadcast (for example after a Redis failover). Fail closed here rather
  // than letting a stale replica submit a second anchor transaction.
  // The relayer write re-proves this ownership fence after its queue/financial
  // preflight and again inside the fenced signing step immediately before
  // submission, so a lease lost while queued cannot broadcast a stale anchor.
  await withRelayerContractWrite(
    registry,
    EvidenceRegistryAbi,
    "registerEvidence",
    [
      evidenceRoot,
      entryCount,
      ANCHOR_SCAN_TARGET,
      0n, // findingsCount: unvalidated on-chain, meaningless for an anchor
      ZERO_BYTES32, // riskSummaryHash: unvalidated on-chain
    ],
    {
      budgetScope: "system:evidence-anchor",
      operation: "registerEvidence",
      beforeBroadcast: options.beforeBroadcast,
    },
  );

  return { evidenceId, chainIndex: head.chainIndex, integrityHash: head.integrityHash, submitted: true };
}

export interface AnchorHead {
  evidenceId: `0x${string}`;
  chainIndex: number;
  integrityHash: string;
}

/**
 * Read the newest anchor published by this relayer, or null when none exists.
 *
 * Uses getEvidenceByOwner so "no anchor published" is distinguishable from
 * "anchor published but mismatched" — deriving the id locally would report a
 * rewritten chain as merely unanchored.
 */
export async function readLatestAnchor(): Promise<AnchorHead | null> {
  const registry = CONTRACTS.evidenceRegistry;
  if (isZeroAddress(registry)) return null;

  const client = getPublicClient();
  // No .catch here: getEvidenceByOwner is a view returning an array, so it has
  // no legitimate revert for "not found". Swallowing a transport failure would
  // report an RPC outage as chain_head_not_anchored, hiding the outage from the
  // operator. Let it throw so the route answers evidence_anchor_unavailable.
  const rawIds: unknown = await client.readContract({
    address: registry,
    abi: EvidenceRegistryAbi,
    functionName: "getEvidenceByOwner",
    args: [relayerAddress()],
  });
  const ids: readonly `0x${string}`[] = Array.isArray(rawIds)
    ? (rawIds as readonly `0x${string}`[])
    : [];
  if (!ids || ids.length === 0) return null;

  const evidenceId = ids[ids.length - 1];
  const record = (await client.readContract({
    address: registry,
    abi: EvidenceRegistryAbi,
    functionName: "getEvidence",
    args: [evidenceId],
  })) as { evidenceRoot: `0x${string}`; entryCount: bigint };

  return {
    evidenceId,
    chainIndex: Number(record.entryCount),
    integrityHash: record.evidenceRoot.slice(2),
  };
}

/** Automatic anchoring is opt-in: an unset interval leaves it disabled. */
export const DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS = 0;
export const MIN_EVIDENCE_ANCHOR_INTERVAL_MS = 10_000;
/** Keep timer delays inside Node's signed 32-bit millisecond range. */
export const MAX_EVIDENCE_ANCHOR_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MIN_EVIDENCE_ANCHOR_LEASE_MS = 60_000;
export const MAX_EVIDENCE_ANCHOR_LEASE_MS = 10 * 60 * 1000;
/** Upper bound for a single Redis lease command so shutdown can drain. */
export const EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS = 5_000;
const EVIDENCE_ANCHOR_LEASE_KEY = "qtrust:evidence:anchor:lease";
const RENEW_LEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('pexpire', KEYS[1], ARGV[2]) return 1 else return 0 end";
const RELEASE_LEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

function normalizeIntervalMs(value: number, minimumMs = 1): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const floored = Math.floor(value);
  if (floored < minimumMs) return 0;
  return Math.min(floored, MAX_EVIDENCE_ANCHOR_INTERVAL_MS);
}

/**
 * Interval for the periodic anchor job. Disabled when unset; values below the
 * 10s minimum (or invalid values) are rejected rather than silently clamped up.
 */
export function evidenceAnchorIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS?.trim();
  if (!raw) return 0;
  return normalizeIntervalMs(Number(raw), MIN_EVIDENCE_ANCHOR_INTERVAL_MS);
}

/**
 * Bound the shared lease independently of the interval. Long on-chain
 * operations are covered by renewal, not by an unbounded TTL.
 */
export function evidenceAnchorLeaseTtlMs(intervalMs: number): number {
  const scaled = Number.isFinite(intervalMs) ? Math.floor(intervalMs) * 2 : MAX_EVIDENCE_ANCHOR_LEASE_MS;
  return Math.min(Math.max(scaled, MIN_EVIDENCE_ANCHOR_LEASE_MS), MAX_EVIDENCE_ANCHOR_LEASE_MS);
}

/**
 * Without shared Redis, the operator must explicitly designate one scheduler
 * leader. Automatic anchoring never assumes a process-local lock is exclusive
 * across replicas.
 */
export function evidenceAnchorLeaderAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.QTRUST_EVIDENCE_ANCHOR_LEADER?.trim() === "1";
}

export interface EvidenceAnchorLease {
  readonly ttlMs: number;
  /** Atomically extend the lease only if this holder still owns it. */
  renew(): Promise<boolean>;
  /** Throw when this holder is no longer allowed to submit an anchor. */
  assertHeld(): Promise<void>;
  /** Compare-and-delete; safe to call more than once. */
  release(): Promise<void>;
}

function withEvidenceAnchorRedisDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  void promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function acquireEvidenceAnchorLease(
  ttlMs: number,
): Promise<EvidenceAnchorLease | null> {
  const redis = getSharedRedis();
  if (isSharedRedisReady(redis)) {
    const token = randomUUID();
    const pendingAcquire = redis.set(
      EVIDENCE_ANCHOR_LEASE_KEY,
      token,
      "PX",
      ttlMs,
      "NX",
    );
    let result: "OK" | null;
    try {
      result = await withEvidenceAnchorRedisDeadline(
        pendingAcquire,
        EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS,
        "Evidence anchor lease acquisition timed out",
      );
    } catch (err) {
      // A delayed SET may still land after our deadline; remove the token so it
      // does not pin the lease for its full TTL.
      void pendingAcquire.then(
        (late) => {
          if (late === "OK") {
            void withEvidenceAnchorRedisDeadline(
              redis.eval(
                RELEASE_LEASE_SCRIPT,
                1,
                EVIDENCE_ANCHOR_LEASE_KEY,
                token,
              ),
              EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS,
              "Evidence anchor late-release timed out",
            ).catch(() => undefined);
          }
        },
        () => undefined,
      );
      throw err;
    }
    if (result !== "OK") return null;
    let released = false;
    let held = true;
    const renew = async (): Promise<boolean> => {
      if (released || !held) return false;
      try {
        const renewed = await withEvidenceAnchorRedisDeadline(
          redis.eval(
            RENEW_LEASE_SCRIPT,
            1,
            EVIDENCE_ANCHOR_LEASE_KEY,
            token,
            ttlMs,
          ),
          EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS,
          "Evidence anchor lease renewal timed out",
        );
        held = Number(renewed) === 1;
      } catch {
        held = false;
      }
      return held;
    };
    return {
      ttlMs,
      renew,
      async assertHeld() {
        if (!(await renew())) {
          throw new Error("Evidence anchor lease lost; refusing to submit an anchor");
        }
      },
      async release() {
        if (released) return;
        released = true;
        held = false;
        try {
          await withEvidenceAnchorRedisDeadline(
            redis.eval(
              RELEASE_LEASE_SCRIPT,
              1,
              EVIDENCE_ANCHOR_LEASE_KEY,
              token,
            ),
            EVIDENCE_ANCHOR_REDIS_COMMAND_TIMEOUT_MS,
            "Evidence anchor lease release timed out",
          );
        } catch {
          // The lease has a TTL; a failed release cannot hold it forever.
        }
      },
    };
  }
  if (configuredSharedRedisUrl() !== null) return null;
  if (!evidenceAnchorLeaderAllowed()) return null;
  return {
    ttlMs,
    renew: () => Promise.resolve(true),
    async assertHeld() {},
    async release() {},
  };
}

export interface EvidenceAnchorSchedulerOptions {
  intervalMs?: number;
  store?: EvidenceStore;
  run?: (lease: EvidenceAnchorLease) => Promise<AnchorRecord | null>;
  onError?: (err: unknown) => void;
  acquireLease?: (ttlMs: number) => Promise<EvidenceAnchorLease | null>;
}

/**
 * Periodically publish the current evidence-chain head. The relayer write is
 * already serialized in-process by `withRelayerContractWrite`. With shared
 * Redis, each tick holds a bounded lease that is renewed independently while
 * the on-chain call is in flight; the anchor's final commit guard re-proves
 * ownership so a replica whose lease expired cannot submit after a takeover.
 * Without shared Redis, the operator must set QTRUST_EVIDENCE_ANCHOR_LEADER=1
 * on exactly one replica. The returned stop function drains the active tick
 * and is awaited by server shutdown.
 */
export function startEvidenceAnchorScheduler(
  options: EvidenceAnchorSchedulerOptions = {},
): () => Promise<void> {
  if (!anchorConfigured()) return async () => {};
  const intervalMs = normalizeIntervalMs(
    options.intervalMs ?? evidenceAnchorIntervalMs(),
    MIN_EVIDENCE_ANCHOR_INTERVAL_MS,
  );
  if (intervalMs === 0) return async () => {};

  const run =
    options.run ??
    ((lease: EvidenceAnchorLease) =>
      anchorEvidenceHead(options.store, { beforeBroadcast: () => lease.assertHeld() }));
  const acquireLease =
    options.acquireLease ??
    ((ttlMs: number) => acquireEvidenceAnchorLease(ttlMs));
  let stopped = false;
  let activeTick: Promise<void> | null = null;
  const tick = async () => {
    if (stopped) return;
    let lease: EvidenceAnchorLease | null = null;
    let renewalTimer: NodeJS.Timeout | null = null;
    try {
      lease = await acquireLease(evidenceAnchorLeaseTtlMs(intervalMs));
      if (!lease || stopped) return;
      let renewing = false;
      renewalTimer = setInterval(() => {
        if (renewing) return;
        if (!lease) {
          renewing = false;
          return;
        }
        const heldLease = lease;
        renewing = true;
        void heldLease
          .renew()
          .catch(() => false)
          .finally(() => {
            renewing = false;
          });
      }, Math.max(1_000, Math.min(Math.floor(lease.ttlMs / 3), 60_000)));
      renewalTimer.unref?.();
      await run(lease);
    } catch (err) {
      try {
        options.onError?.(err);
      } catch {
        // A logger failure must not break future scheduling.
      }
    } finally {
      if (renewalTimer) clearInterval(renewalTimer);
      if (lease) {
        try {
          await lease.release();
        } catch {
          // The lease expires by TTL.
        }
      }
    }
  };

  const timer = setInterval(() => {
    if (stopped || activeTick) return;
    const current = tick().catch((err) => {
      try {
        options.onError?.(err);
      } catch {
        // A logger failure must not break future scheduling.
      }
    });
    activeTick = current;
    void current.then(
      () => {
        if (activeTick === current) activeTick = null;
      },
      () => {
        if (activeTick === current) activeTick = null;
      },
    );
  }, intervalMs);
  timer.unref?.();
  return async () => {
    stopped = true;
    clearInterval(timer);
    if (activeTick) await activeTick;
  };
}
