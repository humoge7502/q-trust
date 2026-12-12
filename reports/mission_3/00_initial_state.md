# Mission 3 — 00 Initial State (Phase 0)

Recorded 2026-12-12 at mission start. Everything below was read from the
repo, GitHub, and local runs in this session — no value is carried from
memory without re-checking.

## Repository identity

| Item | Value |
|---|---|
| Repo root | `/Users/abhijeetmiskin/AppData/Q trust/q-trust` |
| Remote | `https://github.com/humoge7502/q-trust.git` |
| Working branch | `fix/mission3-scientific-integrity` |
| Branch base | `origin/main` @ `2572c3dcc0962e65ca8d3b0e9263d261e1ac24e0` (Merge PR #185) |
| Branch HEAD at record time | `7c7ee6a` (carry-over commit, 1 ahead of `origin/main`) |
| Worktree | clean (`git status --porcelain` empty) |

Sibling worktree `../q-trust-origin-main/` (branch
`audit/defy27-trust-integrity` @ `8fbc917`) has pre-existing uncommitted
changes (`backend/src/services/passport.ts`, lockfiles, …). It was only
inspected read-only and is **not touched** by this mission.

## PR state

| PR | State | Base | Head | Mergeable |
|---|---|---|---|---|
| #185 | MERGED (owner) | `main` | `5d183dd` | — (merge commit `2572c3d`) |
| #187 | OPEN | `main` | `0422cb4` (`docs/mission2-redteam-addendum`) | MERGEABLE, checks running at record time |

PR #187 commits (oldest→newest): `b0bb541` Mission-2 evidence package,
`a1265df` HF gap audit, `ef71770` §12 red-team verdicts + G-11 did fix,
`0422cb4` metric-gate prose fix. CI on `0422cb4` (checked during this
mission, still settling at record time): **Metric Consistency Gate
SUCCESS** (the earlier failure was root-caused to HF-audit G-A15 prose
quoting a stale F1 figure without correction context; fixed in prose
only, gate unchanged — see `0422cb4`). Tallies at last check:
30 SUCCESS / 3 SKIPPED / 2 IN_PROGRESS (Solidity Tests, Frontend E2E) /
0 FAILURE. The 3 SKIPPED are the known env-gated ones (Basescan
verification, TLS/SSH endpoint scan, Go-live preflight).

**Mission-3 branch vs PR #187:** PR #187's merge-base with main is
exactly `2572c3d`, i.e. PR #187 = main + 4 commits / 25 files. The
Mission-2 evidence package (00–18 + evidence + dated handover) is
**not on main** — PR #185 merged at `5d183dd` before the package commit
could land on that branch, so the package exists only on PR #187.
`7c7ee6a` carries the 6 files Mission 3 builds on (HF audit with gate
fix from `0422cb4`, §12, hf-audit evidence, G-11 `sdk/qtrust/did.py` +
`sdk/tests/test_did.py`) onto the M3 branch verbatim; the remaining 20
files (920 insertions) stay solely on PR #187 for the owner to merge.
No content conflict. Mission 3 never merges.

## Baseline verification (this session, working tree at `7c7ee6a`)

| Check | Command | Result |
|---|---|---|
| Backend unit tests | `cd backend && npm test` | **423 passed, 2 skipped** (32 files) |
| Frontend unit tests | `cd frontend && npm test` | **339 passed** (46 files) |
| Metric Consistency Gate | `python3 scripts/verify_metric_consistency.py` | **PASS** (rc 0) |
| Checkpoint manifest | `shasum -a 256 -c models.sha256` | **7/7 OK** (rc 0) |
| Docker daemon | `docker info` | **down/unavailable** → image builds BLOCKED this session |
| Next.js version | `frontend/package.json` | `^16.5.1` (installed; advisory-fixed line) |
| Node / Python | `node --version` / `python3 --version` | v23.9.0 / 3.15.2 (local Python 3.15; CI uses 3.11) |

## Known blockers recorded up front (Missions 1–2 + HF audit, re-confirmed)

1. **P0 lineage defect (Phase 1 target):** backend `POST /v1/scan/snippet`
   is a regex engine (`qtrust-pattern-ast-v1`, `backend/src/services/snippet-scan.ts`)
   that stamps HF CodeBERTa model identity + `clean_eval_f1: 0.9205` onto
   responses; a backend test pins the false lineage. Frontend label says
   "CodeBERTa v4 lineage". No production path loads the HF detector.
2. **Three v4 F1 figures** (0.8966 / 0.9077 / 0.9205) with no canonical
   pointer (Phase 2 target).
3. **Fresh clone cannot reproduce ML results:** v4 checkpoint + corpora are
   HF-only; `qtrust_ai/artifacts/` holds JSON reports only (checkpoint dirs
   gitignored/absent) (Phase 3 target).
4. **HF Space live inference NOT VERIFIED** in prior sessions (sandbox
   egress); deployment/source/artifact levels verified (Phase 4 target).
5. **License drift** across five HF repos; duplicate safetensors in legacy
   v1 repo (Phase 5 target).
6. **Docker daemon down** locally; CI builds backend+planner images only on
   `v*` tags (Phase 8 target).
7. **Vercel live checks** need an owner token — never requested in chat;
   external checks proceed unauthenticated-only (Phase 8 target).

## Constraints honored

Owner-only merge authority; no push to protected branches; no deploy;
no credential handling; no deletion of public artifacts; sibling
worktree untouched; every "verified" claim in this package traces to a
command actually run in this mission (evidence/ holds raw outputs where
practical). Labels used throughout: VERIFIED / PARTIALLY VERIFIED /
NOT VERIFIED / BLOCKED / FAILED.
