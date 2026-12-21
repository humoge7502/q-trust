# Security Report — Q-Trust Factory Hardening (Stage 8)

**Date:** 2026-12-21 (local verification 2026-12-21/22) · **Branch:**
`feat/factory-saas-hardening` · **Verdict: hardening implemented and locally
verified; NOT READY for public exposure.** Open HIGH items below are owner /
next-cycle gates, not silently accepted risks.

## 1. Scope and method

Surfaces reviewed: Fastify backend (`backend/src`), Next.js same-origin proxy
(`frontend/src/app/api/[...path]/route.ts`, `frontend/src/lib/api-route-policy.ts`),
enterprise dashboard (`frontend/src/components/enterprise-dashboard.client.tsx`),
billing + KMS + tenant store services, `ml-inference`, `docker-compose.yml`,
`.env.example`, and the Postgres RLS migration.

Method:
- In-session manual audit with executed tests, plus a concurrent independent
  CTO review stored under `reports/independent_cto_audit_2026-12-21/`
  (`00_CTO_REVIEW.md`, `04_SECURITY_THREAT_MODEL.md`).
- The four dispatched factory subagents (security-reviewer, typescript-reviewer,
  architect, startup-strategist) could not run: OpenCode returned
  `Free usage limit reached. Connect a provider or subscribe to OpenCode Go`.
  Independent-agent coverage therefore comes from the separate CTO audit
  documents, not from subagent runs. This is a process gap, recorded honestly.
- No penetration testing, external scanning service, or production access was
  used. No secrets were printed or committed.

## 2. Finding status

Statuses: **FIXED** = code change + test verified locally; **PARTIAL** = part of
the risk reduced, residual gap named; **OPEN** = unresolved; **HUMAN GATE** =
requires owner decision/authorization.

