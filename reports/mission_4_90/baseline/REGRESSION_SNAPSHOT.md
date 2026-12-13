# Mission 4 — Baseline evidence snapshot (captured 2026-12-12, post-implementation regression)

All counts below were RUN this session against the Mission 4 working tree
(branch `fix/mission3-scientific-integrity`, uncommitted diff). They are the
acceptance-regression numbers, not historical re-use.

## Test suites (fresh runs)

| Suite | Command (essence) | Result |
| --- | --- | --- |
| Backend (vitest) | `npm test` (backend/) | 466 passed, 2 skipped (468 total), 36 files |
| Frontend (vitest) | `npm --prefix frontend test` | 339 passed, 46 files |
| Contracts (forge) | `forge test --root contracts` | 232 passed, 0 failed, 20 suites |
| SDK (pytest) | `/tmp/qt-venv/bin/python -m pytest sdk/tests` | 109 passed, 1 skipped |
| Inspector (pytest) | `... inspector/tests` | 327 passed, 13 skipped |
| qtrust_ai (pytest) | `... qtrust_ai/tests` | 67 passed, 1 skipped |
| scanner-service (pytest) | `... scanner-service/tests` | 18 passed |

## Builds & gates

| Check | Result |
| --- | --- |
| Backend `npm run build` (tsc) | rc=0 |
| Frontend `npm run build` | PASS with `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=demo NEXT_PUBLIC_QTRUST_ALLOW_DEMO_WALLETCONNECT=1` (documented demo opt-in; without it the build intentionally refuses — see wagmi.ts guard) |
| ABI regeneration idempotence | `scripts/generate_abis.py` run twice → no diff on second run (10 TS + 10 PY contracts) |
| Model checksums | `shasum -a 256 -c models.sha256` from repo root → 7/7 OK |
| Metric consistency gate | `python scripts/verify_metric_consistency.py` → PASS (v4 F1=0.9205 @ gate 0.5; no stale-F1 claims) |

## Live tool runs (this session)

- **semgrep 1.187.0** with pinned local rulepack `backend/rules/qtrust-crypto.yaml`
  on fixture repo: 2 findings (`qtrust-weak-hash-md5` in a.py:2 and b.js:2).
- **trivy fs SARIF**: vulnerability DB download (148.35 MiB) repeatedly failed
  on this network (OCI copy EOF / context deadline). Trivy is therefore
  reported as **unavailable** by the multi-engine runner — the honest result.
- **Multi-engine merge** (`backend/dist/scripts/multi-engine-scan.js` on the
  fixture): `multi_engine=false findings=2 run=[semgrep@1.187.0:2]
  unavailable=[trivy] digest=981859ec…` — single-engine correctly NOT
  labeled multi-engine.
- **Standalone verifier CLI smoke**: torn manifest fixture → verdict
  INCOMPLETE, exit code 2, as designed (never upgraded to a pass).

## Working tree at freeze

- Branch: `fix/mission3-scientific-integrity` @ 5ab13ca (Mission 4 diff
  uncommitted; no commit authorized in this mission).
- `origin/main` = ef1c470 (owner PRs #189/#190 landed after branch base).
- Untracked preserved: `reports/defy27_winning_strategy_audit/` (verified
  23/23 checksums in-place earlier this session; untouched).
- Forge build cache `cache/` at repo root is a local build artifact
  (untracked, not ignored) — owner may delete; it is not part of the diff.
- `contracts/lib` submodules initialized locally (forge-std, openzeppelin)
  — versioned dependencies, no source change.

## Post-review fix verification (2026-12-13, after independent review F1-F4)

- F2 test rewrite: REVOKED_UNCHECKED positively asserted — targeted vitest PASS.
- F1 ABI: generator now binds 11 contracts (ComplianceAttestation added);
  `bindAssessmentManifest` present in TS + PY outputs; run-over-run idempotent.
- F3 comment fix + F4 doc fixes: ComplianceAttestation forge 12/12 PASS.
- Full backend suite re-run post-fix: 466 passed, 2 skipped (468), 36 files.
- Certification suites (test + policy): 63/63 PASS.
