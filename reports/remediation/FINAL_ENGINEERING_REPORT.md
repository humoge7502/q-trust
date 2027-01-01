# Q-Trust — Final Engineering Report

> **Historical snapshot — 2026-12-30 19:16 UTC.** This report is preserved as a dated historical snapshot; its inventory counts, open PR/issue lists, and main SHA are not current. See the live tracker/issues for current state.


**Current snapshot:** 2026-12-30 19:16 UTC (live GitHub query; docs-only refresh).
**Historical snapshots (superseded, not current):** 18:41 UTC recorded 25 open issues / 27 open PRs and 169 merged PRs; 15:33 UTC recorded 25 / 26 and 168 merged PRs; 14:49 UTC recorded 26 / 27 and 41 `CI_VERIFIED`; 13:00 UTC recorded 30 / 32 and 37 `CI_VERIFIED`; 09:45 UTC recorded 30 / 33; 09:05 UTC recorded 30 / 32; 2026-12-29 20:37 UTC recorded 31 / 34 and 36 `CI_VERIFIED`. These are preserved in the dated tracker sync log and execution log.
**Current inventory:** **25 open issues** (parent `#227` + 24 QT findings) and **26 open PRs** (24 issue PRs + docs PRs `#412`/`#420`); repository totals are **170 merged PRs** and **52 closed issues**. `#421` (pyjwt Dependabot bump) merged as `91c10897` at 2026-12-30 19:04:25 UTC (dependency-only, no issue closure); `#422` (test-only QT-58 lease-failover stabilization) remains merged as `8590bba3`; `#389` remains merged as `387c63f7` (closes `#244`); `#418` remains merged as `21eaec96` (closes `#239`/`#241`/`#266`/`#284`).
**Repository:** https://github.com/humoge7502/q-trust
**Main at snapshot:** `91c10897` (`chore(deps): bump pyjwt in /deploy/demo-estate (#421)`) — `8590bba3` at the historical 18:41 refresh, `387c63f7` at 15:33, `391dbc7d` at 14:49, `210dde6` at 13:00, `56591a5` at 09:45, `6561566` at 04:35, `0fe9665` at the historical 2026-12-29 20:37 snapshot.
**Authoritative live tracker:** [MASTER_REMEDIATION_TRACKER.md](MASTER_REMEDIATION_TRACKER.md) (refreshed for 2026-12-30 19:16 UTC)
**Evidence index:** [TEST_EVIDENCE.md](TEST_EVIDENCE.md) · **Round log:** [EXECUTION_LOG.md](EXECUTION_LOG.md)

> **Scope of claims.** This report distinguishes what was merged, what is locally tested, what is
> CI-verified on an open PR, and what still requires the owner. Nothing in this report is a
> production-readiness declaration. No PR was merged by the remediation agents (owner-only merge
> authority per `AGENTS.md`); no production systems, paid services, or real chain transactions were
> touched. The repository remains **IN PROGRESS** until the owner reviews/merges the open PRs.

---

## A. Executive summary

### Initial repository state (historical)

- A parent backend audit (`#227`) raised findings **QT-47 … QT-109**; the findings were filed as
  individual issues. The canonical tracker covers **67 findings**.
- At the start of the automated remediation lineage the live inventory was **67 open issues and
  20 open pull requests** (tracker baseline). At the first live snapshot of this continuation session
  (15:12 UTC) it was **65 open issues and 29 open PRs**.
- Most findings had an open remediation PR created by the remediation lineage, many already carrying
  review feedback or `CHANGES_REQUESTED` decisions from the reviewer (`Gracy769`) and automated review
  bots. Several stacked PRs had merge conflicts after `main` advanced.

### Current repository state at this snapshot

| Metric | Value |
|---|---|
| Open issues | **25** (parent `#227` + **24** QT child findings) |
| Open pull requests | **26** (**24** issue PRs + docs PRs `#412`/`#420`) |
| Merged pull requests (repository total) | **170** |
| Closed issues (repository total) | **52** |
| Tracked-finding disposition (67 rows) | **42 `CI_VERIFIED` · 24 `PR_OPEN` · 1 `INVESTIGATING` · 0 `NOT_STARTED`** |
| Remediation PR ↔ open issue mapping | exact **1:1** for all 24 open findings |

