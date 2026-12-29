# Master PR Remediation Audit

Checkpoint: **2026-12-29** (Asia/Calcutta)
Repository: `humoge7502/q-trust`
Default/base branch for all entries: `main`

## Scope and method

This is a working audit of the current open PR set. The inventory was fetched with:

```text
gh pr list --state open --repo humoge7502/q-trust --limit 100 \
  --json number,title,headRefName,baseRefName,reviewDecision,mergeable,mergeStateStatus,updatedAt
```

At this checkpoint there are **30 open PRs**. Earlier PRs mentioned in the remediation handoff (#303, #321, #338, #339, #341, #344, #349, #367, etc.) have either been merged/closed by the owner or are no longer in the open inventory; no PR was merged, closed, force-pushed or approved by this remediation agent. Some fixed PRs in this table still show `CHANGES_REQUESTED` because the reviewer has not yet re-reviewed the pushed fix; status below distinguishes **Fixed/awaiting re-review** from **Pending**.

**Post-snapshot addendum:** immediately after this 30-row snapshot, other agents opened #392 (`fix/qt83-webhook-hardening`) and #393 (`fix/qt57-reorg-reconstruction`), and this report branch was opened as #394. Those three are not in the table below and are **pending audit**, not claimed complete. Refresh the inventory before acting on merge order.

Severity conventions: `Critical` = auth/tenant/data-integrity/exploit; `High` = incorrect security/durability behavior; `Medium` = reliability/validation/compat; `Low` = docs/style. `N/A` means no remediation comment was inspected for that PR in this pass (not that there are no comments).

## Open PR audit table

| PR | Title / source branch | Reviewer / GitHub state | Requested change (or known state) | Severity | Status | Tests / evidence | Remaining blockers |
|---:|---|---|---|---|---|---|---|
| 321 | canonicalize audit metadata (QT-53), `fix/qt53-audit-chain` | Gracy769 / CHANGES_REQUESTED, behind | Preserve audit hash chain across JSONB round-trip | High | Fixed earlier; awaiting re-review/CI | prior commit `3d3077b` (see session trail); not re-run in this pass | Branch behind current main; re-review |
| 333 | master remediation tracker, `docs/master-remediation-tracker` | Gracy769 / CHANGES_REQUESTED, behind | Tracker consistency: canonical PR list, correct fixed rows, review counts | Low | Pending | No new docs change in this pass | Concurrent docs-agent work; branch behind |
| 340 | scan-history idempotency (QT-105), `fix/qt105-scan-history-idempotency` | Gracy769 / CHANGES_REQUESTED, behind | Principal/method/path-scoped operation id; auth before namespace; raw UUID upstream; race tests | High | Fixed, awaiting re-review/CI | `218f11e`; full suite 810 passed / 3 skipped; typecheck/lint/build clean | Branch behind main; review/CI |
| 343 | durable security events (QT-91), `fix/qt91-durable-security-events` | Gracy769 / CHANGES_REQUESTED, behind | Bounded queue/drop telemetry, close/drain pool on shutdown, deterministic retention, real PG tests, narrow gitleaks allowlist | High | Fixed, awaiting re-review/CI | `c252cb5`; full suite 696 passed / 5 skipped; PG tests 3/3 on disposable Postgres; lint/build clean | Branch behind main; review/CI |
| 344 | trusted issuers (QT-66), `fix/qt66-issuer-trust` | REVIEW_REQUIRED, blocked | Trusted issuer policy/pin handling | High | Fixed earlier; awaiting re-review/CI | prior commit `f417ed0`; not re-run in this pass | Merge conflicts/checks and review |
| 345 | repo-tree digest (QT-92), `fix/qt92-repo-tree-digest` | Gracy769 / CHANGES_REQUESTED, behind | Streaming bounded tar/gzip, validation, budgets, HTTPS redirects, digest contract for modes/symlinks/root | High | Fixed, awaiting re-review/CI | `a63eac9`; full suite 704 passed / 2 skipped; focused 17 passed after budget test; lint/build clean | Branch behind main; review/CI |
| 346 | purpose peppers/plaintext cache (QT-90), `fix/qt90-separate-secrets` | Gracy769 / CHANGES_REQUESTED, behind | Compatible pepper migration/rotation, production deployment wiring, upgrade test, coordinate #334 | High | Fixed, awaiting re-review/CI | `1cf407f` (merge `1be3ecb`); full suite 88 files, 810 passed / 2 skipped; focused 51 + 9; lint/build clean | Branch behind main; review/CI |
| 349 | liveness/readiness cache (QT-77), `fix/qt77-liveness-readiness` | Gracy769 / CHANGES_REQUESTED, blocked | Single-flight readiness probe/cache behavior | Medium | Fixed earlier; awaiting re-review/CI | prior commit `981a450`; not re-run in this pass | Blocked review/checks |
| 354 | webhook outbox leases (QT-56), `fix/qt56-webhook-outbox` | Gracy769 / CHANGES_REQUESTED, behind | Per-delivery claim/fence token, bounded delivery time, await worker before pool close, multi-worker expiry test | High | Fixed, awaiting re-review/CI | `be368c4`; full suite 90 files, 827 passed / 2 skipped; focused 25; lint/build clean | Branch behind main; review/CI |
| 355 | hosted scanner proxy (QT-80), `fix/qt80-hosted-scanner-proxy` | Gracy769 / CHANGES_REQUESTED, blocked | Guard/meter hosted proxy before forwarding | High | Pending | Not remediated in this pass | Conflicts/checks and review |
| 358 | contract/RPC validation (QT-74), `fix/qt74-contract-rpc-validation` | Gracy769 / CHANGES_REQUESTED, blocked | All read/write paths require chain-verified endpoints incl serverless; no write fallback; recovery tests | High | Fixed, awaiting re-review/CI | `57f482e` merge (fix `7e8ae66`); full suite 88 files, 812 passed / 2 skipped; focused 40; lint/build clean | Blocked checks/review |
| 360 | session families (QT-108), `fix/qt108-session-family` | Gracy769 / CHANGES_REQUESTED, behind | Durable authoritative family revocation; expiration; Redis recovery; stale second-instance tests; coordinate login/billing | High | Fixed, awaiting re-review/CI | `ea8d662` (merge `101c152`); full suite 92 files passed +1 skipped, 837 passed / 3 skipped; PG store test 1/1; lint/build clean | Branch behind main; review/CI |
| 363 | tenant API-key scopes (QT-72), `fix/qt72-tenant-key-scopes` | Gracy769 / CHANGES_REQUESTED, CONFLICTING | Scopes/expiry/quotas and related review | High | Pending | Not remediated in this pass | Merge conflicts; review |
| 368 | explicit local dev opt-in (QT-63), `fix/qt63-explicit-local-dev-mode` | Gracy769 / CHANGES_REQUESTED, behind | Integrate main, reconcile #346 peppers, strict staging without Redis + local/demo startup tests | High | Fixed, awaiting re-review/CI | `1baf68c`; full suite 824 passed / 2 skipped with one old fixture failure; fixture fixed and focused 9/9 passed after (full suite not rerun after that test-only change); lint/build clean | Branch behind main; review/CI |
| 369 | indexer readiness (QT-102), `fix/qt102-indexer-readiness` | Gracy769 / CHANGES_REQUESTED, CONFLICTING | Per-stream/chain initial-scan readiness, stale/partial fallback, partial-cursor tests | High | Fixed, awaiting re-review/CI | `8fec1fc`; full suite 77 files, 752 passed / 2 skipped; focused 24; lint/build clean | Merge conflicts with newer main; review |
| 370 | rate-limit identity (QT-73), `fix/qt73-rate-limit-identity` | Gracy769 / CHANGES_REQUESTED, blocked | Identity-aware rate limiting/fail-closed behavior | High | Pending | Not remediated in this pass | Review/checks |
| 371 | webhook Redis durability (QT-103), `fix/qt103-webhook-redis-durability` | Gracy769 / CHANGES_REQUESTED, behind | Fenced/atomic subscription commit, lease expiry regression | High | Fixed, awaiting re-review/CI | `7543444` (fix `a6b850e`); full suite 91 files, 830 passed / 2 skipped; focused 5; lint/build clean | Branch behind main; review/CI |
| 373 | normalized hydration isolation (QT-98), `fix/qt98-normalized-hydration` | Gracy769 / CHANGES_REQUESTED, blocked | Fail-closed normalized RLS persistence; distinct app/admin passwords; one-shot migration+role provisioning; existing-volume migration/grant tests; hydration failure must not fall back to unsafe snapshot | High | Fixed/Verified locally, awaiting re-review/CI | `03f219d` on top of `18b8d72` (includes concurrent `aec3aa5`/`db44f3d`); buildServer hydration-rejection test; qt98 6 passed / 2 skipped without PG; **8/8 on disposable Postgres** incl two-org isolation and pre-005 snapshot upgrade; full suite 95 files, 853 passed / 9 skipped; typecheck/lint clean; CI had passing and pending jobs when checked | Reviewer re-review; owner merge/schema/role rollout |
| 376 | checkout idempotency (QT-99), `fix/qt99-checkout-idempotency` | Gracy769 / CHANGES_REQUESTED, blocked | Authoritative DB claim per production request, fail-closed missing schema, fenced provider-session/completion writes, concurrent replica/restart/out-of-order tests; integrate #382 | High | Verified at `f7aeddd`; newer concurrent commits not reverified by this agent | `f7aeddd` (fix `045dd2b`); qt99 focused 10/10; **real PG 3/3** on disposable Postgres; typecheck/lint clean. Remote later advanced to `31c2e75` (QT-100 integration) | Re-review; rerun on integrated head with #382 |
| 377 | migration runner (QT-85), `fix/qt85-migration-runner` | Gracy769 / CHANGES_REQUESTED, blocked | Versioned boot migration runner/review remediation | High | Prior fix pushed; verification pending | Prior commit per session trail; not re-run in this pass | Review/checks |
| 378 | evidence anchoring (QT-59), `fix/qt59-evidence-anchor` | Gracy769 / CHANGES_REQUESTED, behind | Historical evidence anchor verification/scheduling | High | Prior fix pushed; verification pending | Prior commit per session trail; not re-run in this pass | Re-review/CI; branch behind |
| 379 | RPC read freshness (QT-75), `fix/qt75-rpc-read-freshness` | Gracy769 / CHANGES_REQUESTED, behind | Bound fan-out, index freshness surfacing | High | Pending | Not remediated in this pass | Review/CI |
| 381 | KMS key isolation (QT-64), `fix/qt64-kms-key-isolation` | Gracy769 / CHANGES_REQUESTED, blocked | Tenant KMS key isolation and wrapped rotation state | Critical | Pending | Not remediated in this pass | Review/checks |
| 382 | atomic billing inbox (QT-100), `fix/qt100-atomic-billing-events` | Gracy769 / CHANGES_REQUESTED, behind | Atomic billing webhook/inbox processing | High | Pending | Not remediated in this pass | Review/CI |
| 385 | indexer leader failover (QT-58), `fix/qt58-indexer-leader-failover` | REVIEW_REQUIRED, blocked | Leased indexer failover and cluster readiness | High | Pending | Not audited/remediated in this pass | Review/checks |
| 386 | relayer budget/nonce (QT-69), `fix/qt69-relayer-budget-nonce` | REVIEW_REQUIRED, CONFLICTING | Bound relayer queue and reconcile spend | High | Pending | Not audited/remediated in this pass | Merge conflicts; review |
| 387 | compute offload (QT-61), `fix/qt61-compute-offload` | REVIEW_REQUIRED, behind | Move CPU-intensive PQC/auth work off event loop | Medium | Pending | Not audited/remediated in this pass | Review/CI |
| 388 | docs/remediation report | REVIEW_REQUIRED, behind | Documentation remediation report | Low | Pending/overlaps this docs branch | Not audited in this pass | Review; coordinate with this reports branch |
| 389 | bounded evidence (QT-60), `fix/qt60-bounded-evidence` | REVIEW_REQUIRED, blocked | Bound evidence payloads/quotas/verification | High | Pending | Not audited/remediated in this pass | Review/checks |
| 390 | node-forge advisories, `fix/deps-node-forge-advisories` | REVIEW_REQUIRED, blocked | Dependency advisory update | High | Pending | Not audited/remediated in this pass | Review/checks |

## Overlap / dependency notes

- `backend/src/server.ts`, `routes/scanner.ts`, `services/verify.ts`, `services/enterprise-auth.ts`, `services/tenant-store.ts`, `middleware/auth.ts`, `routes/webhooks.ts`, and `docker-compose.yml` are touched by multiple PRs. Merge order matters; always `git fetch origin` and merge current `main` before pushing, preserving both sides semantically.
- #346 and #368 overlap on purpose-scoped peppers/local-development policy; #360 overlaps with #346's operator-session cache and #338 login throttling; #354/#371 overlap on webhook durability; #363/#355/#370/#386 require conflict resolution before validation.
- PR #340, #343, #345, #346, #354, #358, #360, #368, #369, #371 were pushed to their existing source branches with focused + full-suite evidence recorded in `verification-evidence.md`.

## Required follow-up

This table is **not** a claim that all PR comments have been closed. PRs marked `Pending` need their complete review threads, diffs, CI checks and owner decisions audited in later rounds. No reviewer thread was administratively resolved or dismissed by this agent.
