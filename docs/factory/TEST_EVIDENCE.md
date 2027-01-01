# Test Evidence — Q-Trust Factory Hardening (Stage 7)

**Date:** 2026-12-21/22 · **Branch:** `feat/factory-saas-hardening`
**Rule:** only commands actually executed in this workspace are marked PASS.
Unrun checks are marked BLOCKED / NOT RUN.

## 1. Summary matrix

| Layer | Command | Result | Notes |
|---|---|---|---|
| Backend tests | `cd backend && npx vitest run --reporter=dot` | **PASS ×2 consecutive — 633 passed, 2 skipped (635), 60 files, 114.11s then 82.09s** | After D-01 isolation fix + D-02/03/05/06/08/12 + second wave (D-13 org-scoped relay/write, F-11 per-tenant KMS, CTO-J refresh/email verification, F-06 normalized RLS mirror/hydrate, F-12 Stripe-compatible adapter, analytics events). New suites: `org-scoped-relay`, `per-tenant-kms`, `enterprise-auth-refresh`, `billing-provider`, `tenant-normalized-store`, `analytics-events` plus prior `tenant-persistence-lock`, `tenant-keys`, `usage-metering`, `shared-state-redis`, `evidence-store`, `ml-inference-auth` |
| ML inference tests | `%TEMP%\opencode\qtrust-venv\Scripts\python.exe -m pytest ml-inference/tests -v` | **PASS — 9 passed** | Health v4 contract, optional/strict API-key auth, pinned config, batch auth, input bounds, temperature scaling. Dedicated temp venv (fastapi 0.115.6, pydantic 2.10.4, httpx, pytest); system Python lacks these deps |
| Repo lint (ruff) | `ruff check .` (pinned ruff 0.17.8, `.ruff.toml` select E4/E7/E9/F) | **PASS — all checks passed** | Autofixed 6 unused imports introduced by the D-10 path refactor; no behavior change |
| Backend typecheck | `cd backend && npm run typecheck` | **PASS** (exit 0) | `tsc -p tsconfig.json --noEmit` |
| Backend build | `cd backend && npm run build` | **PASS** (exit 0) | `tsc -p tsconfig.json` |
| Frontend typecheck | `cd frontend && npx tsc --noEmit` | **PASS** (exit 0) | after final dashboard edit |
| Frontend lint | `cd frontend && npm run lint` | **PASS** (exit 0) | `eslint .`; fixed `react-hooks/set-state-in-effect` in `enterprise-dashboard.client.tsx` |
| Frontend tests | `cd frontend && npx vitest run --reporter=dot` | **PASS — 347 passed (347), 46 files, 92.89s** | includes route-policy cross-check (now also scans `requireApiKeyOrEnterprise` routes) and dashboard tests |
| Enterprise a11y (E2E) | `cd frontend && npx playwright test e2e/a11y-enterprise.spec.ts --project=desktop-chromium --reporter=line` | **PASS — 2 passed (42.9s)** | Unauthenticated onboarding + populated workspace tabs; axe critical/serious = 0 |
| Model eval reproducibility | `python scripts/verify_codebert_eval.py` | **PASS — `MODEL EVAL VERIFY: PASS`** | keep_longest n=1779 P=0.9264 R=0.9146 F1=0.9205; v4 overlap 0; v1 overlap 0.8763 flagged not clean |
| Metric consistency | `python scripts/verify_metric_consistency.py` | **PASS — `METRIC CONSISTENCY: PASS`** | after correcting a quoted phrase in `docs/factory/MODEL_EVALUATION.md` that the scanner treated as a claim |
| RLS live (Postgres 16) | migration `backend/src/db/migrations/002_enterprise_saas.sql` applied to `postgres:16-alpine`; `app_user` with `NOBYPASSRLS` | **PASS (executed earlier this run; container removed)** | Own-org rows visible; zero rows without `set_config('app.current_org_id', …)`; cross-tenant INSERT rejected |
| Secret scan (source) | `gitleaks detect --no-git --redact --config .gitleaks.toml --source <dir>` for source trees | **PASS — 0 findings** | Whole-tree scan hit 58 matches only in generated `frontend/.next` chunks/chunk maps, not source (build output untracked) |
| Python suite (partial) | venv + `python -m pytest inspector/tests qtrust_ai/tests scanner-service sdk/tests -o addopts="" -q` excluding 2 env-blocked files | **PARTIAL — 481 passed, 16 skipped (21.90s)** | Excluded files: `inspector/tests/test_audit_remediation.py`, `qtrust_ai/tests/test_intelligence_layer.py` |
| Python suite (excluded files) | same venv, no exclusions | **FAIL — 3 failed, 26 passed, 1 skipped** | 2 failures import `torch` (not installed); 1 expects sklearn path, but Windows App Control blocks sklearn native `_libsvm_sparse` DLL → classifier falls back deterministically |
| Contract tests | `forge test --root contracts` | **BLOCKED** | `forge` not installed / not on PATH here; 233+ contract tests expected per AGENTS.md; run in Linux CI |
| Code coverage (80% target) | — | **NOT RUN** | Coverage threshold not measured in this pass; backend has `@vitest/coverage-v8`, frontend no coverage provider configured. CI/next cycle must produce coverage evidence |
| Staging / docker-compose smoke | — | **NOT RUN** | Requires owner authorization; no public deployment or production access used |

