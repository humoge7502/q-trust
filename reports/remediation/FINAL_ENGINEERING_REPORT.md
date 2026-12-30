# Q-Trust — Final Engineering Report

**Snapshot:** 2026-12-29 20:37 UTC; live refresh 2026-12-30 13:00 UTC: `#377` migration runner merged (`aae0c28`), `#413` test isolation merged (`56591a5`), backend minimatch `#414` merged (`210dde6`). Open issues are **30** (parent `#227` + 29 QT findings) and open PRs are **32** (29 issue PRs + `#415` integration PR + this docs PR `#412` + frontend dependency `#416`).
**Repository:** https://github.com/humoge7502/q-trust
**Main at snapshot:** `210dde6` (`chore(deps): bump minimatch from 11.0.13 to 11.0.31 in /backend (#414)`) — `56591a5` at the 09:45 refresh, `6561566` at the 04:35 refresh, `0fe9665` at the 20:37 snapshot
**Authoritative live tracker:** [MASTER_REMEDIATION_TRACKER.md](MASTER_REMEDIATION_TRACKER.md) (dated snapshot; this report carries the later 13:00 UTC inventory)
**Evidence index:** [TEST_EVIDENCE.md](TEST_EVIDENCE.md) · **Round log:** [EXECUTION_LOG.md](EXECUTION_LOG.md)

> **Scope of claims.** This report distinguishes what was merged, what is locally tested, what is
> CI-verified on an open PR, and what still requires the owner. Nothing in this report is a
> production-readiness declaration. No PR was merged by the remediation agents (owner-only merge
> authority per `AGENTS.md`); no production systems, paid services, or real chain transactions were
> touched. The repository remains **IN PROGRESS** until the owner reviews/merges the open PRs.

---

## A. Executive summary

### Initial repository state

- A parent backend audit (`#227`) raised findings **QT-47 … QT-109**; the findings were filed as
  individual issues. The canonical tracker covers **67 findings**.
- At the start of the automated remediation lineage the live inventory was **67 open issues and
  20 open pull requests** (tracker baseline). At the first live snapshot of this continuation session
  (15:12 UTC) it was **65 open issues and 29 open PRs**.
- Most findings had an open remediation PR created by the remediation lineage, many already carrying
  review feedback or `CHANGES_REQUESTED` decisions from the reviewer (`Gracy769`) and automated review
  bots. Several stacked PRs had merge conflicts after `main` advanced.

### Final repository state at this snapshot

| Metric | Value |
|---|---|
| Open issues | **30** (parent `#227` + **29** QT child findings; QT-85 `#269` closed by the `#377` merge) |
| Open pull requests | **32** at 2026-12-30 09:05 UTC (**29** issue PRs + `#415` integration PR + this docs PR `#412` + Dependabot `#414`); 34 at the 20:37 snapshot including the 4 Dependabot PRs since merged |
| Merged pull requests (repository total) | **164** |
| Closed issues (repository total) | **47** |
| Tracked-finding disposition (67 rows) | **37 `CI_VERIFIED` · 29 `PR_OPEN` · 1 `INVESTIGATING` · 0 `NOT_STARTED`** |
| Remediation PR ↔ open issue mapping | exact **1:1** for all 29 open findings |

`CI_VERIFIED` here means the fixing PR is merged into `main` and its regression evidence is recorded
in [TEST_EVIDENCE.md](TEST_EVIDENCE.md); it does **not** mean production-deployed.

Merges that landed after the 17:36 UTC tracker snapshot (all reflected in the 09:05 UTC counts above; earlier snapshot counts are noted in the inventory row):
`#349` (QT-77 `#261`), `#371` (QT-103 `#282`), `#333` (canonical tracker docs), `#394`
(engineering quality-gate guidance), `#405` (Dependabot coverage), `#406` (Windows Git Bash test
parity), `#407`–`#410` (Dependabot bumps, `3fa0b86`/`e46acce`/`7e01412`/`6561566`), `#377`
(QT-85 migration runner, `aae0c28`; closes `#269`), `#413` (test evidence-ledger isolation,
`56591a5`), plus `#390`/`#403` dependency updates. `#333` merged after `#349`/`#371`, which is why the
dated tracker snapshot still lists those two rows as `PR_OPEN`.

### Major improvements

