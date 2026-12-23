/**
 * Transaction-receipt helpers shared by every relayer write path (audit QT-02).
 *
 * Two defects used to live in each `relaySigned*` function:
 *
 *   1. `waitForTransactionReceipt()` resolves with RAW logs — `{ address,
 *      topics, data, … }` — and never attaches `eventName`/`args`. The relay
 *      paths did `receipt.logs.find((log) => log.eventName === "…")`, which
 *      cannot match a raw log, so every response carried an empty id
 *      (`attestationId: ""`, `assetId: ""`, …) that callers could not use.
 *
 *   2. `waitForTransactionReceipt()` also resolves for a MINED BUT REVERTED
 *      transaction — it throws only when the transaction never lands. The
 *      paths never read `receipt.status`, so a reverted write was reported to
 *      the caller as success while gas had already been spent.
 *
 * Both are fixed here once so the four paths cannot drift apart again.
 */
import { parseEventLogs, type Abi, type Log } from "viem";

/** Minimal receipt surface these helpers rely on. */
export interface ReceiptLike {
  status?: "success" | "reverted" | string;
  logs?: readonly unknown[];
  transactionHash?: string;
}

/**
 * Fail closed unless the receipt proves the transaction succeeded.
 *
 * A missing `status` counts as unproven, not as success — assuming success is
 * exactly the failure this replaces. viem always populates `status` on a
 * receipt, so a commerce-grade caller sees this only with a hand-built receipt.
 */
export function assertReceiptSucceeded(receipt: ReceiptLike, operation: string): void {
  if (receipt.status === "success") return;
  const hash = receipt.transactionHash ? ` (${receipt.transactionHash})` : "";
  if (receipt.status === "reverted") {
    throw new Error(`${operation} transaction reverted on-chain${hash}`);
  }
  throw new Error(`${operation} transaction receipt has no success status${hash}`);
}

/**
 * Decode the named event out of a receipt's raw logs and return one argument.
 *
 * Returns `undefined` when the event genuinely is not present, so callers keep
 * their explicit empty-string fallback. `strict: false` ignores unrelated logs
 * emitted by the same transaction instead of throwing on the first unknown
 * topic; a log that cannot be decoded at all also resolves to `undefined`
 * rather than failing a write that already succeeded on-chain.
 */
export function parseReceiptEventArg(params: {
  abi: Abi;
  logs: readonly unknown[] | undefined;
  eventName: string;
  argName: string;
}): string | undefined {
  const logs = params.logs ?? [];
  if (logs.length === 0) return undefined;

  let decoded: Array<{ eventName?: string; args?: unknown }>;
  try {
    decoded = parseEventLogs({
      abi: params.abi,
      logs: logs as Log[],
      strict: false,
    }) as unknown as Array<{ eventName?: string; args?: unknown }>;
  } catch {
    return undefined;
  }

  const match = decoded.find((entry) => entry.eventName === params.eventName);
  if (!match || typeof match.args !== "object" || match.args === null) {
    return undefined;
  }

  const value = (match.args as Record<string, unknown>)[params.argName];
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  return String(value);
}