## 2. What the new tests lock down

- **`backend/tests/security-hardening.test.ts`** — paid onboarding escalation
  rejected; checkout stays `pending_payment`; `activateImmediately` gone;
  KMS `verifyHybrid` rejects forged/mismatched/unknown key material; prod config
  assertions reject missing/weak JWT/KMS/webhook secrets.
- **`backend/tests/cto-crypto-correctness.test.ts`** — golden taxonomy labels
  (`ECDHE-P256` → key exchange not ECDSA, `secp256r1`/`prime256v1` resolved,
  `RSA-OAEP-256` not misread as 256-bit RSA key, `SLH-DSA-SHA2-256s`,
  `ML-KEM-768`, `AES-256-GCM`); unknown algorithm neither compliant nor marked
  vulnerable; empty estate `no_data`; signature-only estate not scored with
  confidentiality HNDL; DORA row heuristic and never `compliant`; compliance
  counts sum to total assets.
- **`backend/tests/cto-hardening.test.ts`** — webhook HMAC over exact raw body
  (non-canonical whitespace), replay acknowledged 200 with no duplicate audit
  entry, stale timestamp rejected, audit events label JWT calls
  `enterprise-jwt` with org/subject/role.
- **`backend/tests/cto-auth.test.ts`** — unified registration creates full
  onboarding; logout revokes token; tampered JWT payload rejected.
- **`backend/tests/cto-kms.test.ts`** — rotated hybrid key survives restart
  (envelope + hybrid signature verify) via HKDF-separated durable metadata.
- **`backend/tests/cto-persistence.test.ts`** — `TenantStore` snapshot
  export/import round-trip preserves org/user/membership/project/asset/audit
  chain/subscription/usage; second test proves Postgres persistence is refused
  under the test runner even when `QTRUST_TENANT_PERSISTENCE=1` (D-01). Server
  code hydrates/flushes the snapshot to `tenant_state_snapshots` only outside
  tests when Postgres persistence is enabled; no live-DB restart integration
  test was executed, and runtime isolation is a singleton snapshot rather than
  per-table RLS.
- **`backend/tests/tenant-persistence-lock.test.ts`** — cross-instance snapshot
  flush is serialized by a Postgres advisory lock and guarded by row-version
  optimistic locking; a stale writer raises `TenantSnapshotConflictError`
  instead of silently losing another instance's update (D-02). A second test
  proves concurrent flush attempts do not interleave.
- **`backend/tests/tenant-keys.test.ts`** — `qt_ent_…` tenant keys authenticate
  through a keyed HMAC digest lookup scoped to their organisation, unknown keys
  are rejected, revocation takes effect on the next request, and tenant keys
  cannot mint operator sessions or widen beyond their org (D-03).
- **`backend/tests/usage-metering.test.ts`** — metered routes attribute usage to
  the authenticated org and reject over-quota calls with `402`
  (`quota_exceeded`); `generateEnterpriseReport` no longer double-records usage
  (D-05).
- **`backend/tests/shared-state-redis.test.ts`** — shared Redis client is lazily
  created from `QTRUST_REDIS_URL`/`REDIS_URL`; access-token revocation is
  visible across instances; configured-Redis failures fail closed in production
  and fall back with a warning in development (D-06, D-08).
- **`backend/tests/evidence-store.test.ts`** — ledger version `1.1` includes
  `version` in the integrity hash; legacy `1.0` entries verify only under the
  legacy marker, so editing `version` on a legacy row is detected (D-12).
- **`backend/tests/org-scoped-relay.test.ts`** (D-13) — `/v1/write/*` and
  `/v1/relay/*` accept API keys or enterprise JWTs; org-scoped callers must
  name their own `orgDid` (`org_scope_required` / `org_scope_mismatch`);
  unbound operator keys unchanged; anonymous/garbage tokens 401.