- **Persistence and tenancy:** durable acknowledged writes (`#303`), cross-tenant project creation
  closed (`#316`), last-owner invariants (`#318`), session issuer rotation (`#319`), membership
  revalidation (`#322`), audit hash chain canonicalization (`#321` in review), normalized tenant
  isolation and restricted app roles (`#373` in review), versioned boot-time migration runner
  (`#377` merged as `aae0c28`, the dependency for most schema-changing PRs), bounded persistence work (`#402`
  in review).
- **Indexer / webhooks / evidence:** event owner resolution for revocation/retirement/verification
  webhooks and BigInt-safe payload serialization (`#352`, `#329`), leased/restarted/signed outbox
  (`#354` in review), reorg reconstruction (`#392` + migration 019, renumbered from 016, in review), leased leader
  failover (`#385` + migration 017 in review), readiness-aware fallbacks with per-stream cursors
  (`#369` in review), poison-event dead letters/confirmation depth (`#398` in review), evidence
  anchoring job and historical anchor verification (`#378` in review), Redis-durable subscription
  mutations (`#371`, merged).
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

- **29 issue PRs plus the `#415` integration PR are open** awaiting reviewer re-review and owner
  merge. They include every remaining open QT issue; several were stacked on the migration runner
  `#377` (now merged) and on each other, so re-verification against merged `main` is in progress.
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
| Open issues at snapshot | 31 (`#227` parent + 30 child findings) |
| Closed issues (all time) | 46 |
| Findings with merged/CI-verified fix | 36 / 67 |
| Findings fixed in an open PR (`PR_OPEN`) | 30 / 67 |
| Findings with no implementation PR | 0 |

Every open QT issue has exactly one open remediation PR; no duplicate PRs were created in this
session. Closed findings were closed by merged fixes (the tracker records the merge commit per row).
`#388` was closed as a duplicate reporting path; `#320`/`#327` are superseded historical docs.

### Open pull requests (29 issue PRs + integration #415 + docs #412 + Dependabot #414)

All open remediation PRs are `MERGEABLE` with 0 failing check contexts at the last scan, but are
blocked by review state and/or sequencing:

- `CHANGES_REQUESTED` / review-held (owner or reviewer requested follow-up or integration):
  `#321`, `#340`, `#343`, `#346`, `#354`, `#355`, `#358`, `#360`, `#363`, `#368`, `#370`, `#373`,
  `#376`, `#378`, `#379`, `#381`, `#382`, `#385`, `#386`, `#387`, `#389`, `#392`, `#393`,
  `#395`, `#397`, `#398`, `#399`, `#402`.
- `REVIEW_REQUIRED` / blocked on owner code-owner approval: `#369` (parent indexer readiness PR).
- `#373` had pending check contexts at snapshot; `#385` and `#397` had queued/ pending check
  contexts after their latest pushes; all other open remediation PRs reported 0 failing checks.
- **Dependabot PRs opened after coverage was restored:** `#407` (pip demo-estate), `#408`
  (GitHub Actions), `#409` (backend npm), `#410` (docker compose minor/patch) — **all four merged**
  (`3fa0b86`, `e46acce`, `7e01412`, `6561566`); none remain open.

**Not merged by this session:** all 162 merged PRs were merged by the repository owner/automation
with owner authority. No PR was closed or force-pushed by this continuation session.

### Remaining blockers by category