| ID / CTO ref | Severity | Finding | Status | Evidence / residual |
|---|---|---|---|---|
| F-01 | CRITICAL | `POST /v1/billing/onboard` accepted caller `planTier` (e.g. `enterprise`) and activated it without payment | **FIXED** | Onboarding always creates `free`; paid `planTier` rejected 400 (`backend/src/routes/billing.ts`, `backend/src/services/billing.ts`); covered by `backend/tests/security-hardening.test.ts` |
| F-02 | CRITICAL | `POST /v1/billing/checkout` activated paid plans via `activateImmediately` or default dev fallback | **FIXED** | Checkout returns `pending_payment`; `activateImmediately` removed; only verified billing webhook can change paid state; covered by `security-hardening.test.ts` and `cto-hardening.test.ts` |
| F-03 | HIGH | `kmsManager.verifyHybrid` trusted envelope-embedded public keys; forged envelopes verified | **FIXED** | Resolves registered key version by `keyId`, requires matching public keys, verifies only against registered keys; unknown/mismatch fails closed (`backend/src/services/kms-provider.ts`; `security-hardening.test.ts`, `cto-kms.test.ts`) |
| F-04 / CTO-A | HIGH | Proxy classified JWT-gated `/v1/enterprise/*`, `/v1/billing/*` as `public-compute` (attached server admin key); `POST /v1/scan/dependencies`, `/v1/ai/codebert/classify`, `/v1/ai/dependencies/analyze` were `public-*` despite backend `requireApiKey` | **FIXED** | Added `tenant` proxy class (forwards Bearer JWT, never the admin key); moved the three `requireApiKey` routes to `operator`; cross-check test at `frontend/src/lib/__tests__/api-route-policy.test.ts` ("invariant #1: every backend requireApiKey route is proxy-classified operator"). `AGENTS.md` invariant #1 updated to 4 classes — **owner ratification still required (CTO-L)** |
| F-05 | HIGH | `docker-compose.yml` shipped known default JWT/webhook secrets; empty KMS master key derived ephemeral data | **FIXED** | `assertEnterpriseConfig()` at server start; prod throws without `QTRUST_JWT_SECRET` (>=32), `QTRUST_KMS_MASTER_KEY` (64 hex), `QTRUST_BILLING_WEBHOOK_SECRET` (>=16); compose uses `${VAR:?}` and no defaults (`backend/src/services/enterprise-config.ts`, `docker-compose.yml`, `.env.example`) |
| F-06 / CTO-S3 | HIGH | `TenantStore` was entirely in-memory; Postgres migrations/RLS unused; restart loses data and multi-instance consistency is absent. Independent audit D-02: snapshot overwrite/lost-update across instances | **PARTIAL — BLOCKING** | RLS migration `002_enterprise_saas.sql` applied on `postgres:16-alpine` and verified with a `NOBYPASSRLS` role (own-org rows only; zero rows without GUC; cross-tenant INSERT rejected). Snapshot export/import round-trip test added (`backend/tests/cto-persistence.test.ts`). Concurrent CTO-audit work added optional durable **singleton snapshot** persistence: when Postgres is configured and `NODE_ENV=production` (or `QTRUST_TENANT_PERSISTENCE=1`), `TenantStore` hydrates from and flushes to `tenant_state_snapshots` via `onSend`/`onClose` (`backend/src/services/tenant-store.ts`, `backend/src/server.ts`). Residual: runtime CRUD is still one in-memory map serialized as a single JSONB row; RLS per-table schema is not the runtime path; single-writer only (no horizontal scaling); flush failures only log a warning; missing optimistic locking/advisory lock means concurrent instances silently overwrite each other; no live-DB restart integration test was run. **Do not market as horizontally scalable / RLS-isolated SaaS** (`ADR-06`) |
| F-07 / CTO-F | MEDIUM | Billing webhook HMAC over re-serialized JSON; no replay protection | **FIXED** | Raw JSON bytes captured before parsing; HMAC over raw body; timestamp tolerance; replay cache rejects duplicate event/signature with 409 (`backend/src/services/billing.ts`, `backend/src/routes/billing.ts`; `cto-hardening.test.ts`) |
| F-08 / CTO-I | MEDIUM | Pricing contradiction: H1 assurance-led model vs H2 seat SaaS $299/$1,499 in `PLAN_CATALOG` | **HUMAN GATE** | Paid tiers are not purchasable (checkout stays `pending_payment`); single source of truth not chosen (`ADR-08`) |
| F-09 | LOW | Accidental PowerShell `ModuleAnalysisCache` binaries staged | **FIXED** | Removed from index (files retained on disk), `.gitignore` updated |
| F-10 | MEDIUM | 30s timeout flake in `dependency-discovery.test.ts` under full parallel load | **FIXED (D-01)** | Root cause was test isolation: ambient Postgres `tenant_state_snapshots` hydration/flush during tests. After forcing `QTRUST_TENANT_PERSISTENCE=0` in vitest config and refusing persistence under `NODE_ENV=test`/`VITEST`, two consecutive full runs passed 572/2-skip (59.62s, 59.48s); regression test in `cto-persistence.test.ts` |
| F-11 / CTO-S6 | MEDIUM | KMS keys global across tenants; rotated keys lost on restart | **PARTIAL** | Rotation now derives via HKDF-SHA256 with per-purpose info strings and persists version metadata; restart-survival test (`cto-kms.test.ts`) passes. Key ring is still deployment-global — per-tenant keys or documented single-tenant boundary open (`ADR-07`) |
| F-12 | HIGH | No real payment provider; checkout simulated | **HUMAN GATE** | Paid activation requires verified webhook; no provider integration shipped. Paid tiers explicitly not purchasable |
| F-13 | MEDIUM | Python suite unverifiable (no deps); contracts `forge` absent | **PARTIAL** | Venv created; 481 passed, 16 skipped on `inspector` + `qtrust_ai` + `scanner-service` + `sdk` excluding 2 env-blocked files. Excluded files: 3 failed / 26 passed / 1 skipped — 2 failures need `torch` (absent), 1 needs working sklearn native DLL (Windows App Control blocks `_libsvm_sparse`). `forge` not installed: contract suite unverified. Details in `TEST_EVIDENCE.md` |
| F-14 | — | Independent review results appended | **DONE** | `reports/independent_cto_audit_2026-12-21/` (6 documents) |
| CTO-B / CTO-C | HIGH/MEDIUM | ML service could not load model in compose; wrong v1 temperature 1.2142 shipped for v4 | **PARTIAL** | Temperature corrected to v4 `1.841566`; service documents ML-alone F1 ~0.9047 vs ensemble 0.9205 and calls itself "temperature-scaled"; `onnxruntime` added, ONNX fetch/path + SHA-256 verification, fail-closed prod auth (503 without key) and revision-pin check added (`ml-inference/app.py`, `Dockerfile`, `requirements.txt`). **Not verified in a built container/staging**: compose defaults `QTRUST_CODEBERT_REVISION=main` and does not set strict mode, so production must pass a commit SHA + `QTRUST_ML_ENV=production`/`QTRUST_ML_STRICT=1` |
| CTO-D | HIGH | Crypto taxonomy bugs: ECDHE-P256 → ECDSA; `secp256r1` unknown; `RSA-OAEP-256` key-size misparse; unknown counted NIST IR 8547 pass | **FIXED** | KEX rules precede signature rules; curve aliases added; key-size parser strips mode/hash suffixes; `SLH-DSA-*-256s` recognized; PQC category separated from key size; unknowns not compliant (`backend/src/services/crypto-identifier.ts`; golden table `backend/tests/cto-crypto-correctness.test.ts`) |
| CTO-E | MEDIUM-HIGH | Readiness model: Mosca applied to signatures; invented DORA "compliant"; empty estate 100/compliant | **FIXED** | Signature-only uses integrity deadline vs confidentiality HNDL; empty estate → `no_data`/`N/A`; DORA row is `heuristic-gap-analysis`, never `compliant`, with explicit not-a-legal-determination note; heuristic constants/version documented (`backend/src/services/pqc-readiness.ts`; `cto-crypto-correctness.test.ts`) |
| CTO-G | MEDIUM | Audit logs stamped JWT callers as `anonymous` | **FIXED** | Audit plugin reads `request.enterpriseUser`, logs `auth:"enterprise-jwt"` with org/subject/role (`backend/src/plugins/audit.ts`; `cto-hardening.test.ts`) |
| CTO-H | MEDIUM | No backend↔proxy policy cross-check test | **FIXED** | Test enumerates backend routes using `requireApiKey`/`operatorWrite` and asserts proxy classification `operator` (`frontend/src/lib/__tests__/api-route-policy.test.ts:221`) |
| CTO-J | MEDIUM | Two registration endpoints, weak limits, no JWT revocation | **PARTIAL** | Unified onboarding behavior + logout token revocation + tamper rejection tests (`cto-auth.test.ts`); per-route limits exist on register/login/onboard (5–10/min). Email verification and refresh-token design remain open |
| CTO-K | MEDIUM | Local ML/data eval not fully reproducible from repo | **PARTIAL** | `scripts/verify_codebert_eval.py` recomputes metrics from checked-in artifacts and passes; full datasets/training corpus are on HF, not in tree |

