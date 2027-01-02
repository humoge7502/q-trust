# Q-Trust — Residual Risks (Mission 2027)

**Date:** 2027-01-02. None of these are hidden; every risk has an owner action.

| ID | Risk | Severity | Status | Evidence / next action |
|---|---|---|---|---|
| RR-01 | No external smart-contract audit (`RISK_REGISTER.md` R-01) | HIGH | OPEN | Only Foundry 249 tests + Slither/CI; requires allocated budget + external firm. No mainnet deployment. |
| RR-02 | 10 open remediation PRs not merged (only 2 APPROVED: #346, #381) | HIGH | OPEN | Owner/reviewer merge authority; #393 has a semantic webhook regression from prior conflict resolution; #397/#376/#363 have CI test failures; #395 repaired locally pending push |
| RR-03 | PR #393 conflict-resolution regression | HIGH | IDENTIFIED | `cb6e0d0f` kept old `webhook.ts` and dropped main QT-56 outbox (`stopOutboxWorker`, `refreshDeliveryBody`, `listDeadLetters`); needs re-integration onto main |
| RR-04 | PR #395 warning ratchet | MEDIUM | FIXED/PENDING PUSH | Locally typecheck 0, 0 lint errors, warnings reduced 290→282→(pending final 4); baseline may only shrink |
| RR-05 | Root `tests/test_model_manifest.py` fails on Windows | LOW | KNOWN | bash/git CRLF warning causes exit 2 locally; Linux CI passes. Not a product defect |
| RR-06 | Base Sepolia live demo not executed this session | MEDIUM | OWNER ACTION | Requires funded `QTRUST_DEPLOYER_PRIVATE_KEY` and authorized testnet transaction; never fabricate tx |
| RR-07 | Adaption-trained remediation classifier not built | MEDIUM | NOT BUILT | Mission §H differentiator 3 remains unbuilt; do not claim Adaption integration |
| RR-08 | Gated PostgreSQL/Redis suites skipped locally (44 skipped) | MEDIUM | ENV LIMIT | `QTRUST_TEST_PG_URL` unset on host; CI provides `postgres:16-alpine`. Local PG/Redis integration not verified |
| RR-09 | Playwright e2e / frontend build not run this session | MEDIUM | NOT EXECUTED | Requires `frontend/node_modules` install + browser toolchain; CI runs them |
| RR-10 | `sdk/tests/test_client.py` etc. require `web3` | LOW | ENV LIMIT | Host lacks `web3`; lazy-import fix only scopes offline verifier, not chain client tests |
| RR-11 | README contract test count says 255 vs Forge observed 249 | LOW | DOC DRIFT | Correct README to 249 or make metric gate compute it |
| RR-12 | EOA-governed relayer in dev (`RISK_REGISTER.md` R-08) | MEDIUM | OPEN | Timelock enforced on-chain; production multisig not wired |
| RR-13 | QT-48 snapshot row still stores full JSONB state | MEDIUM | PARTIAL (by design) | Scoped normalized RLS mirror fixed this session; per-entity repository CRUD remains future work |
| RR-14 | No external red-team / load benchmark / DR drill executed | MEDIUM | NOT EXECUTED | Existing load numbers in `docs/PERFORMANCE.md` historical only |
| RR-15 | Owner has sole CODEOWNERS (`@humoge7502`); `Gracy769` external approval gate | PROCESS | OPEN | Merge throughput depends on reviewer; no authority bypass attempted |
| RR-16 | Untracked working-tree changes in `C:\Users\shubh\Qtrust` preserved | INFO | UNTOUCHED | `PROJECT_SCORECARD.md`, `inspector/*`, `backend/tests/qt227-regressions.test.ts`, deleted `.github/dependabot.yml`, 3 untracked reports |

## Explicit non-claims

- Not production-ready; no mainnet deployment; no independent audit completed.
- No new work claimed in areas where tests were not actually run.
