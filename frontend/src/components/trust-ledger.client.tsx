"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  fetchEvidenceLedger,
  fetchTrustLedger,
  type EvidenceLedgerEntry,
  type TrustLedgerSnapshot,
} from "@/lib/api";
import { CHAIN } from "@/lib/config";
import demoRecords from "@/lib/demo-records.json";
import {
  Panel,
  PanelActions,
  PanelBody,
  PanelDescription,
  PanelHeader,
  PanelHeading,
  PanelTitle,
  SectionHeading,
} from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowRightIcon, ArrowTopRightOnSquareIcon, ShieldCheckIcon, XCircleIcon } from "@/app/icons";

const BASE_SEPOLIA_FALLBACK_CONTRACTS = [
  { name: "assetRegistry", address: "0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC", configured: true },
  { name: "vendorRegistry", address: "0xd8Bb8E02B2680A8C7D3b4788c038b6c727BD5607", configured: true },
  { name: "migrationRegistry", address: "0xe5c71e228d49752434dA9D8Ec8F078d1bA45287D", configured: true },
  { name: "auditRegistry", address: "0xDA8CFE63e53400ad6146A04C1dfBBfb1Dc17EA82", configured: true },
  { name: "revocationAnchor", address: "0x2bb1F82E36554e22C3772e0f7a4E68d9ea16974f", configured: true },
  { name: "policyCommitment", address: "0xde9cBe5A3bC07A87F8BD0C0759CdbF53185C3187", configured: true },
  { name: "schemaRegistry", address: "0x6d8d2B0018e4Df6599c9E39dE539D1CA6A908850", configured: true },
  { name: "trustAnchorRegistry", address: "0xF89B94cC31725CF004Bbad8faA0cE64F58e7e15d", configured: true },
];

