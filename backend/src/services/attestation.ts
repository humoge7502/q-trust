/**
 * Relayer service — writes attestations to the Q-Trust contracts with the
 * configured relayer account (QTRUST_RELAYER_PRIVATE_KEY — required; the
 * deployer key is NEVER used for runtime transactions).
 *
 * Also implements EIP-712 gasless attestations: vendors sign typed data
 * off-chain (SDK sign_attestation / MetaMask); the relayer verifies the
 * signature, recovers the signer, and submits it — vendors never need to
 * hold funds or run a node. The contract records the SIGNER as the vendor.
 */
import {
  recoverTypedDataAddress,
  keccak256,
  toBytes,
  type Address,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import * as dotenv from "dotenv";
import {
  AssetRegistryAbi,
  VendorRegistryAbi,
  MigrationRegistryAbi,
  AuditRegistryAbi,
} from "../lib/abis.js";
import { CHAIN_ID, isValidAddress, isValidBytes32 } from "../config.js";
import { getPublicClient, getWalletClient as getPooledWalletClient } from "./rpc-pool.js";
import {
  RelayerGuard,
  createRedisSpendPersistence,
  relayerFinancialConfigFromEnv,
  receiptCostWei,
  type PendingSpendHoldHandle,
} from "./relayer-guard.js";
import { assertReceiptSucceeded, parseReceiptEventArg } from "./receipt-decode.js";
import {
  RelayerLeaseLostError,
  RelayerNoncePendingError,
  RelayerReceiptTimeoutError,
  RelayerSerialQueue,
  type RelayerLease,
} from "./relayer-queue.js";

dotenv.config({ quiet: true });

const RELAYER_KEY = process.env.QTRUST_RELAYER_PRIVATE_KEY;
const ASSET_REGISTRY = process.env.QTRUST_ASSET_REGISTRY_ADDRESS as Address;
const VENDOR_REGISTRY = process.env.QTRUST_VENDOR_REGISTRY_ADDRESS as Address;
const MIGRATION_REGISTRY = process.env.QTRUST_MIGRATION_REGISTRY_ADDRESS as Address;
const AUDIT_REGISTRY = process.env.QTRUST_AUDIT_REGISTRY_ADDRESS as Address;

// ------------------------------------------------------------------
// OPS-1: relayer financial guardrails. Every broadcast path funnels
// through `withFinancialGuard`; gas actually spent is recorded from
// receipts so the daily budget reflects reality.
// ------------------------------------------------------------------
const relayerGuard = new RelayerGuard(relayerFinancialConfigFromEnv(), createRedisSpendPersistence());

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) return fallback;
  return value;
}

// QT-69: every relayer EOA transaction is serialized locally and, when shared
// Redis is configured, across replicas. The queue is bounded so a stalled
// relayer returns a retryable 503 instead of accumulating unbounded waiters.
const relayerQueue = new RelayerSerialQueue({
  maxPending: envInt("QTRUST_RELAYER_MAX_QUEUE", 32, 1, 10_000),
  waitTimeoutMs: envInt("QTRUST_RELAYER_QUEUE_TIMEOUT_MS", 30_000, 100, 3_600_000),
  lockTtlMs: envInt("QTRUST_RELAYER_LOCK_TTL_MS", 60_000, 1_000, 3_600_000),
});

const RECEIPT_TIMEOUT_MS = envInt(
  "QTRUST_RELAYER_RECEIPT_TIMEOUT_MS",
  120_000,
  1_000,
  3_600_000,
);
const RECEIPT_RECONCILE_TIMEOUT_MS = envInt(
  "QTRUST_RELAYER_RECEIPT_RECONCILE_TIMEOUT_MS",
  15 * 60_000,
  60_000,
  3_600_000,
);

/**
 * QT-03: optional per-transaction budget hold (wei), reserved BEFORE the
 * broadcast. QT-69 review: the reservation is NOT released when broadcast
 * returns a hash — it is transferred to receipt confirmation/reconciliation
 * and released only after the receipt spend is recorded (or after a
 * pre-broadcast failure), so concurrent writes cannot pass the cap while an
 * earlier transaction is still unmined.
 */
function txReserveWei(): bigint {
  const raw = Number(process.env.QTRUST_RELAYER_TX_RESERVE_ETH);
  if (!Number.isFinite(raw) || raw <= 0) return 0n;
  return BigInt(Math.round(raw * 1e9)) * 10n ** 9n;
}

/** An idempotent release handle for a retained reservation or nonce claim. */
interface PendingHold {
  release(): void;
}

/**
 * viem wraps errors thrown from an account hook in its own Contract/Transaction
 * execution errors. Walk the cause chain so a lease loss during submission
 * still surfaces as `RelayerLeaseLostError` (routes map it to 503 busy).
 */
function unwrapRelayerLeaseLost(err: unknown): unknown {
  let current: unknown = err;
  for (let depth = 0; depth < 5; depth += 1) {
    if (current instanceof RelayerLeaseLostError) return current;
    if (!current || typeof current !== "object") return err;
    current = (current as { cause?: unknown }).cause;
  }
  return err;
}

