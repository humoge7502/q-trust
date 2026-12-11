"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  buildScanPassport,
  fetchOrgPassport,
  type QuantumPassportData,
} from "@/lib/api";
import { CHAIN } from "@/lib/config";
import {
  Panel,
  PanelActions,
  PanelBody,
  PanelDescription,
  PanelHeader,
  PanelTitle,
  PanelHeading,
} from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { ArrowRightIcon, ArrowTopRightOnSquareIcon, ShieldCheckIcon } from "@/app/icons";

const SAMPLE_PASSPORT_ASSETS = [
  { asset_id: "bridge-ecdsa-signer", algorithm: "ECDSA-secp256k1", criticality: "Critical", pqc_ready: false },
  { asset_id: "relayer-tls-rsa", algorithm: "RSA-2048", criticality: "High", pqc_ready: false },
  { asset_id: "attestation-ed25519", algorithm: "Ed25519", criticality: "High", pqc_ready: false },
  { asset_id: "evidence-kem-channel", algorithm: "ML-KEM-768", criticality: "High", pqc_ready: true, verified_migration: true },
  { asset_id: "archive-cipher-aes256", algorithm: "AES-256", criticality: "Medium", pqc_ready: true },
  { asset_id: "integrity-sha384", algorithm: "SHA-384", criticality: "Medium", pqc_ready: true },
  { asset_id: "oracle-ml-dsa-envelope", algorithm: "ML-DSA-65", criticality: "Critical", pqc_ready: true, verified_migration: true },
];

const STATUS_META: Record<
  QuantumPassportData["assets_preview"][number]["status"],
  { label: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
  verified_migration: { label: "Verified migration", tone: "success" },
  pqc_ready: { label: "PQC-ready asset", tone: "success" },
  migration_candidate: { label: "Planned candidate (not complete)", tone: "warning" },
  review_required: { label: "Review required", tone: "danger" },
};

