import type { Redis } from "ioredis";
import { WaitForTransactionReceiptTimeoutError } from "viem";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setSharedRedisForTests } from "../src/services/shared-redis.js";

/**
 * QT-69 review: pending signer-nonce claims live outside the short-lived EOA
 * lease. While a signed transaction awaits its receipt the contract nonce has
 * not advanced, so an identical signed request must not reach writeContract a
 * second time. Covers all four signed helpers, the pre-broadcast release, and
 * retention across background receipt reconciliation.
 */

const TX_HASH = `0x${"ab".repeat(32)}` as const;
const SIGNER = "0x1111111111111111111111111111111111111111" as const;
const AUDIT_REGISTRY = "0x3333333333333333333333333333333333333333";
const SPEND_KEY = "qtrust:relayer:spend:v2";

process.env.NODE_ENV = "test";
process.env.QTRUST_RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
process.env.QTRUST_ASSET_REGISTRY_ADDRESS = "0x" + "11".repeat(20);
process.env.QTRUST_VENDOR_REGISTRY_ADDRESS = "0x" + "22".repeat(20);
process.env.QTRUST_MIGRATION_REGISTRY_ADDRESS = "0x" + "44".repeat(20);
process.env.QTRUST_AUDIT_REGISTRY_ADDRESS = AUDIT_REGISTRY;
process.env.QTRUST_RELAYER_MAX_QUEUE = "4";
process.env.QTRUST_RELAYER_QUEUE_TIMEOUT_MS = "1000";
process.env.QTRUST_RELAYER_LOCK_TTL_MS = "5000";
process.env.QTRUST_RELAYER_RECEIPT_TIMEOUT_MS = "1000";
process.env.QTRUST_API_KEYS = "operator-test-key";
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;

class FakeRedis {
  status = "ready";
  readonly store = new Map<string, { value: string; expiresAt: number }>();
  readonly zsets = new Map<string, Map<string, number>>();
  readonly hashes = new Map<string, Map<string, string>>();

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK" | null> {
    let ttlMs: number | null = null;
    let nx = false;
    for (let i = 0; i < args.length; i += 1) {
      const token = String(args[i]).toUpperCase();
      if (token === "PX") ttlMs = Number(args[++i]);
      else if (token === "NX") nx = true;
    }
    if (nx && this.store.has(key)) return null;
    this.store.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : Date.now() + ttlMs,
    });
    return "OK";
  }

  async eval(
    script: string,
    _numKeys: number,
    key: string,
    token: string,
    ...args: unknown[]
  ): Promise<number> {
    const entry = this.store.get(key);
    if (!entry || entry.value !== token) return 0;
    if (script.includes("pexpire")) {
      entry.expiresAt = Date.now() + Number(args[0]);
      return 1;
    }
    if (script.includes("del")) {
      this.store.delete(key);
      return 1;
    }
    return 0;
  }

  async zadd(key: string, score: number | string, member: string): Promise<number> {
    const set = this.zsets.get(key) ?? new Map<string, number>();
    const existed = set.has(member);
    set.set(member, Number(score));
    this.zsets.set(key, set);
    return existed ? 0 : 1;
  }

  async zremrangebyscore(): Promise<number> {
    return 0;
  }

  async zrangebyscore(): Promise<string[]> {
    return [];
  }

  async expire(): Promise<number> {
    return 1;
  }

  async hset(key: string, field: string, value: string): Promise<number> {
    const map = this.hashes.get(key) ?? new Map<string, string>();
    const existed = map.has(field);
    map.set(field, value);
    this.hashes.set(key, map);
    return existed ? 0 : 1;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    const map = this.hashes.get(key);
    if (!map) return 0;
    let removed = 0;
    for (const field of fields) {
      if (map.delete(field)) removed += 1;
    }
    if (map.size === 0) this.hashes.delete(key);
    return removed;
  }
}

const fakeRedis = new FakeRedis();
setSharedRedisForTests(fakeRedis as unknown as Redis);

const mocks = vi.hoisted(() => ({
  writeContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: vi.fn(),
  getBalance: vi.fn(),
  getBlock: vi.fn(),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    waitForTransactionReceipt: mocks.waitForTransactionReceipt,
    readContract: mocks.readContract,
    getBalance: mocks.getBalance,
    getBlock: mocks.getBlock,
  }),
  getWalletClient: () => ({ writeContract: mocks.writeContract }),
}));

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    recoverTypedDataAddress: vi.fn(async () => SIGNER),
  };
});