/**
 * QT-69 review: viem's local-account path awaits nonce, gas and fee RPC calls
 * during preparation, then signs and submits. Wrapping the account's
 * signTransaction re-proves (and extends) the distributed lease after that
 * preparation and immediately before submission, so a lease lost mid-prep
 * fails closed instead of broadcasting.
 */
function leaseFencedAccount(
  lease: RelayerLease | undefined,
  beforeBroadcast?: () => Promise<void>,
): PrivateKeyAccount | null {
  if (!lease && !beforeBroadcast) return null;
  const account = getRelayerAccount();
  const fenced: PrivateKeyAccount = {
    ...account,
    signTransaction: async (transaction, options) => {
      if (lease) await lease.assertHeld();
      await beforeBroadcast?.();
      return account.signTransaction(transaction, options);
    },
  };
  return fenced;
}

/** Extra writeContract options carrying the lease-fenced account. */
function leaseWriteOptions(
  lease: RelayerLease | undefined,
  beforeBroadcast?: () => Promise<void>,
): { account?: PrivateKeyAccount } {
  const account = leaseFencedAccount(lease, beforeBroadcast);
  return account ? { account } : {};
}

async function withFinancialGuard<T>(
  scope: string | undefined,
  fn: () => Promise<T>,
  lease?: RelayerLease,
  claim?: PendingHold,
): Promise<{ value: T; releaseHold: () => Promise<void> }> {
  const reserve = txReserveWei();
  let budgetHold: PendingSpendHoldHandle | null = null;
  let localReserved = false;
  let released = false;
  let claimReleased = false;
  const releaseHold = async (): Promise<void> => {
    if (released) return;
    released = true;
    if (budgetHold) await budgetHold.release();
    else if (localReserved) relayerGuard.releaseReservation(reserve, scope);
    if (claim && !claimReleased) {
      claimReleased = true;
      await claim.release();
    }
  };
  try {
    if (reserve > 0n) {
      if (relayerGuard.supportsDurableHolds()) {
        budgetHold = await relayerGuard.reserveSpendDurable(reserve, scope);
      } else {
        localReserved = true;
        relayerGuard.reserveSpend(reserve, scope);
      }
    }
    const value = await runGuarded(scope, fn, lease);
    if (budgetHold && typeof value === "string") {
      await budgetHold.bindTx(value);
    }
    // The hold stays alive until the receipt spend is recorded; the caller
    // passes releaseHold to confirmRelayerReceipt / background reconciliation.
    return { value, releaseHold };
  } catch (err) {
    // Pre-broadcast failure: nothing was sent, release immediately.
    await releaseHold();
    throw unwrapRelayerLeaseLost(err);
  }
}

async function runGuarded<T>(
  scope: string | undefined,
  fn: () => Promise<T>,
  lease?: RelayerLease,
): Promise<T> {
  await relayerGuard.assertCanBroadcast({
    relayerAddress: cachedAccount?.address ?? (RELAYER_KEY ? getRelayerAccount().address : null),
    getBalance: (addr) => publicClient.getBalance({ address: addr }),
    getBaseFeeGwei: async () => {
      try {
        const block = await publicClient.getBlock();
        const baseFee = block.baseFeePerGas;
        return baseFee === undefined ? null : Number(baseFee) / 1e9;
      } catch {
        return null; // chains without EIP-1559 base fee: skip the fee guard
      }
    },
    scope,
  });
  // Re-prove and extend the distributed nonce lease before preparing the
  // transaction; the lease-fenced account re-checks it again after viem's
  // async preparation, immediately before signing/submission.
  if (lease) await lease.assertHeld();
  return fn();
}

/** Record gas spent for a mined receipt (feeds the daily spend cap). */
async function recordReceiptSpend(
  receipt: { gasUsed: bigint; effectiveGasPrice?: bigint },
  scope?: string,
  txHash?: `0x${string}`,
): Promise<void> {
  const costWei = receiptCostWei(receipt);
  if (costWei > 0n) {
    const gwei = receipt.effectiveGasPrice !== undefined ? Number(receipt.effectiveGasPrice) / 1e9 : 0;
    await relayerGuard.recordSpendDurable(costWei, gwei, Date.now(), scope, txHash);
  }
}

/**
 * QT-03/QT-69: ONE bounded serial queue for every transaction broadcast from
 * the single relayer EOA. It serializes nonce-sensitive preflight + broadcast
 * locally and leases a Redis lock across replicas. The lease is renewed while
 * the task runs and every broadcast path passes the lease fence immediately
 * before submitting, so an expired/stolen lease cannot result in a duplicate
 * relayer submission. Receipt polling and spend reconciliation happen outside
 * this critical section so a slow confirmation does not block the nonce queue.
 */
function withRelayerQueue<T>(fn: (lease: RelayerLease) => Promise<T>): Promise<T> {
  return relayerQueue.run(fn);
}

function orgBudgetScope(address: Address): string {
  return `org:${address.toLowerCase()}`;
}

/**
 * QT-69 review: pending signed requests keyed by (registry, signer, nonce).
 * The EOA lease serializes broadcast and is released before receipt
 * confirmation; while the transaction is unmined the contract nonce has not
 * advanced, so an identical signed request could pass the stale nonce check
 * and reach writeContract again. These claims live outside the lease and are
 * retained until the pending transaction's receipt resolves.
 */
const pendingSignerNonces = new Set<string>();

