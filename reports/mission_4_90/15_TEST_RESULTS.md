# Q-Trust — Test Results (Mission 4, Phase 12)

All results below were **run this session** against the Mission 4 working
tree. No historical counts are reused except where explicitly labeled
baseline. Full snapshot: `baseline/REGRESSION_SNAPSHOT.md`.

## Suite results (fresh)

| # | Suite | Command (essence) | Result |
| --- | --- | --- | --- |
| 1 | Backend vitest | `npm test` (in `backend/`) | **466 passed, 2 skipped** (468), 36 files |
| 2 | Frontend vitest | `npm --prefix frontend test` | **339 passed**, 46 files |
| 3 | Forge | `forge test --root contracts` (PATH += ~/.foundry/bin) | **232 passed, 0 failed**, 20 suites |
| 4 | SDK pytest | `/tmp/qt-venv/bin/python -m pytest sdk/tests` | **109 passed, 1 skipped** |
| 5 | Inspector pytest | `… inspector/tests` | **327 passed, 13 skipped** |
| 6 | qtrust_ai pytest | `… qtrust_ai/tests` | **67 passed, 1 skipped** |
| 7 | scanner-service pytest | `… scanner-service/tests` | **18 passed** |

Sub-suite highlights run during development (all included above):
certification family 186/186 · eas-verifier 13/13 · assessment-manifest +
repo-scan 22/22 · sarif-multi-engine 9/9 · frontend certification-verifier
7/7 · ComplianceAttestation forge 12/12 (7 new lifecycle tests).

## Builds & gates

| Check | Result |
| --- | --- |
| `npm run build` (backend tsc) | rc=0 |
| `npm --prefix frontend run build` | **PASS** only with `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=demo NEXT_PUBLIC_QTRUST_ALLOW_DEMO_WALLETCONNECT=1` — by-design refusal otherwise (`wagmi.ts` guard); the pair is the documented demo opt-in |
| `python3 scripts/generate_abis.py` ×2 | Idempotent (2nd run no diff). Note: `ComplianceAttestation` is not in the generator's 10-contract set and no backend/frontend code binds it directly, so its new functions correctly do not appear in generated ABIs (§16, finding class checked) |
| `shasum -a 256 -c models.sha256` (repo root) | **7/7 OK** |
| `python3 scripts/verify_metric_consistency.py` | **PASS** (v4 F1=0.9205 @0.5; no stale claims) |
| scanner-service parity test | included in 18p above |

## Live tool executions

| Tool | Result |
| --- | --- |
| semgrep 1.187.0 (`backend/rules/qtrust-crypto.yaml`) on fixture | 2 findings (md5 in .py + .js) |
| trivy fs SARIF | DB download failed 3× (OCI EOF/deadline, 148.35 MiB) → honestly **unavailable** |
| `dist/scripts/multi-engine-scan.js` on fixture | `multi_engine=false findings=2 run=[semgrep@1.187.0:2] unavailable=[trivy] digest=981859ec…` (§10, `evidence/qt-multi.json`) |
| `dist/scripts/verify-assessment.js` torn manifest | INCOMPLETE, exit 2 (§06) |
| `dist/scripts/verify-assessment.js` missing attestation | UNVERIFIABLE, exit 3 (§06) |
| Manifest sample generation | Deterministic digest `85c22095…` (§04) |

## Mission 4 behavior checks (the 16-behavior acceptance list, abbreviated)

1. Mutable ref resolves to SHA before fetch — **proven** (repo-scan tests).
2. Resolution failure fails closed — **proven** (404 test: zero codeload calls).
3. Manifest id deterministic, excludes `created_at` — **proven** (manifest tests).
4. Any bound-field edit breaks `assessment_id` — **proven** (CLI torn-manifest run).
5. Hash fallback never `method="ml"`, never decisive — **proven** (7 tests).
6. Real transformer path still stamps `ml` (stubbed control) — **proven**.
7. Lying-size archive rejected + partial cleaned — **proven** (8 tests).
8. Default policy requires revocation root; 90d cap — **proven** (policy pins).
9. Unchecked revocation read refuses issuance — **proven** (new test).
10. Bundle lifecycle states correct incl. REVOKED_UNCHECKED invalidates — **proven**.
11. Contract bind-once/owner-only/supersession guards — **proven** (forge 12/12 family).
12. EAS anchor refuses without schema UID/key; never fabricates UID — **proven** (13 tests).
13. Verifier taxonomy incl. UNVERIFIABLE on infra failure — **proven** (13 tests + CLI).
14. Merge preserves identity; single≠multi; unavailable listed — **proven** (9 tests + live run).
15. Wallet-free public flows — **proven** (frontend suite + proxy invariant tests).
16. No silent test weakening — **audited** (§09 lists every changed assertion class; independent review §16).

## Not run / blocked (stated plainly)

- `docker compose up` demo profile — Docker daemon unavailable here (§11).
- Live EAS registration/attestation + contract upgrade — owner key (§05/§18).
- Fresh browser screenshots — component tests + prod build used instead (§12).
- Planner-service live GPU/CPU run — suite-level coverage only in this env.
