import type { Metadata } from "next";
import Link from "next/link";
import { CHAIN } from "@/lib/config";
import { TrustLedgerView } from "@/components/trust-ledger.client";
import { ArrowRightIcon } from "@/app/icons";

export const metadata: Metadata = {
  title: "Public Trust Ledger",
  description:
    "Live protocol transparency ledger: Base Sepolia registry addresses, tamper-evident SHA-256 evidence hash chain, issuer key history, and independently verifiable records.",
  alternates: { canonical: "/ledger" },
};

export default function LedgerPage() {
  return (
    <main className="flex-1 bg-canvas text-foreground">
      <header className="border-b border-border bg-canvas">
        <div className="mx-auto max-w-[86rem] px-5 pb-10 pt-8 sm:px-8 sm:pb-12 sm:pt-12 lg:px-12">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="flex items-center gap-3 font-mono text-micro font-semibold uppercase tracking-[0.28em] text-muted-foreground">
              <span className="h-px w-10 bg-qtrust-600" aria-hidden="true" />
              Public transparency · S5 / X2
            </p>
            <p className="font-mono text-micro uppercase tracking-[0.16em] text-muted-foreground">
              {CHAIN.name} / {CHAIN.id}
            </p>
          </div>
          <h1 className="mt-5 max-w-3xl font-display text-3xl font-semibold leading-[0.95] tracking-[-0.04em] text-foreground sm:text-4xl">
            Public Trust Ledger.
          </h1>
          <p className="mt-5 max-w-2xl text-sm leading-6 text-muted-foreground sm:text-base sm:leading-7">
            Every claim Q-Trust makes is backed by inspectable state: deployed Base L2 registry
            proxies, the append-only evidence hash chain, and the issuer&apos;s public key history —
            open to any auditor without a wallet or account.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 text-xs">
            <Link
              href="/scanner"
              className="inline-flex items-center gap-1.5 rounded-full bg-qtrust-600 px-4 py-2 font-semibold text-white transition hover:bg-qtrust-700"
            >
              Run a live scan <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link
              href="/passport"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 font-semibold text-foreground transition hover:border-qtrust-600"
            >
              Quantum Readiness Passport
            </Link>
            <Link
              href="/pqc-lab"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 font-semibold text-foreground transition hover:border-qtrust-600"
            >
              PQC verification lab
            </Link>
            <Link
              href="/certify"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 font-semibold text-foreground transition hover:border-qtrust-600"
            >
              Verify certification bundle
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[86rem] px-5 py-10 sm:px-8 lg:px-12">
        <TrustLedgerView />
      </div>
    </main>
  );
}