function signerNonceClaimKey(registry: Address, signer: Address, nonce: bigint): string {
  return `${registry.toLowerCase()}:${signer.toLowerCase()}:${nonce.toString()}`;
}

function claimPendingSignerNonce(
  registry: Address,
  signer: Address,
  nonce: bigint,
  operation: string,
): PendingHold {
  const key = signerNonceClaimKey(registry, signer, nonce);
  if (pendingSignerNonces.has(key)) {
    throw new RelayerNoncePendingError(
      `Relayer busy: an identical ${operation} request (nonce ${nonce.toString()}) is still pending confirmation; retry later`,
    );
  }
  pendingSignerNonces.add(key);
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      pendingSignerNonces.delete(key);
    },
  };
}

const RECEIPT_RECONCILE_RETRY_MIN_MS = 500;
const RECEIPT_RECONCILE_RETRY_MAX_MS = 30_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function warnReceiptReconcile(message: string): void {
  process.emitWarning(message, { code: "QTRUST_RELAYER_RECEIPT_RECONCILE" });
}

/**
 * Background spend reconciliation for a broadcast transaction whose receipt
 * was not observed synchronously. QT-69 review: transient receipt-query
 * failures and timeouts are retried until an outcome is observed (each wait
 * is bounded by QTRUST_RELAYER_RECEIPT_RECONCILE_TIMEOUT_MS and failure
 * retries back off). Once a receipt is observed, its spend is recorded
 * exactly once — including for reverted transactions, which are a resolved
 * outcome (warn) rather than an unresolved lookup. `releaseHold` (budget
 * reservation + pending-nonce claim) is released only after the receipt
 * outcome is accounted for.
 */
async function reconcileRelayerReceipt(
  txHash: `0x${string}`,
  scope: string,
  operation: string,
  releaseHold: () => Promise<void> = async () => undefined,
): Promise<void> {
  let backoffMs = RECEIPT_RECONCILE_RETRY_MIN_MS;
  try {
    for (;;) {
      let receipt: TransactionReceipt;
      try {
        receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          timeout: RECEIPT_RECONCILE_TIMEOUT_MS,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        // Still unresolved (query failure or wait timeout): warn and keep
        // reconciling — the tx may still be mined and its spend must count.
        warnReceiptReconcile(
          `Relayer receipt reconciliation for ${operation} ${txHash} is still unresolved ` +
            `(${detail}); retrying in ${backoffMs} ms`,
        );
        await delay(backoffMs);
        backoffMs = Math.min(backoffMs * 2, RECEIPT_RECONCILE_RETRY_MAX_MS);
        continue;
      }
      // A receipt was observed: record spend once, then classify the outcome.
      await recordReceiptSpend(receipt, scope, txHash);
      try {
        assertReceiptSucceeded(receipt, operation);
      } catch (err) {
        warnReceiptReconcile(
          `Relayer receipt reconciliation for ${operation} ${txHash} resolved as reverted: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
      return;
    }
  } finally {
    await releaseHold();
  }
}

async function confirmRelayerReceipt(
  txHash: `0x${string}`,
  scope: string,
  operation: string,
  releaseHold: () => Promise<void> = async () => undefined,
) {
  let receipt: TransactionReceipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: RECEIPT_TIMEOUT_MS,
    });
  } catch {
    // QT-69 review: the hash is known, so a receipt timeout OR any receipt
    // query failure after broadcast is "pending", not a failed write. Keep
    // the reservation/claim with background reconciliation and return the
    // hash to the caller (routes answer 202).
    void reconcileRelayerReceipt(txHash, scope, operation, releaseHold).catch((err) => {
      warnReceiptReconcile(
        `Relayer receipt reconciliation crashed for ${operation} ${txHash}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    });
    throw new RelayerReceiptTimeoutError(txHash);
  }
  try {
    await recordReceiptSpend(receipt, scope, txHash);
    // Confirmed reverts stay fail-closed: gas is recorded above, then the
    // revert error propagates to the caller.
    assertReceiptSucceeded(receipt, operation);
    return receipt;
  } finally {
    await releaseHold();
  }
}

// QT-16: no import-time throw. A missing/invalid relayer key previously
// crashed module load in production, taking even /health down with it.
// Signing paths still fail closed lazily in getRelayerAccount() below, and
// /ready reports the relayer as not_configured.

let cachedAccount: PrivateKeyAccount | null = null;
let relayerConfiguredCache: boolean | null = null;

/** True when QTRUST_RELAYER_PRIVATE_KEY is present AND parses as a key. */
export function relayerConfigured(): boolean {
  if (relayerConfiguredCache !== null) return relayerConfiguredCache;
  if (!RELAYER_KEY) {
    relayerConfiguredCache = false;
    return false;
  }
  try {
    privateKeyToAccount(RELAYER_KEY as `0x${string}`);
    relayerConfiguredCache = true;
  } catch {
    relayerConfiguredCache = false;
  }
  return relayerConfiguredCache;
}

/**
 * Client-fault relay errors (QT-13): routes map these to 400 by TYPE, not
 * by regex-matching message text. Message-text inference made every new
 * error string a routing decision; typed errors keep 400-vs-422 honest.
 */
export class RelayValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RelayValidationError";
  }
}