- **`backend/tests/per-tenant-kms.test.ts`** (F-11) — per-org key rings
  (`qtrust-kms-org-<orgId>-v<n>`) derive distinct material, cross-tenant
  verification returns invalid, global-ring signatures rejected for-org,
  rotation is org-only and old envelopes/signatures survive.
- **`backend/tests/enterprise-auth-refresh.test.ts`** (CTO-J) — onboarding
  issues hashed refresh tokens + `emailVerified:false`; refresh rotates,
  replay of rotated token revokes the family; logout revokes refresh family;
  email verification issues/redeems/rejects tampered tokens and reports honest
  `delivered:false` without a provider; snapshot round-trip keeps refresh tokens.
- **`backend/tests/billing-provider.test.ts`** (F-12/F-08) — Stripe signature
  verification/tamper/staleness; checkout stays non-purchasable without
  provider+approval; mocked Stripe Checkout Session form fields (29900 cents
  monthly / 299000 annual); provider failure → 502 with no activation; signed
  webhook activates plan and replay is acknowledged 200 idempotently; deletion →
  canceled/free; customer-id fallback for invoice failures; internal HMAC path
  unchanged.
- **`backend/tests/qt100-billing-*`** (QT-100) — durable event inbox rolled back
  with subscription state before commit, retried once after a 503, duplicate
  inbox rows do not reapply transitions, lost COMMIT acknowledgement is
  recognized from PostgreSQL, and normalized RLS subscription rows stay in the
  same transaction. Pending work is bounded by entry count and a TTL, expired
  transitions are rolled back, multiple distinct events commit/rollback
  atomically, and version-conflict recovery merges unrelated tenant writes
  while preserving pending events and the processed cache. Missing durable
  configuration or schema fails closed in production. Real PostgreSQL
  multi-event, multi-replica failure/recovery and missing-schema cases are
  gated by `QTRUST_TEST_PG_URL`.
- **`backend/tests/tenant-normalized-store.test.ts`** (F-06) — normalized
  mirror no-ops without schema; writes run after per-org RLS `set_config` GUC
  with stale-row cleanup; hydrate maps all normalized tables back into a
  snapshot; returns null without organizations.
- **`backend/tests/analytics-events.test.ts`** — allowlisted analytics props
  drop emails/passwords/code, string cap, structured single log line,
  no-op logger, all 14 declared events emit.
- **`backend/tests/ml-inference-auth.test.ts`** — backend forwards the strict
  `x-api-key` to `ml-inference`; when no key is configured it omits the header
  and surfaces the 401 honestly instead of fabricating probabilities; a wrong
  key never produces a probability payload (D-09).
- **`ml-inference/tests/test_app.py`** — 9 tests over the FastAPI contract:
  health v4 shape, anonymous allowed in non-strict mode, configured-key 401s,
  strict-mode missing-key 503 with `config_issues`, production implies strict,
  pinned config has no issues, batch auth, request bounds, temperature scaling.
- **`scripts/_paths.py` + ML scripts** — all training/eval scripts resolve
  datasets, checkpoints, and output paths through `QTRUST_DATASETS_DIR`,
  `QTRUST_CODEBERT_CHECKPOINT`/`QTRUST_CODEBERT_DIR`, and in-repo defaults;
  checked-in reports no longer contain developer absolute paths (D-10).
- **`frontend/src/lib/__tests__/api-route-policy.test.ts`** — invariant #1
  cross-check: enumerates backend routes using `requireApiKey`/`operatorWrite`
  and asserts proxy class `operator`; verifies CTO-A routes are `operator` and
  tenant routes forward JWT without admin key.
- **`frontend/src/app/api/[...path]/route.test.ts`** — proxy behavior per route
  class, including no server key on tenant requests.
- **`frontend/e2e/a11y-enterprise.spec.ts`** — axe audit of `/enterprise`
  onboarding and populated tabs with deterministic fixtures and anti-vacuity
  content assertions.

## 3. Baseline vs after

| Suite | Baseline (before factory edits) | After hardening |
|---|---|---|
| Backend | 508 passed, 2 skipped, 1 timeout flake (509 total) | **633 passed, 2 skipped (635)** |
| Frontend unit | 339 passed | **347 passed** |
| Frontend typecheck | PASS | PASS |
| Frontend lint | not recorded | **PASS** |
| A11y `/enterprise` | no spec | **2 passed** |
| Model eval script | did not exist | **PASS** |
| Python | blocked (no deps) | **partial**: 481 passed/16 skipped; 3 env failures in 2 files |
| Contracts | unverified | **unverified** (`forge` absent) |

Test-count drift vs `AGENTS.md` expectations (backend 470, frontend 339) is due
to added SaaS/hardening tests; `AGENTS.md` is reconciled to the current verified
counts. This run did not lower or skip existing tests.

