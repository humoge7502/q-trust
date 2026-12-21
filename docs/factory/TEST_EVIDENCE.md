# Test Evidence — Q-Trust Factory Hardening (Stage 7)

**Date:** 2026-12-21/22 · **Branch:** `feat/factory-saas-hardening`
**Rule:** only commands actually executed in this workspace are marked PASS.
Unrun checks are marked BLOCKED / NOT RUN.

## 1. Summary matrix

| Layer | Command | Result | Notes |
|---|---|---|---|
| Backend tests | `cd backend && npx vitest run --reporter=dot` | **PASS ×2 consecutive — 572 passed, 2 skipped (574), 50 files, 59.62s then 59.48s** | After D-01 isolation fix (`vitest.config.ts` `QTRUST_TENANT_PERSISTENCE=0` + `VITEST`/`NODE_ENV=test` guard in `TenantStore`). Includes new `security-hardening.test.ts` (+ buildServer prod fail-closed test), `cto-persistence.test.ts` (+ isolation test), `cto-auth`, `cto-crypto-correctness`, `cto-hardening`, `cto-kms`. Independent audit's 3 non-green runs were on pre-fix HEAD `71f1e51` — see §4 |
| Backend typecheck | `cd backend && npm run typecheck` | **PASS** (exit 0) | `tsc -p tsconfig.json --noEmit` |
| Backend build | `cd backend && npm run build` | **PASS** (exit 0) | `tsc -p tsconfig.json` |
| Frontend typecheck | `cd frontend && npx tsc --noEmit` | **PASS** (exit 0) | after final dashboard edit |
| Frontend lint | `cd frontend && npm run lint` | **PASS** (exit 0) | `eslint .`; fixed `react-hooks/set-state-in-effect` in `enterprise-dashboard.client.tsx` |
| Frontend tests | `cd frontend && npx vitest run --reporter=dot` | **PASS — 347 passed (347), 46 files, 65.53s** | includes route-policy cross-check and dashboard tests |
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
  (non-canonical whitespace), replay → 409, stale timestamp rejected, audit
  events label JWT calls `enterprise-jwt` with org/subject/role.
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
| Backend | 508 passed, 2 skipped, 1 timeout flake (509 total) | **570 passed, 2 skipped (572)** |
| Frontend unit | 339 passed | **347 passed** |
| Frontend typecheck | PASS | PASS |
| Frontend lint | not recorded | **PASS** |
| A11y `/enterprise` | no spec | **2 passed** |
| Model eval script | did not exist | **PASS** |
| Python | blocked (no deps) | **partial**: 481 passed/16 skipped; 3 env failures in 2 files |
| Contracts | unverified | **unverified** (`forge` absent) |

Test-count drift vs `AGENTS.md` expectations (backend 470, frontend 339) is due
to added SaaS/hardening tests and should be reconciled in `AGENTS.md` during the
documentation pass; this run did not lower or skip existing tests.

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

## 5. Environment limitations (not code verdicts)

1. **Subagents unavailable** — all four dispatched factory agents failed with
   `Free usage limit reached. Connect a provider or subscribe to OpenCode Go`.
2. **Python** — temp venv at `%TEMP%\opencode\qtrust-venv` with `sdk`/`inspector`
   editable installs plus `numpy`, `scipy`, `scikit-learn`. `torch` absent;
   Windows Application Control blocks a sklearn native DLL
   (`ImportError: DLL load failed while importing _libsvm_sparse`). This makes
   the full 521-test expectation unattainable locally.
3. **Foundry** — `forge` not installed. Frontend `.next` dev output exists and
   was scanned by the naive whole-tree gitleaks invocation; source trees were
   clean.
4. **No network/staging deploy** — no Docker image build or live compose
   health check was performed; ML `/health` `loaded:true` remains unverified.