`CI_VERIFIED` here means the fixing PR is merged into `main` and its regression evidence is recorded
in [TEST_EVIDENCE.md](TEST_EVIDENCE.md); it does **not** mean production-deployed.

Recent merges reflected in the current counts are `#421` (pyjwt Dependabot bump; dependency-only,
no issue closure), `#422` (test-only QT-58 lease-failover
stabilization, merge `8590bba3`; no issue closure or finding-count change), `#389` (QT-60 bounded evidence, final head
`5fa8fc55`, merge `387c63f7`; closes `#244`), `#418` (combined indexer integration, final head
`48f6dfd`, merge `21eaec96`; closes `#239`/`#241`/`#266`/`#284`), and frontend minimatch `#416`
(`391dbc7d`). Earlier merges remain historical context: `#377` (QT-85 migration runner,
`aae0c28`; closes `#269`), `#413` (test evidence-ledger isolation, `56591a5`), `#414` (backend
minimatch, `210dde6`), and the older `#349`/`#371`/`#333`/`#394`/`#405`/`#406`/`#407`–`#410`/
`#390`/`#403` set.

### Major improvements

- **Persistence and tenancy:** durable acknowledged writes (`#303`), cross-tenant project creation
  closed (`#316`), last-owner invariants (`#318`), session issuer rotation (`#319`), membership
  revalidation (`#322`), audit hash chain canonicalization (`#321` in review), normalized tenant
  isolation and restricted app roles (`#373` in review), versioned boot-time migration runner
  (`#377` merged as `aae0c28`, the dependency for most schema-changing PRs), bounded persistence work (`#402`
  in review).
- **Indexer / webhooks / evidence:** event owner resolution for revocation/retirement/verification
  webhooks and BigInt-safe payload serialization (`#352`, `#329`), leased/restarted/signed outbox
  (`#354` open), Redis-durable subscription mutations (`#371`, merged), and evidence anchoring
  job / historical anchor verification (`#378` open). **Merged `#418`** (`21eaec96`; final head
  `48f6dfd`) integrates QT-102 readiness-aware fallback with per-stream cursors (`#369`),
  QT-58 lease-fenced leader failover (`#385`), QT-84 poison-event dead letters and
  confirmation-safe head reporting (`#398`), and QT-57 canonical reorg reconstruction
  (`#392`). Those five superseded PRs are closed, not open work.
- **Auth / billing / certification / scanner:** login enumeration mitigation and per-account
  throttling (`#338`), subscription status/cycle entitlements (`#365`), billing webhook inbox
  atomicity (`#382` in review), idempotent checkout (`#376` in review), certification trusted issuers
  and evidence coverage (`#344`), certification lifecycle/anchor states (`#366`), CBOM CycloneDX 1.7
  conformance and key-size precedence (`#297`), repo-tree evidence digest (`#345`), response
  sanitization (`#341`), scanner output isolation (`#332`, `#345`, `#355` in review).
- **Supply chain / CI:** Docker base digest pinning (`#342`), Dependabot coverage restored (`#405`),
  `node-forge` advisory bump (`#390`), ml-inference FastAPI/Starlette upgrade (`#403`), gitleaks
  false-positive policy tightened to value-scoped allowlists, and the test harness port clash fix
  (`#331`).

### Remaining limitations

- **24 issue PRs plus docs `#412`/`#420` are open.** All 24 issue PRs
  are CHANGES_REQUESTED. `#389` merged as `387c63f7` (`5fa8fc55`), `#418` merged as
  `21eaec96`, and `#422` merged as `8590bba3` (test-only);
  the superseded indexer branches `#369`/`#385`/`#392`/`#398`/`#415` are closed and require no
  owner action.
- **No production deployment, staging run, live payment-provider traffic, real webhook delivery, or
  testnet chain transaction** was executed in this remediation. All on-chain/DB evidence is
  unit/mocked, disposable-Postgres, or CI-service-container based.
- The live tracker table is a dated snapshot; row-level heads/check counts drift as reviewers push
  merges. Use GitHub as the source of truth for the next round.

---

## B. GitHub backlog

### Issues

| State | Count |
|---|---|
| Open issues at snapshot | 25 (`#227` parent + 24 child findings) |
| Closed issues (all time) | 52 |
| Findings with merged/CI-verified fix | 42 / 67 |
| Findings fixed in an open PR (`PR_OPEN`) | 24 / 67 |
| Findings with no implementation PR | 0 |