## 4. Independent reproducibility caveats

The independent engineering audit (`reports/independent_engineering_audit_2026-12-22/00_INDEPENDENT_ENGINEERING_AUDIT.md`,
HEAD `71f1e51`) confirmed frontend 347/347 and both TypeScript typechecks, but
could not reproduce a green backend full suite: three runs gave 567/3, 556/5,
and 560/1 failures, including `cto-hardening` onboard 409/201 races, hook
timeouts in `cto-auth`/`stage1`/`stage2`, and the `dependency-discovery`
`buildServer()` 30s timeout. It verified that the ambient Postgres
`tenant_state_snapshots` table contained backend test-fixture users
(`founder@startup.example`, `owner@unified.example`, `owner@logout.example`,
`owner@tamper.example`), meaning tests were reading/writing an ambient database
because test setup did not force `QTRUST_TENANT_PERSISTENCE=0`.

**Remediation verified after that audit:** `backend/vitest.config.ts` now sets
`QTRUST_TENANT_PERSISTENCE: "0"`, and `TenantStore.persistenceEnabled()` returns
false under `NODE_ENV=test`/`VITEST` (regression test in `cto-persistence.test.ts`).
`buildServer()` now calls `assertEnterpriseConfig()` so serverless also fails
closed (regression test in `security-hardening.test.ts`). Two consecutive full
backend runs after the fix passed 572/2-skip in ~60s each (the earlier 94.99s
run was pre-fix and slower due to DB hydration contention). Also fixed:
`POST /v1/enterprise/kms/verify` now requires an enterprise Bearer JWT (401
anonymous, D-11) and CI now runs frontend vitest + `verify_codebert_eval.py`
(D-09). These are local working-tree changes after `71f1e51`; CI on the final
commit still needs to be observed. Also,
`reports/independent_cto_audit_2026-12-21/06_IMPLEMENTATION_STATUS.md` cites
commit `e0a349e` and a 523-passed Python run that are not reproducible in this
workspace (commit absent from `git log`); do not rely on those claims.

**Second remediation wave (F-06/F-08/F-11/F-12/CTO-J/CTO-B/D-13, also
uncommitted):** D-13 org-scoped relay/write access (`org-scoped-relay.test.ts`),
F-11 per-tenant KMS rings (`per-tenant-kms.test.ts`), CTO-J rotating refresh
tokens + reuse detection + email verification (`enterprise-auth-refresh.test.ts`,
migration `003_enterprise_auth.sql`), F-06 normalized RLS mirror/hydrate
alongside the locked snapshot (`tenant-normalized-store.ts`,
`tenant-normalized-store.test.ts`), F-12 Stripe-compatible checkout/webhook
adapter env-gated (`billing-provider.test.ts`), F-08 canonical assurance-led
pricing + indicative non-purchasable catalog, CTO-B compose strict
(`QTRUST_CODEBERT_REVISION` required, `QTRUST_ML_ENV=production`,
`QTRUST_ML_STRICT=1`), privacy-safe analytics events
(`analytics-events.test.ts`). After all edits: backend **633 passed, 2 skipped
(635), 60 files ×2 consecutive (114.11s, 82.09s)**; frontend **347 passed, 46 files (92.89s)**; frontend
typecheck + lint PASS. Residual/owner-gated: true per-request repository CRUD
across replicas (F-06 residual), real payment provider credentials + paid
pricing approval, Docker/container staging smoke (daemon unavailable here),
forge/Python-full CI, fresh CI on final commit, merge/push.

## 5. Environment limitations (not code verdicts)

1. **Subagents unavailable** — all four dispatched factory agents failed with
   `Free usage limit reached. Connect a provider or subscribe to OpenCode Go`.
2. **Python** — temp venv at `%TEMP%\opencode\qtrust-venv` with `sdk`/`inspector`
   editable installs plus `numpy`, `scipy`, `scikit-learn`, `fastapi==0.115.6`,
   `pydantic==2.10.4`, `httpx`, `pytest`, and `ruff`. `torch` absent;
   Windows Application Control blocks a sklearn native DLL
   (`ImportError: DLL load failed while importing _libsvm_sparse`). This makes
   the full 521-test expectation unattainable locally; `ml-inference/tests`
   (9 tests) does run in this venv.
3. **Foundry** — `forge` not installed. Frontend `.next` dev output exists and
   was scanned by the naive whole-tree gitleaks invocation; source trees were
   clean.
4. **No network/staging deploy** — no Docker image build or live compose
   health check was performed; ML `/health` `loaded:true` remains unverified.