| Category | PRs | Blocking dependency |
|---|---|---|
| Migration-owned schemas / persistence foundation | `#373`, `#321`, `#343`, `#346`, `#360`, `#363`, `#382`, `#389`, `#395`, `#397`, `#398`, `#402`, `#340` | `#377` has landed (`aae0c28`); remaining stacked PRs must retarget/verify on merged `main` and rerun real-PG restricted-role tests. Migration numbers are unique across open branches: 016 is owned by `#389` (`016_evidence_org_id.sql`); `#392` was renumbered from 016 to 019 in `f8420da`; `#340` uses 020. |
| Indexer integration | `#369` (foundation), `#385`, `#392`, `#398`, `#379` | `#369` → `#385`/`#392`/`#398` sequencing; reconcile cursor readiness, leases, reorg reconstruction, dead letters on the combined branch |
| Webhooks | `#354` (outbox), `#393` (hardening), `#371` (merged) | `#371` landed; `#393` must preserve `#354` lease and `#371` version-fenced mutation semantics |
| Billing | `#376` (checkout), `#382` (inbox), `#399` (Stripe lifecycle) | `#382` → `#376` → `#399` stacking after migration rollout |
| Relayer / evidence / compute | `#386`, `#378`, `#389`, `#387`, `#340`, `#355` | Distributed nonce/spend reservations (`#386`), evidence budget coordination, hosted proxy operation identity |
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
| Blockchain indexer / reorg / readiness | QT-57, QT-58, QT-84, QT-102, QT-75, QT-74 | All in open PRs: QT-74 `#358`, QT-102 `#369`, QT-57 `#392`, QT-58 `#385`, QT-84 `#398`, QT-75 `#379` |
| Evidence / certification / verifiable credentials | QT-54, QT-55, QT-59, QT-66, QT-89, QT-106, QT-107 | QT-54/55/66/89/106/107 merged; QT-59 in open PR `#378` |
| Webhooks / scanner proxy / relayers | QT-56, QT-80, QT-83, QT-103, QT-105, QT-69 | QT-103/104 merged via `#371`/`#339`; QT-56 `#354`, QT-83 `#393`, QT-80 `#355`, QT-105 `#340`, QT-69 `#386` in review |
| Billing entitlements / webhook replay | QT-65, QT-99, QT-100, QT-101 | QT-101 merged (`#365`); `#376`/`#382`/`#399` in review |
| Scanner / input DoS / resource bounds | QT-60, QT-61, QT-62, QT-70, QT-82, QT-95, QT-92 | QT-62/70/82/92/95 merged; QT-60/61 in review (`#389`, `#387`) |
| Secrets / KMS / supply chain / Docker | QT-64, QT-71, QT-90, QT-94, QT-105 | QT-71/94 merged; QT-90 `#346` and QT-64 `#381` in review; Dependabot coverage restored `#405` |

### Regression coverage

Each merged fix carries at least one revert-proven regression test recorded in
[TEST_EVIDENCE.md](TEST_EVIDENCE.md) (issue → fixing PR → merge commit → evidence). New tests added in
this continuation session:

- `#392` (QT-57): `backend/tests/indexer.test.ts` fail-closed test when reorg migration columns are
  missing; `backend/tests/qt57-reorg-reconstruction.test.ts` applies migration 019 like the runner.
- `#385` (QT-58): `backend/tests/indexer.test.ts` fail-closed test when `indexer_leader_lease` is
  missing; `backend/tests/qt58-indexer-leader.test.ts` applies migration 017.
- `#398` (QT-84, **not pushed** — superseded by concurrent commit `f60b5a8`): confirmation-depth
  safe-head readiness and dead-letter completeness tests were proven locally, then abandoned to
  avoid duplicating the merged implementation.
- `#354` (QT-56): gitleaks fixture replaced with a runtime-composed non-secret value plus a
  value-scoped documented allowlist entry for the historical branch commit.

### Residual risks (explicit)

- Open PRs are **not merged**; their fixes do not protect `main` until the owner merges them.
  The schema-migration foundation `#377` has landed, but the tenant-runner isolation `#373` and the
  remaining schema/indexer PRs are still open, so `main` should not be deployed as "fixed" without them.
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
  for merged fixes range ~690–928 tests depending on the PR era, 0 failures on final runs.
- Migration runner (`#377`, merged as `aae0c28`): `backend/src/db/migrate.ts`, checksummed append-only migrations
  `000_baseline` + numbered files, advisory lock, boot migration via `QTRUST_MIGRATION_DB_URL`.
  Migrations added by open PRs: 005 (tenant snapshots), 006 (KMS), 007 (audit hash version),
  008 (security events), 009 (indexer readiness), 010 (scanner proxy), 011 (billing inbox),
  012 (tenant key lifecycle), 013 (checkout), 014 (session family), 015 (outbox leases),
  016 (evidence org_id, `#389`), 017 (leader lease), 018 (indexer resilience), 019 (reorg created-block, `#392`).
  Open-branch migration numbers are unique; an earlier review of this report flagged that `#389`
  and `#392` both claimed `016`, and the collision was resolved by renumbering `#392` to `019`
  (`f8420da`) before either merges.