/** Relay nonce as accepted from clients: safe-integer number or decimal string. */
export type RelayNonce = number | string;

/**
 * Normalize a client nonce to bigint (QT-13). Number inputs are schema-
 * capped to MAX_SAFE_INTEGER; string inputs carry full uint256 precision.
 * BigInt() throws on fractional numbers, which routes surface as 422 —
 * schema validation rejects those earlier in the normal path.
 */
export function normalizeRelayNonce(nonce: RelayNonce): bigint {
  const value = BigInt(nonce);
  if (value < 0n) throw new RelayValidationError("Invalid nonce: must be non-negative");
  return value;
}

/** Lazily load the relayer account. In dev, throws on first use if unset. */
function getRelayerAccount(): PrivateKeyAccount {
  if (!RELAYER_KEY) {
    throw new Error(
      "QTRUST_RELAYER_PRIVATE_KEY is required for transaction signing — refusing to fall back to the deployer key",
    );
  }
  cachedAccount ??= privateKeyToAccount(RELAYER_KEY as `0x${string}`);
  return cachedAccount;
}

function getWalletClient() {
  return getPooledWalletClient(getRelayerAccount());
}

const publicClient = getPublicClient();

// Audit H-3 (defense in depth): pre-check the signer's on-chain role BEFORE
// broadcasting. The contracts already enforce roles, but a failed tx still
// costs the relayer gas — rejecting early makes gas-griefing asymmetric.
const VENDOR_ROLE = keccak256(toBytes("VENDOR_ROLE"));
const REGISTRAR_ROLE = keccak256(toBytes("REGISTRAR_ROLE"));
const MIGRATOR_ROLE = keccak256(toBytes("MIGRATOR_ROLE"));
const AUDITOR_ROLE = keccak256(toBytes("AUDITOR_ROLE"));

async function assertHasRole(
  registry: Address,
  abi: unknown,
  role: `0x${string}`,
  roleName: string,
  signer: Address,
): Promise<void> {
  const has = await publicClient.readContract({
    address: registry,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    abi: abi as any,
    functionName: "hasRole",
    args: [role, signer],
  });
  if (!has) {
    throw new Error(
      `Relay rejected: signer ${signer} must hold ${roleName} on the target registry`,
    );
  }
}

export function relayerAddress(): Address {
  return getRelayerAccount().address;
}

export interface RelayerWriteOptions {
  /** Tenant/org bucket for the per-org relayer budget. */
  budgetScope?: string;
}

export interface RelayerContractWriteOptions extends RelayerWriteOptions {
  operation?: string;
  /**
   * Async ownership fence invoked after the queue and financial preflight, and
   * again inside the fenced signing step after viem's nonce/gas/fee RPC
   * preparation. Use this for caller-owned distributed leases.
   */
  beforeBroadcast?: () => Promise<void>;
}

/**
 * QT-20: the single guarded relayer write, used by the evidence-head anchor.
 *
 * `getWalletClient`, `withFinancialGuard` and `getRelayerAccount` are
 * module-private on purpose: every broadcast must pass the relayer key
 * discipline and the spend guard. Reimplementing this path in another module
 * would create an unguarded second sender, so the seam is exported instead.
 */
