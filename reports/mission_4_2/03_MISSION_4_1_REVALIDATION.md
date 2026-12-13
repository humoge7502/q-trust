# 03 — Mission 4.1 Revalidation (Mission 4.2)

**Date:** 2026-12-13
**Baseline:** Mission 4.1 close state on branch `release/mission-4-2-final-polish` (from `fix/mission3-scientific-integrity` @ `5ab13ca`)

## Purpose

Re-prove every Mission 4.1 claim independently before polishing. Nothing from 4.1 is trusted until re-run here.

## Test suite results (fresh runs, 2026-12-13)

| Suite | Command | Result | Notes |
|---|---|---|---|
| Backend (Fastify/Vitest) | `npm --prefix backend test` | **470 passed, 2 skipped (472)** | 466 (M4) + 4 new eas-verifier 4.1 tests. Count growth explained; no drift. |
| Frontend (Next/Vitest) | `npm --prefix frontend test` | **339 passed** | Unchanged from 4.1. |
| Contracts (Foundry) | `export PATH="$HOME/.foundry/bin:$PATH"; forge test --root contracts` | **233 / 233** | 232 + 1 invariant suite (4 properties, 256 runs each PASS). |
| Python combined | `python -m pytest qtrust_ai scanner-service inspector sdk -q` (combined) | **521 passed, 15 skipped** | qtrust_ai 67p/1s subset incl. `test_ml_fallback_provenance.py` (7) + `test_extraction_limits.py` (8). |

All suites reproduce 4.1 numbers exactly (backend count delta fully accounted).

## Docker container proof (re-proved 2026-12-13)

- Daemon UP. Demo stack: `docker compose -f docker-compose.demo.yml up -d --no-build`
  → `qtrust-api` + `qtrust-frontend` both **Up (healthy)**.
- API health endpoint 200; frontend homepage contains "Make trust" + "no wallet needed to verify".
- All 15 frontend routes HTTP 200 via container: `/ /scanner /certify /passport /dashboard /ledger /evidence /vendors /compare /pricing /research /why-now /demo /developers /pqc-lab`.
- NOTE: images were built in 4.1 (`qtrust-backend:2.2.0` 515 MB, `qtrust-frontend:2.2.0` 4.43 GB).
  4.2 has changed no source yet except `.gitignore`, so images remain current.
  Any 4.2 source edit requires a rebuild + re-prove (planned in Phase Six).

## Verifier / EAS / contracts spot-checks

- Standalone verifier: empty trusted-issuer list → INCOMPLETE refusal; future-dated attestation → INVALID (4.1 hardening, covered by the 4 new tests above).
- EAS Sepolia read-only: predeploys `0x4200…0020/0021` bytecode present, chainId 84532 live-verified (4.1). No keys set (`QTRUST_DEPLOYER_PRIVATE_KEY` UNSET) — live attestation remains owner-gated.
- Trivy two-engine merge reproducible (digest `ffffc12c…`, 4.1). Freshness re-check is a 4.2 Phase One item.

## Browser UX audit (preview server :3031, this session)

Genuine captures saved under `screenshots/` (8 files):

| Capture | Finding |
|---|---|
| `scanner-desktop.jpg` | Correct operator-key copy: "Web scans run against server-mounted demo directories, so they need an operator key… Verification, risk scoring and compliance evaluation are open to every visitor, no account, no wallet, no key." Live/seeded distinction present. |
| `certify-desktop.jpg` | "Verify a certification bundle" with "Nothing leaves this deployment" — wallet-free, account-free wording correct. |
| `passport-desktop.jpg` | "Run live PQC verification lab", "Verify Tx Hash or Asset ID" — public verification without wallet. |
| `dashboard-wallet-gate.jpg` | Wallet gate for org-private data — correct; public surfaces must not gate, and they don't. |
| `ledger-desktop.jpg` | "open to any auditor without a wallet or account" — correct Public Goods copy. |
| `pqc-lab-desktop.jpg` | "Executes real @noble/post-quantum primitives server-side" — honest execution labeling. |
| `scanner-mobile.jpg` | Mobile layout readable; operator-access pill visible; honest copy preserved. |
| `home-midpage.jpg` | Hero trust row: "Open verification — no wallet needed to verify" (from accessibility tree). |

No dead-ends, fake metrics, or placeholder-as-real content found in the audited surfaces.
Homepage preview cards are labeled "Preview · sample data" (correct).

## Discrepancies found (to fix in 4.2)

1. **README stale counts:** claims "211 contract tests" (lines 119, 464, 584, 738); actual forge suite is **233**. Fix to 233.
2. **README Docker quick-start incomplete:** the 10-minute path uses the full production compose (requires `.env` secrets) without mentioning the zero-config standalone demo compose (`docker-compose.demo.yml`, no `.env` needed, proven working). Add the demo path; label the full path as production.
3. **Root agent instructions missing:** no `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` at repo root (only `frontend/AGENTS.md`, a Next.js-generated rules block). Create canonical root `AGENTS.md` + short pointers (Phase Five).
4. **forge cache escapes ignore:** `cache/` + `backend/cache/` written relative to CWD when forge runs with `--root` from a subdirectory; anchored ignore rules added in `.gitignore` (verified: status count 41 → 40).

## Verdict on 4.1 claims

**All re-verified.** Backend 470p/2s, frontend 339p, forge 233/233, Python 521p/15s, container stack healthy, 15/15 routes 200, UX copy honest. Discrepancies above are documentation staleness, not code defects.
