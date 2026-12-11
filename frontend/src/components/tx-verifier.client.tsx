"use client";

import { useState } from "react";
import { verifyTxHash, type TransactionVerificationResult } from "@/lib/api";
import { StatusPill } from "@/components/ui/status-pill";
import { ArrowTopRightOnSquareIcon } from "@/app/icons";

export function TxVerifier({ initialHash = "" }: { initialHash?: string }) {
  const [txHash, setTxHash] = useState(initialHash);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TransactionVerificationResult | null>(null);
  const [error, setError] = useState("");

  async function inspect(hashToCheck = txHash) {
    const cleaned = hashToCheck.trim();
    setError("");
    setResult(null);
    if (!/^0x[0-9a-fA-F]{64}$/.test(cleaned)) {
      setError("Enter a valid transaction hash (0x followed by 64 hex characters).");
      return;
    }
    setLoading(true);
    try {
      const res = await verifyTxHash(cleaned);
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transaction could not be verified on-chain.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-canvas-raised p-6 shadow-sm sm:p-8">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void inspect();
        }}
      >
        <label htmlFor="tx-hash-input" className="block text-sm font-medium text-foreground">
          Base Sepolia Transaction Hash
          <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">0x + 64 hex</span>
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            id="tx-hash-input"
            type="text"
            value={txHash}
            onChange={(e) => {
              setTxHash(e.target.value);
              setError("");
            }}
            placeholder="0x..."
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-border bg-white px-3 py-3 font-mono text-xs text-foreground placeholder:text-muted-foreground transition focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex shrink-0 items-center justify-center rounded-xl bg-night px-5 py-3 text-sm font-semibold text-white transition hover:bg-night-raised disabled:opacity-60"
          >
            {loading ? "Inspecting RPC…" : "Verify Tx Hash"}
          </button>
        </div>
      </form>

      {error ? (
        <p
          role="alert"
          className="mt-3 rounded-xl border border-risk-critical/30 bg-risk-critical/5 px-3 py-2 text-xs font-medium text-risk-critical"
        >
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="mt-5 space-y-4 rounded-xl border border-border bg-canvas p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StatusPill tone={result.status === "success" ? "success" : "danger"}>
                {result.status.toUpperCase()}
              </StatusPill>
              <span className="font-mono font-semibold text-foreground">
                Block #{result.block_number ?? "—"} · {result.chain_name}
              </span>
            </div>
            <a
              href={result.explorer_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-qtrust-600 hover:underline"
            >
              BaseScan receipt <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-micro text-muted-foreground">Matched contract</dt>
              <dd className="font-mono font-medium text-foreground">{result.matched_contract ?? "External / Unknown"}</dd>
            </div>
            <div>
              <dt className="text-micro text-muted-foreground">Timestamp</dt>
              <dd className="font-mono text-foreground">
                {result.timestamp ? new Date(result.timestamp * 1000).toISOString() : "—"}
              </dd>
            </div>
          </dl>
          {result.decoded_events.length > 0 ? (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="font-mono text-label uppercase tracking-[0.14em] text-muted-foreground">
                Decoded events ({result.decoded_events.length})
              </p>
              {result.decoded_events.map((ev, idx) => (
                <div key={`${ev.address}-${idx}`} className="rounded-lg border border-border bg-card p-3">
                  <p className="font-mono font-semibold text-foreground">
                    {ev.contract ?? "Contract"} · {ev.event_name ?? "Raw log"}
                  </p>
                  {Object.keys(ev.args).length > 0 ? (
                    <pre className="mt-1 overflow-x-auto font-mono text-[11px] text-muted-foreground">
                      {JSON.stringify(ev.args, null, 2)}
                    </pre>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
