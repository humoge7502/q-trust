# Q-Trust Project Factory State

Single source of truth for the 12-stage Project Factory run. Every stage entry
cites evidence; a stage is never marked PASS without an attached artifact or
executed command.

## Active run

- **Started:** 2026-12-21 · **Last updated:** 2026-12-22 (local)
- **Idea:** Production-ready post-quantum cryptographic migration intelligence SaaS
- **Canonical instructions:** `AGENTS.md`
- **Benchmark input:** `.ecc/factory-benchmark.md`
- **Base branch:** `main` @ `36cd6c5`
- **Working branch:** `feat/factory-saas-hardening`
- **Baseline commit:** `f5cc56f` `feat(saas): preserve baseline enterprise SaaS implementation (stages 1-7)`
- **Subsequent commits by concurrent independent-audit sessions:** `71f1e51` (CTO hardening — proxy invariant, taxonomy, ML, durability), `8e78ea1` (CI gates — planner lockfile, token ratchet, CodeQL, e2e), `d584cd3` (metric-gate phrasing fix). No push, no merge — owner-only.
- **Latest factory commit:** `3f6a9e7` — records `9171bcd` / working-tree state (no push, no merge). Uncommitted working-tree changes on top implement both audit waves: D-01..D-12 (isolation, snapshot lock/versioning, tenant API-key verification, metering, shared Redis revocation/replay, ml-inference tests/CI, path-configurable ML scripts, versioned evidence hash), D-13 org-scoped relay/write access, F-11 per-tenant KMS rings, CTO-J refresh tokens + email verification, F-06 normalized RLS mirror/hydrate, F-08 canonical pricing + F-12 Stripe-compatible env-gated adapter, CTO-B compose strictness, analytics events, docs sync. No commit/merge/push made.
- **Issue #218 remediation wave (2026-12-23):** commits `3ca0042` (wave-2 + QT remediations) and `f2e8cbf` (Dependabot consolidation) pushed to `origin/feat/factory-saas-hardening`. Local verification: backend 676 passed / 2 skipped (62 files, vitest maxWorkers=4), frontend 347 passed, backend typecheck/lint/build PASS, contracts non-invariant 231 passed + Issue218Remediations 4 passed + invariant suites 104 passed (forge 1.11.0), storage-layout snapshot committed. Workflow-file edits (ci.yml / publish-docker.yml) are prepared locally but cannot be pushed: gh OAuth token lacks `workflow` scope — owner action required to push or re-auth with `gh auth refresh -s workflow`. Residual issue #218 items intentionally deferred as breaking/architectural: QT-25 (EIP-712 deadline — ABI/typed-data version bump), QT-27 (vendor-owned product IDs), QT-32 (split api/worker entrypoints), QT-38 (file splits), QT-20 on-chain head anchor; QT-216 Actions bump blocked by workflow scope.
- **Overall verdict:** **NOT READY FOR PUBLIC LAUNCH / MERGE PENDING OWNER GATES.**
  Critical authorization/billing/taxonomy defects fixed and locally tested;
  blockers remain for persistence/multi-instance, per-tenant KMS, real billing
  provider, pricing decision, and staging/CI verification.

## External resources inspected (2026-12-21)

| Resource | Observation |
|---|---|
| GitHub `humoge7502/q-trust` | Local clone matches `origin/main` @ `36cd6c5`; prior staged enterprise SaaS work preserved in baseline commit `f5cc56f` |
| HF model `KRISHNAPURI/q-trust-codebert` | **Legacy v1 checkpoint**, superseded: 87.6% eval-path overlap (0.8763 recomputed), clean F1 not established. Must not be presented as the production model |
| HF model `KRISHNAPURI/q-trust-crypto-detector` | Model of record (v4): clean de-duplicated keep_longest F1 **0.9205** (n=1779), ML-alone ~0.9047; temperature `1.841566`, ECE ~0.388 (temperature-scaled, not well-calibrated) |
| HF dataset `KRISHNAPURI/q-trust-datasets` | 10 subsets, 30,258 rows, 1.1 GB; `MANIFEST.json` marks REAL vs SYNTHETIC_DEMO; RiskBench/migration outcomes synthetic demo |
| Independent CTO audit | `reports/independent_cto_audit_2026-12-21/` (6 docs, findings CTO-A..L, S-1..S-12) preserved; fixes kept and verified. A second read-only audit `reports/independent_engineering_audit_2026-12-22/` (D-01..D-15) found test-suite ambient-DB contamination, snapshot lost-update semantics, dead tenant API-key surface, metering unenforced, in-memory revocation/replay, CI gaps. Its non-green backend runs supersede any single-run green claim for release gating |