Every open QT issue has exactly one open remediation PR; `#418` closed the four indexer findings
`#239`/`#241`/`#266`/`#284`, and `#389` closed `#244`. Closed findings were closed by merged
fixes (the tracker records the merge commit per row). `#388` was closed as a duplicate reporting
path; `#320`/`#327` are superseded historical docs.

### Open pull requests (24 issue PRs + docs #412/#420)

Live query at 2026-12-30 19:16 UTC:

- `CHANGES_REQUESTED`: all 24 open issue PRs (`#321`, `#340`, `#343`, `#346`, `#354`, `#355`,
  `#358`, `#360`, `#363`, `#368`, `#370`, `#373`, `#376`, `#378`, `#379`, `#381`, `#382`,
  `#386`, `#387`, `#393`, `#395`, `#397`, `#399`, `#402`).
- No open PR reports a merge conflict at the 19:16 UTC snapshot; 5 of 26 open PRs have pending
  checks. The live tracker table records exact per-PR counts.
- Docs PRs `#412` and `#420` are both `CHANGES_REQUESTED` and `MERGEABLE`.
- **Dependabot:** `#407`–`#410` all merged earlier (`3fa0b86`, `e46acce`, `7e01412`,
  `6561566`); `#421` (pyjwt) merged as `91c10897` at 19:04:25 UTC. No Dependabot PR remains open.

**Authority:** all 170 merged PRs were merged by the repository owner/automation with owner
authority. This docs-only refresh did not merge, close, or force-push any PR.

### Remaining blockers by category

| Category | PRs | Blocking dependency |
|---|---|---|
| Migration-owned schemas / persistence foundation | `#373`, `#321`, `#343`, `#346`, `#360`, `#363`, `#382`, `#395`, `#397`, `#402`, `#340` | `#377` (`aae0c28`), `#389` (`387c63f7`, migration 016) and the combined indexer migrations from `#418` (`21eaec96`, 009/017/018/019) have landed. Remaining schema PRs still need owner re-review and current-main verification; `#340` uses 020. |
| Indexer integration | `#418` (merged) | No open integration action. Former `#369`/`#385`/`#392`/`#398`/`#415` are closed-superseded. Read-freshness `#379` and evidence anchoring `#378` remain separate open follow-ups. |
| Webhooks | `#354` (outbox), `#393` (hardening), `#371` (merged) | `#371` landed; `#393` must preserve `#354` lease and `#371` version-fenced mutation semantics |
| Billing | `#376` (checkout), `#382` (inbox), `#399` (Stripe lifecycle) | `#382` → `#376` → `#399` stacking after migration rollout |
| Relayer / evidence / compute | `#386`, `#378`, `#387`, `#340`, `#355` | Distributed nonce/spend reservations (`#386`), evidence anchoring (`#378`), hosted proxy operation identity; bounded evidence landed via `#389` (`387c63f7`) |
| Docs / tooling | `#333` (merged), `#394` (merged) | n/a; remaining tracker refresh is documentation-only |

---

## C. Security report

Findings were taken from the `#227` audit family (QT-47…QT-109). Root causes and remediation
evidence for every row are recorded in the canonical tracker; representative outcomes:

