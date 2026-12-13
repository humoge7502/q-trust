# Mission 4 — 01 Baseline & Repository State

Recorded 2026-12-12 at mission start (this session, read-only recon).

## Git / PR state (verified, corrects brief assumptions where noted)

| Item | Value |
|---|---|
| Working branch | `fix/mission3-scientific-integrity` @ `5ab13ca` (clean except untracked audit dir) |
| `origin/main` | `ef1c470` — **advanced past Mission-3 merge**: +PR #189 (M2 salvage landed: `ce43ebd`, `4de848f`) +PR #190 (backend dep overrides `3a12e1a`). OD-1 resolved by owner: M2 package now on main. |
| Working tree | clean tracked; untracked `reports/defy27_winning_strategy_audit/` (preserved, checksums verify 23/23 in-place) |
| Open PRs | none (`gh pr list --state open` empty) |
| Sibling worktree | `q-trust-origin-main` @8fbc917 dirty WIP — untouched |
| Deployer key env | unset (no live txs possible this session — testnet deploy needs owner key; local anvil only) |

**Branch strategy note:** Mission-4 work proceeds on the current
branch tree without commits (owner authorization required to commit/
push per mission rules). Diff vs `origin/main` must stay intentional;
main's post-M3 commits (dep overrides) may cause minor conflicts at
owner-merge time — noted, not resolved unilaterally.

## Baselines (fresh runs this session)

| Suite | Result |
|---|---|
| Backend unit | 430 passed, 2 skipped (33 files) |
| Frontend unit | 339 passed (46 files) |
| SDK / inspector / planner | not re-run at baseline (run at regression gate) |
| Tools available | semgrep ✓, trivy ✓, docker compose v5.6.1 (daemon status rechecked at Phase 8), forge (contracts) |

## Previous-audit discrepancy register

| Audit claim | Current check |
|---|---|
| PR #187 closed unmerged, M2 pkg absent from main | **Superseded**: PR #189 salvaged it onto main (ef1c470 lineage) |
| PR #188 merged afe5f2a | Confirmed ancestor of origin/main |
| F-ML-1 hash fallback unlabeled | Confirmed in source (Mission 4 Phase 4 re-reads) |
| T-1 declared-size budget | Confirmed `scan_core.py:97,141,164` |
| RegisterSchemas.s.sol exists (3 schemas) | Confirmed read |
| "11 contracts" miscount by A1 (lead correction) | 11 .sol files confirmed |
| Vercel paused / Docker down | Historical M3; recheck at gates, never assumed |

## Architecture map (condensed, from audit 03_ + spot checks)

Next.js frontend (same-origin default-deny proxy, operator/public
classes) → Fastify backend (requireApiKey fail-closed prod, AJV
strict) → Python inspector/scanner-service (AST+rules), planner
(embedded ONNX + remote), Postgres/JSONL evidence chain → viem
relayer → 11 UUPS registries + 7-day timelock (Base Sepolia).
HF Space: browser ONNX (separate path). SDK + inspector CLI python.
