# Master PR Remediation Audit

Checkpoint: **2026-12-29 20:40 UTC** (session start snapshot 2026-12-29 15:35 UTC)
Repository: `humoge7502/q-trust`
Default/base branch for all entries: `main` (main moved to `0fe96650` during the session)
Refresh command:

```text
gh pr list --state open --repo humoge7502/q-trust --limit 100   --json number,title,headRefName,baseRefName,reviewDecision,mergeable,mergeStateStatus,updatedAt
python .audit-tmp/fetch-live-prs.py   # GraphQL: reviews + reviewThreads(isResolved)
```

## Scope and method

Every open PR was inspected for review threads via GraphQL (`reviewThreads(isResolved)`), not only
PR descriptions. At session start there were **37 open PRs** and **71 unresolved review threads**
across **11 PRs** (all from CodeRabbit: 29 Major, 42 Minor).
Every unresolved thread was triaged, fixed or verified, replied to with the fixing commit and the
verification actually run, and resolved. No reviewer thread was resolved without a reply; no
reviewer request was dismissed as invalid.

At this checkpoint: **34 open PRs**, **0 unresolved review threads**.
Merged during the session by the owner (not by this agent): #403, #406, #394, #371, #333, #405.
Dependabot opened follow-up PRs (#407–#410) after #405 enabled coverage; they are routine
Dependabot version updates and were not reviewed here.

## Session fix summary

| PR | Branch | Fix commit / head | Threads fixed | Summary | Verification (actually run) | State |
|---:|---|---|---:|---|---|---|
| [#333](https://github.com/humoge7502/q-trust/pull/333) | `docs/master-remediation-tracker` | `a0bb12b` | 3 | Added Merged-fix evidence index covering all 31 CI_VERIFIED rows to TEST_EVIDENCE.md; corrected QT-67 commit hash; rewrote resume checklist around PR_OPEN rows and existing PRs. | docs-only; git diff --check clean | Merged by owner during session |
| [#354](https://github.com/humoge7502/q-trust/pull/354) | `fix/qt56-webhook-outbox` | `61d8d0d` | 7 | Migration 015 mounted in Compose + owner-run procedure documented; outbox stop barrier and bounded active attempt fit shutdown; delivery deadline aborts DNS/request; retryable failure continues cycle; dead-letter gauge reloaded each cycle; subscriptions require a non-empty secret in every env; gitleaks finding fixed by value-scoped allowlist + runtime-composed fixture. | typecheck clean; 9 files/62 pass, 5 PG-gated skipped; eslint 0; CI at 2f731b1: 42 SUCCESS, 3 SKIPPED, 0 failing incl. Secret Scanning (gitleaks) | Open — fixed, CI green, awaiting re-review |
| [#369](https://github.com/humoge7502/q-trust/pull/369) | `fix/qt102-indexer-readiness` | `e1fa3b5` | 3 | Resolved by a concurrent worker during the same window: full stream coverage required before certifying readiness, deployment-block recovery for partial/reorged cursors, cache-free head reads. | see PR #369 CI (worker evidence) | Open — resolved by concurrent worker |
| [#377](https://github.com/humoge7502/q-trust/pull/377) | `fix/qt85-migration-runner` | `b6994c4` | 4 | Resolved by a concurrent worker during the same window: runtime-owned table shape validation, Compose bootstrap credential separation, migration/API URL alignment, deployment guide corrected. | see PR #377 CI (worker evidence) | Open — resolved by concurrent worker |
| [#386](https://github.com/humoge7502/q-trust/pull/386) | `fix/qt69-relayer-budget-nonce` | `20d64b7` | 14 | Relayer budget reservation retained through receipt reconciliation; receipt-query failures stay pending and preserve the tx hash; pending signer-nonce claims tracked across all four signed helpers; time-scored Redis spend ledger v2 with tx-hash identity and default-scope normalisation; lease renewal deadlines, bounded Redis command waits, timed-out waiter removal, post-prep submission fence; Redis URL fallback and .env per-org cap. | typecheck pass; eslint 0; 6 files/58 targeted tests pass; redis-url 3 tests pass; 11 related files/76 tests pass; full suite caveat: 2 env/hook failures resolved individually | Open — fixed, awaiting re-review |
| [#387](https://github.com/humoge7502/q-trust/pull/387) | `fix/qt61-compute-offload` | `c0488da` | 3 | Seat quota and email uniqueness re-checked after async password hashing (concurrent register/invite races); PQC benchmark cache key distinguishes omitted message from empty string. | typecheck pass; 2 files/13 tests pass; 12 related files/56 tests pass; eslint clean | Open — fixed, awaiting re-review |
| [#389](https://github.com/humoge7502/q-trust/pull/389) | `fix/qt60-bounded-evidence` | `8d4a19b` | 5 | Cached verification reports retained chain length on failure; JSONL global cap checks next chain index; rolling daily quota independent of retained window and persisted; store-owned append timestamp for daily accounting; options.orgId ownership persisted and restored. | typecheck 0; 9 files/69 pass, 2 skipped (+1 PG file skipped); eslint 0; full suite 899 pass/3 skip/1 unrelated env failure | Open — fixed, awaiting re-review |
| [#393](https://github.com/humoge7502/q-trust/pull/393) | `fix/qt83-webhook-hardening` | `69599e7` | 8 | Migrate id-bearing plaintext fallback secrets; per-org serialization of subscription read-plan-write; distinct event membership counting; overall verification deadline starting before DNS with request destruction; destroy responses on early returns; legacy v1/v2 outbox decrypt gated by env flag; decrypt failures retained/dead-lettered, never delivered unsigned; migration counts only enc.v3 with configured key. | typecheck pass; eslint pass; 10 files/96 tests pass; full suite 1 unrelated evidence-ledger env failure | Open — fixed, awaiting re-review |
| [#394](https://github.com/humoge7502/q-trust/pull/394) | `docs/pr-remediation-reports` | `cf0ea52` | 1 | Verified the remaining pepper-rotation guidance thread was already corrected in cf0ea52 (current lookup accepts only current pepper; rotation requires dual-read/rehash or key reissue) and resolved it; the other 7 threads were already fixed/outdated after duplicate-report cleanup. | docs-only; verified in docs/engineering/QUALITY_GATES.md at merged head 53b55ae | Merged by owner during session |
| [#397](https://github.com/humoge7502/q-trust/pull/397) | `fix/qt86-enterprise-lifecycle` | `652bd9c` | 12 | Authority-outage vs revoked-membership (503 + logging); authoritative email-verification state; email-delivery prerequisite documented; HTTPS email webhook guard; dashboard org-selection 409 retry and invite delivery warning; login/reset race refresh 401; uniform recovery expiry; trimmed invitation name validation; expiry-aware consumed invitations; lifecycle/flush serialization; seat quota re-check at acceptance. | typecheck pass; eslint pass; 13 backend files/66 tests pass; frontend dashboard 3 tests + tsc pass; qt86-lifecycle-pg 6/6 pass against disposable postgres:16-alpine (port 55433) | Open — fixed, CI follow-up pushed (652bd9c), awaiting re-review |
| [#405](https://github.com/humoge7502/q-trust/pull/405) | `chore/dependabot-coverage` | `3b6bb88` | 4 | GitHub Actions entry covers nested composite actions; docker-compose ecosystem added for root Compose manifests (5 ecosystems, 20 manifests); YAML-subset parser handles trailing comments and flow sequences and rejects flow mappings; schedule test requires distinct Mon-Thu days. | python tests/test_dependabot_coverage.py -> 11 tests passed; git diff --check clean; docs updated | Merged by owner during session (includes 3b6bb88) |

## Open PR inventory at checkpoint (34 open)

| PR | Title | Head | Review decision | Mergeable | Unresolved/threads | Checks (sampled) | Status |
|---:|---|---|---|---|---:|---|---|
| [#321](https://github.com/humoge7502/q-trust/pull/321) | fix(backend): canonicalize audit metadata so the hash chain survives JSONB (QT-53) | `fix/qt53-audit-chain` @ `efa7dce` | CHANGES_REQUESTED | MERGEABLE | 0/4 | 44 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#340](https://github.com/humoge7502/q-trust/pull/340) | fix(backend): make scan-history appends idempotent per operation (QT-105) | `fix/qt105-scan-history-idempotency` @ `835f737` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 44 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#343](https://github.com/humoge7502/q-trust/pull/343) | fix(backend): persist security events durably for refused credentials (QT-91) | `fix/qt91-durable-security-events` @ `004bc9a` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 44 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#346](https://github.com/humoge7502/q-trust/pull/346) | fix(backend): separate purpose peppers and stop caching plaintext credentials (QT-90) | `fix/qt90-separate-secrets` @ `f892d39` | CHANGES_REQUESTED | MERGEABLE | 0/11 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#354](https://github.com/humoge7502/q-trust/pull/354) | fix(backend): make webhook outbox leased, fresh and signed (QT-56) | `fix/qt56-webhook-outbox` @ `2f731b1` | CHANGES_REQUESTED | MERGEABLE | 0/7 | 46 checks: 0 failing, 0 pending | Open — fixed, CI green, awaiting re-review |
| [#355](https://github.com/humoge7502/q-trust/pull/355) | fix(backend): guard and meter hosted scanner proxy before forwarding (QT-80) | `fix/qt80-hosted-scanner-proxy` @ `dbd5c97` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#358](https://github.com/humoge7502/q-trust/pull/358) | fix(backend): validate contract addresses and RPC chain identity (QT-74) | `fix/qt74-contract-rpc-validation` @ `026228a` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#360](https://github.com/humoge7502/q-trust/pull/360) | fix(backend): bind access tokens to refresh families (QT-108) | `fix/qt108-session-family` @ `ae68daf` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#363](https://github.com/humoge7502/q-trust/pull/363) | fix(backend): enforce tenant API-key scopes, expiry and quotas (QT-72) | `fix/qt72-tenant-key-scopes` @ `004685b` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 42 checks: 0 failing, 37 pending | Open — awaiting owner review/merge |
| [#368](https://github.com/humoge7502/q-trust/pull/368) | fix(backend): require explicit local development opt-in (QT-63) | `fix/qt63-explicit-local-dev-mode` @ `4f1568d` | CHANGES_REQUESTED | MERGEABLE | 0/11 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#369](https://github.com/humoge7502/q-trust/pull/369) | fix(backend): gate indexer fallback on readiness and surface RPC failures (QT-102) | `fix/qt102-indexer-readiness` @ `1d80e22` | REVIEW_REQUIRED | MERGEABLE | 0/5 | 46 checks: 0 failing, 0 pending | Open — resolved by concurrent worker |
| [#370](https://github.com/humoge7502/q-trust/pull/370) | fix(backend): make rate limiting identity-aware and fail closed (QT-73) | `fix/qt73-rate-limit-identity` @ `127a9f1` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#373](https://github.com/humoge7502/q-trust/pull/373) | fix(backend): enforce tenant isolation in normalized hydration (QT-98) | `fix/qt98-normalized-hydration` @ `c4a47a8` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 4 checks: 0 failing, 3 pending | Open — awaiting owner review/merge |
| [#376](https://github.com/humoge7502/q-trust/pull/376) | fix(backend): make checkout idempotent and reconcile provider subscriptions (QT-99) | `fix/qt99-checkout-idempotency` @ `31c2e75` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#377](https://github.com/humoge7502/q-trust/pull/377) | fix(backend): add versioned boot-time Postgres migration runner (QT-85) | `fix/qt85-migration-runner` @ `2732267` | CHANGES_REQUESTED | MERGEABLE | 0/11 | 43 checks: 0 failing, 28 pending | Open — resolved by concurrent worker |
| [#378](https://github.com/humoge7502/q-trust/pull/378) | fix(backend): schedule evidence anchoring and verify historical anchors (QT-59) | `fix/qt59-evidence-anchor` @ `39195ab` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 44 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#379](https://github.com/humoge7502/q-trust/pull/379) | fix(backend): bound RPC read fan-out and expose index freshness (QT-75) | `fix/qt75-rpc-read-freshness` @ `da55804` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 4 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#381](https://github.com/humoge7502/q-trust/pull/381) | fix(backend): isolate tenant KMS keys and persist wrapped rotation state (QT-64) | `fix/qt64-kms-key-isolation` @ `2f08b01` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#382](https://github.com/humoge7502/q-trust/pull/382) | fix(backend): commit billing webhook inbox atomically (QT-100) | `fix/qt100-atomic-billing-events` @ `39eb8c5` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#385](https://github.com/humoge7502/q-trust/pull/385) | fix(backend): add leased indexer failover and cluster readiness (QT-58) | `fix/qt58-indexer-leader-failover` @ `9f02402` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 44 checks: 0 failing, 20 pending | Open — awaiting owner review/merge |
| [#386](https://github.com/humoge7502/q-trust/pull/386) | fix(backend): bound relayer queue and reconcile spend (QT-69) | `fix/qt69-relayer-budget-nonce` @ `20d64b7` | CHANGES_REQUESTED | MERGEABLE | 0/14 | 46 checks: 0 failing, 0 pending | Open — fixed, awaiting re-review |
| [#387](https://github.com/humoge7502/q-trust/pull/387) | fix(backend): move CPU-intensive PQC and auth work off the event loop (QT-61) | `fix/qt61-compute-offload` @ `6a30229` | CHANGES_REQUESTED | MERGEABLE | 0/3 | 44 checks: 0 failing, 0 pending | Open — fixed, awaiting re-review |
| [#389](https://github.com/humoge7502/q-trust/pull/389) | fix(backend): bound evidence payloads, quotas and verification (QT-60) | `fix/qt60-bounded-evidence` @ `f95244e` | CHANGES_REQUESTED | MERGEABLE | 0/5 | 43 checks: 0 failing, 38 pending | Open — fixed, awaiting re-review |
| [#392](https://github.com/humoge7502/q-trust/pull/392) | fix(backend): reconstruct canonical read-model rows after reorgs (QT-57) | `fix/qt57-reorg-reconstruction` @ `72abcb0` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#393](https://github.com/humoge7502/q-trust/pull/393) | fix(security): harden webhook secrets, destinations, and per-org storage (QT-83) | `fix/qt83-webhook-hardening` @ `d0f3b8a` | CHANGES_REQUESTED | MERGEABLE | 0/9 | 45 checks: 0 failing, 0 pending | Open — fixed, awaiting re-review |
| [#395](https://github.com/humoge7502/q-trust/pull/395) | chore(backend): enable type-aware lint and OpenAPI drift validation (QT-93) | `fix/qt93-tooling` @ `28daa98` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 46 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#397](https://github.com/humoge7502/q-trust/pull/397) | fix(backend): complete enterprise invitation and account recovery lifecycle (QT-86) | `fix/qt86-enterprise-lifecycle` @ `652bd9c` | CHANGES_REQUESTED | MERGEABLE | 0/18 | 42 checks: 0 failing, 38 pending | Open — fixed, CI follow-up pushed (652bd9c), awaiting re-review |
| [#398](https://github.com/humoge7502/q-trust/pull/398) | fix(indexer): dead-letter poison events and bound confirmations/fan-out (QT-84) | `fix/qt84-indexer-resilience` @ `d243419` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 47 checks: 0 failing, 6 pending | Open — awaiting owner review/merge |
| [#399](https://github.com/humoge7502/q-trust/pull/399) | fix(billing): reconcile Stripe lifecycle and secure internal webhooks (QT-65) | `fix/qt65-stripe-lifecycle-clean` @ `a760059` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 45 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#402](https://github.com/humoge7502/q-trust/pull/402) | fix(backend): bound tenant persistence work (QT-48) | `fix/qt48-bounded-persistence-clean` @ `1877e6f` | CHANGES_REQUESTED | MERGEABLE | 0/0 | 44 checks: 0 failing, 0 pending | Open — awaiting owner review/merge |
| [#407](https://github.com/humoge7502/q-trust/pull/407) | chore(deps): bump pyopenssl in /deploy/demo-estate | `dependabot/pip/deploy/demo-estate/pip-b18323b6f8` @ `b5135c7` | REVIEW_REQUIRED | MERGEABLE | 0/0 | 45 checks: 0 failing, 1 pending | Open — awaiting owner review/merge |
| [#408](https://github.com/humoge7502/q-trust/pull/408) | chore(deps): bump actions/setup-python in /.github/actions/qtrust-scan | `dependabot/github_actions/dot-github/actions/qtrust-scan/github_actions-d0298dfe13` @ `1b11c0b` | REVIEW_REQUIRED | MERGEABLE | 0/0 | 45 checks: 0 failing, 13 pending | Open — awaiting owner review/merge |
| [#409](https://github.com/humoge7502/q-trust/pull/409) | chore(deps): bump @fastify/rate-limit in /backend | `dependabot/npm_and_yarn/backend/npm_and_yarn-d2052b69e4` @ `32f29df` | REVIEW_REQUIRED | MERGEABLE | 0/0 | 45 checks: 0 failing, 9 pending | Open — awaiting owner review/merge |
| [#410](https://github.com/humoge7502/q-trust/pull/410) | chore(deps): bump prom/alertmanager from v0.27.0 to v0.35.1 in the docker-compose-minor-patch group | `dependabot/docker_compose/docker-compose-minor-patch-cec2a42e1a` @ `02f7163` | REVIEW_REQUIRED | MERGEABLE | 0/0 | 44 checks: 0 failing, 13 pending | Open — awaiting owner review/merge |

## Per-thread dispositions (threads unresolved at session start)

| PR | Reviewer | File:line | Requested change | Severity | Status | Fix commit | Remaining blocker |
|---:|---|---|---|---|---|---|---|
| 333 | coderabbitai | `reports/remediation/EXECUTION_LOG.md:53` | Correct the QT-67 commit ID. | Minor | Fixed / Verified (this session; PR merged) | `a0bb12b` | None |
| 333 | coderabbitai | `reports/remediation/EXECUTION_LOG.md:80` | Update the resume checklist for the current tracker. | Minor | Fixed / Verified (this session; PR merged) | `a0bb12b` | None |
| 333 | coderabbitai | `reports/remediation/MASTER_REMEDIATION_TRACKER.md:12` | Record the evidence required by `CI_VERIFIED`. | Minor | Fixed / Verified (this session; PR merged) | `a0bb12b` | None |
| 354 | coderabbitai | `backend/src/db/migrations/015_webhook_outbox_leases.sql:11` | Include migration 015 in the deployment procedure. | Major | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 354 | coderabbitai | `backend/src/server.ts:505` | Stop claiming work during shutdown and fit the active attempt within its deadline. | Minor | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 354 | coderabbitai | `backend/src/services/webhook.ts:372` | Cancel the delivery when the deadline expires. | Minor | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 354 | coderabbitai | `backend/src/services/webhook.ts:462` | Continue processing unrelated rows after a retryable failure. | Minor | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 354 | coderabbitai | `backend/src/services/webhook.ts:465` | Refresh the gauge without requiring a new dead letter. | Minor | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 354 | coderabbitai | `backend/src/services/webhook.ts:554` | Reject subscriptions that cannot receive deliveries. | Minor | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 354 | coderabbitai | `backend/src/services/webhook.ts:563` | A delivery that starts during shutdown restarts the outbox worker. | Minor | Fixed / Verified (this session) | `61d8d0d` | Owner re-review and merge |
| 369 | coderabbitai | `backend/src/services/indexer.ts:643` | Do not certify initial scan completion from a suffix scan. | Major | Resolved by concurrent worker (same window) | `e1fa3b5` | Owner re-review and merge |
| 369 | coderabbitai | `backend/src/services/indexer.ts:888` | Disable block-number caching for the freshness check. | Minor | Resolved by concurrent worker (same window) | `e1fa3b5` | Owner re-review and merge |
| 369 | coderabbitai | `backend/src/services/verify.ts:499` | Keep input-validation failures separate from RPC failures. | Minor | Resolved by concurrent worker (same window) | `e1fa3b5` | Owner re-review and merge |
| 377 | coderabbitai | `backend/src/db/migrate.ts:98` | Validate runtime-owned shapes rather than exempting all their drift. | Minor | Resolved by concurrent worker (same window) | `b6994c4` | Owner re-review and merge |
| 377 | coderabbitai | `docker-compose.yml:38` | Remove the bootstrap credential from the API connection URL. | Major | Resolved by concurrent worker (same window) | `b6994c4` | Owner re-review and merge |
| 377 | coderabbitai | `docker-compose.yml:74` | Align the API database selection with the migration fallback. | Major | Resolved by concurrent worker (same window) | `b6994c4` | Owner re-review and merge |
| 377 | coderabbitai | `docs/production/DEPLOYMENT_GUIDE.md:76` | Do not tell operators that setting `QTRUST_PG_URL` separates credentials. | Major | Resolved by concurrent worker (same window) | `b6994c4` | Owner re-review and merge |
| 386 | coderabbitai | `backend/.env.example:41` | Include the required per-org threshold in the backend example. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/routes/write.ts:27` | Derive the budget scope from the authenticated organization, not its declared alias. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/attestation.ts:108` | Keep the budget reservation until receipt spend is recorded. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/attestation.ts:186` | Keep reconciliation pending after receipt-query failures. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/attestation.ts:205` | Preserve the transaction hash for non-timeout receipt-query failures. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/attestation.ts:574` | Keep a pending signer-nonce claim outside the EOA queue. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-guard.ts:104` | The shared spend ledger keeps only the newest 1,000 entries, so hydrated 24-hour totals can undercount spend. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-guard.ts:192` | Use transaction identity when deduplicating receipt spend. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-guard.ts:248` | Normalize the default scope across recording and checking. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-queue.ts:159` | Reject renewal replies that arrive after their lease validity has elapsed. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-queue.ts:253` | Remove timed-out waiters from the retained queue structure. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-queue.ts:277` | Fence ownership at submission, after asynchronous transaction preparation. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/relayer-queue.ts:320` | Bound Redis command waits, including lease cleanup. | Major | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 386 | coderabbitai | `backend/src/services/runtime-config.ts:93` | Use the same Redis URL selection rule at startup and runtime. | Minor | Fixed / Verified (this session) | `20d64b7` | Owner re-review and merge |
| 387 | coderabbitai | `backend/src/routes/enterprise.ts:439` | Recheck or reserve the seat across password hashing. | Major | Fixed / Verified (this session) | `c0488da` | Owner re-review and merge |
| 387 | coderabbitai | `backend/src/services/billing.ts:346` | Recheck email uniqueness after hashing, before creating the organization. | Major | Fixed / Verified (this session) | `c0488da` | Owner re-review and merge |
| 387 | coderabbitai | `backend/src/services/pqc-worker-pool.ts:324` | Use different cache keys for omitted and empty messages. | Minor | Fixed / Verified (this session) | `c0488da` | Owner re-review and merge |
| 389 | coderabbitai | `backend/src/services/evidence-store.ts:321` | Preserve the retained chain length when verification fails. | Minor | Fixed / Verified (this session) | `8d4a19b` | Owner re-review and merge |
| 389 | coderabbitai | `backend/src/services/evidence-store.ts:906` | Enforce the global cap against the next chain index. | Major | Fixed / Verified (this session) | `8d4a19b` | Owner re-review and merge |
| 389 | coderabbitai | `backend/src/services/evidence-store.ts:913` | Keep rolling daily usage independent of retained entries. | Minor | Fixed / Verified (this session) | `8d4a19b` | Owner re-review and merge |
| 389 | coderabbitai | `backend/src/services/evidence-store.ts:922` | Use a store-owned append timestamp for daily accounting. | Minor | Fixed / Verified (this session) | `8d4a19b` | Owner re-review and merge |
| 389 | coderabbitai | `backend/src/services/evidence-store.ts:939` | Persist ownership supplied through `options.orgId`. | Minor | Fixed / Verified (this session) | `8d4a19b` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/routes/webhooks.ts:266` | Provide a migration for identified plaintext fallback records. | Minor | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/routes/webhooks.ts:419` | Serialize the organisation’s complete read–plan–write operation. | Major | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/routes/webhooks.ts:504` | Count distinct removed event memberships. | Minor | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/services/webhook.ts:217` | Enforce an overall verification deadline. | Major | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/services/webhook.ts:229` | Close responses when verification returns early. | Minor | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/services/webhook.ts:490` | Restrict legacy outbox decryption to a controlled migration period. | Major | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/services/webhook.ts:498` | Do not deliver unsigned when a stored secret fails to decrypt. | Major | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 393 | coderabbitai | `backend/src/services/webhook.ts:568` | Count only rows that receive identity-bound ciphertext as migrated. | Minor | Fixed / Verified (this session) | `69599e7` | Owner re-review and merge |
| 394 | coderabbitai | `reports/pr-remediation/config-gap-report.md:None` | Require migration 014 before deploying `#360`. | Major | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `reports/pr-remediation/config-gap-report.md:None` | Correct the Compose service list. | Minor | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `reports/pr-remediation/MASTER_PR_AUDIT.md:None` | Correct the status of the listed earlier PRs. | Minor | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `reports/pr-remediation/REGRESSION_PREVENTION.md:None` | Update the remaining-risk inventory. | Minor | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `reports/pr-remediation/reviewed-comments.md:None` | Update the pending-remediation list. | Minor | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `reports/pr-remediation/reviewed-comments.md:None` | Qualify the verified-pool claim. | Minor | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `reports/pr-remediation/MASTER_PR_AUDIT.md:None` | Mark the partial-cursor recovery path as unverified, and fix the defect it hides. | Major | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 394 | coderabbitai | `docs/engineering/QUALITY_GATES.md:None` | Do not prescribe an unsupported pepper rotation. | Major | Fixed / Verified (already fixed in cf0ea52; resolved this session) | `cf0ea52` | None |
| 397 | coderabbitai | `backend/src/middleware/rbac.ts:155` | Distinguish an authority outage from revoked membership. | Minor | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/middleware/rbac.ts:200` | Use authoritative email-verification state for this check. | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/routes/billing.ts:117` | Add the email-delivery prerequisite to the rollout. | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/routes/enterprise.ts:81` | Sensitive Data Exposure | Minor | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/routes/enterprise.ts:210` | Add organization selection to the dashboard sign-in flow. | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/routes/enterprise.ts:227` | Broken Authentication | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/routes/enterprise.ts:550` | Make recovery responses independent of account existence. | Minor | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/routes/enterprise.ts:759` | Show the delivery result in the dashboard after an invitation. | Minor | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/services/enterprise-auth.ts:472` | Validate the trimmed name before issuing the invitation. | Minor | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/services/tenant-store.ts:753` | Authorization Bypass | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/services/tenant-store.ts:1365` | Serialize lifecycle commits with ordinary flushes and local mutations. | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 397 | coderabbitai | `backend/src/services/tenant-store.ts:1570` | Recheck the current seat quota when accepting an invitation. | Major | Fixed / Verified (this session) | `652bd9c` | Owner re-review and merge |
| 405 | coderabbitai | `.github/dependabot.yml:34` | Include the nested composite-action directories. | Minor | Fixed / Verified (this session; PR merged) | `3b6bb88` | None |
| 405 | coderabbitai | `.github/dependabot.yml:117` | Add version-update coverage for the root Compose manifests, or document the exclusion. | Minor | Fixed / Verified (this session; PR merged) | `3b6bb88` | None |
| 405 | coderabbitai | `tests/test_dependabot_coverage.py:33` | Make the parser's YAML-subset limitations explicit. | Minor | Fixed / Verified (this session; PR merged) | `3b6bb88` | None |
| 405 | coderabbitai | `tests/test_dependabot_coverage.py:194` | Check distinct schedule days, not distinct day/time pairs. | Minor | Fixed / Verified (this session; PR merged) | `3b6bb88` | None |

## Overlap / dependency notes

- Shared files across PRs: `backend/src/server.ts`, `backend/src/routes/scanner.ts`,
  `backend/src/services/verify.ts`, `backend/src/services/tenant-store.ts`,
  `backend/src/services/webhook.ts`, `backend/src/routes/webhooks.ts`, `backend/src/routes/enterprise.ts`,
  `backend/src/services/billing.ts`, `docker-compose.yml`, `docs/production/DEPLOYMENT_GUIDE.md`.
- Overlaps handled this session: QT-86 (#397) and QT-61 (#387) both change `routes/enterprise.ts`
  and `services/billing.ts` (concurrent onboarding/seat-quota rechecks); #354 and #393 both change
  `services/webhook.ts` (outbox delivery and secret storage/identity). Each fix was validated against
  its own branch; merge order of the two branches is an owner decision and the overlapping hunks must
  be re-tested after the first is merged.
- `main` advanced several times during the session (#403, #406, #394, #371, #333, #405 merged; #405
  and #333 include this session's commits). Branches were merged with main non-force, never rebased
  over remote work, and never force-pushed.

## Required follow-up

- Owner re-review and merge for the 34 open PRs (merge authority remains with the owner).
- #397's CI fix (follow-up commit 652bd9c fixes the PostgreSQL lifecycle conflict check and passes qt86-lifecycle-pg 6/6 against disposable Postgres).
- Production-facing rollout items (migrations 014/015, restricted role grants, pepper provisioning,
  relayer Redis requirement) remain owner/deployment actions and are not proven by local tests.