| Vulnerability class | Findings | Remediation status |
|---|---|---|
| Cross-tenant access / tenant identity from untrusted bodies | QT-51, QT-98, QT-48 | QT-51 merged (`#316`); QT-98 fixed in open PR `#373` (explicit `WHERE org_id` predicates, RLS+FORCE RLS role checks, restricted `qtrust_app` role), QT-48 in open PR `#402` |
| Authentication / session / membership lifecycle | QT-49, QT-50, QT-52, QT-63, QT-72, QT-73, QT-90, QT-97, QT-108 | QT-49/50/52/97 merged; QT-63/72/73/90/108 in open PRs (`#368`, `#363`, `#370`, `#346`, `#360`) |
| Persistence durability / lost acknowledged writes | QT-47, QT-53, QT-85, QT-91, QT-100, QT-99 | QT-47 merged (`#303`), QT-85 merged (`#377`); QT-53 `#321`, QT-91 `#343`, QT-100 `#382`, QT-99 `#376` in open PRs |
| Audit / logging / error exposure | QT-53, QT-68, QT-91 | QT-68 merged (`#341`), QT-53/91 in review |
| Blockchain indexer / reorg / readiness | QT-57, QT-58, QT-84, QT-102, QT-75, QT-74 | QT-57/58/84/102 are merged into main through `#418` (`21eaec96`); QT-75 `#379` and QT-74 `#358` remain open |
| Evidence / certification / verifiable credentials | QT-54, QT-55, QT-59, QT-66, QT-89, QT-106, QT-107 | QT-54/55/66/89/106/107 merged; QT-59 in open PR `#378` |
| Webhooks / scanner proxy / relayers | QT-56, QT-80, QT-83, QT-103, QT-105, QT-69 | QT-103/104 merged via `#371`/`#339`; QT-56 `#354`, QT-83 `#393`, QT-80 `#355`, QT-105 `#340`, QT-69 `#386` in review |
| Billing entitlements / webhook replay | QT-65, QT-99, QT-100, QT-101 | QT-101 merged (`#365`); `#376`/`#382`/`#399` in review |
| Scanner / input DoS / resource bounds | QT-60, QT-61, QT-62, QT-70, QT-82, QT-95, QT-92 | QT-60 merged via `#389` (`387c63f7`); QT-61 `#387` remains open; QT-62/70/82/92/95 merged |
| Secrets / KMS / supply chain / Docker | QT-64, QT-71, QT-90, QT-94, QT-105 | QT-71/94 merged; QT-90 `#346` and QT-64 `#381` in review; Dependabot coverage restored `#405` |

### Regression coverage

Each merged fix carries at least one revert-proven regression test recorded in
[TEST_EVIDENCE.md](TEST_EVIDENCE.md) (issue → fixing PR → merge commit → evidence). New tests added in
this lineage and the `#418` integration:

- `#389` (QT-60) merged as `387c63f7`: `backend/tests/qt60-evidence-review-fixes.test.ts`,
  `qt60-evidence-migration.test.ts` (restricted DML-only real PostgreSQL), `qt60-evidence-postgres.test.ts`,
  `qt60-evidence-bounds.test.ts`, and `qt60-evidence-snapshot-bounds.test.ts` cover payload caps,
  migration-owned ownership/quota DDL, batched verification, and JSONL lifetime quota behavior.
  Recorded final verification: focused 4 files / 23 passed / 1 skipped, real-PG 3/3, typecheck
  clean; final-head CI 42 success / 3 skipped / 0 failed / 1 neutral.
- `#418` (QT-57) merged as `21eaec96`: `backend/tests/qt57-reorg-reconstruction.test.ts` covers
  canonical replay and legacy fail-closed behavior with migrations 009/017/018/019 applied through
  the versioned runner.
- `#418` (QT-58) merged as `21eaec96`: `backend/tests/qt58-indexer-leader.test.ts` and
  `backend/tests/qt58-indexer-restricted-role.test.ts` cover multi-replica leases, restricted-role
  startup, and stale-leader fencing.
- `#418` (QT-84/QT-102) merged as `21eaec96`: `backend/tests/qt84-indexer-migration.test.ts`,
  `backend/tests/qt102-indexer-readiness.test.ts`, and the focused suite cover dead letters,
  confirmation-safe completeness, readiness fallback and incomplete RPC reads.
- `#418` verification at final head `48f6dfd`: typecheck clean; lint 0 errors / 11 pre-existing
  warnings; focused real-PostgreSQL suite 10 files / 85 tests passed; full backend with ephemeral
  PostgreSQL 16 103 files / 967 tests passed with 0 failed/skipped. The former `#398` exploratory
  attempt is historical and was not the merged evidence.
- `#354` (QT-56): gitleaks fixture replaced with a runtime-composed non-secret value plus a
  value-scoped documented allowlist entry for the historical branch commit.

### Residual risks (explicit)

- Open PRs are **not merged**; their fixes do not protect `main` until the owner merges them.
  The combined indexer stack is now merged through `#418` (`21eaec96`), alongside the migration
  runner `#377`; tenant isolation `#373` and the remaining schema/security PRs are still open, so
  `main` should not be deployed as "fixed" without them.
- Tests relying on disposable PostgreSQL prove SQL/constraint behavior, not production topology
  (managed Postgres, connection poolers, RLS role provisioning at scale).
- No independent penetration test, fuzzing campaign, or formal verification was performed in this
  remediation; dependency audit results are those of the repository's CI and Dependabot PRs.
