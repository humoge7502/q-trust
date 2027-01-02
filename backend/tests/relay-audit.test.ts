import { describe, it, expect, vi, beforeEach } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from "viem";
import { AuditRegistryAbi } from "../src/lib/abis.js";

const SIGNER = "0x1111111111111111111111111111111111111111";
const AUDIT_REGISTRY = "0x3333333333333333333333333333333333333333";
const TX_HASH = "0x" + "ab".repeat(32);
const AUDIT_ID = "0x" + "cd".repeat(32);

process.env.NODE_ENV = "test";
process.env.QTRUST_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
process.env.QTRUST_ASSET_REGISTRY_ADDRESS = "0x" + "11".repeat(20);
process.env.QTRUST_VENDOR_REGISTRY_ADDRESS = "0x" + "22".repeat(20);
process.env.QTRUST_MIGRATION_REGISTRY_ADDRESS = "0x" + "44".repeat(20);
process.env.QTRUST_AUDIT_REGISTRY_ADDRESS = AUDIT_REGISTRY;

// Mutable per-test state consumed by the readContract implementation
// (mockResolvedValue would clobber the hasRole/nonces branching).
let nonceValue = 0n;
let signerHasRole = true;
vi.mock("../src/services/rpc-pool.js", () => {
  const calls = {
    readContract: vi.fn().mockImplementation(async ({ functionName }) => {
      // Audit H-3 role pre-check: hasRole answered from signerHasRole;
      // nonces from nonceValue.
      if (functionName === "hasRole") {
        return signerHasRole;
      }
      return nonceValue;
    }),
    writeContract: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
  };
  return {
    getPublicClient: () => ({
      readContract: calls.readContract,
      waitForTransactionReceipt: calls.waitForTransactionReceipt,
    }),
    getWalletClient: () => ({
      writeContract: calls.writeContract,
    }),
    __mockCalls: calls,
  };
});

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    recoverTypedDataAddress: vi.fn(async () => SIGNER),
  };
});

const { relaySignedAudit, getAuditNonce, EIP712_AUDIT_DOMAIN, EIP712_AUDIT_TYPES } =
  await import("../src/services/attestation.js");
const { recoverTypedDataAddress } = await import("viem");
type RpcMockCalls = {
  readContract: ReturnType<typeof vi.fn>;
  writeContract: ReturnType<typeof vi.fn>;
  waitForTransactionReceipt: ReturnType<typeof vi.fn>;
};
const { __mockCalls: calls } = (await import("../src/services/rpc-pool.js")) as unknown as {
  __mockCalls: RpcMockCalls;
};

function validPayload() {
  return {
    orgDid: "0x9999999999999999999999999999999999999999",
    result: 1,
    assetsReviewed: 10,
    assetsMigrated: 4,
    reportHash: "0x" + "ef".repeat(32),
    reportURI: "ipfs://bafyauditreport",
    nonce: 0,
    deadline: Math.floor(Date.now() / 1000) + 3600,
    signature: "0x" + "be".repeat(65),
  };
}

/**
 * Build a REAL raw log for AuditPosted — the shape viem's
 * waitForTransactionReceipt actually returns: { address, topics, data }, with
 * no eventName and no args. The previous fixture invented { eventName, args },
 * an object viem never produces, so it passed against a decoder that could
 * never work on a live chain.
 */
function auditPostedLog(): Log {
  const topics = encodeEventTopics({
    abi: AuditRegistryAbi as Abi,
    eventName: "AuditPosted",
    args: {
      auditId: AUDIT_ID as `0x${string}`,
      orgDid: "0x9999999999999999999999999999999999999999",
      auditorDid: SIGNER,
    },
  });
  const data = encodeAbiParameters(
    [
      { name: "result", type: "uint8" },
      { name: "assetsReviewed", type: "uint256" },
      { name: "assetsMigrated", type: "uint256" },
      { name: "reportHash", type: "bytes32" },
      { name: "reportURI", type: "string" },
      { name: "timestamp", type: "uint256" },
    ],
    [1, 10n, 4n, `0x${"ef".repeat(32)}`, "ipfs://bafyauditreport", 1_700_000_000n],
  );
  return {
    address: AUDIT_REGISTRY,
    topics,
    data,
    blockNumber: 1n,
    blockHash: `0x${"0b".repeat(32)}`,
    transactionHash: TX_HASH,
    transactionIndex: 0,
    logIndex: 0,
    removed: false,
  } as unknown as Log;
}

