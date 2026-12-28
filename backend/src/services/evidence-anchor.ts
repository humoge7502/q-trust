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
import { encodeAbiParameters, keccak256 } from "viem";
import { CONTRACTS, isZeroAddress } from "../config.js";
import { EvidenceRegistryAbi } from "../lib/abis.js";
import { getPublicClient } from "./rpc-pool.js";
import { relayerAddress, withRelayerContractWrite } from "./attestation.js";
import { evidenceStore, type EvidenceStore } from "./evidence-store.js";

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

export interface AnchorChainCheck {
  valid: boolean;
  reason?: "chain_head_mismatch" | "anchor_index_not_retained";
  detail?: string;
  anchoredIndex: number;
  localHeadIndex: number;
}

/**
 * QT-59: verify a published anchor against the matching historical index in
 * the local chain, not only against the current head. Newer local entries are
 * expected after an anchor was published; the anchored index/hash must still
 * exist unchanged in retained history.
 */
export function verifyAnchorAgainstChain(
  anchor: Pick<AnchorHead, "chainIndex" | "integrityHash">,
  entries: ReadonlyArray<{ chainIndex: number; integrityHash: string }>,
): AnchorChainCheck {
  const localHead = entries[entries.length - 1];
  const localHeadIndex = localHead?.chainIndex ?? -1;
  if (!localHead || !Number.isInteger(anchor.chainIndex) || anchor.chainIndex < 0) {
    return {
      valid: false,
      reason: "chain_head_mismatch",
      detail: "Published anchor does not match an available local chain index",
      anchoredIndex: anchor.chainIndex,
      localHeadIndex,
    };
  }
  if (anchor.chainIndex > localHead.chainIndex) {
    return {
      valid: false,
      reason: "chain_head_mismatch",
      detail: "Published anchor is ahead of the local evidence chain",
      anchoredIndex: anchor.chainIndex,
      localHeadIndex,
    };
  }
  const anchoredEntry = entries.find((entry) => entry.chainIndex === anchor.chainIndex);
  if (!anchoredEntry) {
    return {
      valid: false,
      reason: "anchor_index_not_retained",
      detail: `Anchored chain index ${anchor.chainIndex} is no longer retained locally`,
      anchoredIndex: anchor.chainIndex,
      localHeadIndex,
    };
  }
  if (anchoredEntry.integrityHash !== anchor.integrityHash) {
    return {
      valid: false,
      reason: "chain_head_mismatch",
      detail: "Published anchor does not match the local chain at the anchored index",
      anchoredIndex: anchor.chainIndex,
      localHeadIndex,
    };
  }
  return { valid: true, anchoredIndex: anchor.chainIndex, localHeadIndex };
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