## Final evidence summary (after hardening)

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd backend && npx vitest run --reporter=dot` | **PASS ×2 consecutive: 633 passed, 2 skipped (635), 60 files (114.11s, 82.09s)**. Independent audit's 3 non-green runs were on pre-fix `71f1e51` (ambient Postgres contamination; see `TEST_EVIDENCE.md` §4) |
| Backend typecheck/build | `npm run typecheck`; `npm run build` | **PASS** (exit 0) |
| Frontend typecheck/lint | `npx tsc --noEmit`; `npm run lint` | **PASS** (exit 0; fixed `react-hooks/set-state-in-effect`) |
| Frontend tests | `cd frontend && npx vitest run --reporter=dot` | **347 passed (347), 46 files, 92.89s** |
| ML inference tests | `%TEMP%\opencode\qtrust-venv\Scripts\python.exe -m pytest ml-inference/tests -v` | **9 passed** (temp venv; fastapi 0.115.6/pydantic 2.10.4/httpx/pytest) |
| Repo lint (ruff) | `ruff check .` (pinned ruff 0.17.8, `.ruff.toml`) | **PASS** (fixed 6 unused imports from D-10 refactor) |
| Enterprise a11y | `npx playwright test e2e/a11y-enterprise.spec.ts --project=desktop-chromium` | **2 passed (42.9s)** |
| Model eval | `python scripts/verify_codebert_eval.py` | **PASS** (`MODEL EVAL VERIFY: PASS`) |
| Metric consistency | `python scripts/verify_metric_consistency.py` | **PASS** |
| Performance baseline | `cd backend && npx tsx scripts/bench-saas.ts --out ../docs/factory/benchmark-results.json` | **PASS**; artifact `docs/factory/benchmark-results.json` |
| Secret scan (source) | gitleaks 8.30.1 `.gitleaks.toml` on source trees | **0 findings** (whole-tree incl. `frontend/.next` generated chunks: 58 third-party bundle hits, not source) |
| RLS live | migration `002_enterprise_saas.sql` on `postgres:16-alpine`, `app_user NOBYPASSRLS` | **PASS** (own-org only; zero rows without GUC; cross-tenant INSERT denied) |
| Python suite | temp venv, 4 suites excluding 2 env-blocked files | **PARTIAL: 481 passed, 16 skipped**; excluded files 3 failed/26 passed/1 skipped (torch absent; Windows App Control blocks sklearn DLL) |
| Contracts | `forge test --root contracts` | **BLOCKED** (`forge` absent locally; run on Linux CI) |
| Coverage (80%) | — | **NOT RUN / NOT MEASURED** this pass |
| Staging/compose smoke | — | **NOT RUN** (owner authorization required) |

## Stage ledger

| # | Stage | Status | Evidence / gap |
|---|---|---|---|
| 1 | Research | **PASS** (pre-existing) | `research/`, `paper/`, `DATASETS.md`, `EXPERIMENTS.md`; HF lineage + leakage correction verified; `docs/factory/MODEL_EVALUATION.md`, `scripts/verify_codebert_eval.py` PASS |
| 2 | Market validation | **BLOCKED — human validation needed** | `docs/factory/CUSTOMER_DISCOVERY.md`, `UNIT_ECONOMICS.md` (hypotheses, explicitly unvalidated); no ≥5 customer interviews or paid commitments; pricing requires owner approval |
| 3 | Requirements | **PASS** | `docs/factory/REQUIREMENTS.md` with user stories, acceptance criteria, traceability; `PRODUCT.md`/`DESIGN.md`/`ENTERPRISE_SAAS_ARCHITECTURE.md` preserved |
| 4 | Architecture | **PARTIAL** | `docs/factory/ARCHITECTURE.md` ADR-01..10; per-tenant KMS (ADR-07), pricing canonicalization (ADR-08), refresh/email verification (ADR-09), and normalized RLS mirror (ADR-06) implemented; residual owner/architectural: per-request repository CRUD across replicas (ADR-06) |
| 5 | Design | **PARTIAL** | `/enterprise` dashboard + pending-payment UX; a11y fixes; axe Playwright spec **2 passed** desktop; mobile project/visual regression not run this pass |
| 6 | Implementation | **PASS** (hardening scope) | Security fixes F-01..F-05/F-07/F-09/CTO-A/D/E/F/G/H implemented + tested; residuals tracked below (F-06/F-11/F-12/CTO-J) |
| 7 | Testing | **PASS (local suites) / PARTIAL overall** | Backend 633 pass/2 skip (635), 60 files; frontend 347; ml-inference 9; a11y 2 pass; model eval/metric/paper-claims PASS; ruff PASS; Python other suites partial (481/16 skip); contracts unverified (`forge` absent); coverage not measured; fresh CI on final commit not observed |
| 8 | Security audit | **PARTIAL (owner gates)** | `docs/factory/SECURITY_REPORT.md`; critical/high auth+billing+KMS+taxonomy fixed; D-13/F-11/CTO-J/F-12 adapter/F-06 normalized mirror/analytics implemented; residual: multi-replica repository CRUD, real provider keys/pricing approval, staging container verification; gitleaks source clean; owner gates listed |
| 9 | Performance | **PASS** (local baseline) | `docs/factory/PERFORMANCE.md` + `benchmark-results.json` (in-process warm inject p95: scan deps 1.68ms, readiness 1.14ms, AI recs 0.77ms, assist 0.52ms, onboard scrypt 52.91ms); production load/staging not measured |
| 10 | Deployment prep | **PARTIAL** | `docs/factory/DEPLOYMENT_READINESS.md`: compose topology, required secrets, strict ML env, CI inventory, rollback/launch gates; no image build/compose smoke/staging deploy performed |
| 11 | Documentation | **PASS** | `docs/factory/*` evidence set complete; `docs/ENTERPRISE_SAAS_ARCHITECTURE.md` accuracy updates; doc drift list recorded in `DEPLOYMENT_READINESS.md` §4 (pricing, persistence claims, stale AGENTS counts, HF model identity, compliance wording) |
| 12 | Launch preparation | **BLOCKED — owner gates** | `docs/factory/LAUNCH_CHECKLIST.md` (launch gates, analytics event spec, runbook, external comms gate); human gates remain: pricing, payments, customer validation, staging/deploy, merge, external comms |

## Human gates (must stop and ask owner)

- [ ] **Payments/billing changes** — real payment provider integration, real
      charges, activating paid plans. Paid tiers currently not purchasable.
- [ ] **Pricing claims** — choose canonical catalog (assurance-led vs seat SaaS)
      and publish/contract tier prices.
- [ ] **Production deploy** — any public deployment, DNS, mainnet transactions,
      staging environment creation.
- [ ] **External communications** — customer interviews/outreach, emails, public
      posts, PRs to upstream repos, HF model-card edits, marketplace submissions.
- [ ] **Destructive operations** — branch reset/delete, force-push, data deletion.
- [ ] **Merge to main** — owner-only; also ratify `AGENTS.md` invariant #1
      `tenant` class addition (CTO-L) and persistence scope (`ADR-06`).

## Audit findings register (final status)

Statuses: FIXED = change + local test; PARTIAL = reduced with named residual;
OPEN = unresolved; GATE = owner decision/authorization.

| ID / CTO ref | Severity | Finding | Status |
|---|---|---|---|
| F-01 | CRITICAL | Onboard accepted caller `planTier` and activated paid plan free | **FIXED** — onboard always free/paid rejected 400 (`security-hardening.test.ts`) |
| F-02 | CRITICAL | Checkout auto-activated paid via `activateImmediately`/unset provider | **FIXED** — `pending_payment`; only verified webhook can activate (`security-hardening.test.ts`, `cto-hardening.test.ts`) |
| F-03 | HIGH | KMS `verifyHybrid` trusted envelope-embedded keys | **FIXED** — resolves registered key by `keyId`, pubkey match, fail-closed (`cto-kms.test.ts`) |
| F-04 / CTO-A | HIGH | Proxy admin-key lending / misclassified `requireApiKey` routes | **FIXED** — `tenant` class + operator routes + cross-check test (`api-route-policy.test.ts:221`) |
| F-05 | HIGH | Compose default JWT/webhook secrets; empty KMS in prod | **FIXED** — `assertEnterpriseConfig`, prod throws, compose `${VAR:?}` |
| F-06 / CTO-S3 | HIGH | In-memory TenantStore; RLS unused; no multi-instance | **PARTIAL — reduced** — optional Postgres locked singleton snapshot (D-02 advisory lock + row-version conflict); F-06 normalized RLS tables now mirrored in same transaction and hydrated on boot (`tenant-normalized-store.ts`, migrations 002/003; injected-pool unit tests); runtime still in-memory working set flushed at `onSend`, not per-request repository across replicas; no live-DB integration test local |
| F-07 / CTO-F | MEDIUM | Webhook HMAC over re-serialized JSON; no replay | **FIXED** — raw-body HMAC, timestamp check, replay 409 (`cto-hardening.test.ts`) + Redis-backed replay (D-08) |
| F-08 / CTO-I | MEDIUM | Pricing contradiction H1 vs H2 catalog | **RESOLVED (product) — pricing approval owner gate** — `/pricing` assurance-led is canonical; seat catalog labelled indicative/not purchasable with single backend source + unsupported claims removed; owner sets paid prices/enablement |
| F-09 | LOW | PowerShell cache binaries staged | **FIXED** — untracked from index, gitignored, files kept on disk |
| F-10 | MEDIUM | Backend timeout flake under parallel load | **FIXED (D-01)** — root cause was ambient Postgres `tenant_state_snapshots` access during tests; vitest env + `VITEST`/test guard in TenantStore; regression test; full backend suite 633 pass/2 skip (635), 60 files |
| F-11 / CTO-S6 | MEDIUM | KMS global keys, rotation lost on restart | **FIXED (locally verified)** — per-org KMS rings `qtrust-kms-org-<orgId>-v<n>` with isolated list/sign/verify/rotate; cross-tenant verify invalid; global ring kept for compatibility; HKDF + durable metadata (`per-tenant-kms.test.ts`, `cto-kms.test.ts`); HSM integration future |
| F-12 | HIGH | No real payment provider; checkout simulated | **FIXED (adapter, env-gated; real charges owner gate)** — Stripe-compatible Checkout Session + `Stripe-Signature` webhook adapter over HTTPS, live only with provider=stripe + key + `QTRUST_BILLING_PRICING_APPROVED=1`; activation only via verified webhook; mocked-fetch tests (`billing-provider.test.ts`) |
| F-13 | MEDIUM | Python suite / contracts unverifiable locally | **PARTIAL** — venv partial 481 pass/16 skip; 3 env failures (torch, App Control sklearn DLL); ml-inference 9 pass; forge absent (contracts unverified) |
| F-14 | — | Independent review results | **DONE** — `reports/independent_cto_audit_2026-12-21/` (6 docs) |
| CTO-B/C | HIGH/MED | ML service load path + wrong v1 temperature | **FIXED compose strictness (container unverified)** — T=1.841566, ONNX fetch/path/hash, fail-closed prod auth, revision pin check; compose now requires `QTRUST_CODEBERT_REVISION` (no `main` default) + `QTRUST_ML_ENV=production` + `QTRUST_ML_STRICT=1`; container `/health loaded:true` not observed (Docker daemon unavailable) |
| CTO-D | HIGH | Crypto taxonomy bugs (ECDH→ECDSA, curves unknown, RSA-OAEP key size, unknown compliant) | **FIXED** — `cto-crypto-correctness.test.ts` golden table |
| CTO-E | MED-HIGH | Readiness: signature HNDL, invented DORA compliance, empty estate compliant | **FIXED** — signature vs confidentiality split, empty `no_data`, DORA heuristic non-compliant note (`cto-crypto-correctness.test.ts`) |
| CTO-G | MEDIUM | Audit logs label JWT callers anonymous | **FIXED** — `enterprise-jwt` with org/subject/role (`cto-hardening.test.ts`) |
| CTO-H | MEDIUM | No backend↔proxy policy cross-check | **FIXED** — route enumeration invariant test (`api-route-policy.test.ts:221`) |
| CTO-J | MEDIUM | Two registration endpoints/auth gaps | **FIXED (locally verified; no built-in SMTP)** — register delegates to onboarding; shared Redis revocation; rotating refresh tokens with reuse/family revocation (`/auth/refresh`); logout revokes refresh family; email verification tokens + honest delivery flag; migration 003 (`enterprise-auth-refresh.test.ts`) |
| CTO-K | MEDIUM | Local eval not reproducible from repo | **PARTIAL** — `verify_codebert_eval.py` recomputes metrics from artifacts; full datasets/training corpus remain on HF |
| CTO-L | — | Implementer edited AGENTS.md invariant #1 | **GATE** — owner ratification of `tenant` class required (`ARCHITECTURE.md` ADR-01) |
| D-01 | CRITICAL (release gate) | Backend suite flaky/not reproducible; tests read/write ambient Postgres snapshot | **FIXED (locally verified)** — vitest `QTRUST_TENANT_PERSISTENCE=0`; TenantStore refuses persistence under `NODE_ENV=test`/`VITEST`; full runs **633/2 skip (635), 60 files**; final-commit CI run not yet observed |
| D-02 | HIGH | Single-row snapshot lost-update across instances; RLS tables unused | **FIXED (persistence safety, locally verified)** — Postgres advisory lock + row-version optimistic check; stale flush raises `TenantSnapshotConflictError` (`tenant-persistence-lock.test.ts`); runtime still singleton snapshot, not RLS CRUD (F-06 remains) |
| D-03 | HIGH | Tenant API keys created but never verified by auth path (dead surface) | **FIXED (locally verified)** — `qt_ent_` keyed-HMAC digest lookup scoped to org; revocation effective next request; cannot mint operator sessions (`tenant-keys.test.ts`) |
| D-04 | HIGH | `06_IMPLEMENTATION_STATUS.md` cites absent commit `e0a349e` / non-reproducible counts | **RECORDED** — claims marked invalid in `TEST_EVIDENCE.md` §4 |
| D-05 | MEDIUM | `consumeMeteredUsage` never called — quotas unenforced | **FIXED (locally verified)** — metering middleware attributes org usage and enforces quotas (`402 quota_exceeded`); duplicate recording removed (`usage-metering.test.ts`) |
| D-06 | MEDIUM | JWT revocation in-process only | **FIXED (locally verified)** — shared Redis revocation via `shared-redis.ts`/`enterprise-auth.ts`; logout awaits revocation (503 on failure); prod fail-closed, dev warns/falls back (`shared-state-redis.test.ts`) |
| D-07 | MEDIUM | `assertEnterpriseConfig()` only in standalone start, not `buildServer()` serverless path | **FIXED** — called at buildServer start + regression test (`security-hardening.test.ts`) |
| D-08 | MEDIUM | Webhook replay cache + rate-limit fallback in-memory | **FIXED (locally verified)** — Redis `SET PX NX` replay protection when configured; prod fail-closed, dev in-memory fallback; startup warns if prod lacks Redis (`shared-state-redis.test.ts`) |
| D-09 | MEDIUM | CI lacks frontend vitest, ml-inference tests, model-eval script | **FIXED (locally verified; workflow not run)** — frontend vitest + `verify_codebert_eval.py` + dedicated `ml-inference` job (`ml-inference/tests/` 9 passed, `ml-inference-auth.test.ts` 3 passed); fresh CI still to observe |
| D-10 | MEDIUM | ML scripts/artifacts hardcode user absolute paths; eval not rerunnable | **FIXED (locally verified)** — `scripts/_paths.py` + `QTRUST_DATASETS_DIR`/`QTRUST_CODEBERT_CHECKPOINT`/`QTRUST_CODEBERT_DIR` env overrides, in-repo defaults; scripts + artifacts scrubbed; `docs/ML_REPRODUCIBILITY.md` §4; training not rerun |
| D-11 | LOW | `POST /v1/enterprise/kms/verify` no auth preHandler | **FIXED** — `requireEnterpriseAuth` preHandler; anonymous 401 test added |
| D-12 | LOW | `version` not in evidence integrity hash despite comment | **FIXED (locally verified)** — ledger `1.1` hashes `version`; legacy `1.0` accepted only under marker so editing `version` is detected; new entries write `1.1` (`evidence-store.test.ts`) |
| D-13 | LOW | Operator/relay surface global-key-only; no org-scoped tenant programmatic access | **FIXED (locally verified)** — `requireApiKeyOrEnterprise` + `requireOrgScopedWrite`/`requireOptionalOrgScope`; org-scoped credentials need matching `orgDid` on write, optional match on relay; operator keys unchanged (`org-scoped-relay.test.ts`) |
| D-14 | LOW | `deploy/STATUS.md` stale counts | **ACCEPTED** (superseded note) |
| D-15 | INFO | ML F1 ceiling is regex-label noise | **ACCEPTED** documented limitation |

## Deliverables in `docs/factory/`

- `REQUIREMENTS.md` — stories, acceptance criteria, traceability
- `CUSTOMER_DISCOVERY.md` — ICP, interview script, hypotheses (unvalidated)
- `UNIT_ECONOMICS.md` — cost/revenue model hypotheses (unvalidated)
- `ARCHITECTURE.md` — ADR-01..10, scalability/multi-tenancy table
- `MODEL_EVALUATION.md` — HF/model/dataset audit + reproducible metrics
- `SECURITY_REPORT.md` — findings, fixes, verified properties, open risks
- `TEST_EVIDENCE.md` — executed commands/results, environment limits
- `PERFORMANCE.md` + `benchmark-results.json` — local in-process baseline
- `DEPLOYMENT_READINESS.md` — topology, secrets, CI, docs accuracy pass
- `LAUNCH_CHECKLIST.md` — launch gates, analytics events, runbook, comms gate

## Next actions (post-factory, before public launch)

1. Owner decisions: pricing (`ADR-08`), persistence scope (`ADR-06`), per-tenant
   KMS (`ADR-07`), invariant ratification (`CTO-L`), merge authorization.
2. Wire Postgres repository CRUD + RLS (or formally scope single-instance
   snapshot) with restart integration test; receipt/audit durability.
3. Real payment provider integration + paid activation test (human gate F-12);
   reconcile pricing copy across `BUSINESS_MODEL.md`, `/pricing`, `billing.ts`.
4. Run authoritative Linux CI: contracts (`forge`), full Python (torch + sklearn),
   coverage ≥80%, Docker build + compose staging smoke (`/health` ml-inference
   `loaded:true`), secret scan on clean checkout.
5. Implement launch analytics events from `LAUNCH_CHECKLIST.md` §3 with tests.
6. Conduct 3–5 design-partner interviews; update discovery/unit economics with
   real evidence; then owner-approved beta launch.