## 3. Verified security properties

- **Production config fail-closed:** `assertEnterpriseConfig()` runs at server
  startup; KMS constructor throws in production without a valid 64-hex master
  key; docker-compose requires secrets through `${VAR:?}` interpolation.
- **Proxy authorization invariant:** four classes — `public-read`,
  `public-compute`, `tenant`, `operator`. Tenant routes forward the caller's
  Bearer JWT and never attach `QTRUST_API_KEY`; operator routes require the
  caller's own operator key/session; backend `requireApiKey` routes are
  machine-cross-checked as `operator`.
- **Billing state machine:** onboarding is always Free; paid checkout is
  `pending_payment`; only HMAC-verified raw-body webhook (with replay and
  timestamp checks) can activate a paid subscription. No real provider exists.
- **KMS hybrid verification:** Ed25519 + ML-DSA-65, fail-closed, binds envelope
  keys to the registered `keyId`; AES-256-GCM envelope uses random 12-byte IV and
  16-byte tag; rotation uses HKDF-SHA256 and survives restart.
- **Audit truthfulness:** enterprise JWT requests are logged with org/subject/
  role; hash-chained audit entries are exposed via `/v1/enterprise/audit-logs`.
- **Tenant isolation (schema-level):** Postgres RLS with `FORCE ROW LEVEL
  SECURITY`, `USING` + `WITH CHECK`, and `current_setting('app.current_org_id',
  true)` verified live for a non-superuser role. **Not yet wired to runtime
  CRUD.**
