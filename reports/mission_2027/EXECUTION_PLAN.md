# Q-Trust — Mission 2027 Execution Plan

**Date:** 2027-01-02
**Baseline main:** `ac5d884e`

## Phase status (strict order from the mission)

| Phase | Objective | Status | Evidence |
|---|---|---|---|
| 1 — Discover & preserve | Inspect git, worktrees, branch protection, open issues/PRs, preserve uncommitted work | **DONE** | `BASELINE.md`; isolated worktree `C:\Users\shubh\Qtrust-m2027`; main checkout untouched |
| 2 — Audit & reproduce | Run suites; verify claims; reproduce defects | **DONE (partial suite re-run)** | `TEST_EVIDENCE.md`, `ARCHITECTURE_AUDIT.md`, `CLAIM_VERIFICATION.md` |
| 3 — Security remediation | Fix verified P0/high findings; add regression tests | **IN PROGRESS** — 2 fixes executed this session (SEC-M27-01 SDK offline verifier; SEC-M27-02 QT-48 scoped sync); 9/10 open PR branches merge cleanly; #395 repaired locally | `SECURITY_FINDINGS.md` |
| 4 — Existing PR integration | Review 10 open PRs, review threads, CI failures; repair or supersede | **IN PROGRESS** — #395 merged & repaired locally; #393 semantic conflict diagnosed; #397/#376/#363 CI failure causes extracted; #346/#381 approved & merge-clean; #387 merge-clean | `ISSUE_PR_INVENTORY.md` |
| 5 — Core end-to-end product | Verify discover→CBOM→risk→plan→certify→anchor→verify→revoke | **PARTIAL** — offline pipeline executed end-to-end (exit 0) after SDK fix; on-chain anchoring not executed (no testnet tx authorization) | `TEST_EVIDENCE.md` |
| 6 — Trustless verification | Offline verifier works without backend/web3 | **DONE (offline)** | `python -m qtrust.bundle` exit 0; 13 bundle tests; tamper detection |
| 7 — AI/research validation | Verify canonical metrics, provenance, leakage audit | **VERIFIED FROM ARTIFACTS** | v4 clean F1 0.9205 (`eval_dedup_v4.json`, `metric-registry.json`); v1 0.9395 leaky 87.63%; planner results present |
| 8 — Enterprise readiness | Multi-tenancy, RBAC, KMS, billing, webhooks | **IN PROGRESS** — merged fixes in `ac5d884e`; remaining 10 PRs open; QT-48 scoped sync fixed locally | `ISSUE_PR_INVENTORY.md` |
| 9 — Competition differentiation | Offline demo, frozen TRK-02 positioning | **DONE (offline demo runs cleanly)** | `hackathon/demo/run_demo.py` exit 0; `DEFY27_READINESS.md` |
| 10 — Full verification & release readiness | All suites, reports, PR delivery | **IN PROGRESS** | `FINAL_ENGINEERING_REPORT.md`, `RESIDUAL_RISKS.md` |

## Actions executed in this session (concrete)

1. **Branch `fix/sdk-offline-verifier` (`0447ce95`):** lazy `QTrustClient` import
   in `sdk/qtrust/__init__.py`; regression test in `sdk/tests/test_bundle.py`.
   Verified: ruff clean; 13 bundle tests pass; `hackathon/demo/run_demo.py` exit 0;
   `python -m qtrust.bundle` exit 0.
2. **Branch `fix/qt48-scoped-normalized-sync` (`24b0bf5c`):** `computeNormalizedSyncScope`
   + scoped `syncNormalizedState` + `flush()` wiring + 4 multi-org regression tests.
   Verified: backend `tsc` 0; eslint 0 on touched files; 26/26 targeted; 44/2
   across 5 tenant suites.
3. **PR #395 (`fix/qt93-tooling`) repair in `C:\Users\shubh\Qtrust-m2027-wt395`:**
   merged `origin/main` (`ac5d884e`) cleanly; fixed 3 test type errors
   (`qt56-webhook-outbox-review.test.ts:257`, `qt59-evidence-anchor-scheduler.test.ts:416,439`);
   fixed 2 type-aware lint errors (`relayer-guard.ts:492`, `relayer-queue.ts:368`);
   removed/typed 9 warnings introduced by merged main (#378) to bring warning
   ratchet back toward baseline 279; typecheck 0; 18/18 focused tests.
4. **Baseline tests run and recorded:** backend 137/7 files (1222/44 tests);
   forge 249/249; inspector; planner/qtrust_ai; ml-inference 13; root tests
   (1 Windows-only failure).
5. **Reports authored:** `reports/mission_2027/*` (this deliverable set).

## Remaining work (prioritized, with exact next steps)

| # | Task | Exact first step |
|---|---|---|
| 1 | Finish PR #395 repair + push | After warning ratchet passes (`npm run lint` exit 0), commit on `fix/qt93-tooling` worktree and push `HEAD:refs/heads/fix/qt93-tooling` (non-force) to let CI re-run |
| 2 | Re-integrate PR #393 (QT-83) on QT-56 outbox | On a clean branch from `origin/main`, cherry-pick/re-apply the QT-83 commits (`87ba615d`, `ef8f526c`, `80c60050`, `05d0e046`) resolving `webhook.ts` conflicts by keeping main's `stopOutboxWorker`/`refreshDeliveryBody`/`listDeadLetters`/`signWebhookBody` + lease columns while adding QT-83 destination verification + identity-bound secret AAD |
| 3 | Reconcile PR #397 (QT-86) CI | Merge current main into `fix/qt86-enterprise-lifecycle`; update `qt108-session-family.test.ts` expectations (201 → 202 + accept step) for invitation flow; re-run ephemeral PG tests |
| 4 | Fix PR #376 (QT-99) / #363 (QT-72) fixture vs guard conflicts | Update `qt53-audit-normalized-postgres` harness to restricted role; align `qt48`/`qt63` fixtures with required scopes or keep legacy-key path |
| 5 | Open PRs for our two new fixes | `git push -u origin fix/sdk-offline-verifier` and `fix/qt48-scoped-normalized-sync`; create PRs referencing #230 (remaining scope) and note SDK fix |
| 6 | Owner approvals | #346 and #381 are already APPROVED by `Gracy769`; #387 awaits review; merge authority remains owner-only |
| 7 | Base Sepolia live demo | Requires owner-funded relayer key + authorized testnet tx (never executed here) |
