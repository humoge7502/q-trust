import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * QT-20 part 2: the evidence-chain head anchor read path.
 *
 * These three cases are the first to exercise `readLatestAnchor` at all. The
 * existing suite never reaches it because `anchorConfigured()` reads
 * `CONTRACTS.evidenceRegistry` at module load and every other test runs with
 * the zero address, so the whole anchor block is skipped.
 *
 * The env var must be set BEFORE the dynamic import below. A static import
 * would capture `0x0`, `anchorConfigured()` would return false, and these
 * tests would pass while proving nothing.
 */
process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS = "0x1111111111111111111111111111111111111111";
// Anvil account 0. Never funded, never used for a broadcast: `readContract`
// is mocked and the write path is not reached here. `relayerAddress()` throws
// when this is unset, which would masquerade as a "no anchor" result.
process.env.QTRUST_RELAYER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

const { readContract, writeContract } = vi.hoisted(() => ({
  readContract: vi.fn(),
  writeContract: vi.fn(),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({ readContract }),
  getWalletClient: () => ({ writeContract }),
  getPooledClient: () => ({ readContract }),
}));

const { readLatestAnchor, verifyAnchorAgainstChain } = await import(
  "../src/services/evidence-anchor.js"
);

describe("readLatestAnchor (QT-20 anchor consultation)", () => {
  beforeEach(() => {
    readContract.mockReset();
  });

  it("returns null when nothing has been anchored", async () => {
    readContract.mockResolvedValueOnce([]);
    expect(await readLatestAnchor()).toBeNull();
  });

  it("returns the newest anchor with a de-prefixed head hash", async () => {
    // integrityHash is returned without the 0x prefix because
    // LedgerEntry.integrityHash is stored as 64 bare hex characters; the route
    // compares it directly against the local head.
    readContract
      .mockResolvedValueOnce([`0x${"aa".repeat(32)}`])
      .mockResolvedValueOnce({ evidenceRoot: `0x${"bb".repeat(32)}`, entryCount: 7n });

    expect(await readLatestAnchor()).toEqual({
      evidenceId: `0x${"aa".repeat(32)}`,
      chainIndex: 7,
      integrityHash: "bb".repeat(32),
    });
  });

  it("propagates an owner-query failure instead of reporting 'no anchor'", async () => {
    // A transport failure must not be reported as chain_head_not_anchored:
    // that tells an operator "you never anchored" when the truth is the node
    // is unreachable. The route turns this into evidence_anchor_unavailable.
    readContract.mockRejectedValueOnce(new Error("rpc down"));
    await expect(readLatestAnchor()).rejects.toThrow(/rpc down/);
    expect(readContract).toHaveBeenCalledTimes(1);
  });

  it("does not re-anchor an existing head (DuplicateEvidence would revert)", async () => {
    // The contract derives evidenceId = keccak256(owner, root, count) and
    // REVERTS DuplicateEvidence on a repeat rather than ignoring it, so the
    // pre-check is what keeps a background anchorer from spending gas on a
    // revert every tick.
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidence") {
        return { evidenceRoot: `0x${"cc".repeat(32)}`, entryCount: 3n };
      }
      throw new Error(`unexpected: ${call.functionName}`);
    });

    const { anchorEvidenceHead } = await import("../src/services/evidence-anchor.js");
    const store = {
      head: async () => ({ chainIndex: 3, integrityHash: "cc".repeat(32) }),
    } as never;

    const out = await anchorEvidenceHead(store);
    expect(out).toMatchObject({ submitted: false, chainIndex: 3 });
    // The negative assertion is the actual content: a function that went on to
    // write would still satisfy the return value.
    expect(writeContract).not.toHaveBeenCalled();
  });
});

describe("verifyAnchorAgainstChain (QT-59 historical anchors)", () => {
  const entries = [
    { chainIndex: 0, integrityHash: "aa".repeat(32) },
    { chainIndex: 1, integrityHash: "bb".repeat(32) },
  ];

  it("accepts an anchor at a retained historical index when newer entries exist", () => {
    expect(
      verifyAnchorAgainstChain({ chainIndex: 0, integrityHash: "aa".repeat(32) }, entries),
    ).toMatchObject({ valid: true, anchoredIndex: 0, localHeadIndex: 1 });
  });

  it("rejects anchors ahead of the local chain, mismatched hashes, and evicted indexes", () => {
    expect(
      verifyAnchorAgainstChain({ chainIndex: 2, integrityHash: "cc".repeat(32) }, entries),
    ).toMatchObject({ valid: false, reason: "chain_head_mismatch" });
    expect(
      verifyAnchorAgainstChain({ chainIndex: 0, integrityHash: "cc".repeat(32) }, entries),
    ).toMatchObject({ valid: false, reason: "chain_head_mismatch" });
    const retained = entries.filter((entry) => entry.chainIndex === 1);
    expect(
      verifyAnchorAgainstChain({ chainIndex: 0, integrityHash: "aa".repeat(32) }, retained),
    ).toMatchObject({ valid: false, reason: "anchor_index_not_retained" });
  });
});
