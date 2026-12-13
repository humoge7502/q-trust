# 14 — Test Matrix (Mission 4.2)

**Date:** 2026-12-13
**Rule:** every number below was produced by running the command this
session (or is explicitly marked as carried from 4.1 with its method).

## Suites run in Mission 4.2

| Suite | Command | Result | Delta vs 4.1 |
|---|---|---|---|
| Backend | `npm --prefix backend test` | **471 passed, 2 skipped (473)** | 470 + 1 (missing-time verifier test) |
| Frontend | `npm --prefix frontend test` | **339 passed (339)** | unchanged |
| Contracts unit+fuzz+invariant | `forge test --root contracts` | **236 passed, 0 failed (236)** | 233 + 3 new guard tests; invariants 4→6 properties, now genuinely binding |
| Python (qtrust_ai + scanner-service + sdk) | `uv run --with … pytest` (junitxml) | **196 tests, 0 failures, 0 errors, 3 skipped** | SDK property test bug fixed (mutation to a different value) |
| Python inspector (torch tests) | same env, 2 targeted tests | **2 passed** | numpy/torch-dependent; rest of inspector suite inside its own counts |
| Frontend production build | `NEXT_PUBLIC_…=demo … npm run build` | **PASS** (route table incl. `/v/[id]`) | after `@x402/*` direct-pin removal |
| Backend typecheck/build | via test pipeline (vitest ts) | PASS within suite | — |

## Docker / runtime proof

| Check | Result |
|---|---|
| Zero-env `compose config` | PASS (`CONFIG_OK`) |
| Cold `down` → `up -d` | both healthy ≤ 8 s |
| Restart recovery | healthy ≤ 6 s; FE 200, API 200 |
| Route sweep (15 routes) | all HTTP 200 |
| API health (×3 + post-restart) | 1.3–2.0 ms, `{"status":"ok","chain_id":84532,"relayer":null}` |
| Images rebuilt with 4.2 source | backend rebuilt (planner-assets COPY intact); frontend built via compose (exit 0) |

## Live-chain read-only checks

| Check | Result |
|---|---|
| EAS predeploy impl slot | `0xc919d2c8d3a7b617fea7604b68d862027bd02e64` |
| Impl bytecode size | 17,582 bytes |
| Nested attest selector `0xf17325e7` in dispatcher | **present (1×)** |
| Flat legacy selectors | **absent (0×)** |
| `getAttestation(0x00…00)` | zeroed struct returned (live) |

## Static / hygiene

| Check | Result |
|---|---|
| `git diff --check` | clean (rc=0) |
| Secret scan of new files | no secrets added; `.env` untouched (never read) |
| Lockfile regen after dep removal | backend 0 `pino-pretty` mentions; frontend direct `@x402/*` gone (transitive cdp-sdk optionals remain, documented §11) |

## Counts honesty note

Python combined-suite totals from 4.1 (521p/15s) included `inspector`
and `planner` suites that need the full project venv (torch etc.).
4.2 ran qtrust_ai+scanner+sdk exactly (196/0/3) plus the 2 torch-bound
inspector tests (pass). The remainder was **not re-run** in 4.2 and is
not claimed here — see §15 adversarial + §17 reviewer scope.

## Browser evidence

8 genuine captures in `screenshots/` (scanner desktop+mobile, certify,
passport, dashboard gate, ledger, pqc-lab, home mid-page) — §08.
