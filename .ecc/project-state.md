# Q-Trust Project Factory State

Single source of truth for the 12-stage Project Factory run. Every stage entry
must cite evidence; a stage is never marked PASS without an attached artifact or
executed command.

## Active run

- **Started:** 2026-12-21
- **Idea:** Production-ready post-quantum cryptographic migration intelligence SaaS
- **Canonical instructions:** `AGENTS.md`
- **Benchmark input:** `.ecc/factory-benchmark.md`
- **Base branch:** `main` @ `36cd6c5` (dirty: 34 staged files, ~7.5k insertions —
  prior uncommitted enterprise SaaS work, preserved)
- **Working branch:** `feat/factory-saas-hardening` (created from `main` with the
  staged work intact; merge is owner-only)

## External resources inspected (2026-12-21)

| Resource | Observation |
|---|---|
| GitHub `humoge7502/q-trust` | Local clone matches `origin/main` @ `36cd6c5`; 34 staged files in working tree |
| HF model `KRISHNAPURI/q-trust-codebert` | **Legacy v1 checkpoint**, superseded: 87.6% eval-path overlap, clean F1 not established. Current model is `KRISHNAPURI/q-trust-crypto-detector` (v4): clean held-out F1 0.9205 dedup / 0.9235 native at 0.50 gate |
| HF dataset `KRISHNAPURI/q-trust-datasets` | 10 subsets, 30,258 rows, 1.1 GB; `MANIFEST.json` distinguishes REAL vs SYNTHETIC_DEMO; RiskBench/migration outcomes are synthetic demo; traces cover 5/10+ PQC sets |

## Baseline evidence (before factory edits)

| Check | Command | Result |
|---|---|---|
| Backend typecheck | `npm --prefix backend run typecheck` | PASS (exit 0) |
| Backend tests | `npx vitest run` (backend) | 508 passed, 2 skipped, **1 failed**: `tests/dependency-discovery.test.ts` HTTP test timed out at 30s under full parallel load; passes in isolation in 1.6s (50s suite / heavy import contention) |
| Frontend typecheck | `npx tsc --noEmit` (frontend) | PASS (exit 0) |
| Frontend tests | `npx vitest run` (frontend) | 339 passed / 339 |
| Python tests | `python -m pytest qtrust_ai scanner-service inspector sdk -q` | BLOCKED: system Python 3.12 has only `pip` (no pytest/numpy/torch); no project venv found |
| Secrets scan (benchmark) | gitleaks working tree (2026-12-21 benchmark) | no leaks found in 139 MB |
| Git hygiene | `git status` | Two accidental PowerShell cache files staged: `backend/Microsoft/.../ModuleAnalysisCache`, `frontend/Microsoft/.../ModuleAnalysisCache` |

## Stage ledger

| # | Stage | Owner agent | Status | Evidence / gap |
|---|---|---|---|---|
| 1 | Research | market-researcher | PASS (pre-existing) | `research/`, `paper/`, `DATASETS.md`, `EXPERIMENTS.md` (E-01..E-17), HF cards inspected; model/dataset lineage explicitly documents leakage correction and synthetic-demo limits |
| 2 | Market validation | startup-strategist | BLOCKED (human validation needed) | `BUSINESS_MODEL.md`, `GROWTH_PLAN_2026-10-23.md`, `growth/` exist; no ≥5 customer interviews or paid-commitment evidence in repo; pricing claims require owner approval. Factory produced discovery + unit-economics hypotheses marked unvalidated |
| 3 | Requirements | product-manager | IN PROGRESS | `PRODUCT.md`, `DESIGN.md`, `docs/ENTERPRISE_SAAS_ARCHITECTURE.md` exist; SaaS stage lacks user stories + testable acceptance criteria (producing) |
| 4 | Architecture | architect | IN PROGRESS | Audit requested: in-memory `TenantStore` vs Postgres migrations/RLS, global KMS, proxy policy class, single-instance state |
| 5 | Design | ui-ux-designer | IN PROGRESS | Enterprise dashboard page exists (`frontend/src/app/enterprise/page.tsx`); a11y/visual QA not yet audited |
| 6 | Implementation | backend/frontend engineers | IN PROGRESS | 34 staged files baseline; critical security/business-logic defects found in billing onboarding/checkout, KMS verify, compose defaults; fixes + tests pending |
| 7 | Testing | tdd-guide + e2e-runner | IN PROGRESS | Baseline: backend 508 pass / 1 flaky timeout, frontend 339 pass; Python blocked; CI/workflow coverage to verify; a11y spec for `/enterprise` missing |
| 8 | Security audit | security-reviewer | IN PROGRESS | Independent security review dispatched; benchmark gitleaks clean; Semgrep blocked on Windows App Control historically → run in CI |
| 9 | Performance | performance-engineer | PENDING | Benchmarks/ and docs/PERFORMANCE.md exist; no before/after for new SaaS routes; test suite import contention observed |
| 10 | Deployment prep | devops-engineer + release-manager | PENDING | docker-compose changes include default JWT/webhook secrets (must fix); staging verification not performed |
| 11 | Documentation | doc-updater | PENDING | README/docs exist; enterprise SaaS docs need accuracy pass after fixes |
| 12 | Launch preparation | startup-strategist | PENDING | `DEFY27_SUBMISSION.md`, `showcase/` exist; launch checklist + analytics events to produce |

