import type { Metadata } from "next";
import Link from "next/link";
import { CHAIN } from "@/lib/config";
import { QuantumPassportView } from "@/components/quantum-passport.client";
import { ArrowRightIcon } from "@/app/icons";

export const metadata: Metadata = {
  title: "Quantum Readiness Passport",
  description:
    "Publicly verifiable Quantum Readiness Passport separating discovered cryptographic assets, migration candidates, and independently verified attestations.",
  alternates: { canonical: "/passport" },
};

export default function PassportPage() {
  return (
    <main className="flex-1 bg-canvas text-foreground">
      <header className="border-b border-border bg-canvas">
        <div className="mx-auto max-w-[86rem] px-5 pb-10 pt-8 sm:px-8 sm:pb-12 sm:pt-12 lg:px-12">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="flex items-center gap-3 font-mono text-micro font-semibold uppercase tracking-[0.28em] text-muted-foreground">
              <span className="h-px w-10 bg-qtrust-600" aria-hidden="true" />
              Q-Trust Protocol · Readiness Identity
            </p>
            <p className="font-mono text-micro uppercase tracking-[0.16em] text-muted-foreground">
              {CHAIN.name} / {CHAIN.id}
            </p>
          </div>
          <h1 className="mt-5 max-w-3xl font-display text-3xl font-semibold leading-[0.95] tracking-[-0.04em] text-foreground sm:text-4xl">
            Quantum Readiness Passport.
          </h1>
          <p className="mt-5 max-w-2xl text-sm leading-6 text-muted-foreground sm:text-base sm:leading-7">
            A verifiable cryptographic identity for Web3 protocols and organizations — strictly
            separating discovered assets, planned candidates, and independently attested PQC upgrades.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 text-xs">
            <Link
              href="/pqc-lab"
              className="inline-flex items-center gap-1.5 rounded-full bg-qtrust-600 px-4 py-2 font-semibold text-white transition hover:bg-qtrust-700"
            >
              Run live PQC verification lab <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link
              href="/v"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 font-semibold text-foreground transition hover:border-qtrust-600"
            >
              Verify Tx Hash or Asset ID
            </Link>
            <Link
              href="/ledger"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 font-semibold text-foreground transition hover:border-qtrust-600"
            >
              Inspect Public Trust Ledger
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8 lg:px-12">
        <QuantumPassportView />
      </div>
    </main>
  );
}
