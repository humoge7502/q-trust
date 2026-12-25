"use client";

/**
 * Primary site header — rendered by the root layout so every route is
 * navigable.
 *
 * Previously this was imported only by `app/page.tsx`, which meant every other
 * route (`/scanner`, `/dashboard`, `/vendors`, `/v`, `/v/[id]`) shipped with no
 * navigation at all: a visitor who arrived on the landing page and clicked
 * through had no way back except the browser button. Hoisting it into the
 * layout fixes the whole class of problem rather than one page at a time.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { CHAIN } from "@/lib/config";
import { API_DOCS_URL } from "@/lib/api";
import { ArrowRightIcon, ArrowTopRightOnSquareIcon } from "@/app/icons";
import { CommandPaletteTrigger } from "@/components/command-palette";

function MenuIcon(props: React.SVGProps<SVGSVGElement>) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" focusable="false" {...props}><path d="M4 6h16M4 12h16M4 18h16" /></svg>;
}

function CloseIcon(props: React.SVGProps<SVGSVGElement>) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" focusable="false" {...props}><path d="M6 6l12 12M6 18L18 6" /></svg>;
}

/**
 * `match` drives the active indicator. Section links (`/#…`) never mark
 * themselves current — the home page owns its own scroll position and a route
 * link already represents "where am I".
 */
const navItems = [
  { label: "Protocol", href: "/#workflow", match: null },
  { label: "Enterprise", href: "/enterprise", match: "/enterprise" },
  { label: "Scanner", href: "/scanner", match: "/scanner" },
  { label: "Dashboard", href: "/dashboard", match: "/dashboard" },
  { label: "Vendors", href: "/vendors", match: "/vendors" },
  { label: "Passport", href: "/passport", match: "/passport" },
  { label: "Verify", href: "/v", match: "/v" },
  { label: "Ledger", href: "/ledger", match: "/ledger" },
  { label: "Evidence", href: "/evidence", match: "/evidence" },
  // Evaluation integrity is a first-class destination, not a footnote: the
  // reproduction audit is the most defensible artifact in this project.
  { label: "Research", href: "/research", match: "/research" },
  { label: "Demo", href: "/demo", match: "/demo" },
  { label: "Pricing", href: "/pricing", match: "/pricing" },
];

function isActive(pathname: string, match: string | null): boolean {
  if (!match) return false;
  return pathname === match || pathname.startsWith(`${match}/`);
}

const docsHref = `${API_DOCS_URL.replace(/\/$/, "")}/docs`;

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-40 w-full border-b border-white/10 bg-night/85 backdrop-blur-xl">
      <div className="mx-auto flex h-[4.5rem] max-w-[88rem] items-center justify-between gap-5 px-5 sm:px-8 lg:px-12">
        <div className="flex items-center gap-3">
          <Link href="/" className="group flex items-center gap-3 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-quantum-soft text-[11px] font-bold tracking-widest text-night transition group-hover:bg-quantum group-hover:scale-105" aria-hidden="true">QT</span>
            <span className="text-sm font-semibold tracking-tight text-white">Q-Trust</span>
            <span className="hidden border-l border-night-edge pl-3 font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-night-ink-soft sm:inline">PQC assurance</span>
          </Link>
          {/* Command palette trigger: publishes COMMAND_PALETTE_OPEN_EVENT to
              the palette's Dialog.Root mounted by the root layout. Grouped
              with the brand so the search affordance reads as part of the
              header identity, before the primary nav. */}
          <CommandPaletteTrigger />
        </div>

        {/* Nine destinations plus the docs link need the full desktop width.
            Showing the inline nav from `md` clipped the last items between
            768–1279px, and `overflow-x: clip` on the body hid the damage
            instead of reporting it — so those viewports now get the sheet,
            which can hold every item without truncation. */}
        <nav aria-label="Primary" className="hidden items-center gap-1 xl:flex">
          {navItems.map((item) => {
            const active = isActive(pathname, item.match);
            return (
              <Link
                key={item.label}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`rounded-full px-3 py-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft ${
                  active
                    ? "bg-white/10 text-white"
                    : "text-night-ink-soft hover:bg-white/10 hover:text-night-ink"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
          <a href={docsHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-full px-4 py-2 text-xs font-medium text-night-ink-soft transition hover:bg-white/10 hover:text-night-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft">
            API docs <ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
          </a>
        </nav>

        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-night-ink-soft lg:inline-flex"><span className="h-1.5 w-1.5 rounded-full bg-qtrust-400" aria-hidden="true" /> {CHAIN.name}</span>
          <Link href="/dashboard" className="hidden items-center gap-2 rounded-full bg-night-ink px-4 py-2.5 text-xs font-semibold text-night transition hover:bg-quantum-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft focus-visible:ring-offset-2 focus-visible:ring-offset-night sm:inline-flex">Launch app <ArrowRightIcon className="h-3.5 w-3.5" aria-hidden="true" /></Link>

          <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Trigger asChild>
              <button type="button" aria-label="Open menu" aria-expanded={open} className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/20 text-night-ink-soft transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft xl:hidden"><MenuIcon className="h-4 w-4" aria-hidden="true" /></button>
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-night/70 backdrop-blur-sm" />
              <Dialog.Content aria-label="Mobile navigation" className="fixed inset-y-0 right-0 z-50 flex h-full w-[86%] max-w-sm flex-col border-l border-white/10 bg-night p-6 shadow-2xl">
                <div className="flex items-center justify-between"><Link href="/" onClick={() => setOpen(false)} className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-quantum-soft text-[11px] font-bold tracking-widest text-night">QT</span><span className="text-sm font-semibold text-white">Q-Trust</span></Link><Dialog.Close asChild><button type="button" aria-label="Close menu" className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/20 text-night-ink-soft hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft"><CloseIcon className="h-4 w-4" aria-hidden="true" /></button></Dialog.Close></div>
                <Dialog.Title className="sr-only">Navigation menu</Dialog.Title>
                <Dialog.Description className="sr-only">Primary navigation for mobile</Dialog.Description>
                <nav aria-label="Mobile" className="mt-10 flex flex-col gap-2">{navItems.map((item) => {
                  const active = isActive(pathname, item.match);
                  return (
                    <Link key={item.label} href={item.href} onClick={() => setOpen(false)} aria-current={active ? "page" : undefined} className={`rounded-xl px-3 py-3 text-base font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft ${active ? "bg-white/10 text-white" : "text-night-ink-soft hover:bg-white/10 hover:text-night-ink"}`}>{item.label}</Link>
                  );
                })}<a href={docsHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl px-3 py-3 text-base font-medium text-night-ink-soft transition hover:bg-white/10 hover:text-night-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft">API docs <ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden="true" /></a></nav>
                <div className="mt-auto border-t border-white/10 pt-6"><div className="mb-4 flex items-center gap-2 font-mono text-xs text-night-ink-soft"><span className="h-1.5 w-1.5 rounded-full bg-qtrust-400" aria-hidden="true" /> {CHAIN.name} · live</div><Link href="/dashboard" onClick={() => setOpen(false)} className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-quantum-soft px-4 py-3 text-sm font-semibold text-night hover:bg-quantum focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-quantum-soft">Launch app <ArrowRightIcon className="h-4 w-4" aria-hidden="true" /></Link></div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>
    </header>
  );
}