- Model-driven risk scores are advisory only; verifier verdicts remain fail-closed by invariant
  (`assessment-verifier.ts`), and no model output is treated as cryptographic evidence.

---

## D. Engineering report

### Backend (Fastify 5 / TypeScript)
- Build/typecheck/lint verified per PR by their authors and reviewers; full backend suites recorded
  for merged fixes range ~690–967 tests depending on the PR era, with 0 failures on final runs.
  `#418` final-head verification is recorded separately below.
- Migration runner (`#377`, merged as `aae0c28`): `backend/src/db/migrate.ts`, checksummed append-only migrations
  `000_baseline` + numbered files, advisory lock, boot migration via `QTRUST_MIGRATION_DB_URL`.
  Migrations now merged through `#418` are `009_indexer_readiness.sql`,
  `017_indexer_leader_leases.sql`, `018_indexer_dead_letters.sql`, and
  `019_indexer_reorg_reconstruction.sql`; they are applied by the versioned runner, not mounted
  into PostgreSQL `initdb`.
  `016_evidence_org_id.sql` is also merged through `#389` (`387c63f7`). Other migration PRs still
  open include 005 (tenant snapshots), 006 (KMS), 007 (audit hash
  version), 008 (security events), 010 (scanner proxy), 011 (billing inbox), 012 (tenant key
  lifecycle), 013 (checkout), 014 (session family), 015 (outbox leases), and 020 (scan-history
  idempotency, `#340`). The historical `016` collision between
  `#389` and the former `#392` was resolved by renumbering `#392` to `019` (`f8420da`); `#418`
  carries the resulting `019` migration into main.
- The earlier continuation added the QT-57 migration 019 and QT-58 migration 017 after moving
  their DDL out of schema.sql and adding fail-closed startup guards. Both are now merged via
  `#418`; the lease-fencing follow-up (`48f6dfd`) fences all shared read-model mutations by the
  leader epoch.

### Frontend (Next.js)
- Frontend minimatch was bumped to patched `11.0.31` by merged `#416` (`391dbc7d`). Earlier merged
  fixes updated the certification lifecycle type/copy (`#366`) and enterprise UI wiring; frontend
  test counts in `AGENTS.md` remain the reference (348 expected). This docs-only refresh made no
  frontend changes.

### Python inspector / SDK / scanner
- CycloneDX 1.7 schema-valid CBOM generation, deterministic IDs, classical-security-level/key-size
  precedence fix and vendored-model parity merged in `#297`.
- `#345` repo-tree digest uses a streaming tar/gzip walker with 64 MiB / 20 k file / 50 k entry
  budgets and digest contract v1.
- No Python changes were made in this continuation; no Python suite was re-run by this agent.

### ML
- `#403` upgraded FastAPI/Starlette for ml-inference; model provenance/honesty fields were verified
  in earlier merged fixes. No model training or dataset change was performed; the ML suite was not
  re-run in this continuation.

### Blockchain / contracts
- No Solidity contract changes in this continuation; `forge` is not on the host PATH, so contracts
  were not compiled/tested here. All contract tests remain the repository baseline.
- The open relayer/evidence PRs (`#386`, `#378`) and the now-merged indexer stack (`#418`, which
  closed-superseded `#369`/`#385`/`#392`/`#398`) change backend services only.

### Database
- Migration-only schema policy: schema.sql is the immutable baseline; numbered, idempotent
  migrations and fail-closed startup checks are applied by the versioned runner. `#418` merged
  migrations 009/017/018/019 into main. Verification recorded on its final head includes a
  focused real-PostgreSQL suite of 10 files / 85 tests and the full ephemeral-PG16 backend suite
  of 103 files / 967 tests; disposable-PostgreSQL coverage includes restricted-role and
  multi-replica lease behavior.
- `#373` adds normalized-hydration tenant predicates and a restricted app role; conflicts with
  `#377`'s newer legacy-adoption changes were resolved by merging the parent branch and re-running
  real-PG migration + hydration tests (20 passed).

### Infrastructure / CI
- Docker base image pinned by digest (`#342`); liveness `/health` vs readiness probe caching
  (`#349`, merged); graceful shutdown drain (`#350`); config validation (`#364`); backup/restore drill
  and go-live gates merged earlier; Dependabot coverage restored (`#405`) and 4 dependency PRs opened
  automatically. `Verify .pt Checkpoint Manifest` was a CI infrastructure cancellation and was
  re-run (not a code failure).