const {
  relaySignedAttestation,
  relaySignedCBOMRegistration,
  relaySignedMigration,
  relaySignedAudit,
} = await import("../src/services/attestation.js");
const {
  RelayerLeaseLostError,
  RelayerNoncePendingError,
  RelayerReceiptTimeoutError,
  RelayerStorageUnavailableError,
} = await import("../src/services/relayer-queue.js");

const successReceipt = {
  status: "success" as const,
  transactionHash: TX_HASH,
  gasUsed: 21_000n,
  effectiveGasPrice: 2n * 10n ** 9n,
  logs: [],
};

function deadline(): number {
  return Math.floor(Date.now() / 1000) + 3_600;
}

function signature(): string {
  return `0x${"be".repeat(65)}`;
}

function auditPayload() {
  return {
    orgDid: "0x9999999999999999999999999999999999999999",
    result: 1,
    assetsReviewed: 10,
    assetsMigrated: 4,
    reportHash: `0x${"ef".repeat(32)}`,
    reportURI: "ipfs://bafyauditreport",
    nonce: 0,
    deadline: deadline(),
    signature: signature(),
  };
}

const signedHelpers: Array<{ name: string; call: () => Promise<{ txHash: string }> }> = [
  {
    name: "relaySignedAttestation",
    call: () =>
      relaySignedAttestation({
        productId: "product-1",
        version: "1.0.0",
        algorithm: "RSA-2048",
        supported: false,
        evidenceURI: "ipfs://attest",
        nonce: 0,
        deadline: deadline(),
        signature: signature(),
      }),
  },
  {
    name: "relaySignedCBOMRegistration",
    call: () =>
      relaySignedCBOMRegistration({
        cbomHash: `0x${"aa".repeat(32)}`,
        metadataURI: "ipfs://cbom",
        nonce: 0,
        deadline: deadline(),
        signature: signature(),
      }),
  },
  {
    name: "relaySignedMigration",
    call: () =>
      relaySignedMigration({
        migrationId: `0x${"bb".repeat(32)}`,
        assetId: `0x${"cc".repeat(32)}`,
        fromAlgorithm: "RSA-2048",
        toAlgorithm: "ML-KEM-768",
        evidenceHash: `0x${"dd".repeat(32)}`,
        evidenceURI: "ipfs://migration",
        nonce: 0,
        deadline: deadline(),
        signature: signature(),
      }),
  },
  {
    name: "relaySignedAudit",
    call: () => relaySignedAudit(auditPayload()),
  },
];

afterAll(() => {
  setSharedRedisForTests(undefined);
});

