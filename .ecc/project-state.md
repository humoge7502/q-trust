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
- **Latest factory commit:** `9171bcd` — stage evidence docs, D-01 test isolation, D-07 serverless fail-closed config, D-11 kms/verify auth, D-09 CI test/eval steps, benchmark results (no push, no merge). Concurrent session has minor uncommitted CodeQL-comment / parser-tweak edits in `server.ts`, `tenant-store.ts`, `dependency-discovery.ts` — preserve, do not discard.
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
| Backend tests | `cd backend && npx vitest run --reporter=dot` | **PASS ×2 consecutive: 572 passed, 2 skipped (574), 50 files, 59.62s / 59.48s** after D-01 fix (vitest `QTRUST_TENANT_PERSISTENCE=0` + TenantStore test guard). Independent audit's 3 non-green runs were on pre-fix `71f1e51` (ambient Postgres contamination; see `TEST_EVIDENCE.md` §4) |
| Backend typecheck/build | `npm run typecheck`; `npm run build` | **PASS** (exit 0) |
| Frontend typecheck/lint | `npx tsc --noEmit`; `npm run lint` | **PASS** (exit 0; fixed `react-hooks/set-state-in-effect`) |
| Frontend tests | `cd frontend && npx vitest run --reporter=dot` | **347 passed (347), 46 files, 65.53s** |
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
| 4 | Architecture | **PARTIAL** | `docs/factory/ARCHITECTURE.md` ADR-01..10; owner decisions open on persistence (`ADR-06`), per-tenant KMS (`ADR-07`), pricing (`ADR-08`), auth depth (`ADR-09`); snapshot persistence implemented but single-writer |
| 5 | Design | **PARTIAL** | `/enterprise` dashboard + pending-payment UX; a11y fixes; axe Playwright spec **2 passed** desktop; mobile project/visual regression not run this pass |
| 6 | Implementation | **PASS** (hardening scope) | Security fixes F-01..F-05/F-07/F-09/CTO-A/D/E/F/G/H implemented + tested; residuals tracked below (F-06/F-11/F-12/CTO-J) |
| 7 | Testing | **PASS (local suites) / PARTIAL overall** | Backend 572 pass/2 skip ×2 consecutive after D-01 isolation fix; frontend 347; a11y 2 pass; model eval PASS; Python partial (481/16 skip); contracts unverified (`forge` absent); coverage not measured; independent subagents blocked by provider quota (independent audit docs exist) |
| 8 | Security audit | **PARTIAL** | `docs/factory/SECURITY_REPORT.md`; critical/high auth+billing+KMS+taxonomy fixed; residual HIGH: persistence multi-instance, billing provider, ML staging verification; gitleaks source clean; owner gates listed |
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
| F-06 / CTO-S3 | HIGH | In-memory TenantStore; RLS unused; no multi-instance | **PARTIAL — blocking** — optional Postgres singleton snapshot hydrate/flush in prod + round-trip test; RLS schema verified live; runtime CRUD not RLS-per-table, single-writer only, no live-DB restart test |
| F-07 / CTO-F | MEDIUM | Webhook HMAC over re-serialized JSON; no replay | **FIXED** — raw-body HMAC, timestamp check, replay 409 (`cto-hardening.test.ts`) |
| F-08 / CTO-I | MEDIUM | Pricing contradiction H1 vs H2 catalog | **GATE** — paid tiers labeled not purchasable/indicative; owner must choose |
| F-09 | LOW | PowerShell cache binaries staged | **FIXED** — untracked from index, gitignored, files kept on disk |
| F-10 | MEDIUM | Backend timeout flake under parallel load | **FIXED (D-01)** — root cause was ambient Postgres `tenant_state_snapshots` access during tests; vitest env + `VITEST`/test guard in TenantStore; regression test; 2 consecutive full runs 572 pass/2 skip (~60s) |
| F-11 / CTO-S6 | MEDIUM | KMS global keys, rotation lost on restart | **PARTIAL** — HKDF-SHA256 rotation + durable metadata restart test pass; still deployment-global, per-tenant scope open (`ADR-07`) |
| F-12 | HIGH | No real payment provider; checkout simulated | **GATE** — no provider shipped; paid plans not purchasable |
| F-13 | MEDIUM | Python suite / contracts unverifiable locally | **PARTIAL** — venv partial 481 pass/16 skip; 3 env failures (torch, App Control sklearn DLL); forge absent (contracts unverified) |
| F-14 | — | Independent review results | **DONE** — `reports/independent_cto_audit_2026-12-21/` (6 docs) |
| CTO-B/C | HIGH/MED | ML service load path + wrong v1 temperature | **PARTIAL** — T=1.841566, ONNX fetch/path/hash, fail-closed prod auth, revision pin check; not runtime-verified in container/staging; compose defaults revision `main`/non-strict unless overridden |
| CTO-D | HIGH | Crypto taxonomy bugs (ECDH→ECDSA, curves unknown, RSA-OAEP key size, unknown compliant) | **FIXED** — `cto-crypto-correctness.test.ts` golden table |
| CTO-E | MED-HIGH | Readiness: signature HNDL, invented DORA compliance, empty estate compliant | **FIXED** — signature vs confidentiality split, empty `no_data`, DORA heuristic non-compliant note (`cto-crypto-correctness.test.ts`) |
| CTO-G | MEDIUM | Audit logs label JWT callers anonymous | **FIXED** — `enterprise-jwt` with org/subject/role (`cto-hardening.test.ts`) |
| CTO-H | MEDIUM | No backend↔proxy policy cross-check | **FIXED** — route enumeration invariant test (`api-route-policy.test.ts:221`) |
| CTO-J | MEDIUM | Two registration endpoints/auth gaps | **PARTIAL** — register delegates to onboarding; logout revocation + tamper tests; email verification/refresh/durable revocation open |
| CTO-K | MEDIUM | Local eval not reproducible from repo | **PARTIAL** — `verify_codebert_eval.py` recomputes metrics from artifacts; full datasets/training corpus remain on HF |
| CTO-L | — | Implementer edited AGENTS.md invariant #1 | **GATE** — owner ratification of `tenant` class required (`ARCHITECTURE.md` ADR-01) |
| D-01 | CRITICAL (release gate) | Backend suite flaky/not reproducible; tests read/write ambient Postgres snapshot | **FIXED (locally verified)** — vitest `QTRUST_TENANT_PERSISTENCE=0`; TenantStore refuses persistence under `NODE_ENV=test`/`VITEST`; 2 full runs 572/2 skip; final-commit CI run not yet observed |
| D-02 | HIGH | Single-row snapshot lost-update across instances; RLS tables unused | **OPEN** — same as F-06 |
| D-03 | HIGH | Tenant API keys created but never verified by auth path (dead surface) | **OPEN** — wire verification or remove endpoints (keyed HMAC digest added, no verifier) |
| D-04 | HIGH | `06_IMPLEMENTATION_STATUS.md` cites absent commit `e0a349e` / non-reproducible counts | **RECORDED** — claims marked invalid in `TEST_EVIDENCE.md` §4 |
| D-05 | MEDIUM | `consumeMeteredUsage` never called — quotas unenforced | **OPEN** |
| D-06 | MEDIUM | JWT revocation in-process only | **OPEN** (logout works in-process; not durable/cross-instance) |
| D-07 | MEDIUM | `assertEnterpriseConfig()` only in standalone start, not `buildServer()` serverless path | **FIXED** — called at buildServer start + regression test (`security-hardening.test.ts`) |
| D-08 | MEDIUM | Webhook replay cache + rate-limit fallback in-memory | **OPEN** — Redis or documented single-instance |
| D-09 | MEDIUM | CI lacks frontend vitest, ml-inference tests, model-eval script | **PARTIAL — FIXED frontend vitest + verify_codebert_eval.py in ci.yml; no dedicated ml-inference job; workflow not run here** |
| D-10 | MEDIUM | ML scripts/artifacts hardcode user absolute paths; eval not rerunnable | **PARTIAL** — artifact verify script works; training scripts not path-configurable |
| D-11 | LOW | `POST /v1/enterprise/kms/verify` no auth preHandler | **FIXED** — `requireEnterpriseAuth` preHandler; anonymous 401 test added |
| D-12 | LOW | `version` not in evidence integrity hash despite comment | **OPEN** — needs ledger versioning decision |
| D-13 | LOW | Operator/relay surface global-key-only; no org-scoped tenant programmatic access | **OPEN — owner decision** |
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
