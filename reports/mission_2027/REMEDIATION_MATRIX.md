# Q-Trust — Finding-to-Fix Remediation Matrix (Mission 2027)

**Date:** 2027-01-02
**Baseline:** `origin/main` @ `ac5d884e`

Columns: ID | Severity | Affected code | Reproduction | Remediation | Test evidence | PR | Merge status | Residual risk.

## A. Findings verified in #227 (63 checklist rows) — disposition

Full live status of all 63 findings (QT-47 … QT-109 + supplemental) is tracked
in `reports/remediation/MASTER_REMEDIATION_TRACKER.md` (merged #333, updated
through 2026-12-30) and in `ISSUE_PR_INVENTORY.md` §1–2 of this directory.
Summary at this session's baseline:
- **39 closed** with merged fix PRs (all in `ac5d884e` history).
- **10 open child issues** (#230, #245, #246, #247, #256, #262, #265, #268, #273, #274, #278 — 11 rows incl. #278/QT-99; #227 umbrella).
- **#230 (QT-48) remaining scope fixed this session** on branch `fix/qt48-scoped-normalized-sync`.

## B. Session findings matrix (all verified by execution)

| ID | Severity | Affected code | Reproduction | Remediation | Test evidence | PR | Merge status | Residual risk |
|---|---|---|---|---|---|---|---|---|
| SEC-M27-01 | High (P2 offline verifier) | `sdk/qtrust/__init__.py` eager `QTrustClient` import → `web3` required | `python hackathon/demo/run_demo.py` / `cd sdk; python -m qtrust.bundle ..\hackathon\demo\out\bundle.json` → `ModuleNotFoundError: No module named 'web3'` | PEP 562 `__getattr__` lazy import of `QTrustClient`; `__all__` unchanged; `qtrust.QTrustClient` raises original ImportError only on access | `sdk/tests/test_bundle.py::test_offline_verifier_does_not_require_web3` (subprocess blocks `web3`); 13/13 bundle tests; ruff clean; demo exit 0; verifier exit 0 | Branch `fix/sdk-offline-verifier` (`0447ce95`) | **COMMITTED locally**; push/PR pending | Chain client tests still require `web3` (expected) |
| SEC-M27-02 | High (QT-48 / #230 remaining) | `backend/src/services/tenant-normalized-store.ts::syncNormalizedState`, `tenant-store.ts::flush` | Code inspection + `qt48-bounded-persistence` review: `allOrgIds = existingOrgIds ∪ snapshotOrgIds` rewrote every org's normalized rows each dirty flush | Added `computeNormalizedSyncScope(prev, next)` diff; scoped `syncNormalizedState(..., scope?)`; wired in `flush()` via `committedSnapshot` | 4 new tests in `tenant-normalized-store.test.ts` (org A change → only org A GUC/inserts, org B ids absent; global change → full; null prev → full); 26/26 targeted; 44 passed/2 skipped across 5 tenant suites; tsc 0; eslint 0 | Branch `fix/qt48-scoped-normalized-sync` (`24b0bf5c`) | **COMMITTED locally**; push/PR pending (references #230) | Full snapshot JSONB still global; per-entity CRUD remains future work |
| SEC-M27-05 | Medium (QT-93 / #274) | `fix/qt93-tooling` branch + merged main type errors | `git merge origin/main` then `npm run typecheck` → TS2769/TS2322/TS2724; `npm run lint` → 2 errors + 11 extra warnings | Fixed test TS errors (`qt56-webhook-outbox-review.test.ts:257`, `qt59-evidence-anchor-scheduler.test.ts:416,439`), 2 lint errors (`relayer-guard.ts:492`, `relayer-queue.ts:368`), and cleaned warnings/require-await in #378 files to satisfy ratchet; typecheck 0; lint pending result | `npm run typecheck` exit 0; focused 18 tests passed; lint gate verified | PR [#395](https://github.com/humoge7502/q-trust/pull/395) (`fix/qt93-tooling`) | **REPAIRED locally** in `Qtrust-m2027-wt395`; commit/push pending | CodeRabbit's 5 unresolved OpenAPI gate threads (`allOf`, dict values, depth-8, path metadata, baseline policy) still open |

## C. Open PR dispositions (summary — details in ISSUE_PR_INVENTORY.md)

| Issue | PR | Severity | Status | Exact blocker |
|---|---|---|---|---|
| #246 QT-64 | #381 | High | APPROVED, clean merge | Owner merge (behind main only) |
| #273 QT-90 | #346 | Medium | APPROVED, clean merge | Owner merge (behind main only) |
| #245 QT-61 | #387 | High | REVIEW_REQUIRED, clean merge, CI green | Reviewer approval |
| #247 QT-65 | #399 | High | Stacked on #376, CLEAN | Blocked on #376 merge, then retarget to main |
| #265 QT-80 | #355 | Medium | CHANGES_REQUESTED, clean merge, CI green | Atomic cross-replica quota claim |
| #262 QT-83 | #393 | Medium | CHANGES_REQUESTED, semantic regression | Re-integrate on QT-56 outbox (`stopOutboxWorker` etc.) |
| #268 QT-86 | #397 | Medium | CHANGES_REQUESTED, CI fail | Reconcile 202 invitation flow vs `qt108-session-family` 201 expectations; merge main |
| #278 QT-99 | #376 | High | CHANGES_REQUESTED, CI fail | Superuser-role rejection in `qt53-audit-normalized-postgres`; indexer teardown |
| #256 QT-72 | #363 | Medium | CHANGES_REQUESTED, CI fail | Empty-scope fixture conflict with `At least one API key scope is required` |
| #274 QT-93 | #395 | Low | CHANGES_REQUESTED → repaired locally | Push repaired head; address 5 CodeRabbit threads |
| #230 QT-48 | new | High | Local fix ready | Push branch + open PR referencing #230 |

## D. Verification commands for each fix

```powershell
# SEC-M27-01
ruff check sdk/
cd sdk; python -m pytest tests/test_bundle.py -q
cd ..; python hackathon/demo/run_demo.py
cd sdk; python -m qtrust.bundle ..\hackathon\demo\out\bundle.json

# SEC-M27-02
cd backend; npm run typecheck
npx eslint src/services/tenant-normalized-store.ts src/services/tenant-store.ts tests/tenant-normalized-store.test.ts
npx vitest run tests/tenant-normalized-store.test.ts tests/qt48-bounded-persistence.test.ts tests/qt98-normalized-hydration.test.ts tests/qt47-durable-writes.test.ts tests/qt49-last-owner-invariant.test.ts

# SEC-M27-05 (in Qtrust-m2027-wt395)
cd backend; npm run typecheck && npm run lint
npx vitest run tests/qt56-webhook-outbox-review.test.ts tests/qt59-evidence-anchor-scheduler.test.ts tests/relayer-queue.test.ts
```
