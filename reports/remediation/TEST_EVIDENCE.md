# Remediation Test Evidence

**Recorded:** 2026-12-27 12:50 UTC; **current refresh:** 2026-12-30 19:16 UTC (live GitHub query;
merged-indexer/evidence evidence and the 42-row CI_VERIFIED index updated)
**Scope:** local and GitHub CI evidence for the round-1 fixes, the round-2 QT-67 fix, the
review-response fixes (#332/#337/#338/#334), the QT-55 (#352) fix, the merged-fix evidence
index, the historical 2026-12-29 post-merge snapshot, and the 2026-12-30 merged-indexer refresh.
No production deployment or testnet transaction is claimed.

Earlier dated sections are historical. Current open/merged PR facts are at 2026-12-30 19:16 UTC:
25 open issues, 26 open PRs, 170 merged PRs, 52 closed issues.

## Environment

- Host: Windows, PowerShell 7, Node `v26.15.1`, npm `11.21.3`.
- Backend worktrees installed dependencies with `npm ci` (495 packages, 0 vulnerabilities).
- Local `NODE_ENV` is test/development; no live payment, webhook network, RPC, PostgreSQL or Redis
  integration is claimed for these three backend changes.

## Local commands and results

### QT-54 backend worktree (`C:/Users/shubh/Qtrust-qt54/backend`)

| Command | Result |
|---|---|
| `npm test -- tests/webhook-delivery.test.ts tests/webhook-serialization.test.ts tests/indexer.test.ts tests/webhook.test.ts` | **PASS** - 4 files, 27 tests passed |
| `npm test` | **PASS** - 67 files, 691 passed, 2 skipped |
| `npm run typecheck` | **PASS** |
| `npm run build` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings**; 0 errors |
| `gitleaks protect --staged --redact --config .gitleaks.toml` | **PASS** - no leaks, ~10.8 KB scanned |

### QT-317 backend worktree (`C:/Users/shubh/Qtrust-qt317/backend`)

| Command | Result |
|---|---|
| `npx vitest run tests/production-enterprise.test.ts tests/dependency-discovery.test.ts tests/cto-auth.test.ts tests/test-harness.test.ts --reporter=dot` | **PASS** - 4 files, 11 tests; `Server listening` count = 0 |
| `npm test` run 1 | **PASS** - 66 files, 686 passed, 2 skipped |
| `npm test` run 2 | **PASS** - 66 files, 686 passed, 2 skipped |
| `npm run typecheck` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings**; 0 errors |
| `gitleaks protect --staged --redact --config .gitleaks.toml` | **PASS** - no leaks, ~452 bytes scanned |

### Reproduction evidence for QT-317

Before the config change, the listener-suites run emitted
`Server listening at http://127.0.0.1:3001` for `production-enterprise.test.ts`. After
`QTRUST_STANDALONE=0` was pinned in Vitest, the same three listener suites plus the
test-harness regression emitted zero `Server listening` lines.

### QT-67 backend worktree (`C:/Users/shubh/Qtrust-qt67/backend`)

| Command | Result |
|---|---|
| `npm test -- tests/qt67-chain-read-failures.test.ts` | **PASS** - 12 tests passed |
| `npm test` | **PASS** - 66 files, 697 passed, 2 skipped |
| `npm run typecheck` | **PASS** |
| `npm run build` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings**; 0 errors |
| `gitleaks protect --staged --redact --config .gitleaks.toml` | **PASS** - no leaks, ~13.9 KB scanned |

## GitHub Actions evidence

| PR | Head SHA | Workflow / run | Final check state |
|---|---|---|---|
| #329 | `bbc3de6588cfa611b717c527f1683bb13b4f64a8` | https://github.com/humoge7502/q-trust/actions/runs/52102558145 | **40 passed, 4 skipped, 0 failed, 0 pending** |
| #331 | `e3cfd4a78693c65cb8d0e6f672759754f0f534c6` | https://github.com/humoge7502/q-trust/actions/runs/52103813527 | **40 passed, 4 skipped, 0 failed, 0 pending** |
| #336 | `e4179f4554dba7b15ab34e2f8474db4b6316b300` | https://github.com/humoge7502/q-trust/actions/runs/52108676890 | **40 passed, 4 skipped, 0 failed, 0 pending** |

### Cancelled-check note

PR #329's first ABI job (job `161106664832`) had `conclusion=cancelled`; the ABI generation step
was skipped after checkout took about 13 minutes. It was not an ABI drift failure. The failed
job was rerun (`gh run rerun 52102558145 --failed`) and the rerun passed in 3m44s. Final PR #329
checks were all green.

## Limitations and non-claims

- QT-54 delivery-path tests mock DNS/HTTPS transport; no real external webhook receiver was
  contacted. The real `fanOut`/HMAC/body construction code is exercised.
- QT-67 tests mock the viem client and use Fastify injection; no live RPC endpoint was contacted.
- No production database integration, testnet transaction, contract deployment or deployment
  verification was performed in these changes.
- CI `CodeQL`, `Semgrep`, `gitleaks`, `Dependency Review`, `Slither`, `Solidity Tests`, and
  `ABI Bindings Match Forge Artifacts` ran on all three code PRs (#329, #331, #336), with the
  per-PR state shown in the table above.
- Tracker generation itself does not execute application tests; it records the live GitHub
  issue/PR state and the recorded round-1/QT-67 results above.

## Review-response and QT-55 evidence (2026-12-27 17:50 UTC)

### QT-55 / PR #352 (`C:/Users/shubh/Qtrust-qt55/backend`)

| Command | Result |
|---|---|
| `npm test -- tests/indexer.test.ts --reporter=dot` | **PASS** - 8 tests passed (rerun after main merge) |
| `npm test` | **PASS** - 65 files, 690 passed, 2 skipped (before the docs-only main merge) |
| `npm run typecheck` | **PASS** |
| `npm run build` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings; 0 errors** |

### Review fixes (targeted and full backend checks)

| PR / issue | Worktree | Targeted | Full backend | Typecheck | CI / review state at snapshot |
|---|---|---|---|---|---|
| #332 / QT-95 | `C:/Users/shubh/Qtrust/.audit-tmp/wt-qt95/backend` | 6 passed | 691 passed / 2 skipped | PASS | 40 passed at fa79bf6; review APPROVED; head c4a8e68 after main merge, fresh CI running |
| #337 / QT-88 | `C:/Users/shubh/Qtrust/.audit-tmp/wt-qt88/backend` | 6 passed | 691 passed / 2 skipped | PASS | 40 passed at 84f1d8c; review APPROVED; head 93cb468 after main merge, fresh CI running |
| #338 / QT-87 | `C:/Users/shubh/Qtrust/.audit-tmp/wt-qt87/backend` | 7 passed | 692 passed / 2 skipped | PASS | head 0588b3a CI green; refreshed to 1cd5e69, targeted 7 passed + typecheck after merge; review awaiting re-review |
| #334 / QT-97 | `C:/Users/shubh/Qtrust/.audit-tmp/wt-qt97/backend` | 21 passed across 3 files | 692 passed / 2 skipped | PASS | 40 passed at d312ea7; review APPROVED; head 50e26a8 after main merge, fresh CI running |

### Limitations and non-claims

- QT-55 ownership tests use the existing mocked `pg`/RPC/webhook harness; no live Postgres, RPC or
  external webhook receiver was contacted.
- Review-fix CI states above distinguish the green run at the code commit from fresh runs on
  reviewer-advanced merge-main heads; only the latter are pending at this snapshot.
- No PR was merged by this agent. Owner review/merge remains required.

## QT-56 webhook outbox evidence (2026-12-27 19:40 UTC)

- Worktree: `C:/Users/shubh/Qtrust-qt56/backend`
- `npm test -- tests/qt56-webhook-outbox.test.ts tests/issue218-fixes.test.ts tests/webhook.test.ts` — **PASS** (40 tests across 3 files).
- `npm test` — **PASS** (67 files, 698 passed, 2 skipped; before the latest main merge).
- `npm run typecheck` — **PASS**.
- `npm run build` — **PASS**.
- `npm run lint` — **PASS with 11 pre-existing warnings; 0 errors**.
- After merging latest main (`1d5e725`), `npm test -- tests/qt56-webhook-outbox.test.ts` — **PASS** (4 tests) and typecheck **PASS**.
- The outbox tests use a hermetic fake Postgres/deliverer; no live Postgres, Redis or external webhook receiver was contacted.

## Earlier open-PR verification snapshot (historical, 2026-12-30 09:45 UTC)

- **QT-57 / PR #392:** `bd2e07e` + `0f50d72` made legacy unknown creation blocks fail closed;
  concurrent `e830f32` revalidates on every start. Disposable PostgreSQL 16 run of
  `tests/qt57-reorg-reconstruction.test.ts tests/indexer.test.ts tests/qt85-migration-runner.test.ts`
  -> **3 files / 25 passed**. Full backend suite with a fresh evidence path -> **98 files passed /
  1 skipped; 902 passed / 12 skipped**. ADR 0004 documents the canonical-rebuild requirement.
- **QT-93 / PR #395:** `5952832` fixes unsafe refresh-token hydration string coercions and lowers
  the tracked lint baseline from 298 to 296 warnings (`no-base-to-string` 28 -> 26).
  `npm run lint` -> 296 warnings (baseline 296), 0 errors; full backend suite -> **100 files
  passed, 920 passed / 10 skipped**; focused tests 15 passed; both typechecks and build pass.
- **QT-98 / PR #373:** post-#377 merge at `8b80fce` passes **22/22** migration/hydration/normalized-
  store tests on PostgreSQL 16; Compose YAML parses; conflict resolution preserves restricted
  `qtrust_app` and `db-role` provisioning.
- **QT-84 + QT-102 / PR #415:** merged head `7633248` passes 66 targeted indexer/readiness/health/
  migration tests and backend typecheck locally.

## Current merged-indexer and evidence refresh (2026-12-30 19:16 UTC)

- **PR #418 merged** into main as `21eaec96f8791c6b125093551665f3763ace9fe1` at
  2026-12-30T14:11:07Z; final PR head `48f6dfd6529a6580f8c640d35c5d021ca1cfc784`.
  It closes #239 (QT-57), #241 (QT-58), #266 (QT-84), and #284 (QT-102).
- **Verification recorded on final head `48f6dfd`:** typecheck clean; lint **0 errors /
  11 pre-existing warnings**; focused real-PostgreSQL suite **10 files / 85 tests passed**;
  full backend suite with ephemeral PostgreSQL 16 **103 files / 967 tests passed**,
  0 failed / 0 skipped. The PR body records CI green on the final head (48/48 checks passing).
- **Superseded historical branches:** `#369`, `#385`, `#392`, `#398`, and `#415` were closed on
  2026-12-30 at 14:13–14:14 UTC after `#418` merged their combined implementation. They are not
  open, awaiting integration, or actionable owner merges.
- **PR #389 merged** into main as `387c63f7885a434707845eb9889dc4abde962972` at
  2026-12-30T15:10:31Z; final head `5fa8fc55`. It closes #244 (QT-60). Recorded verification:
  focused evidence suites 4 files / 23 passed / 1 skipped; real-PostgreSQL migration/restricted-role
  tests 3/3; typecheck clean; final-head CI 42 success / 3 skipped / 0 failed / 1 neutral /
  0 pending. Migration 016 is now merged through #389.
- **PR #422 merged** as `8590bba3e484d6a048a4f6603b6cf0a31018a2f0` at
  2026-12-30T17:41:31Z. It is a test-only QT-58 lease-failover load-tolerance stabilization;
  it closes no issue and does not change the 67-row finding disposition.
- **PR #421 merged** as `91c1089715693c541dda066423b61e27c8a61f69` at
  2026-12-30T19:04:25Z. It is a dependency-only pyjwt bump for `deploy/demo-estate`; it closes
  no issue and does not change the 67-row disposition. No Dependabot PR remains open.
- **Other current facts:** `#416` merged as `391dbc7d` at 14:38:31Z; `#413` (`56591a5`) and
  `#414` (`210dde6`) remain merged. All 24 open issue PRs are CHANGES_REQUESTED. Docs PRs
  `#412` and `#420` are CHANGES_REQUESTED. No open PR reports a merge conflict; 5 of 26 open
  PRs have pending checks at the snapshot.
- This docs-only refresh did not rerun application tests. The `#418` results above are the
  merged PR's recorded final-head verification, not a claim of a new local run or production
  deployment.

## Merged-fix evidence index (CI_VERIFIED rows)

The 42 `CI_VERIFIED` rows of `MASTER_REMEDIATION_TRACKER.md` are indexed here with
their fixing PR, merge commit and the regression evidence recorded for the change.
Entries such as "full backend 691 passed / 2 skipped" are the results recorded in the
fixing PR / tracker at merge time; they are not re-executed by the tracker. Every
row states the local regression evidence or test file; where the tracker records no
test file (for example #301/PR #302), that limitation is carried over verbatim.
The index was refreshed on 2026-12-30 19:16 UTC to add `#244`/`#389` and retain the four
`#418` merged findings; earlier rows retain their recorded evidence (including the unique
#388 → #297 evidence link). No production deployment or testnet transaction is claimed.

| Issue | Fixing PR | Merged into main | Regression evidence recorded at merge |
|---|---|---|---|
| #229 | [#303](https://github.com/humoge7502/q-trust/pull/303) | `cebef4e` (2026-12-28) | backend/tests/qt47-durable-writes.test.ts |
| #231 | [#316](https://github.com/humoge7502/q-trust/pull/316) | `0289829` (2026-12-28) | backend/tests/qt51-cross-tenant-project.test.ts, backend/vitest.config.ts |
| #232 | [#319](https://github.com/humoge7502/q-trust/pull/319) | `0d6f6fd` (2026-12-28) | backend/tests/qt50-session-issuer-rotation.test.ts |
| #233 | [#318](https://github.com/humoge7502/q-trust/pull/318) | `808db7e` (2026-12-27) | backend/tests/qt49-last-owner-invariant.test.ts |
| #234 | [#329](https://github.com/humoge7502/q-trust/pull/329) | `f7c5229` (2026-12-28) | PR #329: real viem-decoded CBOMRegistered uint256 event, transport-mocked subscriber delivery with HMAC, nested BigInt serializer tests, dispatch-failure log test. |
| #236 | [#322](https://github.com/humoge7502/q-trust/pull/322) | `8e38e03` (2026-12-28) | backend/tests/org-scoped-relay.test.ts, backend/tests/qt52-membership-revalidation.test.ts |
| #237 | [#352](https://github.com/humoge7502/q-trust/pull/352) | `f24be68` (2026-12-28) | `backend/tests/indexer.test.ts` (8 tests): four id-only events route to resolved owners, direct/id-only resolver coverage includes missing/empty ids, unresolved ownership emits zero fan-outs and lag stays 0. |
| #239 | [#418](https://github.com/humoge7502/q-trust/pull/418) | `21eaec96` (2026-12-30) | QT-57 integrated in #418 at final head `48f6dfd`; `backend/tests/qt57-reorg-reconstruction.test.ts`; focused real-PG 10 files / 85 tests and full backend with ephemeral PG16 103 files / 967 tests passed; former #392 closed-superseded. |
| #241 | [#418](https://github.com/humoge7502/q-trust/pull/418) | `21eaec96` (2026-12-30) | QT-58 integrated in #418 at final head `48f6dfd`; `backend/tests/qt58-indexer-leader.test.ts`, `backend/tests/qt58-indexer-restricted-role.test.ts`; focused real-PG 10 files / 85 tests and full backend with ephemeral PG16 103 files / 967 tests passed; former #385 closed-superseded. |
| #243 | [#362](https://github.com/humoge7502/q-trust/pull/362) | `b0a08ea` (2026-12-28) | backend/tests/qt62-dependency-parser-bounds.test.ts (5 tests: service limits, normal Maven/Gemfile/lock parsing, 1 MiB malformed POM <1s, malformed shapes); negative check base fails 2/5 with 16.5s POM; suite 721 passed/2 skipped; tsc 0. |
| #244 | [#389](https://github.com/humoge7502/q-trust/pull/389) | `387c63f7` (2026-12-30) | PR #389 final head `5fa8fc55`, review=APPROVED; focused evidence suites 4 files / 23 passed / 1 skipped, real-PG migration/restricted-role 3/3, tsc clean; final-head CI 42 success / 3 skipped / 0 failed / 1 neutral. Migration 016 owns evidence org_id/quota DDL; JSONL lifetime quota regression. |
| #248 | [#336](https://github.com/humoge7502/q-trust/pull/336) | `715486c` (2026-12-28) | PR #336: 12 route tests cover RPC outages on all four endpoints, freshness failure, not-found reverts, successful as_of_block responses, authoritative accredited:false and block pinning. |
| #249 | [#344](https://github.com/humoge7502/q-trust/pull/344) | `efb31c9` (2026-12-29) | backend/tests/certification-fixture.test.ts, certification-structure.test.ts, certification.test.ts, certify-routes.test.ts, qt107-certification-evidence-coverage.test.ts; sdk/tests/fixtures/certification_bundle.json updated. PR #344 review=APPROVED; CI at `db6482a`: 43 pass / 4 skip / 0 fail / 0 pending. |
| #250 | [#356](https://github.com/humoge7502/q-trust/pull/356) | `9fecbcb` (2026-12-28) | `backend/tests/qt71-kms-version-bounds.test.ts` (3 tests) plus cto-kms/per-tenant-kms/security-hardening: 18 passed; typecheck/build passed; lint 0 errors (11 pre-existing warnings). |
| #251 | [#341](https://github.com/humoge7502/q-trust/pull/341) | `13cdae8` (2026-12-28) | tests/qt68-error-sanitization.test.ts (7) + tests/qt68-sentry-redaction.test.ts (2), including bare key=binding credentials and peppers in messages/stacks/logs/4xx; tsc 0; PR #341 CI pending after review fix. |
| #252 | [#347](https://github.com/humoge7502/q-trust/pull/347) | `fa42058` (2026-12-27) | backend/tests/qt70-host-principals.test.ts (6 tests); issue #252 closed by the merge. |
| #258 | [#364](https://github.com/humoge7502/q-trust/pull/364) | `2d348ca` (2026-12-28) | backend/tests/qt76-runtime-config.test.ts (4 tests: valid values, malformed numeric/provider/mainnet values, RPC URL/https validation, production buildServer boot rejection); negative check reverting server.ts fails 1/4; suite 720 passed/2 skipped; tsc 0. |
| #259 | [#357](https://github.com/humoge7502/q-trust/pull/357) | `69309d5` (2026-12-28) | backend/tests/qt79-secure-json-parser.test.ts (7 tests: parseJsonBody unit, retention rules, small-app raw/unsafe JSON, real-server no-rawBody + unsafe JSON 400, whitespace-signed Stripe webhook activates pro); negative check base server fails 2/7; suite 713 passed/2 skipped; tsc 0. |
| #260 | [#350](https://github.com/humoge7502/q-trust/pull/350) | `c132bd6` (2026-12-28) | backend/tests/qt78-graceful-shutdown.test.ts (4: order, re-entrancy, cleanup failure, timeout); negative check base fails all 4; suite 691 passed/2 skipped; tsc 0. |
| #261 | [#349](https://github.com/humoge7502/q-trust/pull/349) | `647db12` (2026-12-28) | backend/tests/qt77-liveness-readiness.test.ts; liveness/readiness split and container probe wiring. |
| #263 | [#374](https://github.com/humoge7502/q-trust/pull/374) | `17e8e77` (2026-12-28) | PR #374 evidence: qt81-compute-route-policy 22 tests; backend 83 files / 784 passed / 2 skipped; frontend 48 files / 380 passed; typecheck/lint/build/audit passed. |
| #264 | [#353](https://github.com/humoge7502/q-trust/pull/353) | `954a671` (2026-12-28) | backend/tests/qt82-subprocess-env.test.ts (2) + qt82-subprocess-safety.test.ts (5, including daemon/one-shot timeout and oversized output) + tests/gpu.test.ts (21): 28 passed; full backend 67 files, 694 passed, 2 skipped; tsc 0. |
| #266 | [#418](https://github.com/humoge7502/q-trust/pull/418) | `21eaec96` (2026-12-30) | QT-84 integrated in #418 at final head `48f6dfd`; `backend/tests/qt84-indexer-migration.test.ts`; focused real-PG 10 files / 85 tests and full backend with ephemeral PG16 103 files / 967 tests passed; former #398 closed-superseded. |
| #267 | [#338](https://github.com/humoge7502/q-trust/pull/338) | `2cd74c7` (2026-12-28) | tests/qt87-login-enumeration-throttle.test.ts (7 tests), including deterministic slot-bound and 12-request concurrent burst regressions for known/unknown accounts; full suite 692 passed / 2 skipped; tsc passed. |
| #269 | [#377](https://github.com/humoge7502/q-trust/pull/377) | `aae0c28` (2026-12-30) | backend/tests/qt85-migration-runner.test.ts (10 tests; real PostgreSQL coverage), `backend/scripts/copy-db-assets.mjs`, and the versioned migration runner. |
| #270 | [#337](https://github.com/humoge7502/q-trust/pull/337) | `26dbc43` (2026-12-27) | tests/qt88-asset-update-validation.test.ts (6 tests): valid fields, unknown fields, out-of-range/types, null keySize, create rejects and persisted state unchanged; full suite 691 passed / 2 skipped; tsc passed. |
| #272 | [#375](https://github.com/humoge7502/q-trust/pull/375) | `c3a63db` (2026-12-28) | backend/tests/vc.test.ts (20 tests, 5 new: context/proof format, protected id, legacy policy, proof metadata/context rejection, depth cap) passed; full backend suite 81 files, 762 passed, 2 skipped; tsc 0; SDK pytest collection unavailable on host due missing optional web3 package, but py_compile and isolated VCIssuer check passed. |
| #275 | [#332](https://github.com/humoge7502/q-trust/pull/332) | `e6c662f` (2026-12-27) | backend/tests/multi-engine-scan-isolation.test.ts (6 tests): temp output isolation, default cwd refusal, explicit in-tree refusal, external output success, symlinked target refusal; full suite 691 passed / 2 skipped; tsc passed. |
| #276 | [#345](https://github.com/humoge7502/q-trust/pull/345) | `c035100` (2026-12-29) | backend/tests/qt92-repo-tree-digest.test.ts (8 tests) and repo-scan.test.ts (12 passed) recorded in the tracker; PR #345 review=APPROVED; CI at `b5c3bec`: 61 pass / 6 skip / 0 fail / 19 cancelled / 0 pending (cancelled contexts were superseded runs, not failures). |
| #277 | [#342](https://github.com/humoge7502/q-trust/pull/342) | `1d5e725` (2026-12-27) | Docker base/runtime builds succeeded; smoke: non-root qtrust, wget absent, curl present, inspector imports, /health 200; /ready 503 deps not_configured. |
| #279 | [#330](https://github.com/humoge7502/q-trust/pull/330) | `109aaf0` (2026-12-27) | backend/tests/production-enterprise.test.ts |
| #280 | [#334](https://github.com/humoge7502/q-trust/pull/334) | `167f533` (2026-12-28) | tests/operator-session-bounds.test.ts, qt04-rate-limit.test.ts, qt97-session-rate-limit-lookup.test.ts (21 tests across 3 files): mapping, no-lookup malformed keys, budget, cache/expiry, storage failure with minted token, eviction; full suite 692 passed / 2 skipped; tsc passed. |
| #282 | [#371](https://github.com/humoge7502/q-trust/pull/371) | `22c4a0b` (2026-12-28) | backend/tests/qt103-webhook-redis-durability.test.ts; subscription durability across Redis outage. |
| #284 | [#418](https://github.com/humoge7502/q-trust/pull/418) | `21eaec96` (2026-12-30) | QT-102 integrated in #418 at final head `48f6dfd`; `backend/tests/qt102-indexer-readiness.test.ts`; focused real-PG 10 files / 85 tests and full backend with ephemeral PG16 103 files / 967 tests passed; former #369/#415 closed-superseded. |
| #285 | [#365](https://github.com/humoge7502/q-trust/pull/365) | `3317864` (2026-12-28) | backend/tests/qt101-billing-entitlements.test.ts (7 tests: monthly/annual/expired/canceled, past_due grace, future/invalid/inactive periods, free plan, quota/summary, Stripe renewal, provider status transitions); billing-provider tests 8; full backend 74 files, 724 passed, 2 skipped; tsc 0. |
| #286 | [#344](https://github.com/humoge7502/q-trust/pull/344) | `efb31c9` (2026-12-29) | backend/tests/qt107-certification-evidence-coverage.test.ts covers truncated/complete/altered coverage plus invalid counts across every stream; stacked QT-107 fix merged through #344; PR #344 review=APPROVED; CI at `db6482a`: 43 pass / 4 skip / 0 fail / 0 pending. |
| #287 | [#366](https://github.com/humoge7502/q-trust/pull/366) | `862acea` (2026-12-28) | backend/tests/qt106-certification-anchor-lifecycle.test.ts (3 mocked-getBlock tests: verified/ACTIVE, mismatch, unavailable); negative check base returns ACTIVE fails 2/3; backend+frontend tsc 0; local full suite load timeouts noted, affected tests pass individually (maxWorkers run 726 passed/8 skipped 74/75 before a hook timeout); CI authoritative. |
| #288 | [#339](https://github.com/humoge7502/q-trust/pull/339) | `b4e2c51` (2026-12-28) | tests/qt104-scan-history-tenant-retention.test.ts (5 tests) + scan-history-store (7 pass/1 skip); negative check 3/5 fail on base; suite 690; tsc 0. |
| #290 | [#328](https://github.com/humoge7502/q-trust/pull/328) | `0e64c81` (2026-12-27) | backend/tests/risk-roadmap.test.ts |
| #296 | [#297](https://github.com/humoge7502/q-trust/pull/297) | `739b54b` (2026-12-28) | inspector/tests/schemas/bom-1.7.schema.json, inspector/tests/schemas/cryptography-defs.schema.json, inspector/tests/test_cyclonedx_conformance.py. Unique evidence retained from closed duplicate #388: [PR #297 revert-test evidence comment](https://github.com/humoge7502/q-trust/pull/297#issuecomment-8116800747) (revert-proven CBOM key-size precedence and vendored-model parity tests; commits `a138c7c`, `54aff98`; inspector suite at that checkpoint 375 collected, 0 failed, 13 skipped). |
| #301 | [#302](https://github.com/humoge7502/q-trust/pull/302) | `3ad7394` (2026-12-27) | No test file listed in the linked PR diff; verify acceptance before merge. |
| #317 | [#331](https://github.com/humoge7502/q-trust/pull/331) | `68482d4` (2026-12-28) | PR #331: test-harness environment assertion; combined listener suites ran with zero 'Server listening' lines; full suite repeated twice. |