export function TrustLedgerView() {
  const [snapshot, setSnapshot] = useState<TrustLedgerSnapshot | null>(null);
  const [entries, setEntries] = useState<EvidenceLedgerEntry[]>([]);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineFallback, setOfflineFallback] = useState(false);

  const loadLedger = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    try {
      const [ledger, chain] = await Promise.all([
        fetchTrustLedger(),
        fetchEvidenceLedger(25),
      ]);
      setSnapshot(ledger);
      setEntries(chain.entries);
      setChainValid(chain.valid);
      setOfflineFallback(false);
    } catch {
      setOfflineFallback(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([fetchTrustLedger(), fetchEvidenceLedger(25)])
      .then(([ledger, chain]) => {
        if (!active) return;
        setSnapshot(ledger);
        setEntries(chain.entries);
        setChainValid(chain.valid);
        setOfflineFallback(false);
      })
      .catch(() => {
        if (!active) return;
        setOfflineFallback(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const explorerUrl =
    snapshot?.chain.explorer_url ??
    CHAIN.blockExplorers?.default?.url ??
    "https://sepolia.basescan.org";
  const registries = snapshot?.contracts.registries ?? BASE_SEPOLIA_FALLBACK_CONTRACTS;
  const seeded = demoRecords.records.filter((r) => r.assetId);

  return (
    <div className="space-y-8">
      {offlineFallback ? (
        <div
          role="status"
          className="rounded-xl border border-warning-border bg-warning-surface px-4 py-3 text-xs text-warning"
        >
          Live backend API is currently offline — showing committed Base Sepolia deployment metadata and seeded on-chain records.
        </div>
      ) : null}

      {/* Top telemetry summary */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Panel>
          <PanelBody>
            <PanelTitle>01 / Protocol contracts</PanelTitle>
            <p className="mt-2 font-mono text-3xl font-semibold text-foreground tabular-nums">
              {snapshot?.contracts.total_protocol_contracts ?? 11}
            </p>
            <p className="mt-1 text-micro text-muted-foreground">
              UUPS registries · 7-day timelock governance
            </p>
          </PanelBody>
        </Panel>
        <Panel>
          <PanelBody>
            <PanelTitle>02 / Evidence chain</PanelTitle>
            {loading ? (
              <Skeleton className="mt-2 h-8 w-28" />
            ) : (
              <>
                <div className="mt-2 flex items-center gap-2">
                  <span className="font-mono text-3xl font-semibold text-foreground tabular-nums">
                    {snapshot?.evidence_chain.length ?? entries.length}
                  </span>
                  {chainValid === true ? (
                    <StatusPill tone="success" icon={<ShieldCheckIcon className="h-3 w-3" />}>
                      intact
                    </StatusPill>
                  ) : chainValid === false ? (
                    <StatusPill tone="danger" icon={<XCircleIcon className="h-3 w-3" />}>
                      tampered
                    </StatusPill>
                  ) : (
                    <StatusPill tone="neutral">offline</StatusPill>
                  )}
                </div>
                <p className="mt-1 text-micro text-muted-foreground">
                  SHA-256 hash-linked entries ({snapshot?.evidence_chain.mode ?? "jsonl"})
                </p>
              </>
            )}
          </PanelBody>
        </Panel>
        <Panel>
          <PanelBody>
            <PanelTitle>03 / Recorded scans</PanelTitle>
            {loading ? (
              <Skeleton className="mt-2 h-8 w-24" />
            ) : (
              <>
                <p className="mt-2 font-mono text-3xl font-semibold text-foreground tabular-nums">
                  {snapshot?.scan_stats.totalScans ?? 0}
                </p>
                <p className="mt-1 text-micro text-muted-foreground">
                  {snapshot?.scan_stats.totalFindings ?? 0} findings hashed · target paths never stored
                </p>
              </>
            )}
          </PanelBody>
        </Panel>
        <Panel>
          <PanelBody>
            <PanelTitle>04 / Open corpus &amp; detector</PanelTitle>
            <p className="mt-2 font-mono text-3xl font-semibold text-foreground tabular-nums">
              0.9205
            </p>
            <p className="mt-1 text-micro text-muted-foreground">
              Clean held-out F1 (v4) · 0% repo leakage · 17,171 files
            </p>
          </PanelBody>
        </Panel>
      </div>

      {/* Live seeded on-chain records */}
      <Panel>
        <PanelHeader>
          <PanelHeading>
            <PanelTitle as="h2">05 / Live on-chain verification records</PanelTitle>
            <PanelDescription>
              Anchored on Base Sepolia (chain 84532) — click any record to inspect its provenance graph and verify without a wallet.
            </PanelDescription>
          </PanelHeading>
          <PanelActions>
            <Link
              href="/v"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition hover:border-qtrust-600 hover:text-qtrust-600"
            >
              Look up any Asset ID <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </PanelActions>
        </PanelHeader>
        <PanelBody>
          <div className="grid gap-3 md:grid-cols-3">
            {seeded.map((rec) => (
              <Link
                key={rec.assetId}
                href={`/v/${rec.assetId}`}
                className="group rounded-xl border border-border bg-canvas p-4 transition hover:border-qtrust-600"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground group-hover:text-qtrust-600">
                    {rec.label}
                  </span>
                  <StatusPill tone={rec.findings === 0 ? "success" : "warning"}>
                    {rec.findings} findings
                  </StatusPill>
                </div>
                <p className="mt-2 truncate font-mono text-micro text-muted-foreground">
                  {rec.assetId}
                </p>
              </Link>
            ))}
          </div>
        </PanelBody>
      </Panel>

      {/* Evidence Hash Chain Timeline */}
      <Panel>
        <PanelHeader>
          <PanelHeading>
            <PanelTitle as="h2">06 / Cryptographic Evidence Hash Chain</PanelTitle>
            <PanelDescription>
              Every scan attested through /scanner appends an immutable entry linking its SHA-256 payload digest to the previous entry.
            </PanelDescription>
          </PanelHeading>
          <PanelActions>
            <button
              type="button"
              onClick={() => void loadLedger(true)}
              className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition hover:border-qtrust-600"
            >
              Refresh chain
            </button>
            <Link
              href="/scanner"
              className="rounded-lg bg-qtrust-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-qtrust-700"
            >
              Append new scan
            </Link>
          </PanelActions>
        </PanelHeader>
        <PanelBody>
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-5 py-8 text-center">
              <p className="text-sm font-medium text-foreground">No evidence chain entries in this store yet</p>
              <p className="mx-auto mt-1 max-w-md text-micro text-muted-foreground">
                Run a scan in the{" "}
                <Link href="/scanner" className="font-medium text-qtrust-600 underline">
                  PQC Scanner
                </Link>{" "}
                and click &ldquo;Create evidence record&rdquo; on the Evidence tab to mint block #0 of the hash chain.
              </p>
            </div>
          ) : (
            <ol className="space-y-3" aria-label="Evidence hash chain timeline">
              {entries.map((entry) => (
                <li
                  key={`${entry.chainIndex}-${entry.integrityHash}`}
                  className="rounded-xl border border-border bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <StatusPill tone="accent">#{entry.chainIndex}</StatusPill>
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {String(entry.data?.scanTarget ?? "scan")}
                      </span>
                    </div>
                    <span className="font-mono text-micro text-muted-foreground">
                      {entry.data?.timestamp ? new Date(String(entry.data.timestamp)).toLocaleString() : "—"}
                    </span>
                  </div>
                  <dl className="mt-2.5 grid gap-2 font-mono text-micro text-muted-foreground sm:grid-cols-2">
                    <div className="truncate">
                      <dt className="inline text-muted-foreground">Hash: </dt>
                      <dd className="inline text-foreground">{entry.integrityHash}</dd>
                    </div>
                    <div className="truncate">
                      <dt className="inline text-muted-foreground">Prev: </dt>
                      <dd className="inline text-muted-foreground">{entry.previousHash}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
          )}
        </PanelBody>
      </Panel>

      {/* Deployed Registries + Issuer Key History */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel>
          <PanelHeader>
            <PanelHeading>
              <PanelTitle as="h2">07 / On-chain registry matrix</PanelTitle>
              <PanelDescription>
                App-wired UUPS proxies on Base Sepolia. Inspect source and verified bytecode on BaseScan.
              </PanelDescription>
            </PanelHeading>
          </PanelHeader>
          <PanelBody className="p-0">
            <ul className="divide-y divide-border">
              {registries.map((reg) => (
                <li key={reg.name} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs">
                  <span className="font-mono font-medium text-foreground">{reg.name}</span>
                  <div className="flex items-center gap-2">
                    <StatusPill tone={reg.configured ? "success" : "neutral"}>
                      {reg.configured ? "active" : "unconfigured"}
                    </StatusPill>
                    {reg.configured ? (
                      <a
                        href={`${explorerUrl}/address/${reg.address}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-micro text-qtrust-600 hover:underline"
                      >
                        {reg.address.slice(0, 8)}…{reg.address.slice(-6)}
                        <ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader>
            <PanelHeading>
              <PanelTitle as="h2">08 / Issuer DID &amp; key rotation history</PanelTitle>
              <PanelDescription>
                Public Ed25519 identity used to sign qtrust.certification.v1 bundles. Pin before verifying.
              </PanelDescription>
            </PanelHeading>
            <PanelActions>
              <Link
                href="/certify"
                className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition hover:border-qtrust-600 hover:text-qtrust-600"
              >
                Verify a bundle
              </Link>
            </PanelActions>
          </PanelHeader>
          <PanelBody>
            {snapshot?.issuer ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-border bg-canvas p-4">
                  <SectionHeading as="h3">Active issuer</SectionHeading>
                  <p className="mt-2 break-all font-mono text-xs text-foreground">
                    {snapshot.issuer.issuer}
                  </p>
                  <p className="mt-1 break-all font-mono text-micro text-muted-foreground">
                    Fingerprint: {snapshot.issuer.key_fingerprint}
                  </p>
                </div>
                {snapshot.issuer.key_history && snapshot.issuer.key_history.length > 0 ? (
                  <ul className="space-y-2">
                    {snapshot.issuer.key_history.map((k) => (
                      <li
                        key={`${k.issuer}-${k.valid_from}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-canvas-raised px-3 py-2 text-micro"
                      >
                        <span className="truncate font-mono text-foreground">{k.issuer}</span>
                        <StatusPill
                          tone={
                            k.status === "active"
                              ? "success"
                              : k.status === "compromised"
                                ? "danger"
                                : "neutral"
                          }
                        >
                          {k.status}
                        </StatusPill>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Issuer identity unavailable while offline — pass a pinned DID directly on{" "}
                <Link href="/certify" className="font-medium text-qtrust-600 underline">
                  /certify
                </Link>
                .
              </p>
            )}
          </PanelBody>
        </Panel>
      </div>
    </div>
  );
}