export function QuantumPassportView() {
  const [mode, setMode] = useState<"scan" | "onchain">("scan");
  const [projectName, setProjectName] = useState("Q-Trust Web3 Settlement Reference");
  const [assetsJson, setAssetsJson] = useState(() => JSON.stringify(SAMPLE_PASSPORT_ASSETS, null, 2));
  const [orgDid, setOrgDid] = useState("0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC");
  const [passport, setPassport] = useState<QuantumPassportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const generateFromScan = useCallback(async (name: string, rawJson: string) => {
    setError("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      setError("Assets payload is not valid JSON.");
      return;
    }
    const assets = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { assets?: unknown }).assets)
        ? (parsed as { assets: unknown[] }).assets
        : null;
    if (!assets || assets.length === 0) {
      setError("Provide a non-empty array of cryptographic assets.");
      return;
    }
    setLoading(true);
    try {
      const data = await buildScanPassport({
        project_name: name,
        assets: assets as Array<{
          asset_id?: string;
          algorithm?: string;
          criticality?: string;
          pqc_ready?: boolean;
          verified_migration?: boolean;
        }>,
      });
      setPassport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to build Quantum Readiness Passport");
    } finally {
      setLoading(false);
    }
  }, []);

  const lookupOnchain = useCallback(async (did: string) => {
    setError("");
    if (!/^0x[0-9a-fA-F]{40}$/.test(did.trim())) {
      setError("Enter a valid 0x-prefixed 40-hex organization address / DID.");
      return;
    }
    setLoading(true);
    try {
      const data = await fetchOrgPassport(did.trim());
      setPassport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch on-chain passport");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    buildScanPassport({
      project_name: "Q-Trust Web3 Settlement Reference",
      assets: SAMPLE_PASSPORT_ASSETS,
    })
      .then((data) => {
        if (active) setPassport(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to build Quantum Readiness Passport");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function downloadPassportJson() {
    if (!passport) return;
    const blob = new Blob([JSON.stringify(passport, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `quantum-readiness-passport-${passport.cbom_evidence_hash.slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const explorerBase = (CHAIN.blockExplorers?.default?.url ?? "https://sepolia.basescan.org").replace(/\/$/, "");

  return (
    <div className="space-y-8">
      {/* Mode selector & inputs */}
      <Panel>
        <PanelHeader>
          <PanelHeading>
            <PanelTitle as="h2">01 / Generate or inspect a Quantum Readiness Passport</PanelTitle>
            <PanelDescription>
              Compute a passport directly from a CBOM / scan inventory or query a live {CHAIN.name} organization DID.
            </PanelDescription>
          </PanelHeading>
          <PanelActions>
            <div className="inline-flex rounded-lg border border-border bg-canvas p-1 text-xs">
              <button
                type="button"
                onClick={() => setMode("scan")}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  mode === "scan" ? "bg-qtrust-600 text-white" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                From CBOM / Scan
              </button>
              <button
                type="button"
                onClick={() => setMode("onchain")}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  mode === "onchain" ? "bg-qtrust-600 text-white" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                From {CHAIN.name} DID
              </button>
            </div>
          </PanelActions>
        </PanelHeader>
        <PanelBody className="space-y-4">
          {mode === "scan" ? (
            <>
              <div>
                <label htmlFor="passport-project" className="block text-xs font-medium text-foreground">
                  Project / protocol name
                </label>
                <input
                  id="passport-project"
                  type="text"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
                />
              </div>
              <div>
                <label htmlFor="passport-assets" className="block text-xs font-medium text-foreground">
                  Discovered assets JSON
                </label>
                <textarea
                  id="passport-assets"
                  rows={6}
                  value={assetsJson}
                  onChange={(e) => setAssetsJson(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-border bg-card px-3 py-2 font-mono text-micro text-foreground focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  onClick={() => void generateFromScan(projectName, assetsJson)}
                  disabled={loading}
                >
                  {loading ? "Computing passport…" : "Compute Quantum Passport"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const raw = JSON.stringify(SAMPLE_PASSPORT_ASSETS, null, 2);
                    setProjectName("Q-Trust Web3 Settlement Reference");
                    setAssetsJson(raw);
                    void generateFromScan("Q-Trust Web3 Settlement Reference", raw);
                  }}
                >
                  Reset Web3 preset
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label htmlFor="passport-did" className="block text-xs font-medium text-foreground">
                  Organization wallet / DID on {CHAIN.name}
                </label>
                <input
                  id="passport-did"
                  type="text"
                  value={orgDid}
                  onChange={(e) => setOrgDid(e.target.value)}
                  placeholder="0x..."
                  className="mt-1.5 w-full rounded-lg border border-border bg-card px-3 py-2 font-mono text-xs text-foreground focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
                />
              </div>
              <Button type="button" onClick={() => void lookupOnchain(orgDid)} disabled={loading}>
                {loading ? "Querying chain…" : "Load on-chain passport"}
              </Button>
            </div>
          )}

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-risk-critical/30 bg-risk-critical/10 px-3 py-2 text-xs font-medium text-risk-critical"
            >
              {error}
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      {/* Rendered Passport Card */}
      {passport ? (
        <div className="space-y-6" data-testid="quantum-passport-card">
          <div className="rounded-2xl border border-night-edge bg-night p-6 text-night-ink shadow-sm sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-6">
              <div>
                <p className="font-mono text-micro uppercase tracking-[0.2em] text-night-ink-soft">
                  Quantum Readiness Passport · v{passport.passport_version} · {passport.source}
                </p>
                <h2 className="mt-2 font-display text-2xl font-semibold tracking-[-0.03em] text-white sm:text-3xl">
                  {passport.project_name}
                </h2>
                <p className="mt-2 max-w-2xl text-xs leading-5 text-night-ink-soft">
                  {passport.score_label}
                </p>
              </div>
              <div className="rounded-xl border border-white/15 bg-white/5 px-5 py-4 text-right">
                <p className="font-mono text-label uppercase tracking-[0.18em] text-night-ink-soft">
                  Readiness index
                </p>
                <p className="mt-1 font-display text-4xl font-semibold tabular-nums text-white">
                  {passport.readiness_score}
                  <span className="text-lg text-night-ink-soft">/100</span>
                </p>
              </div>
            </div>

            {/* Strictly separated 5 buckets */}
            <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-mono text-label uppercase tracking-[0.14em] text-night-ink-soft">
                  Discovered assets
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-white">
                  {passport.metrics.discovered_assets}
                </p>
                <p className="mt-1 text-[11px] text-night-ink-soft">Total cryptographic primitives indexed</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-mono text-label uppercase tracking-[0.14em] text-night-ink-soft">
                  Requiring review
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-white">
                  {passport.metrics.assets_requiring_review}
                </p>
                <p className="mt-1 text-[11px] text-night-ink-soft">Quantum-vulnerable / exposed assets</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-mono text-label uppercase tracking-[0.14em] text-night-ink-soft">
                  Migration candidates
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-white">
                  {passport.metrics.pqc_migration_candidates}
                </p>
                <p className="mt-1 text-[11px] text-night-ink-soft">Planned only — excluded from verified</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-mono text-label uppercase tracking-[0.14em] text-night-ink-soft">
                  Verified attestations
                </p>
                <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-qtrust-400">
                  {passport.metrics.verified_migration_attestations}
                </p>
                <p className="mt-1 text-[11px] text-night-ink-soft">Independently proven PQC transitions</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-4">
                <p className="font-mono text-label uppercase tracking-[0.14em] text-night-ink-soft">
                  CBOM evidence hash
                </p>
                <p className="mt-2 truncate font-mono text-xs font-semibold text-white" title={passport.cbom_evidence_hash}>
                  {passport.cbom_evidence_hash}
                </p>
                <p className="mt-2 text-[11px] text-night-ink-soft">
                  Chain: {passport.onchain_status.chain_name} ({passport.onchain_status.chain_id})
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-5 text-xs">
              <p className="flex items-center gap-2 text-night-ink-soft">
                <ShieldCheckIcon className="h-4 w-4 text-qtrust-400" aria-hidden="true" />
                {passport.construct_validity_note}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={downloadPassportJson}>
                  Download Passport JSON
                </Button>
                {passport.org_did ? (
                  <a
                    href={`${explorerBase}/address/${passport.org_did}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-white/20 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
                  >
                    BaseScan DID <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            </div>
          </div>

          {/* Asset breakdown + trust assumptions */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel>
              <PanelHeader>
                <PanelHeading>
                  <PanelTitle as="h3">02 / Asset classification preview</PanelTitle>
                  <PanelDescription>
                    Every asset is explicitly tagged as verified, PQC-ready, or unverified candidate.
                  </PanelDescription>
                </PanelHeading>
              </PanelHeader>
              <PanelBody>
                {passport.assets_preview.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No on-chain asset entries recorded for this DID yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {passport.assets_preview.map((item) => {
                      const meta = STATUS_META[item.status];
                      return (
                        <li
                          key={`${item.asset_id}-${item.algorithm}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-canvas px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-foreground">{item.asset_id}</span>
                            <span className="ml-2 text-muted-foreground">{item.algorithm}</span>
                          </div>
                          <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader>
                <PanelHeading>
                  <PanelTitle as="h3">03 / Trust assumptions &amp; independent verification</PanelTitle>
                  <PanelDescription>
                    Explicit verification scope without trusting this dashboard.
                  </PanelDescription>
                </PanelHeading>
              </PanelHeader>
              <PanelBody className="space-y-4">
                <ul className="space-y-2 text-xs leading-5 text-muted-foreground">
                  {passport.trust_assumptions.map((note) => (
                    <li key={note} className="border-l-2 border-qtrust-600/40 pl-3">
                      {note}
                    </li>
                  ))}
                </ul>
                <CodeBlock
                  label="Verify independently outside the dashboard"
                  className="overflow-x-auto rounded-lg bg-night p-3 font-mono text-micro text-night-ink"
                >
                  <code>{passport.verify_cli_command}</code>
                </CodeBlock>
                <div className="flex flex-wrap gap-3 text-xs font-semibold">
                  <Link href="/pqc-lab" className="inline-flex items-center gap-1 text-qtrust-600 hover:underline">
                    Test live ML-KEM / ML-DSA / SLH-DSA proofs <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                  <Link href="/v" className="inline-flex items-center gap-1 text-foreground hover:underline">
                    Verify Asset ID or Tx Hash <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </PanelBody>
            </Panel>
          </div>
        </div>
      ) : null}
    </div>
  );
}
