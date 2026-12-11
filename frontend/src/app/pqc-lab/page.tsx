import type { Metadata } from "next";
import Link from "next/link";
import { CHAIN } from "@/lib/config";
import { PqcLabView } from "@/components/pqc-lab.client";
import { ArrowRightIcon } from "@/app/icons";

export const metadata: Metadata = {
  title: "NIST PQC Verification Lab",
  description:
    "Live NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), and FIPS 205 (SLH-DSA) key generation, signing, encapsulation, tamper checks, and classical benchmarks.",
  alternates: { canonical: "/pqc-lab" },
};

export default function PqcLabPage() {
  return (
    <main className="flex-1 bg-canvas text-foreground">
      <header className="border-b border-border bg-canvas">
        <div className="mx-auto max-w-[86rem] px-5 pb-10 pt-8 sm:px-8 sm:pb-12 sm:pt-12 lg:px-12">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="flex items-center gap-3 font-mono text-micro font-semibold uppercase tracking-[0.28em] text-muted-foreground">
              <span className="h-px w-10 bg-qtrust-600" aria-hidden="true" />
              Q-Trust Protocol · NIST PQC Primitives
            </p>
            <p className="font-mono text-micro uppercase tracking-[0.16em] text-muted-foreground">
              FIPS 203 / 204 / 205 · {CHAIN.name}
            </p>
          </div>
          <h1 className="mt-5 max-w-3xl font-display text-3xl font-semibold leading-[0.95] tracking-[-0.04em] text-foreground sm:text-4xl">
            Post-Quantum Cryptography Lab.
          </h1>
          <p className="mt-5 max-w-2xl text-sm leading-6 text-muted-foreground sm:text-base sm:leading-7">
            Generate, sign, encapsulate, tamper-test, and benchmark real NIST post-quantum algorithms
            alongside classical Ed25519 and ECDSA baselines.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 text-xs">
            <Link
              href="/passport"
              className="inline-flex items-center gap-1.5 rounded-full bg-qtrust-600 px-4 py-2 font-semibold text-white transition hover:bg-qtrust-700"
            >
              View Quantum Readiness Passport <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link
              href="/v"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 font-semibold text-foreground transition hover:border-qtrust-600"
            >
              Verify Base Sepolia Asset or Tx Hash
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8 lg:px-12">
        <PqcLabView />
      </div>
    </main>
  );
}