export async function withRelayerContractWrite(
  address: Address,
  abi: readonly unknown[],
  functionName: string,
  args: readonly unknown[],
  options: RelayerContractWriteOptions = {},
): Promise<`0x${string}`> {
  const scope = options.budgetScope ?? "system:relayer-contract-write";
  const write = await withRelayerQueue((lease) =>
    withFinancialGuard(
      scope,
      async () => {
        await options.beforeBroadcast?.();
        return getWalletClient().writeContract({
          address,
          abi,
          functionName,
          args,
          ...leaseWriteOptions(lease, options.beforeBroadcast),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any);
      },
      lease,
    ),
  );
  await confirmRelayerReceipt(
    write.value,
    scope,
    options.operation ?? functionName,
    write.releaseHold,
  );
  return write.value;
}

export interface RegisterCBOMPayload {
  cbomHash: string;
  metadataURI: string;
}

export async function registerCBOM(
  payload: RegisterCBOMPayload,
  options: RelayerWriteOptions = {},
) {
  const scope = options.budgetScope ?? "operator:unscoped";
  const write = await withRelayerQueue((lease) =>
    withFinancialGuard(
      scope,
      async () => {
        const txHash = await getWalletClient().writeContract({
          address: ASSET_REGISTRY,
          abi: AssetRegistryAbi,
          functionName: "registerCBOM",
          args: [payload.cbomHash as `0x${string}`, payload.metadataURI],
          ...leaseWriteOptions(lease),
        });
        return txHash;
      },
      lease,
    ),
  );
  await confirmRelayerReceipt(write.value, scope, "registerCBOM", write.releaseHold);
  return { txHash: write.value };
}

export interface AttestProductPayload {
  productId: string;
  version: string;
  algorithm: string;
  supported: boolean;
  evidenceURI: string;
}

export async function attestProduct(
  payload: AttestProductPayload,
  options: RelayerWriteOptions = {},
) {
  const scope = options.budgetScope ?? "operator:unscoped";
  const write = await withRelayerQueue((lease) =>
    withFinancialGuard(
      scope,
      async () => {
        const txHash = await getWalletClient().writeContract({
          address: VENDOR_REGISTRY,
          abi: VendorRegistryAbi,
          functionName: "attestProduct",
          args: [
            payload.productId,
            payload.version,
            payload.algorithm,
            payload.supported,
            payload.evidenceURI,
          ],
          ...leaseWriteOptions(lease),
        });
        return txHash;
      },
      lease,
    ),
  );
  await confirmRelayerReceipt(write.value, scope, "attestProduct", write.releaseHold);
  return { txHash: write.value };
}

export interface MigrationPayload {
  migrationId: string;
  assetId: string;
  fromAlgorithm: string;
  toAlgorithm: string;
  evidenceHash: string;
  evidenceURI: string;
}

export async function recordMigration(
  payload: MigrationPayload,
  options: RelayerWriteOptions = {},
) {
  const scope = options.budgetScope ?? "operator:unscoped";
  const write = await withRelayerQueue((lease) =>
    withFinancialGuard(
      scope,
      async () => {
        const txHash = await getWalletClient().writeContract({
          address: MIGRATION_REGISTRY,
          abi: MigrationRegistryAbi,
          functionName: "recordMigration",
          args: [
            payload.migrationId as `0x${string}`,
            payload.assetId as `0x${string}`,
            payload.fromAlgorithm,
            payload.toAlgorithm,
            payload.evidenceHash as `0x${string}`,
            payload.evidenceURI,
          ],
          ...leaseWriteOptions(lease),
        });
        return txHash;
      },
      lease,
    ),
  );
  await confirmRelayerReceipt(write.value, scope, "recordMigration", write.releaseHold);
  return { txHash: write.value };
}

// ------------------------------------------------------------------
// EIP-712 gasless attestations
// ------------------------------------------------------------------
export interface SignedAttestationPayload {
  productId: string;
  version: string;
  algorithm: string;
  supported: boolean;
  evidenceURI: string;
  nonce: RelayNonce;
  deadline: RelayNonce;
  signature: string; // 0x-prefixed hex
}

export const EIP712_DOMAIN = {
  name: "QTrustVendorRegistry",
  version: "1",
  chainId: CHAIN_ID,
  verifyingContract: VENDOR_REGISTRY as Address,
};

export const EIP712_TYPES = {
  ProductAttestation: [
    { name: "productId", type: "string" },
    { name: "version", type: "string" },
    { name: "algorithm", type: "string" },
    { name: "supported", type: "bool" },
    { name: "evidenceURI", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

export interface RelayResult {
  txHash: string;
  vendorDid: string;
  attestationId: string;
}

/**
 * Verify a vendor's EIP-712 signature and submit the attestation via the
 * relayer. The on-chain attestation records the SIGNER as the vendor.
 */
export async function relaySignedAttestation(
  payload: SignedAttestationPayload,
): Promise<RelayResult> {
  if (normalizeRelayNonce(payload.deadline) <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new RelayValidationError("Signature expired: deadline has already passed");
  }
  const message = {
    productId: payload.productId,
    version: payload.version,
    algorithm: payload.algorithm,
    supported: payload.supported,
    evidenceURI: payload.evidenceURI ?? "",
    nonce: normalizeRelayNonce(payload.nonce),
    deadline: normalizeRelayNonce(payload.deadline),
  };

  // Recover the signer from the typed-data signature. Throws on bad
  // signatures — invalid sigs never reach the chain.
  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      domain: EIP712_DOMAIN,
      types: EIP712_TYPES,
      primaryType: "ProductAttestation",
      message,
      signature: payload.signature as `0x${string}`,
    });
  } catch {
    throw new RelayValidationError("EIP-712 signature verification failed: invalid signature");
  }

  // The vendor's current on-chain nonce must match the one they signed.
  // Check + broadcast are serialized EOA-wide and across replicas (audit H-4:
  // two concurrent same-nonce requests would otherwise both pass the read and
  // one transaction would revert on-chain, wasting gas).
  const scope = orgBudgetScope(signer);
  const write = await withRelayerQueue(async (lease) => {
    const onChainNonce = await publicClient.readContract({
      address: VENDOR_REGISTRY,
      abi: VendorRegistryAbi,
      functionName: "nonces",
      args: [signer],
    });
    if (BigInt(onChainNonce) !== normalizeRelayNonce(payload.nonce)) {
      throw new RelayValidationError(`Nonce mismatch: signed ${payload.nonce}, on-chain ${onChainNonce} — signature is stale or replayed`,
      );
    }
    // Audit H-3: reject signers without VENDOR_ROLE before spending gas.
    await assertHasRole(VENDOR_REGISTRY, VendorRegistryAbi, VENDOR_ROLE, "VENDOR_ROLE", signer);
    // QT-69 review: keep the (registry, signer, nonce) claim until the
    // pending transaction's receipt resolves so a duplicate cannot resubmit.
    const claim = claimPendingSignerNonce(
      VENDOR_REGISTRY,
      signer,
      normalizeRelayNonce(payload.nonce),
      "attestProductSigned",
    );

    return withFinancialGuard(
      scope,
      () =>
        getWalletClient().writeContract({
          address: VENDOR_REGISTRY,
          abi: VendorRegistryAbi,
          functionName: "attestProductSigned",
          args: [
            payload.productId,
            payload.version,
            payload.algorithm,
            payload.supported,
            payload.evidenceURI ?? "",
            normalizeRelayNonce(payload.nonce),
            normalizeRelayNonce(payload.deadline),
            payload.signature as `0x${string}`,
          ],
          ...leaseWriteOptions(lease),
        }),
      lease,
      claim,
    );
  });
  const receipt = await confirmRelayerReceipt(
    write.value,
    scope,
    "attestProductSigned",
    write.releaseHold,
  );
  // QT-02: a mined-but-reverted tx still yields a receipt, and raw receipt
  // logs carry no eventName — see receipt-decode.ts.
  const attestationId = parseReceiptEventArg({
    abi: VendorRegistryAbi,
    logs: receipt.logs,
    eventName: "ProductAttested",
    argName: "attestationId",
  });

  return { txHash: write.value, vendorDid: signer, attestationId: attestationId ?? "" };
}

/** Fetch a vendor's current EIP-712 nonce (for signing). */
export async function getVendorNonce(vendor: Address): Promise<bigint> {
  const nonce = await publicClient.readContract({
    address: VENDOR_REGISTRY,
    abi: VendorRegistryAbi,
    functionName: "nonces",
    args: [vendor],
  });
  return BigInt(nonce as bigint | number | string);
}

// ------------------------------------------------------------------
// EIP-712 gasless CBOM registration
// ------------------------------------------------------------------
export const EIP712_ASSET_DOMAIN = {
  name: "QTrustAssetRegistry",
  version: "1",
  chainId: CHAIN_ID,
  verifyingContract: ASSET_REGISTRY as Address,
};

export const EIP712_CBOM_TYPES = {
  CBOMRegistration: [
    { name: "cbomHash", type: "bytes32" },
    { name: "metadataURI", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

export interface SignedCBOMRegistrationPayload {
  cbomHash: string;
  metadataURI: string;
  /** D-13 declared org for scope checks only; never part of the EIP-712 message. */
  orgDid?: string;
  nonce: RelayNonce;
  deadline: RelayNonce;
  signature: string;
}

export interface RelayCBOMResult {
  txHash: string;
  orgDid: string;
  assetId: string;
}

/**
 * Verify an org's EIP-712 signature and submit the CBOM registration via the
 * relayer. The on-chain registration records the SIGNER as the org.
 */
export async function relaySignedCBOMRegistration(
  payload: SignedCBOMRegistrationPayload,
): Promise<RelayCBOMResult> {
  if (normalizeRelayNonce(payload.deadline) <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new RelayValidationError("Signature expired: deadline has already passed");
  }
  const message = {
    cbomHash: payload.cbomHash as `0x${string}`,
    metadataURI: payload.metadataURI ?? "",
    nonce: normalizeRelayNonce(payload.nonce),
    deadline: normalizeRelayNonce(payload.deadline),
  };

  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      domain: EIP712_ASSET_DOMAIN,
      types: EIP712_CBOM_TYPES,
      primaryType: "CBOMRegistration",
      message,
      signature: payload.signature as `0x${string}`,
    });
  } catch {
    throw new RelayValidationError("EIP-712 signature verification failed: invalid signature");
  }

  // Check + broadcast serialized EOA-wide and across replicas (audit H-4).
  const scope = orgBudgetScope(signer);
  const write = await withRelayerQueue(async (lease) => {
    const onChainNonce = await publicClient.readContract({
      address: ASSET_REGISTRY,
      abi: AssetRegistryAbi,
      functionName: "nonces",
      args: [signer],
    });
    if (BigInt(onChainNonce) !== normalizeRelayNonce(payload.nonce)) {
      throw new RelayValidationError(`Nonce mismatch: signed ${payload.nonce}, on-chain ${onChainNonce}`,
      );
    }
    // Audit H-3: reject signers without REGISTRAR_ROLE before spending gas.
    await assertHasRole(ASSET_REGISTRY, AssetRegistryAbi, REGISTRAR_ROLE, "REGISTRAR_ROLE", signer);
    // QT-69 review: claim (registry, signer, nonce) until the receipt resolves.
    const claim = claimPendingSignerNonce(
      ASSET_REGISTRY,
      signer,
      normalizeRelayNonce(payload.nonce),
      "registerCBOMSigned",
    );

    return withFinancialGuard(
      scope,
      () =>
        getWalletClient().writeContract({
          address: ASSET_REGISTRY,
          abi: AssetRegistryAbi,
          functionName: "registerCBOMSigned",
          args: [
            payload.cbomHash as `0x${string}`,
            payload.metadataURI ?? "",
            normalizeRelayNonce(payload.nonce),
            normalizeRelayNonce(payload.deadline),
            payload.signature as `0x${string}`,
          ],
          ...leaseWriteOptions(lease),
        }),
      lease,
      claim,
    );
  });
  const receipt = await confirmRelayerReceipt(
    write.value,
    scope,
    "registerCBOMSigned",
    write.releaseHold,
  );
  // QT-02: revert check + ABI decode — see receipt-decode.ts.
  const assetId = parseReceiptEventArg({
    abi: AssetRegistryAbi,
    logs: receipt.logs,
    eventName: "CBOMRegistered",
    argName: "assetId",
  });

  return { txHash: write.value, orgDid: signer, assetId: assetId ?? "" };
}

/** Fetch an org's current EIP-712 nonce for CBOM registration. */
export async function getOrgNonce(org: Address): Promise<bigint> {
  const nonce = await publicClient.readContract({
    address: ASSET_REGISTRY,
    abi: AssetRegistryAbi,
    functionName: "nonces",
    args: [org],
  });
  return BigInt(nonce as bigint | number | string);
}

// ------------------------------------------------------------------
// EIP-712 gasless migration recording
// ------------------------------------------------------------------
export const EIP712_MIGRATION_DOMAIN = {
  name: "QTrustMigrationRegistry",
  version: "1",
  chainId: CHAIN_ID,
  verifyingContract: MIGRATION_REGISTRY as Address,
};

export const EIP712_MIGRATION_TYPES = {
  MigrationRecording: [
    { name: "migrationId", type: "bytes32" },
    { name: "assetId", type: "bytes32" },
    { name: "fromAlgorithm", type: "string" },
    { name: "toAlgorithm", type: "string" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "evidenceURI", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

export interface SignedMigrationPayload {
  migrationId: string;
  assetId: string;
  fromAlgorithm: string;
  toAlgorithm: string;
  evidenceHash: string;
  evidenceURI: string;
  /** D-13 declared org for scope checks only; never part of the EIP-712 message. */
  orgDid?: string;
  nonce: RelayNonce;
  deadline: RelayNonce;
  signature: string;
}

export interface RelayMigrationResult {
  txHash: string;
  orgDid: string;
  migrationId: string;
}

/**
 * Verify an org's EIP-712 signature and submit the migration recording via the
 * relayer. The on-chain migration records the SIGNER as the org.
 */
export async function relaySignedMigration(
  payload: SignedMigrationPayload,
): Promise<RelayMigrationResult> {
  if (normalizeRelayNonce(payload.deadline) <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new RelayValidationError("Signature expired: deadline has already passed");
  }
  const message = {
    migrationId: payload.migrationId as `0x${string}`,
    assetId: payload.assetId as `0x${string}`,
    fromAlgorithm: payload.fromAlgorithm,
    toAlgorithm: payload.toAlgorithm,
    evidenceHash: payload.evidenceHash as `0x${string}`,
    evidenceURI: payload.evidenceURI ?? "",
    nonce: normalizeRelayNonce(payload.nonce),
    deadline: normalizeRelayNonce(payload.deadline),
  };

  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      domain: EIP712_MIGRATION_DOMAIN,
      types: EIP712_MIGRATION_TYPES,
      primaryType: "MigrationRecording",
      message,
      signature: payload.signature as `0x${string}`,
    });
  } catch {
    throw new RelayValidationError("EIP-712 signature verification failed: invalid signature");
  }

  // Check + broadcast serialized EOA-wide and across replicas (audit H-4).
  const scope = orgBudgetScope(signer);
  const write = await withRelayerQueue(async (lease) => {
    const onChainNonce = await publicClient.readContract({
      address: MIGRATION_REGISTRY,
      abi: MigrationRegistryAbi,
      functionName: "nonces",
      args: [signer],
    });
    if (BigInt(onChainNonce) !== normalizeRelayNonce(payload.nonce)) {
      throw new RelayValidationError(`Nonce mismatch: signed ${payload.nonce}, on-chain ${onChainNonce}`,
      );
    }
    // Audit H-3: reject signers without MIGRATOR_ROLE before spending gas.
    await assertHasRole(MIGRATION_REGISTRY, MigrationRegistryAbi, MIGRATOR_ROLE, "MIGRATOR_ROLE", signer);
    // QT-69 review: claim (registry, signer, nonce) until the receipt resolves.
    const claim = claimPendingSignerNonce(
      MIGRATION_REGISTRY,
      signer,
      normalizeRelayNonce(payload.nonce),
      "recordMigrationSigned",
    );

    return withFinancialGuard(
      scope,
      () =>
        getWalletClient().writeContract({
          address: MIGRATION_REGISTRY,
          abi: MigrationRegistryAbi,
          functionName: "recordMigrationSigned",
          args: [
            payload.migrationId as `0x${string}`,
            payload.assetId as `0x${string}`,
            payload.fromAlgorithm,
            payload.toAlgorithm,
            payload.evidenceHash as `0x${string}`,
            payload.evidenceURI ?? "",
            normalizeRelayNonce(payload.nonce),
            normalizeRelayNonce(payload.deadline),
            payload.signature as `0x${string}`,
          ],
          ...leaseWriteOptions(lease),
        }),
      lease,
      claim,
    );
  });
  const receipt = await confirmRelayerReceipt(
    write.value,
    scope,
    "recordMigrationSigned",
    write.releaseHold,
  );
  // QT-02: revert check + ABI decode — see receipt-decode.ts.
  const migrationId = parseReceiptEventArg({
    abi: MigrationRegistryAbi,
    logs: receipt.logs,
    eventName: "MigrationRecorded",
    argName: "migrationId",
  });

  return { txHash: write.value, orgDid: signer, migrationId: migrationId ?? "" };
}

// ------------------------------------------------------------------
// EIP-712 gasless audit posting
// ------------------------------------------------------------------
export const EIP712_AUDIT_DOMAIN = {
  name: "QTrustAuditRegistry",
  version: "1",
  chainId: CHAIN_ID,
  verifyingContract: AUDIT_REGISTRY as Address,
};

export const EIP712_AUDIT_TYPES = {
  Audit: [
    { name: "orgDid", type: "address" },
    { name: "result", type: "uint8" },
    { name: "assetsReviewed", type: "uint256" },
    { name: "assetsMigrated", type: "uint256" },
    { name: "reportHash", type: "bytes32" },
    { name: "reportURI", type: "string" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

export interface SignedAuditPayload {
  orgDid: string;
  result: number; // AuditRegistry.AuditResult enum (0 Pending, 1 Passed, 2 Failed, 3 Conditional)
  assetsReviewed: number;
  assetsMigrated: number;
  reportHash: string; // 0x-prefixed bytes32
  reportURI: string;
  nonce: RelayNonce;
  deadline: RelayNonce;
  signature: string;
}

export interface RelayAuditResult {
  txHash: string;
  auditorDid: string;
  orgDid: string;
  auditId: string;
}

/**
 * Verify an auditor's EIP-712 signature and submit the audit attestation via
 * the relayer. The signer must hold AUDITOR_ROLE on-chain (checked by the
 * contract); the recorded auditorDid is the SIGNER.
 */
export async function relaySignedAudit(
  payload: SignedAuditPayload,
): Promise<RelayAuditResult> {
  if (!isValidBytes32(payload.reportHash)) {
    throw new RelayValidationError("reportHash must be a 0x-prefixed 66-char hex string");
  }
  if (!isValidAddress(payload.orgDid)) {
    throw new RelayValidationError("orgDid must be a valid address");
  }
  if (normalizeRelayNonce(payload.deadline) <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new RelayValidationError("Signature expired: deadline has already passed");
  }
  const message = {
    orgDid: payload.orgDid as Address,
    result: payload.result,
    assetsReviewed: payload.assetsReviewed,
    assetsMigrated: payload.assetsMigrated,
    reportHash: payload.reportHash as `0x${string}`,
    reportURI: payload.reportURI,
    nonce: normalizeRelayNonce(payload.nonce),
    deadline: normalizeRelayNonce(payload.deadline),
  };

  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      domain: EIP712_AUDIT_DOMAIN,
      types: EIP712_AUDIT_TYPES,
      primaryType: "Audit",
      message,
      signature: payload.signature as `0x${string}`,
    });
  } catch {
    throw new RelayValidationError("EIP-712 signature verification failed: invalid signature");
  }

  // Check + broadcast serialized EOA-wide and across replicas (audit H-4).
  const scope = orgBudgetScope(signer);
  const write = await withRelayerQueue(async (lease) => {
    const onChainNonce = await publicClient.readContract({
      address: AUDIT_REGISTRY,
      abi: AuditRegistryAbi,
      functionName: "nonces",
      args: [signer],
    });
    if (BigInt(onChainNonce) !== normalizeRelayNonce(payload.nonce)) {
      throw new RelayValidationError(`Nonce mismatch: signed ${payload.nonce}, on-chain ${onChainNonce}`,
      );
    }
    // Audit H-3: reject signers without AUDITOR_ROLE before spending gas.
    await assertHasRole(AUDIT_REGISTRY, AuditRegistryAbi, AUDITOR_ROLE, "AUDITOR_ROLE", signer);
    // QT-69 review: claim (registry, signer, nonce) until the receipt resolves.
    const claim = claimPendingSignerNonce(
      AUDIT_REGISTRY,
      signer,
      normalizeRelayNonce(payload.nonce),
      "postAuditSigned",
    );

    return withFinancialGuard(
      scope,
      () =>
        getWalletClient().writeContract({
          address: AUDIT_REGISTRY,
          abi: AuditRegistryAbi,
          functionName: "postAuditSigned",
          args: [
            payload.orgDid as Address,
            payload.result,
            BigInt(payload.assetsReviewed),
            BigInt(payload.assetsMigrated),
            payload.reportHash as `0x${string}`,
            payload.reportURI,
            normalizeRelayNonce(payload.nonce),
            normalizeRelayNonce(payload.deadline),
            payload.signature as `0x${string}`,
          ],
          ...leaseWriteOptions(lease),
        }),
      lease,
      claim,
    );
  });
  const receipt = await confirmRelayerReceipt(
    write.value,
    scope,
    "postAuditSigned",
    write.releaseHold,
  );
  // QT-02: revert check + ABI decode — see receipt-decode.ts.
  const auditId = parseReceiptEventArg({
    abi: AuditRegistryAbi,
    logs: receipt.logs,
    eventName: "AuditPosted",
    argName: "auditId",
  });

  return { txHash: write.value, auditorDid: signer, orgDid: payload.orgDid, auditId: auditId ?? "" };
}

/** Fetch an auditor's current EIP-712 nonce for audit posting. */
export async function getAuditNonce(auditor: Address): Promise<bigint> {
  const nonce = await publicClient.readContract({
    address: AUDIT_REGISTRY,
    abi: AuditRegistryAbi,
    functionName: "nonces",
    args: [auditor],
  });
  return BigInt(nonce as bigint | number | string);
}