## Human gates (must stop and ask owner)

- [ ] **Payments/billing changes** — production payment provider integration,
      real charges, activating paid plans outside explicit test mode.
- [ ] **Pricing claims** — publishing or contracting tier prices.
- [ ] **Production deploy** — any public deployment, DNS, mainnet transactions.
- [ ] **External communications** — customer interviews/outreach, emails, PRs to
      upstream repos, marketplace submissions.
- [ ] **Destructive operations** — branch reset/delete, force-push, data deletion.
- [ ] **Merge to main** — owner-only.

## Audit findings register (live)

| ID | Severity | Finding | Status |
|---|---|---|---|
| F-01 | CRITICAL | `POST /v1/billing/onboard` accepts caller `planTier` (e.g. `enterprise`) and activates it without payment | Open → fixing |
| F-02 | CRITICAL | `POST /v1/billing/checkout` activates paid plans when `activateImmediately: true` or whenever `QTRUST_BILLING_PROVIDER_KEY` is unset (default) | Open → fixing |
| F-03 | HIGH | `kmsManager.verifyHybrid` trusts public keys embedded in the caller-supplied envelope instead of resolving the registered key by `keyId`; forged envelopes from attacker keypairs verify | Open → fixing |
| F-04 | HIGH | Frontend proxy classifies JWT-gated `/v1/enterprise/*` and `/v1/billing/*` as `public-compute`, which attaches the server-side admin API key and misstates policy invariant | Open → fixing |
| F-05 | HIGH | `docker-compose.yml` supplies known default `QTRUST_JWT_SECRET` and billing webhook secret; KMS master key blank → production derives ephemeral seed | Open → fixing |
| F-06 | HIGH | `TenantStore` is entirely in-memory; Postgres migrations + RLS helpers exist but are unused → data loss on restart, no multi-instance consistency | Open → architecture decision + remediation or explicit accepted gap |
| F-07 | MEDIUM | Billing webhook signature verified over re-serialized JSON and dev fallback secret; no replay protection | Open |
| F-08 | MEDIUM | Billing/marketing tier prices ($299 / $1,499) are claims requiring owner approval (human gate) | Recorded |
| F-09 | LOW | Accidental Windows PowerShell `ModuleAnalysisCache` binaries staged in backend/ and frontend/ | Open → unstage/gitignore |
| F-10 | MEDIUM | Full backend suite has a 30s timeout flake in `dependency-discovery.test.ts` under parallel load | Open → root-cause/fix |
| F-11 | MEDIUM | KMS keys are global across tenants and rotated keys are memory-only (lost on restart) | Open → document/scope |
| F-12 | HIGH | No real payment provider integration; checkout is simulated | Human gate / documented gap |
| F-13 | MEDIUM | Python test suite unverifiable in current environment (no deps installed) | Open → attempt minimal setup or record blocked |
| F-14 | PENDING | Independent security/code/architecture review results to be appended | In flight |

## Next actions

1. Commit preserved staged baseline on task branch after removing accidental cache binaries from index (files kept on disk).
2. Collect independent agent audits (security, code, architecture, product validation).
3. TDD fixes for F-01..F-05, F-07, F-09, F-10 with tests/evidence.
4. Add `/enterprise` a11y coverage + visual QA; run full suites; model evaluation reproduction check.
5. Produce requirements, customer discovery + unit economics, security report, deployment/readiness report, launch checklist, update docs.
