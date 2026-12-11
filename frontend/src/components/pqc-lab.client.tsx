"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  fetchPqcBenchmark,
  verifyPqcDemo,
  type PqcBenchmarkReport,
  type PqcVerifyDemoResult,
} from "@/lib/api";
import {
  Panel,
  PanelActions,
  PanelBody,
  PanelDescription,
  PanelHeader,
  PanelHeading,
  PanelTitle,
} from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import { ArrowRightIcon, ShieldCheckIcon } from "@/app/icons";

const ALGORITHMS = [
  "ML-KEM-768",
  "ML-DSA-65",
  "ML-DSA-87",
  "SLH-DSA-SHA2-128f",
  "ML-KEM-512",
  "ML-KEM-1024",
  "ML-DSA-44",
  "Ed25519",
  "ECDSA-P256",
] as const;

export function PqcLabView() {
  const [algorithm, setAlgorithm] = useState<string>("ML-DSA-65");
  const [message, setMessage] = useState("Q-Trust DeFy'27 PQC transition attestation evidence #1");
  const [tamperTest, setTamperTest] = useState(true);
  const [bench, setBench] = useState<PqcBenchmarkReport | null>(null);
  const [benchLoading, setBenchLoading] = useState(true);
  const [proof, setProof] = useState<PqcVerifyDemoResult | null>(null);
  const [proofLoading, setProofLoading] = useState(true);
  const [error, setError] = useState("");

  async function runBench() {
    setError("");
    setBenchLoading(true);
    try {
      const report = await fetchPqcBenchmark(message);
      setBench(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run PQC benchmark suite");
    } finally {
      setBenchLoading(false);
    }
  }

  async function runProof(selectedAlgo = algorithm) {
    setError("");
    setProofLoading(true);
    try {
      const res = await verifyPqcDemo({ algorithm: selectedAlgo, message, tamperTest });
      setProof(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify PQC operation");
    } finally {
      setProofLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    fetchPqcBenchmark(message)
      .then((report) => {
        if (active) setBench(report);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to run PQC benchmark suite");
      })
      .finally(() => {
        if (active) setBenchLoading(false);
      });

    verifyPqcDemo({ algorithm: "ML-DSA-65", message, tamperTest: true })
      .then((res) => {
        if (active) setProof(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to verify PQC operation");
      })
      .finally(() => {
        if (active) setProofLoading(false);
      });

    return () => {
      active = false;
    };
    // Initial cryptographic comparison once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-8">
      {/* Interactive proof runner */}
      <Panel>
        <PanelHeader>
          <PanelHeading>
            <PanelTitle as="h2">01 / Live NIST FIPS 203 · 204 · 205 Keygen, Sign &amp; Tamper Check</PanelTitle>
            <PanelDescription>
              Executes real @noble/post-quantum primitives server-side, compares public-key / artifact sizes against Ed25519 &amp; ECDSA, and tests 1-byte tamper rejection.
            </PanelDescription>
          </PanelHeading>
        </PanelHeader>
        <PanelBody className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="pqc-algo" className="block text-xs font-medium text-foreground">
                Algorithm
              </label>
              <select
                id="pqc-algo"
                value={algorithm}
                onChange={(e) => setAlgorithm(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
              >
                {ALGORITHMS.map((alg) => (
                  <option key={alg} value={alg}>
                    {alg}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="pqc-msg" className="block text-xs font-medium text-foreground">
                Attestation payload message
              </label>
              <input
                id="pqc-msg"
                type="text"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-border bg-card px-3 py-2 font-mono text-xs text-foreground focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={tamperTest}
                onChange={(e) => setTamperTest(e.target.checked)}
                className="rounded border-border"
              />
              Run negative 1-byte tamper check (must fail closed)
            </label>
            <Button type="button" onClick={() => void runProof()} disabled={proofLoading}>
              {proofLoading ? "Executing proof…" : "Generate & Verify Proof"}
            </Button>
          </div>

          {error ? (
            <p role="alert" className="rounded-lg border border-risk-critical/30 bg-risk-critical/10 px-3 py-2 text-xs text-risk-critical">
              {error}
            </p>
          ) : null}

          {proof ? (
            <div className="grid gap-4 rounded-xl border border-border bg-canvas p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="font-mono text-label uppercase tracking-[0.14em] text-muted-foreground">
                  Selected standard
                </p>
                <p className="mt-1 font-mono text-sm font-semibold text-foreground">{proof.algorithm}</p>
                <p className="mt-0.5 text-micro text-muted-foreground">{proof.standard}</p>
                <div className="mt-2">
                  <StatusPill tone={proof.quantum_safe ? "success" : "danger"}>
                    {proof.quantum_safe ? "Quantum-safe" : "Shor-vulnerable"}
                  </StatusPill>
                </div>
              </div>
              <div>
                <p className="font-mono text-label uppercase tracking-[0.14em] text-muted-foreground">
                  Verification verdict
                </p>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <StatusPill tone={proof.authentic_verified ? "success" : "danger"}>
                    Authentic: {proof.authentic_verified ? "PASS" : "FAIL"}
                  </StatusPill>
                  {proof.tampered_verified !== null ? (
                    <StatusPill tone={proof.tampered_verified === false ? "success" : "danger"}>
                      Tampered: {proof.tampered_verified === false ? "REJECTED" : "ACCEPTED"}
                    </StatusPill>
                  ) : null}
                </div>
                <p className="mt-2 font-mono text-micro text-muted-foreground">
                  keygen {proof.timings_ms.keygen}ms · op {proof.timings_ms.execute}ms · verify {proof.timings_ms.verify}ms
                </p>
              </div>
              <div>
                <p className="font-mono text-label uppercase tracking-[0.14em] text-muted-foreground">
                  Wire sizes
                </p>
                <p className="mt-1 font-mono text-xs text-foreground">
                  Public key: <strong>{proof.public_key_bytes.toLocaleString()}</strong> B
                </p>
                <p className="mt-1 font-mono text-xs text-foreground">
                  {proof.primitive === "kem" ? "Ciphertext" : "Signature"}:{" "}
                  <strong>{proof.artifact_bytes.toLocaleString()}</strong> B
                </p>
                <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={proof.artifact_preview}>
                  {proof.artifact_preview}
                </p>
              </div>
              <div>
                <p className="font-mono text-label uppercase tracking-[0.14em] text-muted-foreground">
                  Evidence commitment
                </p>
                <p className="mt-1 break-all font-mono text-[11px] text-foreground">{proof.evidence_hash}</p>
                {proof.shared_secret_sha256 ? (
                  <p className="mt-1 truncate font-mono text-[11px] text-qtrust-600" title={proof.shared_secret_sha256}>
                    KEM secret SHA-256: {proof.shared_secret_sha256}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </PanelBody>
      </Panel>

      {/* Benchmark comparison table */}
      <Panel>
        <PanelHeader>
          <PanelHeading>
            <PanelTitle as="h2">02 / Classical vs. NIST PQC Byte &amp; Latency Comparison</PanelTitle>
            <PanelDescription>
              Live measured execution across all 9 algorithms in one request — proving practical overhead tradeoffs.
            </PanelDescription>
          </PanelHeading>
          <PanelActions>
            <Button type="button" variant="outline" size="sm" onClick={() => void runBench()} disabled={benchLoading}>
              {benchLoading ? "Benchmarking…" : "Re-run benchmark"}
            </Button>
          </PanelActions>
        </PanelHeader>
        <PanelBody className="space-y-4">
          {bench ? (
            <>
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-canvas text-label uppercase tracking-[0.12em] text-muted-foreground">
                      <th className="px-3 py-2.5 font-semibold">Algorithm</th>
                      <th className="px-3 py-2.5 font-semibold">Standard</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 font-semibold">Pub key (B)</th>
                      <th className="px-3 py-2.5 font-semibold">Sig / CT (B)</th>
                      <th className="px-3 py-2.5 font-semibold">Keygen + Op + Verify</th>
                      <th className="px-3 py-2.5 font-semibold">Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bench.results.map((row) => (
                      <tr key={row.algorithm} className="border-b border-border last:border-0">
                        <td className="px-3 py-2.5 font-mono font-semibold text-foreground">{row.algorithm}</td>
                        <td className="px-3 py-2.5 text-muted-foreground">{row.standard}</td>
                        <td className="px-3 py-2.5">
                          <StatusPill tone={row.quantum_safe ? "success" : "danger"}>
                            {row.quantum_safe ? "Quantum-safe" : "Shor-broken"}
                          </StatusPill>
                        </td>
                        <td className="px-3 py-2.5 font-mono tabular-nums text-foreground">
                          {row.public_key_bytes.toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 font-mono tabular-nums text-foreground">
                          {row.artifact_bytes.toLocaleString()} ({row.artifact_label})
                        </td>
                        <td className="px-3 py-2.5 font-mono tabular-nums text-muted-foreground">
                          {row.keygen_ms} / {row.op_ms} / {row.verify_ms} ms
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusPill tone={row.verified ? "success" : "danger"}>
                            {row.verified ? "PASS" : "FAIL"}
                          </StatusPill>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-start gap-2.5 rounded-xl border border-warning-border bg-warning-surface px-4 py-3 text-xs leading-5 text-warning">
                <ShieldCheckIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  <strong>Scope boundary:</strong> {bench.scope_boundary}
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">Running live PQC suite…</p>
          )}

          <div className="flex flex-wrap gap-4 border-t border-border pt-4 text-xs font-semibold">
            <Link href="/passport" className="inline-flex items-center gap-1 text-qtrust-600 hover:underline">
              Open Quantum Readiness Passport <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link href="/scanner" className="inline-flex items-center gap-1 text-foreground hover:underline">
              Scan a codebase &amp; plan migration <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </PanelBody>
      </Panel>
    </div>
  );
}