describe("relaySignedAudit (EIP-712 gasless audit posting)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nonceValue = 0n;
    signerHasRole = true;
    calls.writeContract.mockResolvedValue(TX_HASH);
    calls.waitForTransactionReceipt.mockResolvedValue({
      status: "success",
      transactionHash: TX_HASH,
      logs: [auditPostedLog()],
    });
  });

  it("submits postAuditSigned with the contract's exact argument order", async () => {
    const payload = validPayload();
    const result = await relaySignedAudit(payload);

    expect(calls.readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: AUDIT_REGISTRY,
        functionName: "nonces",
        args: [SIGNER],
      }),
    );
    expect(calls.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: AUDIT_REGISTRY,
        functionName: "postAuditSigned",
        args: [
          payload.orgDid,
          payload.result,
          10n,
          4n,
          payload.reportHash,
          payload.reportURI,
          0n,
          BigInt(payload.deadline),
          payload.signature,
        ],
      }),
    );
    expect(result).toEqual({
      txHash: TX_HASH,
      auditorDid: SIGNER,
      orgDid: payload.orgDid,
      auditId: AUDIT_ID,
    });
    expect(recoverTypedDataAddress).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: EIP712_AUDIT_DOMAIN,
        types: EIP712_AUDIT_TYPES,
        primaryType: "Audit",
      }),
    );
  });

  it("rejects a bad EIP-712 signature before any chain interaction", async () => {
    vi.mocked(recoverTypedDataAddress).mockRejectedValueOnce(new Error("bad sig"));
    await expect(relaySignedAudit(validPayload())).rejects.toThrow(
      /signature verification failed/,
    );
    expect(calls.writeContract).not.toHaveBeenCalled();
  });

  it("rejects a stale/replayed nonce without submitting", async () => {
    nonceValue = 5n;
    await expect(relaySignedAudit(validPayload())).rejects.toThrow(/Nonce mismatch/);
    expect(calls.writeContract).not.toHaveBeenCalled();
  });

  it("rejects malformed reportHash and orgDid client-side", async () => {
    await expect(
      relaySignedAudit({ ...validPayload(), reportHash: "0x1234" }),
    ).rejects.toThrow(/reportHash/);
    await expect(
      relaySignedAudit({ ...validPayload(), orgDid: "not-an-address" }),
    ).rejects.toThrow(/orgDid/);
    expect(calls.writeContract).not.toHaveBeenCalled();
  });

  it("returns empty auditId when the receipt has no AuditPosted log", async () => {
    calls.waitForTransactionReceipt.mockResolvedValue({
      status: "success",
      transactionHash: TX_HASH,
      logs: [],
    });
    const result = await relaySignedAudit(validPayload());
    expect(result.auditId).toBe("");
    expect(result.txHash).toBe(TX_HASH);
  });

  // QT-02: a mined-but-reverted transaction still resolves a receipt. Before
  // this guard the relay reported success and the caller never learned.
  it("QT-02: throws instead of reporting success when the tx reverted", async () => {
    calls.waitForTransactionReceipt.mockResolvedValue({
      status: "reverted",
      transactionHash: TX_HASH,
      logs: [],
    });
    await expect(relaySignedAudit(validPayload())).rejects.toThrow(
      /postAuditSigned transaction reverted on-chain/,
    );
  });

  it("QT-02: refuses a receipt with no success status", async () => {
    calls.waitForTransactionReceipt.mockResolvedValue({ logs: [] });
    await expect(relaySignedAudit(validPayload())).rejects.toThrow(
      /no success status/,
    );
  });

  it("audit H-3: rejects signers without AUDITOR_ROLE before broadcasting", async () => {
    signerHasRole = false;
    await expect(relaySignedAudit(validPayload())).rejects.toThrow(/AUDITOR_ROLE/);
    expect(calls.writeContract).not.toHaveBeenCalled();
  });

  it("getAuditNonce reads the on-chain nonce for an auditor", async () => {
    nonceValue = 7n;
    const nonce = await getAuditNonce(SIGNER as `0x${string}`);
    expect(nonce).toBe(7n);
    expect(calls.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "nonces", args: [SIGNER] }),
    );
  });
});