---

## E. Testing report

### Historical continuation-session runs (earlier rounds; not re-run in this refresh)

| Command (worktree) | Result |
|---|---|
| `npm --prefix backend test -- tests/indexer.test.ts` (wt-392, after migration 019 + guard + new fail-closed test) | **13 passed** (1 file) |
| `QTRUST_TEST_POSTGRES_URL=postgresql://qtrust:***@127.0.0.1:55432/qt57_test npm --prefix backend test -- tests/qt57-reorg-reconstruction.test.ts` | **1 passed** (real PostgreSQL 16, migration 019 applied) |
| `npm --prefix backend run typecheck` (wt-392) | **passed** (`tsc -p tsconfig.json --noEmit`) |
| psql: apply `019_indexer_reorg_reconstruction.sql` twice to a base-schema DB + backfill check | idempotent; backfill `0xbackfill` with `77`/`77` verified |
| `npm --prefix backend test -- tests/indexer.test.ts` (wt-385, after migration 017 + guard + new fail-closed test) | **14 passed** |
| `QTRUST_TEST_PG_URL=postgresql://qtrust:***@127.0.0.1:55432/postgres npm --prefix backend test -- tests/qt58-indexer-leader.test.ts` | **1 passed** (multi-replica failover on real PostgreSQL) |
| `npm --prefix backend run typecheck` (wt-385) | **passed** |
| psql: base schema + migration 017 applied twice on existing-schema DB | table exists, idempotent |
| `npm --prefix backend test -- tests/qt98-normalized-hydration.test.ts tests/tenant-normalized-store.test.ts` (wt-373 without PG) | **10 passed, 2 skipped** |
| same with `QTRUST_TEST_PG_URL=…/postgres` | **12 passed** |
| after merging parent `#377` branch: `QTRUST_TEST_PG_URL=… npm --prefix backend test -- tests/qt85-migration-runner.test.ts tests/qt98-normalized-hydration.test.ts tests/tenant-normalized-store.test.ts` | **20 passed** |
| `npm --prefix backend run typecheck` (wt-373) | **passed** |
| `npm --prefix backend test -- tests/qt75-read-fanout-freshness.test.ts tests/qt102-indexer-readiness.test.ts tests/rpc-pool-diagnostics.test.ts` (wt-379 after merge) | **30 passed** |
| `npm --prefix backend test -- tests/qt56-webhook-outbox-pg.test.ts` (wt-354, with disposable PG) | **6 passed** |
| `npm --prefix backend test -- tests/webhook.test.ts tests/qt56-webhook-outbox-pg.test.ts tests/qt56-webhook-outbox-review.test.ts tests/qt56-outbox-worker-lifecycle.test.ts` (wt-354, without PG) | **23 passed, 5 skipped** |
| `npm --prefix backend run typecheck` (wt-354) | **passed** |
| wt-398 exploratory (unpushed, superseded by concurrent `f60b5a8`): indexer + qt102 tests | **44 passed**; 7 related suites **78 passed** |

### Merged-indexer and evidence verification (recorded on PRs; not re-run by this docs refresh)

- **`#389` (QT-60):** final head `5fa8fc55`; review APPROVED; focused evidence suites
  **4 files / 23 passed / 1 skipped**; real-PostgreSQL migration/restricted-role **3/3**;
  typecheck clean. Final-head CI **42 success / 3 skipped / 0 failed / 1 neutral / 0 pending**.
  Merged into main as `387c63f7` at 2026-12-30T15:10:31Z, closing `#244`; not
  production-deployed.
- Final PR head: `48f6dfd` (`48f6dfd6529a6580f8c640d35c5d021ca1cfc784`).
- Focused real-PostgreSQL run: **10 files / 85 tests passed**.
- Full backend suite with ephemeral PostgreSQL 16: **103 files / 967 tests passed**,
  0 failed / 0 skipped.
- Typecheck clean; lint **0 errors / 11 pre-existing warnings**.
- PR body records CI green on the final head (48/48 checks passing).
- Merged into main as `21eaec96f8791c6b125093551665f3763ace9fe1` at
  2026-12-30T14:11:07Z, closing #239/#241/#266/#284. Former #369/#385/#392/#398/#415 are
  closed-superseded. This is merged and CI-verified, **not production-deployed**.
