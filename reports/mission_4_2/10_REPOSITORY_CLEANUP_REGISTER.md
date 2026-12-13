# 10 — Repository Cleanup Register (Mission 4.2)

**Date:** 2026-12-13
**Method:** read-only cleanup inventory (cleanup-audit) + lead
re-verification of every removal candidate (grep across src/tests/
workflows/Docker/docs) before any deletion. Rule: verify references
first; when uncertain, preserve.

## Removed (proven unused, this mission)

| Item | Evidence | Verification after removal |
|---|---|---|
| `frontend/scripts/tmp-status-check.mjs` | Temp-named script; zero references in package.json/CI/docs (grep) | — (standalone script, nothing imports it) |
| `pino-pretty` (backend dep) | Zero imports in `backend/`; manifest-only | Lockfile regenerated: 0 mentions; backend 471 pass |
| Direct `@x402/core`, `@x402/evm`, `@x402/svm` (frontend deps) | Zero imports in `src/`; `wagmi.ts:94` comment says these optional cdp-sdk peers must NOT be pulled in | Tests 339 pass; production build passes. **Honest remainder:** they still install as `@coinbase/cdp-sdk` transitive optionals (13 lockfile mentions via wagmi→Base Account) — the *direct pins* were the waste; the transitive set is upstream's choice |
| Forge caches pollution | `cache/` + `backend/cache/` written CWD-relative by forge `--root` runs | Anchored `.gitignore` rules; dirs left ignored in place (not deleted — reversible) |

## Preserved (verified load-bearing or uncertain)

| Item | Why preserved |
|---|---|
| `backend/src/scripts/verify-assessment.ts`, `multi-engine-scan.ts` | Documented in `docs/DEMO_RUNBOOK.md`; standalone CLIs are the independent-verification path |
| `backend/scripts/gen-planner-parity.py` | Used by `planner-embedded.test.ts` fixture generation |
| `backend/scripts/audit-api-surface.mjs`, `verify-deployed-stack.mjs` | Manual operator tooling; no CI refs but plausibly used by owner — uncertain → preserve |
| Other 10 `frontend/scripts/*.mjs` | Manual check scripts; `prod-canary`/`full-audit` are referenced; rest uncertain → preserve |
| `deploy/*.ps1` (7) | Windows deploy history; `deploy/` is evidence per project rules |
| Planner triple implementation (`planner/`, `planner-service/`, `planner-embedded.ts` + ONNX) | Deliberate parity-guarded copies (`gen-planner-parity.py` + `planner-parity.json` test) — the guard exists precisely because three homes are intentional (source, serverless twin, embedded twin) |
| `planner/qtrust_planner/model.py` + `model_v3.py`, `benchmark*.py` | Documented legacy lineage (README) |
| Top-level dated analysis docs | Stale per inventory, but historical records — flagged, not deleted (deletion of history needs owner call) |
| `brag-output/` | Work-product artifacts; uncertain → preserve |
| `docker-compose.override.yml` | Local-dev defaults for the base compose |
| All mission evidence packages | Immutable history (M3/M4/4.1/DeFy) — never modified |

## Net effect

- Files deleted: **1** (`tmp-status-check.mjs`, 1 KB).
- Dependencies removed: **4 direct pins** (1 backend + 3 frontend);
  lockfiles regenerated; clean installs re-verified by test+build runs.
- Working-tree noise: forge caches now ignored.
- No source module, route, contract, fixture, license, or workflow removed.

## Deliberately NOT done

- No major-version upgrades (cadence risk in a hardening mission).
- No dedup refactor of the planner twins (parity test already guards drift;
  a merge would be a feature project, not cleanup).
- No deletion of dated top-level docs (owner decision; listed in §19).