describe("QT-69 signed pending-nonce claims", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakeRedis.status = "ready";
    fakeRedis.store.clear();
    fakeRedis.zsets.clear();
    fakeRedis.hashes.clear();
    mocks.readContract.mockImplementation(async ({ functionName }: { functionName: string }) =>
      functionName === "hasRole" ? true : 0n,
    );
    mocks.getBalance.mockResolvedValue(10n ** 18n);
    mocks.getBlock.mockResolvedValue({ baseFeePerGas: undefined });
    mocks.writeContract.mockResolvedValue(TX_HASH);
    mocks.waitForTransactionReceipt.mockResolvedValue(successReceipt);
  });

  for (const helper of signedHelpers) {
    it(`${helper.name}: rejects an identical request while the first receipt is unresolved, then releases the claim`, async () => {
      let resolveReceipt!: (receipt: typeof successReceipt) => void;
      mocks.waitForTransactionReceipt.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReceipt = resolve;
          }),
      );

      const first = helper.call();
      await vi.waitFor(() => expect(mocks.waitForTransactionReceipt).toHaveBeenCalledTimes(1));
      // The EOA lease is already released here; the claim outlives it.
      expect(fakeRedis.store.has("qtrust:relayer:nonce:lock")).toBe(false);

      const duplicate = await helper.call().catch((err: unknown) => err);
      expect(duplicate).toBeInstanceOf(RelayerNoncePendingError);
      expect((duplicate as InstanceType<typeof RelayerNoncePendingError>).code).toBe(
        "relayer_nonce_pending",
      );
      expect(mocks.writeContract).toHaveBeenCalledTimes(1);

      mocks.waitForTransactionReceipt.mockResolvedValue(successReceipt);
      resolveReceipt(successReceipt);
      await expect(first).resolves.toMatchObject({ txHash: TX_HASH });

      // Claim released once the receipt resolved; the same request may be
      // submitted again (fresh lease, fresh claim).
      const again = await helper.call();
      expect(again.txHash).toBe(TX_HASH);
      expect(mocks.writeContract).toHaveBeenCalledTimes(2);
    });
  }

  it("releases the pending claim when broadcast fails before submission", async () => {
    mocks.writeContract.mockRejectedValueOnce(new Error("execution reverted during estimation"));
    await expect(relaySignedAudit(auditPayload())).rejects.toThrow(/estimation/);
    // The claim was released with the pre-broadcast failure.
    await expect(relaySignedAudit(auditPayload())).resolves.toMatchObject({ txHash: TX_HASH });
    expect(mocks.writeContract).toHaveBeenCalledTimes(2);
  });

  it("retains the claim while background receipt reconciliation is unresolved", async () => {
    let resolveReconcile!: (receipt: typeof successReceipt) => void;
    mocks.waitForTransactionReceipt
      .mockRejectedValueOnce(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReconcile = resolve;
          }),
      );

    const pending = await relaySignedAudit(auditPayload()).catch((err: unknown) => err);
    expect(pending).toBeInstanceOf(RelayerReceiptTimeoutError);
    await vi.waitFor(() => expect(mocks.waitForTransactionReceipt).toHaveBeenCalledTimes(2));

    const duplicate = await relaySignedAudit(auditPayload()).catch((err: unknown) => err);
    expect(duplicate).toBeInstanceOf(RelayerNoncePendingError);
    expect(mocks.writeContract).toHaveBeenCalledTimes(1);

    mocks.waitForTransactionReceipt.mockResolvedValue(successReceipt);
    resolveReconcile(successReceipt);
    await vi.waitFor(() =>
      expect(fakeRedis.zsets.get(SPEND_KEY)?.size ?? 0).toBeGreaterThanOrEqual(1),
    );
    // After reconciliation recorded the receipt, the claim is released.
    await expect(relaySignedAudit(auditPayload())).resolves.toMatchObject({ txHash: TX_HASH });
    expect(mocks.writeContract).toHaveBeenCalledTimes(2);
  });

  it("fences submission after async transaction preparation", async () => {
    mocks.writeContract.mockImplementationOnce(async (config: unknown) => {
      const { account } = config as {
        account?: { signTransaction: (tx: unknown, options?: unknown) => Promise<unknown> };
      };
      expect(account).toBeDefined();
      // Lease takeover during viem's async nonce/gas/fee preparation.
      fakeRedis.store.delete("qtrust:relayer:nonce:lock");
      await account!.signTransaction({}, {});
      return TX_HASH;
    });

    await expect(relaySignedAudit(auditPayload())).rejects.toBeInstanceOf(RelayerLeaseLostError);
    expect(mocks.waitForTransactionReceipt).not.toHaveBeenCalled();
    // Pre-broadcast failure released the claim: a retry can submit.
    await expect(relaySignedAudit(auditPayload())).resolves.toMatchObject({ txHash: TX_HASH });
    expect(mocks.writeContract).toHaveBeenCalledTimes(2);
  });

  it("honors an unconfirmed claim owned by another replica before submission", async () => {
    const claimKey =
      `qtrust:relayer:pending-nonce:${AUDIT_REGISTRY.toLowerCase()}:` +
      `${SIGNER.toLowerCase()}:0`;
    expect(await fakeRedis.set(claimKey, "another-replica-token", "PX", 60_000, "NX")).toBe("OK");

    const duplicate = await relaySignedAudit(auditPayload()).catch((err: unknown) => err);
    expect(duplicate).toBeInstanceOf(RelayerNoncePendingError);
    expect((duplicate as InstanceType<typeof RelayerNoncePendingError>).code).toBe(
      "relayer_nonce_pending",
    );
    expect(mocks.writeContract).not.toHaveBeenCalled();

    // The other replica's claim must remain intact after our failed attempt.
    expect(fakeRedis.store.get(claimKey)?.value).toBe("another-replica-token");
    fakeRedis.store.delete(claimKey);
    await expect(relaySignedAudit(auditPayload())).resolves.toMatchObject({ txHash: TX_HASH });
    expect(mocks.writeContract).toHaveBeenCalledTimes(1);
  });

  it("refuses a signed request when durable pending-claim storage is not ready", async () => {
    fakeRedis.status = "reconnecting";
    const error = await relaySignedAudit(auditPayload()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RelayerStorageUnavailableError);
    expect((error as InstanceType<typeof RelayerStorageUnavailableError>).code).toBe(
      "relayer_storage_unavailable",
    );
    expect(mocks.writeContract).not.toHaveBeenCalled();
  });
});