- New in this continuation: `019_indexer_reorg_reconstruction.sql` (`#392`, renumbered from 016 in
  `f8420da` after `#389` claimed `016_evidence_org_id.sql` on `#377`) and
  `017_indexer_leader_lease.sql` (`#385`), both append-only, idempotent, applied only by the runner;
  startup guards disable the indexer with a clear warning when they are absent.

### Frontend (Next.js)
- No frontend source changes were made in this continuation. Earlier merged fixes updated the
  certification lifecycle type/copy (`#366`) and enterprise UI wiring; frontend test counts in
  `AGENTS.md` remain the reference (348 expected).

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
- Relayer/indexer/evidence PRs (`#386`, `#378`, `#369`, `#385`, `#392`, `#398`) change backend
  services only.

### Database
- Migration-only schema policy: schema.sql is the immutable baseline; open PRs add numbered,
  idempotent migrations and fail-closed startup checks. Verified with disposable PostgreSQL 16
  containers: existing-schema upgrade, double-apply idempotence, restricted-role grants.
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

### Executed in this continuation session (real commands, real results)

| Command (worktree) | Result |
|---|---|
| `npm --prefix backend test -- tests/indexer.test.ts` (wt-392, after migration 019 + guard + new fail-closed test) | **13 passed** (1 file) |
| `QTRUST_TEST_POSTGRES_URL=postgresql://qtrust:***@127.0.0.1:55432/qt57_test npm --prefix backend test -- tests/qt57-reorg-reconstruction.test.ts` | **1 passed** (real PostgreSQL 16, migration 019 applied) |
| `npm --prefix backend run typecheck` (wt-392) | **passed** (`tsc -p tsconfig.json --noEmit`) |
| psql: apply `019_indexer_reorg_reconstruction.sql` twice to a base-schema DB + backfill check | idempotent; `0xbackfill|77|77` backfill verified |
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

### CI status at snapshot

- Merged `#349`, `#371`, `#333`, `#394`, `#405`, `#406`, `#403`, `#390`: required checks passed before
  merge (owner squash merges).
- `#392` at `72abcb0`: **41 success, 3 skipped, 1 neutral, 0 failed**; migration renumber at
  `f8420da` keeps CI re-running (no schema/behaviour change).
- `#354` at `2f731b1`: **42 success, 3 skipped, 1 neutral, 0 failed** (gitleaks failure from
  `0f6d0c7` fixed by `5abd003` + `c12fb19`).
- `#385`, `#373`, `#397` had queued/pending contexts at snapshot after concurrent pushes; `#397`'s
  earlier 2 real-PG failures were addressed by `652bd9c` (another agent).
- All other open remediation PRs reported 0 failing check contexts; dependabot PRs were queued.

### Not executed / limitations

- No full-suite run was completed by this continuation on the final combined tree; per-PR full-suite
  and real-PG evidence is recorded in the tracker/TEST_EVIDENCE from the PR authors' and reviewer's
  verification runs.
- Contracts (`forge`) were not run here (no contract edits; tool not installed).
- No production DB, Redis, Stripe, RPC, or chain transactions were exercised.
- Host contention (multiple concurrent remediation agents) caused several command timeouts; timed-out
  runs are not reported as passes.

---

## F. Git report

### Continuation session commits (pushed to existing PR branches; no force-push)

| PR | Branch | Commit(s) | Summary |
|---|---|---|---|
| `#354` | `fix/qt56-webhook-outbox` | `5abd003`, `c12fb19`, `f08b88f` | Value-scoped gitleaks allowlist for the historical test fixture; replaced the literal with a runtime-composed non-secret value; merged concurrent branch commits |
| `#392` | `fix/qt57-reorg-reconstruction` | `72abcb0`, `f8420da` | Migration 019 (renumbered from 016 to avoid `#389` collision) for `created_block_number`, revert schema.sql DDL, fail-closed startup guard, updated real-PG test, new missing-migration regression |
| `#385` | `fix/qt58-indexer-leader-failover` | `04eb9a7` | Migration 017 for `indexer_leader_lease`, revert schema.sql DDL, fail-closed startup guard, real-PG test applies migration, new missing-migration regression |
| `#373` | `fix/qt98-normalized-hydration` | `47c7e6a`, `0932a45` | Merged advancing parent `#377` branch twice, resolved `.env.example`/`DEPLOYMENT_GUIDE.md`/`docker-compose.yml`/`qt85-migration-runner.test.ts` conflicts preserving restricted-role guidance |
| `#379` | `fix/qt75-rpc-read-freshness` | `a783ad0` | Merged advancing parent `#369` branch, resolved `verify.ts` snapshot-read conflict keeping block-pinned reads |