- **Secret hygiene:** gitleaks 8.30.1 with `.gitleaks.toml` scanned
  `backend/src`, `backend/tests`, `backend/scripts`, `frontend/src`,
  `frontend/e2e`, `ml-inference`, `docs/factory`, `scripts`, `inspector`, `sdk`,
  `qtrust_ai`, `scanner-service`: **0 findings**. Note: a whole-tree scan
  including `frontend/.next` build output reported 58 hits, all inside generated
  Next.js chunks/chunk maps (third-party wallet SDK strings) — not source. Build
  output must stay untracked and out of secret-scan scope.
- **Accessibility as security-adjacent QA:** `/enterprise` axe gate passes both
  unauthenticated and populated workspace tabs (`frontend/e2e/a11y-enterprise.spec.ts`).

### Independent engineering audit (2026-12-22)

A second read-only review (`reports/independent_engineering_audit_2026-12-22/00_INDEPENDENT_ENGINEERING_AUDIT.md`)
at HEAD `71f1e51` verified frontend 347/347 green, both TypeScript projects
compiling, and the proxy policy/taxonomy/billing/KMS/audit fixes by code read.
It found additional items D-01..D-15; status at time of this report:

| ID | Severity | Finding | Status |
|---|---|---|---|
| D-01 | CRITICAL (release integrity) | Backend suite not consistently green; tests read/write ambient Postgres `tenant_state_snapshots` (fixture users observed) | **FIXED (locally verified)** — `vitest.config.ts` forces `QTRUST_TENANT_PERSISTENCE=0`; `TenantStore.persistenceEnabled()` refuses under `NODE_ENV=test`/`VITEST`; regression test added; 2 consecutive full runs 572 passed/2 skipped (~60s). Final-commit CI run still to observe |
| D-02 | HIGH | Single-row JSONB snapshot has no cross-instance concurrency control (lost updates); normalized RLS tables unused | **OPEN** — same remediation as F-06 |
| D-03 | HIGH | Tenant API keys created/stored but never verified by any auth path (dead surface) | **OPEN** — wire key-hash lookup into `requireApiKey` or remove endpoints. Working tree concurrently added keyed HMAC digests + pepper, but no verification path yet |
| D-04 | HIGH | `06_IMPLEMENTATION_STATUS.md` cites absent commit `e0a349e` and non-reproducible green counts | **RECORDED** — this report and `TEST_EVIDENCE.md` document reproducible runs; treat `e0a349e` and its 523-pass Python claim as invalid |
| D-05 | MEDIUM | `consumeMeteredUsage` never called — plan quotas/metering unenforced | **OPEN** |
| D-06 | MEDIUM | `revokedJtis` in-process only — logout not durable/cross-instance | **OPEN** (partial mitigation: logout revocation works in-process, tested) |
| D-07 | MEDIUM | `assertEnterpriseConfig()` only in standalone `start()`; serverless `buildServer()` skips it | **FIXED** — `assertEnterpriseConfig()` now runs at top of `buildServer()`; regression test asserts production missing-secret throw (`security-hardening.test.ts`) |
| D-08 | MEDIUM | Billing webhook replay cache and rate-limit fallback are in-memory | **OPEN** — move to Redis when configured or document single-instance |
| D-09 | MEDIUM | CI lacks frontend vitest, ml-inference tests, model-eval script | **PARTIAL** — `ci.yml` frontend job now runs vitest; metric-consistency job runs `verify_codebert_eval.py`; no dedicated ml-inference test job yet. Workflow not executed here |
| D-10 | MEDIUM | ML scripts/artifacts hardcode `C:\Users\Devesh tiwari\...`; eval not rerunnable from repo | **PARTIAL** — `verify_codebert_eval.py` recomputes from checked-in artifacts; training/eval scripts still need path config |
| D-11 | LOW | `POST /v1/enterprise/kms/verify` has no auth `preHandler` | **FIXED** — now `preHandler: requireEnterpriseAuth`; test asserts anonymous 401 and authenticated verify/tamper behavior (`stage4-5-6-enterprise.test.ts`) |
| D-12 | LOW | `version` not included in evidence integrity hash despite comment | **OPEN** — changing hash formula affects existing ledger compatibility; needs migration/versioning decision |
| D-13 | LOW | Operator/relay surface global-key-only; enterprise JWTs lack org-scoped programmatic access | **OPEN — by design? owner decision** |
| D-14 | LOW | `deploy/STATUS.md` stale counts (superseded note present) | **ACCEPTED** historical doc |
| D-15 | INFO | ML F1 ceiling is regex-label noise | **ACCEPTED** documented limitation |

