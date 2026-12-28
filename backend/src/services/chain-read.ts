import { BaseError, ContractFunctionRevertedError } from "viem";
import { getPublicClient } from "./rpc-pool.js";

const publicClient = getPublicClient();

export type ChainReadOutcome<T> =
  | { ok: true; value: T; asOfBlock: string }
  | { ok: false; kind: "contract_revert"; errorName: string }
  | { ok: false; kind: "unavailable" };

/**
 * Return the custom error name when viem wrapped a decoded contract revert.
 * Transport failures (HTTP, timeout, DNS) intentionally return null and are
 * handled as unavailable rather than as contract-defined not-found.
 */
export function contractRevertName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const reverted = error.walk((candidate) => candidate instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError)) return null;
  return reverted.data?.errorName ?? null;
}

/**
 * Read contract state together with the block number the read is observed at.
 * A failed block-header RPC is also treated as unavailable: callers must not
 * present an unversioned answer as fresh chain evidence.
 */
export async function readChainWithFreshness<T>(
  read: (blockNumber: bigint) => Promise<T>,
): Promise<ChainReadOutcome<T>> {
  try {
    const blockNumber = await publicClient.getBlockNumber();
    const value = await read(blockNumber);
    return { ok: true, value, asOfBlock: blockNumber.toString() };
  } catch (error) {
    const errorName = contractRevertName(error);
    if (errorName) return { ok: false, kind: "contract_revert", errorName };
    return { ok: false, kind: "unavailable" };
  }
}