- `#416` merged as `391dbc7d` at 14:38:31Z; `#413` (`56591a5`) and `#414` (`210dde6`) remain
  merged in main.

### Historical CI snapshot (superseded; not current PR state)

These bullets describe earlier open/merged states and are retained only for history. Use the live
tracker table for current check counts.

- Merged `#349`, `#371`, `#333`, `#394`, `#405`, `#406`, `#403`, `#390`: required checks passed
  before merge (owner squash merges).
- At the earlier snapshot, `#392` at `72abcb0` had **41 success, 3 skipped, 1 neutral, 0 failed**;
  `#392` was later closed-superseded by `#418`.
- At the earlier snapshot, `#354` at `2f731b1` had **42 success, 3 skipped, 1 neutral, 0 failed**
  (gitleaks failure from `0f6d0c7` fixed by `5abd003` + `c12fb19`).
- At that earlier snapshot, `#385`, `#373`, `#397` had queued/pending contexts after concurrent
  pushes; `#397`'s earlier 2 real-PG failures were addressed by `652bd9c`.
- At the 19:16 UTC query, 5 of 26 open PRs had pending check contexts; no merge conflicts were
  reported. The tracker table records exact per-PR counts.

### Not executed / limitations

- This docs-only refresh did not rerun application tests. `#418` full-suite/real-PG evidence above
  is recorded from the merged PR's final-head verification; other per-PR evidence remains in the
  tracker and [TEST_EVIDENCE.md](TEST_EVIDENCE.md).
- Contracts (`forge`) were not run here (no contract edits; tool not installed).
- No production DB, Redis, Stripe, RPC, or chain transactions were exercised.
- Host contention (multiple concurrent remediation agents) caused several command timeouts; timed-out
  runs are not reported as passes.

---

## F. Git report

### Historical continuation-session commits (earlier rounds; not current PR inventory)

| PR | Branch | Commit(s) | Summary |
|---|---|---|---|
| `#354` | `fix/qt56-webhook-outbox` | `5abd003`, `c12fb19`, `f08b88f` | Value-scoped gitleaks allowlist for the historical test fixture; replaced the literal with a runtime-composed non-secret value; merged concurrent branch commits |
| `#392` | `fix/qt57-reorg-reconstruction` | `72abcb0`, `f8420da` | Historical work: migration 019 (renumbered from 016 to avoid `#389` collision) for `created_block_number`; the PR was later closed-superseded by merged `#418` |
| `#385` | `fix/qt58-indexer-leader-failover` | `04eb9a7` | Historical work: migration 017 for `indexer_leader_lease`; the PR was later closed-superseded by merged `#418` |
| `#373` | `fix/qt98-normalized-hydration` | `47c7e6a`, `0932a45` | Merged advancing parent `#377` branch twice, resolved `.env.example`/`DEPLOYMENT_GUIDE.md`/`docker-compose.yml`/`qt85-migration-runner.test.ts` conflicts preserving restricted-role guidance |
| `#379` | `fix/qt75-rpc-read-freshness` | `a783ad0` | Merged advancing parent `#369` branch, resolved `verify.ts` snapshot-read conflict keeping block-pinned reads |

Other agents concurrently pushed follow-up commits on `#354`, `#373`, and `#385`; those heads
later moved again. Current open-PR heads are in the live tracker table; `#385` is now closed.

### PRs created in the earlier continuation
- **One historical PR:** this report branch `docs/final-engineering-report` (documentation only,
  `#412`, still open). No new remediation PRs were opened in that continuation. The current
  inventory also includes a separate docs PR `#420` opened later by another agent.

### Merged integration facts
- `#421` (pyjwt Dependabot bump) merged as `91c10897` at 2026-12-30 19:04:25 UTC; it is
  dependency-only and closes no issue.
- `#422` (test-only QT-58 lease-failover load-tolerance stabilization) merged as `8590bba3`
  at 2026-12-30 17:41:31 UTC. It closes no issue and does not change the 67-row finding
  disposition.
- `#389` final head `5fa8fc55` merged into main as `387c63f7` at 2026-12-30 15:10:31 UTC,
  closing `#244`; it carries migration 016 and bounded evidence verification.
- `#418` final head `48f6dfd` merged into main as `21eaec96` on 2026-12-30 at 14:11:07 UTC. It
  closes #239 (QT-57), #241 (QT-58), #266 (QT-84), and #284 (QT-102); former `#369`/`#385`/
  `#392`/`#398`/`#415` are closed-superseded.