## 4. Open risks (must be closed or formally accepted by owner)

1. **Persistence (F-06) — HIGH, blocking for multi-instance SaaS.**
   Default local/test runtime is in-memory `TenantStore`; in production with
   Postgres configured, state hydrates/flushes as a single-row JSONB snapshot
   (`tenant_state_snapshots`) via `onSend`. That gives single-writer restart
   durability but not query-level RLS isolation or horizontal scaling; flush
   errors only warn. RLS per-table schema is verified in Postgres but unused by
   runtime CRUD. Choose full repository-backed CRUD (`ADR-06` option A) or
   formally scope to single-instance.
2. **KMS tenant boundary (F-11) — MEDIUM.** Deployment-global key ring; a
   compromise or misuse affects all tenants. Choose per-tenant KEK or document
   single-tenant deployment.
3. **Billing provider (F-12) — HIGH, human gate.** No real payment provider,
   invoice/tax handling, or dunning; paid plans cannot be purchased.
4. **Pricing inconsistency (F-08/CTO-I) — human gate.** Two pricing models in
   the repo; customer-facing claims must be reconciled before launch.
5. **ML runtime deployment (CTO-B) — unverified.** ONNX path, revision pin, and
   hash check are implemented but no container build/staging `/health`
   `loaded:true` evidence exists. Compose defaults are not production-strict.
6. **Contracts + full Python suite (F-13).** `forge` absent; Windows App Control
   blocks sklearn native DLL and torch is absent. CI on Linux must supply the
   authoritative green run; local evidence is partial.
7. **Auth depth (CTO-J).** No email verification, no short-lived access +
   refresh-token flow; 8h JWTs with revocation list in memory (lost on restart).
8. **Invariant text change (CTO-L).** `AGENTS.md` invariant #1 was edited to add
   the `tenant` class by the implementer; owner should ratify or amend. Design is
   tested and documented in `docs/factory/ARCHITECTURE.md` (ADR-01).
9. **Independent agent coverage.** Subagents were unavailable; independent CTO
   documents exist, but no independent security-reviewer agent run was executed.

## 5. Recommendation

**Do not merge/deploy publicly yet.** The critical authorization and billing
escalation defects and the taxonomy/compliance correctness bugs are fixed and
tested. Remaining blockers are release-integrity and access-control wiring
(backend tests contaminate an ambient Postgres snapshot and are not
reproducible — D-01; tenant API keys are not verified — D-03; metering and
durable revocation absent), architectural (normalized Postgres RLS CRUD +
multi-instance safety — F-06/D-02, per-tenant KMS scope), commercial (real
payment provider + pricing decision), and environmental (staging container
verification, contract/Python CI runs). Owner gates: payments, pricing, merge,
public deployment, external comms.
