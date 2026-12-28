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
): Promise<AnchorRecord | null> {
  const registry = CONTRACTS.evidenceRegistry;
  if (isZeroAddress(registry)) return null;

  const head = await store.head();
  if (!head) return null;

  const evidenceRoot = `0x${head.integrityHash}` as `0x${string}`;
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .catch((err: any) => {
      // A revert here means "not found"; treat it as absent. Anything else is
      // genuinely unknown, so let it propagate rather than anchoring blindly.
      if (String(err?.shortMessage ?? err?.message ?? "").includes("EvidenceNotFound")) return null;
      throw err;
    });
  if (existing) return { evidenceId, chainIndex: head.chainIndex, integrityHash: head.integrityHash, submitted: false };

  await withRelayerContractWrite(registry, EvidenceRegistryAbi, "registerEvidence", [
    evidenceRoot,
    entryCount,
    ANCHOR_SCAN_TARGET,
    0n, // findingsCount: unvalidated on-chain, meaningless for an anchor
    ZERO_BYTES32, // riskSummaryHash: unvalidated on-chain
  ]);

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
  const ids = (await client.readContract({
    address: registry,
    abi: EvidenceRegistryAbi,
    functionName: "getEvidenceByOwner",
    args: [relayerAddress()],
  })) as readonly `0x${string}`[];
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

export const DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS = 5 * 60 * 1000;
/** Node's setInterval is a signed 32-bit millisecond value; larger delays wrap to 1ms. */
export const MAX_EVIDENCE_ANCHOR_INTERVAL_MS = 2_147_483_647;
const EVIDENCE_ANCHOR_LEASE_KEY = "qtrust:evidence:anchor:lease";

function normalizeIntervalMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.max(1, Math.floor(value)), MAX_EVIDENCE_ANCHOR_INTERVAL_MS);
}

/** Interval for the periodic anchor job; 0 or a non-positive value disables it. */
export function evidenceAnchorIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_EVIDENCE_ANCHOR_INTERVAL_MS;
  return normalizeIntervalMs(Number(raw));
}

/**
 * Without shared Redis, production must explicitly designate one scheduler
 * leader. Development/test keeps the local scheduler available by default.
 */
export function evidenceAnchorLeaderAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.QTRUST_EVIDENCE_ANCHOR_LEADER?.trim();
  if (flag === "1") return true;
  if (flag === "0") return false;
  return env.NODE_ENV !== "production";
}

async function acquireEvidenceAnchorLease(
  intervalMs: number,
): Promise<(() => Promise<void>) | null> {
  const redis = getSharedRedis();
  if (isSharedRedisReady(redis)) {
    const token = randomUUID();
    const ttlMs = Math.min(Math.max(intervalMs * 2, 60_000), 24 * 60 * 60 * 1000);
    const result = await redis.set(
      EVIDENCE_ANCHOR_LEASE_KEY,
      token,
      "PX",
      ttlMs,
      "NX",
    );
    if (result !== "OK") return null;
    return async () => {
      try {
        await redis.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          EVIDENCE_ANCHOR_LEASE_KEY,
          token,
        );
      } catch {
        // The lease has a TTL; a failed release cannot hold it forever.
      }
    };
  }
  if (configuredSharedRedisUrl() !== null) return null;
  if (!evidenceAnchorLeaderAllowed()) return null;
  return async () => {};
}

export interface EvidenceAnchorSchedulerOptions {
  intervalMs?: number;
  store?: EvidenceStore;
  run?: () => Promise<AnchorRecord | null>;
  onError?: (err: unknown) => void;
  acquireLease?: () => Promise<(() => Promise<void>) | null>;
}

/**
 * Periodically publish the current evidence-chain head. The relayer write is
 * already serialized by `withRelayerContractWrite`. With shared Redis, each
 * tick holds a compare-and-delete lease so replicas cannot anchor concurrently.
 * Without shared Redis, production requires `QTRUST_EVIDENCE_ANCHOR_LEADER=1`
 * on exactly one replica; development/test allows a local scheduler by default.
 * The returned stop function is wired to server shutdown.
 */
export function startEvidenceAnchorScheduler(
  options: EvidenceAnchorSchedulerOptions = {},
): () => void {
  if (!anchorConfigured()) return () => {};
  const intervalMs = normalizeIntervalMs(
    options.intervalMs ?? evidenceAnchorIntervalMs(),
  );
  if (intervalMs === 0) return () => {};

  const run = options.run ?? (() => anchorEvidenceHead(options.store));
  const acquireLease =
    options.acquireLease ?? (() => acquireEvidenceAnchorLease(intervalMs));
  let stopped = false;
  let inFlight = false;
  const tick = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    let releaseLease: (() => Promise<void>) | null = null;
    try {
      releaseLease = await acquireLease();
      if (!releaseLease || stopped) return;
      await run();
    } catch (err) {
      try {
        options.onError?.(err);
      } catch {
        // A logger failure must not break future scheduling.
      }
    } finally {
      try {
        await releaseLease?.();
      } catch {
        // The lease expires by TTL.
      }
      inFlight = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
