# Q-Trust — Issue & PR Inventory (Mission 2027)

**Snapshot time:** 2027-01-02 (IST)
**Canonical main HEAD at snapshot:** `ac5d884e` (`fix(backend): schedule evidence anchoring and verify historical anchors (QT-59) (#378)`, 2027-01-02 10:39 UTC)
**Source:** live `gh` API queries against `humoge7502/q-trust` during this session.

---

## 1. Open issues (12) — acceptance criteria, status, disposition

| # | QT | Severity | Title | Still open on main? | Fix branch/PR status | Disposition this session |
|---|---|---|---|---|---|---|
| [227](https://github.com/humoge7502/q-trust/issues/227) | — | Umbrella | Backend security, correctness and production-readiness audit (v2) | Umbrella; 63 checklist items; **39 checked/closed, 24 unchecked at snapshot** (live open child issues are the 10 below + minor items) | Tracked individually | Retained open until all child items close |
| [230](https://github.com/humoge7502/q-trust/issues/230) | QT-48 | High | Replace whole-state persistence with bounded per-tenant operations | YES — remaining scope: `syncNormalizedState` rewrites all orgs per flush | **New branch `fix/qt48-scoped-normalized-sync`** (this session) — diff-based scoped per-tenant sync + multi-org regression | **Fixed locally**; commit `24b0bf5c`; typecheck + eslint + 26/26 targeted tests pass |
| [245](https://github.com/humoge7502/q-trust/issues/245) | QT-61 | High | Move CPU-intensive compute off the request event loop | YES (open PR #387 `REVIEW_REQUIRED`, no failing checks, merges cleanly with main) | PR [#387](https://github.com/humoge7502/q-trust/pull/387) `fix/qt61-compute-offload` (`8208a469`) | Merge-ready pending review; posed no CI failure at snapshot. Not merged (owner approval authority) |
| [246](https://github.com/humoge7502/q-trust/issues/246) | QT-64 | High | Make tenant key rotation durable and isolate key material | YES (open PR #381 **APPROVED**, no failing checks, merges cleanly) | PR [#381](https://github.com/humoge7502/q-trust/pull/381) `fix/qt64-kms-key-isolation` (`a74c37da`) | Approved; only behind main. Owner merge pending |
| [247](https://github.com/humoge7502/q-trust/issues/247) | QT-65 | High | Correct Stripe subscription state mapping and provider lifecycle | YES (open PR #399, stacked on #376, CLEAN with its base, no failing checks) | PR [#399](https://github.com/humoge7502/q-trust/pull/399) `fix/qt65-stripe-lifecycle-clean` (`ee120a7e`) → base `fix/qt99-checkout-idempotency` | Correctly stacked per reviewer; blocked on #376 merge |
| [256](https://github.com/humoge7502/q-trust/issues/256) | QT-72 | Medium | Enforce tenant API-key scopes, expiry and key quotas | YES (open PR #363, CHANGES_REQUESTED, failing `Backend Build & Test`: `At least one API key scope is required` in `qt48`/`qt63` fixtures) | PR [#363](https://github.com/humoge7502/q-trust/pull/363) `fix/qt72-tenant-key-scopes` (`e4ab048f`) | Diagnosed failure; fixture-vs-validation conflict needs repair (documented in RESIDUAL_RISKS) |
| [262](https://github.com/humoge7502/q-trust/issues/262) | QT-83 | Medium | Verify webhook destinations and strengthen secret storage | YES (open PR #393, CHANGES_REQUESTED, failing `Backend Build & Test` + Docker smoke) | PR [#393](https://github.com/humoge7502/q-trust/pull/393) `fix/qt83-webhook-hardening` (`cb6e0d0f`) | **Critical regression identified:** prior conflict resolution (`cb6e0d0f`) kept branch `webhook.ts` and dropped main's QT-56 outbox APIs (`stopOutboxWorker`, `refreshDeliveryBody`, `listDeadLetters`, `signWebhookBody`) → `server.ts` type errors. Needs rebase/merge keeping both |
| [265](https://github.com/humoge7502/q-trust/issues/265) | QT-80 | Medium | Authorize and meter requests before hosted scanner forwarding | YES (open PR #355, CHANGES_REQUESTED, no failing checks at snapshot; merges cleanly) | PR [#355](https://github.com/humoge7502/q-trust/pull/355) `fix/qt80-hosted-scanner-proxy` (`22e5d075`) | Reviewer's remaining ask: atomic cross-replica quota claim (documented) |
| [268](https://github.com/humoge7502/q-trust/issues/268) | QT-86 | Medium | Implement secure enterprise account and invitation lifecycle | YES (open PR #397, CHANGES_REQUESTED, failing `Backend Build & Test` + `CodeQL`) | PR [#397](https://github.com/humoge7502/q-trust/pull/397) `fix/qt86-enterprise-lifecycle` (`58ec49be`) | Failing `qt108-session-family.test.ts` expects 201, gets 202 (POST member creation became invitation 202 flow); needs test/flow reconciliation after merging main |
| [273](https://github.com/humoge7502/q-trust/issues/273) | QT-90 | Medium | Separate secrets by purpose and avoid plaintext credential caches | YES (open PR #346 **APPROVED**, no failing checks, merges cleanly) | PR [#346](https://github.com/humoge7502/q-trust/pull/346) `fix/qt90-separate-secrets` (`7174f65d`) | Approved; only behind main. Owner merge pending |
| [274](https://github.com/humoge7502/q-trust/issues/274) | QT-93 | Low | Enable type-aware linting and validate generated OpenAPI documentation | YES (open PR #395, CHANGES_REQUESTED, failing `Backend Build & Test`) | PR [#395](https://github.com/humoge7502/q-trust/pull/395) `fix/qt93-tooling` (`44f3069d`) | **Repaired locally in `C:\Users\shubh\Qtrust-m2027-wt395`**: merged main, fixed 3 test TS errors + 2 lint errors; remaining: reduce 11 net-new type-aware warnings from #378 merge to satisfy warning ratchet |
| [278](https://github.com/humoge7502/q-trust/issues/278) | QT-99 | High | Make checkout idempotent and reconcile subscriptions by provider ID | YES (open PR #376, CHANGES_REQUESTED, failing `Backend Build & Test`: superuser role rejection in `qt53-audit-normalized-postgres` + indexer teardown) | PR [#376](https://github.com/humoge7502/q-trust/pull/376) `fix/qt99-checkout-idempotency` (`b4364e78`) | Diagnosed; needs main merge + failing test repairs |

### Closed issues confirmed fixed on main (39/63 QT rows + follow-ups)

All findings checked `[x]` in #227's checklist (QT-47, QT-49, QT-50, QT-51, QT-52, QT-54, QT-55, QT-57, QT-58, QT-60, QT-62, QT-66, QT-67, QT-68, QT-70, QT-71, QT-76, QT-77, QT-78, QT-79, QT-81, QT-82, QT-84, QT-85, QT-87, QT-88, QT-89, QT-92, QT-94, QT-95, QT-96, QT-97, QT-101, QT-102, QT-103, QT-104, QT-105, QT-106, QT-107, QT-109) were closed on GitHub with merged fix PRs before this session (see `reports/remediation/MASTER_REMEDIATION_TRACKER.md` for the merge SHA of each). At this session's snapshot they are verified merged into `ac5d884e` history.

---

## 2. Open pull requests (10) — complete disposition

| PR | QT | Branch | Head | Base | Merge state | Review | CI failures (live) | Local merge with `origin/main` | Root cause / action |
|---|---|---|---|---|---|---|---|---|---|
| [399](https://github.com/humoge7502/q-trust/pull/399) | QT-65 | `fix/qt65-stripe-lifecycle-clean` | `ee120a7e` | `fix/qt99-checkout-idempotency` | CLEAN | — (stacked per reviewer) | none | conflicts with main (expected — stacked on unmerged #376) | Keep stacked on #376; after #376 lands retarget to main |
| [397](https://github.com/humoge7502/q-trust/pull/397) | QT-86 | `fix/qt86-enterprise-lifecycle` | `58ec49be` | `main` | BEHIND/MERGEABLE | CHANGES_REQUESTED | Backend Build & Test, CodeQL | clean merge (verified `merge-tree` exit 0) | CI failure root cause extracted from logs: `qt108-session-family.test.ts` expects 201 gets 202; indexer teardown + normalized role errors |
| [395](https://github.com/humoge7502/q-trust/pull/395) | QT-93 | `fix/qt93-tooling` | `44f3069d` | `main` | BEHIND/MERGEABLE | CHANGES_REQUESTED | Backend Build & Test | clean merge | **Repaired locally** in `Qtrust-m2027-wt395`: fixed `qt56-webhook-outbox-review.test.ts:257`, `qt59-evidence-anchor-scheduler.test.ts:416,439`, `relayer-guard.ts:492`, `relayer-queue.ts:368`; typecheck 0, lint 0 errors. Pending: reduce 11 net-new warnings from #378 files to satisfy ratchet |
| [393](https://github.com/humoge7502/q-trust/pull/393) | QT-83 | `fix/qt83-webhook-hardening` | `cb6e0d0f` | `main` | BEHIND/MERGEABLE | CHANGES_REQUESTED | Backend Build & Test, Backend Image Build & Smoke | **clean tree merge but semantic regression**: branch's `webhook.ts` lacks main's QT-56 `stopOutboxWorker`/`refreshDeliveryBody`/`listDeadLetters`/`signWebhookBody` | Must re-integrate QT-83 changes on top of main's QT-56 outbox implementation. Identified; not yet re-integrated |
| [387](https://github.com/humoge7502/q-trust/pull/387) | QT-61 | `fix/qt61-compute-offload` | `8208a469` | `main` | BEHIND/MERGEABLE | REVIEW_REQUIRED | none | clean merge | Merge-ready pending review |
| [381](https://github.com/humoge7502/q-trust/pull/381) | QT-64 | `fix/qt64-kms-key-isolation` | `a74c37da` | `main` | BEHIND/MERGEABLE | **APPROVED** | none | clean merge | Merge-ready; owner can merge after sync |
| [376](https://github.com/humoge7502/q-trust/pull/376) | QT-99 | `fix/qt99-checkout-idempotency` | `b4364e78` | `main` | BEHIND/MERGEABLE | CHANGES_REQUESTED | Backend Build & Test | clean merge | Failing `qt53-audit-normalized-postgres` uses superuser role (rejected by #373 restricted-role guard); indexer teardown errors |
| [363](https://github.com/humoge7502/q-trust/pull/363) | QT-72 | `fix/qt72-tenant-key-scopes` | `e4ab048f` | `main` | BEHIND/MERGEABLE | CHANGES_REQUESTED | Backend Build & Test | clean merge | Failing `qt48-bounded-persistence` / `qt63-local-dev-mode`: `At least one API key scope is required` (scope validation introduced by #363 conflicts with existing empty-scope fixtures) |
| [355](https://github.com/humoge7502/q-trust/pull/355) | QT-80 | `fix/qt80-hosted-scanner-proxy` | `22e5d075` | `main` | BEHIND/MERGEABLE | CHANGES_REQUESTED | none | clean merge | Reviewer's remaining ask: atomic cross-replica quota claim |
| [346](https://github.com/humoge7502/q-trust/pull/346) | QT-90 | `fix/qt90-separate-secrets` | `7174f65d` | `main` | BEHIND/MERGEABLE | **APPROVED** | none | clean merge | Merge-ready; owner can merge after sync |

---

## 3. Review comments addressed / remaining

- **#395 (QT-93):** reviewer `Gracy769` requested (latest `CHANGES_REQUESTED` @ `1300cb1f`, 2027-01-02): fix `tests/qt56-webhook-outbox-review.test.ts:257` TS2769 and rerun CI. CodeRabbit left 5 unresolved threads on `openapi-merge.mjs` (`allOf`, dictionary value schemas, missing documented operationId, path-level metadata, depth-8 truncation) and `docs/api.md` (baseline refresh policy) — those remain open in the PR branch and are not yet all addressed.
- **#393 (QT-83):** reviewer requested syncing with main's outbox lease and subscription code and rerunning CI — blocked by semantic divergence in `webhook.ts` described above.
- **#363 (QT-72):** latest `CHANGES_REQUESTED` (2027-01-02) on `At least one API key scope is required` in fixtures — needs reconciling tests/fixtures with new scope validation.
- **#397 (QT-86):** latest `CHANGES_REQUESTED` (2027-01-02) on `qt108-session-family` 201 vs 202 mismatch + teardown role errors.
- **#376 (QT-99):** latest `CHANGES_REQUESTED` (2027-01-02) on superuser role rejection in qt53 test + indexer teardown.
- **#355 (QT-80):** latest `CHANGES_REQUESTED` (2027-01-02) asking for atomic cross-replica quota claim.
- **#399:** reviewer asks to stay stacked behind #376.
- **#346, #381:** approved, merge-ready.
- **#387:** `REVIEW_REQUIRED`, no CI failures.

---

## 4. Findings ledger (this session's work)

| Task ID | Owner | Priority | Files affected | Branch | Status | Test status | PR |
|---|---|---|---|---|---|---|---|
| M27-001 | SDK/Verifier | P2 | `sdk/qtrust/__init__.py`, `sdk/tests/test_bundle.py` | `fix/sdk-offline-verifier` (`0447ce95`) | DONE | ruff clean; `sdk/tests/test_bundle.py` 13/13 passed; demo exit 0 | PR #428 (SDK) / #429 (QT-48) / #430 (reports) |
| M27-002 | Backend/Tenancy | P0 (QT-48 #230) | `backend/src/services/tenant-normalized-store.ts`, `backend/src/services/tenant-store.ts`, `backend/tests/tenant-normalized-store.test.ts` | `fix/qt48-scoped-normalized-sync` (`24b0bf5c`) | DONE (local) | backend `tsc` 0, eslint 0, targeted 5 files 44 passed/2 skipped, 26/26 scoped+qt48 tests | PR #429 (open); closes remaining scope of #230 |
| M27-003 | Backend/Tooling | P1 (QT-93 #274) | `backend/tests/qt56-webhook-outbox-review.test.ts`, `backend/tests/qt59-evidence-anchor-scheduler.test.ts`, `backend/src/services/relayer-guard.ts`, `backend/src/services/relayer-queue.ts` (on merged tree) | wt395 local merge of main | PARTIAL (typecheck+lint errors fixed; 11 new warnings to clean) | `tsc` (prod+test) 0; eslint 0 errors; 18/18 targeted tests | PR #395 repair pushed at 5df8bf6d |


---

## 5. Live PR status after this session (2027-01-02 ~15:35 UTC)

- PR #428 (SDK offline verifier): **APPROVED**, merge=CLEAN, 41 checks green, 0 failures.
- PR #395 (QT-93 repair, head 5df8bf6d): 43 checks green, 0 failures, 0 pending; awaiting reviewer re-review.
- PR #430 (mission_2027 reports): 41 checks green, 0 failures.
- PR #429 (QT-48 scoped sync): 3 files diff (server.ts identical to main); CodeQL gate still reports pre-existing main alert #267 (js/missing-rate-limiting at server.ts:289, created 2027-01-02T10:41Z on main after #378 merge); documented in PR comment; all other checks pass.
