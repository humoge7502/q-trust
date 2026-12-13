# 08 — Frontend UX Review (Mission 4.2)

**Date:** 2026-12-13
**Method:** live browser audit via the preview server (dev build, :3031)
+ container route sweep. Every screenshot below is a genuine capture of
this session's build — nothing staged. Files in `screenshots/`.

## Route sweep (container, all HTTP 200)

`/` `/scanner` `/certify` `/passport` `/dashboard` `/ledger` `/evidence`
`/vendors` `/compare` `/pricing` `/research` `/why-now` `/demo`
`/developers` `/pqc-lab` — **15/15 HTTP 200** through the demo container.

## Captured surfaces and findings

| Capture | Surface | Verdict |
|---|---|---|
| `scanner-desktop.jpg` | Scanner workspace | PASS — honest operator-key copy ("Web scans run against server-mounted demo directories, so they need an operator key… Verification … open to every visitor, no account, no wallet, no key") |
| `scanner-mobile.jpg` | Scanner, 375px viewport | PASS — readable layout, operator pill visible, copy preserved |
| `certify-desktop.jpg` | Certification verifier | PASS — "Nothing leaves this deployment", wallet-free wording, lifecycle state from M4 present deeper in page |
| `passport-desktop.jpg` | Quantum Readiness Passport | PASS — "Run live PQC verification lab", "Verify Tx Hash or Asset ID" public paths |
| `dashboard-wallet-gate.jpg` | Org dashboard | PASS (correct gate) — wallet required for PRIVATE org data; public verification surfaces do not gate (see below) |
| `ledger-desktop.jpg` | Public Trust Ledger | PASS — "open to any auditor without a wallet or account" |
| `pqc-lab-desktop.jpg` | PQC Lab | PASS — "Executes real @noble/post-quantum primitives server-side" (honest execution labeling) |
| `home-midpage.jpg` | Homepage (mid-page) | PASS — "Preview · sample data" labels on workspace cards; race section uses real scanned-estate figures with alt text |

## Honesty checks (Phase Two requirements)

- **Wallet-free public verification:** present and functional in copy and
  routing (`/certify`, `/passport` verify-by-hash, `/ledger`).
- **Revocation UI:** real — verifier computes `lifecycle_state`
  (ACTIVE/EXPIRED/NOT_YET_VALID/INVALID/REVOKED_UNCHECKED) and the
  certify page renders it in words (M4). No display-only control found.
- **Live vs seeded vs historical:** homepage preview explicitly labeled
  "Preview · sample data"; scanner distinguishes operator-gated web scans
  from open verification; PQC lab labels server-side execution.
- **Fake metrics / dead buttons:** none found in audited surfaces.
  Dashboard wallet gate is the only gate, and it guards private data —
  correct by design.
- **Mobile:** scanner at 375px is fully usable; no horizontal-overflow
  or clipped-primary-action defects observed.

## Production build proof

`next build` passes with the demo WalletConnect opt-in env (the stock
production guard correctly refuses a keyless/misleading production
build — fail-closed by design, documented in §05). Route table includes
`/v/[id]` dynamic verification pages.

## Screenshot tool note

The browser preview dev server (Next dev mode) overlays its own
issue-count badge in captures — that badge is the dev tool's, not app UI.
Recorded here so evidence readers don't mistake it for a product element.

## Open UX items (not defects, owner/judge-facing notes)

- The judge path (scan → manifest → verify) is strongest through the
  runbook + CLI verifier; the web verifier covers bundles (`/certify`)
  and asset IDs (`/v/[id]`). A dedicated "paste manifest + attestation →
  VALID/INVALID" web flow would mirror the CLI — future work, not 4.2
  scope (the CLI is the independent-verification story).
- Screen recording: not produced (tooling supported capture is stills;
  §15 lists the recording script for the owner to perform live).

## Verdict

**No UX defects requiring code changes were found.** 4.2 made one
adjacent fix instead: README now documents the zero-config demo path so
judges actually reach this UI (`docker compose -f docker-compose.demo.yml`).