- `#416` merged as `391dbc7d` at 14:38:31 UTC. `#413` (`56591a5`) and `#414` (`210dde6`) remain
  merged. There is no open integration PR.

### Current merge blockers
- Owner merge action is required for the 24 open issue PRs; all 24 are CHANGES_REQUESTED.
  Docs `#412` and `#420` are CHANGES_REQUESTED. No Dependabot PR remains open. No open PR
  currently conflicts with main.
- Owner code-owner approval remains required where review is requested or changes were requested
  (`humoge7502` is the sole code owner). This docs-only refresh performed no GitHub write action,
  merge, close, or force-push.

---

## G. Production readiness assessment

| Dimension | Rating | Basis |
|---|---|---|
| Code completeness | **Strong for merged scope; incomplete for `main` overall** | 42/67 findings merged and CI-verified; 24 fixed in open PRs not yet in `main` |
| Security verification | **Partial** | Comprehensive static/unit/disposable-Postgres regressions for fixes, including merged `#389`/`#418`; no external penetration test or formal audit; open PRs not yet protecting `main` |
| Functional verification | **Partial** | Backend/inspector/scanner/frontend/contract suites exist and pass per PR; no single integrated end-to-end deployment run at this snapshot |
| Infrastructure readiness | **Not verified** | Compose/Docker/config changes validated statically in PRs; no staging/production rollout |
| Deployment readiness | **Not ready to declare** | Requires owner merges of remaining PRs, migration execution on existing volumes (including landed 009/016/017/018/019 and other still-open migrations), role provisioning, secrets/config, backup/rollback drill |
| External validation | **None** | No testnet contract transactions, no live payment/webhook provider events, no third-party certification |
| Production operation | **Not started** | No production environment touched |

This is an honest "engineering-complete pending owner merges" state, **not** a production-ready
declaration.

---

## H. Remaining owner actions

Only actions that genuinely require the owner:

1. **Review/merge the 24 open issue PRs and docs `#412`/`#420`** (or request further
   changes). `#389` merged as `387c63f7`, `#418` merged as `21eaec96`, `#421` merged as
   `91c10897` (dependency-only), and `#422` merged as `8590bba3` (test-only). No open issue
   PR currently has approval and all 24 are CHANGES_REQUESTED. Docs `#412`/`#420` are
   CHANGES_REQUESTED. For the 24 issue PRs, prioritize
   foundational/current-main checks (#373, #321, #340, #343, #378, #387, #386, #402, #399).
   No open PR currently conflicts with main. No action remains for closed-superseded
   #369/#385/#392/#398/#415; #418 and #389 are merged.
   Merge authority is the owner's per `AGENTS.md`; this docs refresh merged nothing.
2. **Dependabot:** `#407`–`#410` and `#421` merged; only future Dependabot updates need review.
3. **Approve code-owner review** on the PRs (branch protection requires the sole code owner
   `humoge7502`).
4. **Provide production configuration/secrets** not present in the repository: `QTRUST_PG_URL` app
   role password, `QTRUST_MIGRATION_DB_URL` owner connection, `QTRUST_TENANT_KEY_PEPPER`,
   `QTRUST_SCAN_TARGET_PEPPER`, `QTRUST_JWT_SECRET`, `QTRUST_KMS_MASTER_KEY`,
   `QTRUST_BILLING_WEBHOOK_SECRET`, RPC URLs, relayer key via environment only.
5. **Run the versioned migrations on existing staging/production volumes** using the owner/admin
   role; `#377`, `#389` and `#418` are merged, including migrations 009/016/017/018/019.
   Provision the restricted runtime role (`99_app_role.sh` for existing volumes) and verify a
   backup/restore around the upgrade.
6. **Perform external validation when ready:** staging deployment with real Postgres/Redis,
   end-to-end scan → CBOM → plan → evidence → certification → on-chain anchor on an authorized
   testnet with a funded relayer, live Stripe test-mode events, real webhook delivery, and an
   observable monitoring window.
7. **Decide remaining product/reporting follow-ups** after the next merge batch; legacy lint
   warnings remain tracked in `#395`.

---

*This report was generated from live GitHub API state, git history, and commands actually executed
in this environment. Any statement not backed by an executed command or a recorded CI result is
marked as pending/owner action.*