Other agents concurrently pushed follow-up commits on `#354`, `#373`, `#385`; those heads (not the
commits above) are the current PR heads.

### PRs created in this continuation
- **One:** this report branch `docs/final-engineering-report` (documentation only). No new
  remediation PRs were opened; all fixes were pushed to their existing source branches.

### Merge blockers
- Owner code-owner approval (`humoge7502` is the sole code owner) and owner merge action are
  required for every open PR. Review state is `CHANGES_REQUESTED` or `REVIEW_REQUIRED` on all 30
  remediation PRs; stack sequencing (migration runner `#377` first) is documented in the tracker and
  in reviewer comments. No PR was merged or closed by this agent.

---

## G. Production readiness assessment

| Dimension | Rating | Basis |
|---|---|---|
| Code completeness | **Strong for merged scope; incomplete for `main` overall** | 36/67 findings merged and CI-verified; 30 fixed in open PRs not yet in `main` |
| Security verification | **Partial** | Comprehensive static/unit/disposable-Postgres regressions for fixes; no external penetration test or formal audit; open PRs not yet protecting `main` |
| Functional verification | **Partial** | Backend/inspector/scanner/frontend/contract suites exist and pass per PR; no single integrated end-to-end deployment run at this snapshot |
| Infrastructure readiness | **Not verified** | Compose/Docker/config changes validated statically in PRs; no staging/production rollout |
| Deployment readiness | **Not ready to declare** | Requires owner merges (migration runner first), migration execution on existing volumes, role provisioning, secrets/config, backup/rollback drill |
| External validation | **None** | No testnet contract transactions, no live payment/webhook provider events, no third-party certification |
| Production operation | **Not started** | No production environment touched |

This is an honest "engineering-complete pending owner merges" state, **not** a production-ready
declaration.

---

## H. Remaining owner actions

Only actions that genuinely require the owner:

1. **Review and merge the 29 open issue PRs plus the `#415` integration PR** (or request further changes). `#377` (migration runner) is merged; suggested order:
   `#369` (indexer readiness) → `#373`/`#321`/`#360`/`#382`/`#385`/`#392`/`#398`/`#389`/`#340`
   (DB/indexer foundation) → webhook/billing/relayer PRs → docs/tooling. Merge authority is the
   owner's per `AGENTS.md`; the agents did not merge anything.
2. **Dependabot:** all four PRs (`#407–#410`) were merged by the owner; only future Dependabot
   updates need review.
3. **Approve code-owner review** on the PRs (branch protection requires the sole code owner
   `humoge7502`).
4. **Provide production configuration/secrets** not present in the repository: `QTRUST_PG_URL` app
   role password, `QTRUST_MIGRATION_DB_URL` owner connection, `QTRUST_TENANT_KEY_PEPPER`,
   `QTRUST_SCAN_TARGET_PEPPER`, `QTRUST_JWT_SECRET`, `QTRUST_KMS_MASTER_KEY`,
   `QTRUST_BILLING_WEBHOOK_SECRET`, RPC URLs, relayer key via environment only.
5. **Run the versioned migrations on existing staging/production volumes** using the owner/admin
   role after `#377` lands; provision the restricted runtime role (`99_app_role.sh` for existing
   volumes) and verify a backup/restore around the upgrade.
6. **Perform external validation when ready:** staging deployment with real Postgres/Redis,
   end-to-end scan → CBOM → plan → evidence → certification → on-chain anchor on an authorized
   testnet with a funded relayer, live Stripe test-mode events, real webhook delivery, and an
   observable monitoring window.
7. **Decide any remaining product/reporting follow-ups** (e.g. whether to keep the dated tracker
   snapshot rows or refresh them after the next merge batch; legacy lint warnings tracked in `#395`).

---

*This report was generated from live GitHub API state, git history, and commands actually executed
in this environment. Any statement not backed by an executed command or a recorded CI result is
marked as pending/owner action.*
