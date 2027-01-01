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
| F-06 / CTO-S3 | HIGH | `TenantStore` was entirely in-memory; Postgres migrations/RLS unused; restart loses data and multi-instance consistency is absent. Independent audit D-02: snapshot overwrite/lost-update across instances | **PARTIAL — reduced (multi-replica residual)** | RLS migration `002_enterprise_saas.sql` applied on `postgres:16-alpine` and verified with a `NOBYPASSRLS` role (own-org rows only; zero rows without GUC; cross-tenant INSERT rejected). Snapshot export/import round-trip test added (`backend/tests/cto-persistence.test.ts`). Concurrent CTO-audit work added optional durable **singleton snapshot** persistence: when Postgres is configured and `NODE_ENV=production` (or `QTRUST_TENANT_PERSISTENCE=1`), `TenantStore` hydrates from and flushes to `tenant_state_snapshots` via `onSend`/`onClose` (`backend/src/services/tenant-store.ts`, `backend/src/server.ts`). Residual: runtime CRUD operates on the in-memory map; the normalized RLS tables are written at flush and read on boot rather than queried per request; single-writer snapshot semantics still apply; flush failures only log a warning; no live-DB restart integration test was run. **Do not market as horizontally scalable / RLS-isolated SaaS** (`ADR-06`). D-02 follow-up (locally verified): snapshot flushes are serialized by a Postgres advisory lock and guarded by a row-version optimistic check, so a stale writer raises `TenantSnapshotConflictError` instead of silently overwriting another instance (`tenant-persistence-lock.test.ts`). F-06 follow-up (locally verified with injected-PG fakes): `tenant-normalized-store.ts` mirrors the same state into the normalized RLS tables inside the locked transaction (per-org `set_config('app.current_org_id', …)`) and hydrates from them on boot, with snapshot fallback; migration `003_enterprise_auth.sql` adds `enterprise_refresh_tokens` + `users.email_verified`. Requests still flush the in-memory working set at `onSend` (no per-request repository across replicas); live-PG integration not executed here |
| F-07 / CTO-F | MEDIUM | Billing webhook HMAC over re-serialized JSON; no replay protection | **FIXED** | Raw JSON bytes captured before parsing; HMAC over raw body; timestamp tolerance; a durable event inbox is committed in the same transaction as the subscription snapshot and normalized tables, duplicates are acknowledged 2xx without repeating side effects, and persistence failures return retryable 503 (`backend/src/services/tenant-store.ts`, `backend/src/routes/billing.ts`, `backend/tests/qt100-billing-*`; `cto-hardening.test.ts`) |
| F-08 / CTO-I | MEDIUM | Pricing contradiction: H1 assurance-led model vs H2 seat SaaS $299/$1,499 in `PLAN_CATALOG` | **RESOLVED (product) — pricing decision still owner gate** | Published commercial offer is assurance-led on `/pricing` (`BUSINESS_MODEL.md`). In-product seat catalog is labelled "Indicative only — not purchasable" in API + dashboard, driven by one backend catalog, with unsupported claims removed. Setting paid prices/enabling purchase remains owner gate (`QTRUST_BILLING_PRICING_APPROVED=1`) |
| F-09 | LOW | Accidental PowerShell `ModuleAnalysisCache` binaries staged | **FIXED** | Removed from index (files retained on disk), `.gitignore` updated |
| F-10 | MEDIUM | 30s timeout flake in `dependency-discovery.test.ts` under full parallel load | **FIXED (D-01)** | Root cause was test isolation: ambient Postgres `tenant_state_snapshots` hydration/flush during tests. After forcing `QTRUST_TENANT_PERSISTENCE=0` in vitest config and refusing persistence under `NODE_ENV=test`/`VITEST`, two consecutive full runs passed; latest full suite: 633 passed/2 skipped (635), 60 files. Regression test in `cto-persistence.test.ts` |
| F-11 / CTO-S6 | MEDIUM | KMS keys global across tenants; rotated keys lost on restart | **FIXED (locally verified)** | Per-tenant org rings: `qtrust-kms-org-<orgId>-v<n>` derived via HKDF-SHA256 with full keyId context; enterprise routes list/sign/verify/rotate only the caller's ring; cross-tenant verify returns invalid; global legacy ring preserved for compatibility; persisted org active keys tracked separately (`per-tenant-kms.test.ts`). HSM/external KMS integration remains future |
| F-12 | HIGH | No real payment provider; checkout simulated | **FIXED (adapter, env-gated; no real charges)** | Stripe-compatible Checkout Sessions adapter + `Stripe-Signature` webhook verification/event mapping implemented over HTTPS without SDK (`billing.ts`, `routes/billing.ts`); live only with `QTRUST_BILLING_PROVIDER=stripe`, `QTRUST_BILLING_PROVIDER_KEY`, and owner pricing approval `QTRUST_BILLING_PRICING_APPROVED=1`; otherwise `pending_payment`, `purchasable: false`. Subscription activation still only from verified webhook; duplicates are idempotent 2xx via the durable inbox (QT-100). Tested with mocked fetch/signatures (`billing-provider.test.ts`). No provider key configured and no real charge made — owner gate |
| F-13 | MEDIUM | Python suite unverifiable (no deps); contracts `forge` absent | **PARTIAL** | Venv created; 481 passed, 16 skipped on `inspector` + `qtrust_ai` + `scanner-service` + `sdk` excluding 2 env-blocked files. Excluded files: 3 failed / 26 passed / 1 skipped — 2 failures need `torch` (absent), 1 needs working sklearn native DLL (Windows App Control blocks `_libsvm_sparse`). `forge` not installed: contract suite unverified. Details in `TEST_EVIDENCE.md` |
| F-14 | — | Independent review results appended | **DONE** | `reports/independent_cto_audit_2026-12-21/` (6 documents) |
| CTO-B / CTO-C | HIGH/MEDIUM | ML service could not load model in compose; wrong v1 temperature 1.2142 shipped for v4 | **FIXED compose strictness (not container-verified)** | Temperature corrected to v4 `1.841566`; service documents ML-alone F1 ~0.9047 vs ensemble 0.9205 and calls itself "temperature-scaled"; `onnxruntime` added, ONNX fetch/path + SHA-256 verification, fail-closed prod auth (503 without key) and revision-pin check added (`ml-inference/app.py`, `Dockerfile`, `requirements.txt`). Compose now requires `QTRUST_CODEBERT_REVISION` (no `main` default) and sets `QTRUST_ML_ENV=production`, `QTRUST_ML_STRICT=1` (`docker-compose.yml`). **Not verified in a built container/staging** (Docker daemon unavailable in this pass) |
| CTO-D | HIGH | Crypto taxonomy bugs: ECDHE-P256 → ECDSA; `secp256r1` unknown; `RSA-OAEP-256` key-size misparse; unknown counted NIST IR 8547 pass | **FIXED** | KEX rules precede signature rules; curve aliases added; key-size parser strips mode/hash suffixes; `SLH-DSA-*-256s` recognized; PQC category separated from key size; unknowns not compliant (`backend/src/services/crypto-identifier.ts`; golden table `backend/tests/cto-crypto-correctness.test.ts`) |
| CTO-E | MEDIUM-HIGH | Readiness model: Mosca applied to signatures; invented DORA "compliant"; empty estate 100/compliant | **FIXED** | Signature-only uses integrity deadline vs confidentiality HNDL; empty estate → `no_data`/`N/A`; DORA row is `heuristic-gap-analysis`, never `compliant`, with explicit not-a-legal-determination note; heuristic constants/version documented (`backend/src/services/pqc-readiness.ts`; `cto-crypto-correctness.test.ts`) |
| CTO-G | MEDIUM | Audit logs stamped JWT callers as `anonymous` | **FIXED** | Audit plugin reads `request.enterpriseUser`, logs `auth:"enterprise-jwt"` with org/subject/role (`backend/src/plugins/audit.ts`; `cto-hardening.test.ts`) |
| CTO-H | MEDIUM | No backend↔proxy policy cross-check test | **FIXED** | Test enumerates backend routes using `requireApiKey`/`operatorWrite` and asserts proxy classification `operator` (`frontend/src/lib/__tests__/api-route-policy.test.ts:221`) |
| CTO-J | MEDIUM | Two registration endpoints, weak limits, no JWT revocation | **FIXED (locally verified; no built-in SMTP)** | Unified onboarding + logout revocation + tamper rejection (`cto-auth.test.ts`); D-06 shared Redis revocation; rotating opaque refresh tokens with family reuse detection (`/auth/refresh`), logout revokes refresh family, email-verification tokens (`/auth/email/verification-token`, `/auth/email/verify`) with honest delivery (`QTRUST_EMAIL_WEBHOOK_URL` optional; `delivered:false` when absent) (`enterprise-auth-refresh.test.ts`). Migration 003 adds refresh-token table + `users.email_verified`. Per-route limits 5–20/min |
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
| D-01 | CRITICAL (release integrity) | Backend suite not consistently green; tests read/write ambient Postgres `tenant_state_snapshots` (fixture users observed) | **FIXED (locally verified)** — `vitest.config.ts` forces `QTRUST_TENANT_PERSISTENCE=0`; `TenantStore.persistenceEnabled()` refuses under `NODE_ENV=test`/`VITEST`; regression test added; full suite **633 passed/2 skipped (635), 60 files**. Final-commit CI run still to observe |
| D-02 | HIGH | Single-row JSONB snapshot has no cross-instance concurrency control (lost updates); normalized RLS tables unused | **FIXED (locally verified, persistence safety only)** — flush serialized by Postgres advisory lock + row-version optimistic check; stale writer raises `TenantSnapshotConflictError` (`tenant-persistence-lock.test.ts`). Runtime CRUD remains a singleton snapshot, not per-table RLS — F-06 still open |
| D-03 | HIGH | Tenant API keys created/stored but never verified by any auth path (dead surface) | **FIXED (locally verified)** — `qt_ent_…` keys authenticate via keyed HMAC digest lookup scoped to their org; revoked keys rejected on next request; keys cannot mint operator sessions (`tenant-keys.test.ts`) |
| D-04 | HIGH | `06_IMPLEMENTATION_STATUS.md` cites absent commit `e0a349e` and non-reproducible green counts | **RECORDED** — this report and `TEST_EVIDENCE.md` document reproducible runs; treat `e0a349e` and its 523-pass Python claim as invalid |
| D-05 | MEDIUM | `consumeMeteredUsage` never called — plan quotas/metering unenforced | **FIXED (locally verified)** — metering middleware attributes usage to the org and enforces quotas (`402 quota_exceeded`) on metered routes; removed duplicate recording in `generateEnterpriseReport` (`usage-metering.test.ts`) |
| D-06 | MEDIUM | `revokedJtis` in-process only — logout not durable/cross-instance | **FIXED (locally verified)** — shared Redis-backed access-token revocation via `shared-redis.ts`/`enterprise-auth.ts`; logout awaits revocation and returns 503 if unavailable; production fails closed, process-local fallback warns in dev (`shared-state-redis.test.ts`) |
| D-07 | MEDIUM | `assertEnterpriseConfig()` only in standalone `start()`; serverless `buildServer()` skips it | **FIXED** — `assertEnterpriseConfig()` now runs at top of `buildServer()`; regression test asserts production missing-secret throw (`security-hardening.test.ts`) |
| D-08 | MEDIUM | Billing webhook replay cache and rate-limit fallback are in-memory | **FIXED (locally verified)** — replay protection uses Redis `SET … PX … NX` when configured; production fails closed on Redis outage, dev falls back to in-memory with warning; startup warns if production lacks Redis (`shared-state-redis.test.ts`) |
| D-09 | MEDIUM | CI lacks frontend vitest, ml-inference tests, model-eval script | **FIXED (locally verified; workflow not run here)** — `ci.yml` has frontend vitest + metric-consistency (`verify_codebert_eval.py`) + new dedicated `ml-inference` job (`ml-inference/tests/` 9 passed, `ml-inference-auth.test.ts` 3 passed). Fresh CI on final commit still to observe |
| D-10 | MEDIUM | ML scripts/artifacts hardcode `C:\Users\Devesh tiwari\...`; eval not rerunnable from repo | **FIXED (locally verified)** — `scripts/_paths.py` resolves datasets/checkpoints via `QTRUST_DATASETS_DIR`, `QTRUST_CODEBERT_CHECKPOINT`/`QTRUST_CODEBERT_DIR` with in-repo defaults; scripts and checked-in artifacts scrubbed; `docs/ML_REPRODUCIBILITY.md` §4 updated. Full training rerun not executed |
| D-11 | LOW | `POST /v1/enterprise/kms/verify` has no auth `preHandler` | **FIXED** — now `preHandler: requireEnterpriseAuth`; test asserts anonymous 401 and authenticated verify/tamper behavior (`stage4-5-6-enterprise.test.ts`) |
| D-12 | LOW | `version` not included in evidence integrity hash despite comment | **FIXED (locally verified)** — ledger version `1.1` includes `version` in the hash; legacy `1.0` entries verify only under the legacy marker, so editing `version` is detected; new entries write `1.1` (`evidence-store.test.ts`) |
| D-13 | LOW | Operator/relay surface global-key-only; enterprise JWTs lack org-scoped programmatic access | **FIXED (locally verified)** — `requireApiKeyOrEnterprise` accepts API key or enterprise JWT on `/v1/write/*` + `/v1/relay/*`; `requireOrgScopedWrite` requires `body.orgDid` matching the credential's org for org-scoped callers (403 `org_scope_required`/`org_scope_mismatch`); relay accepts optional declared `orgDid` match; unbound operator keys unchanged (`org-scoped-relay.test.ts`). Frontend proxy cross-check scan updated for the new preHandler name |
| D-14 | LOW | `deploy/STATUS.md` stale counts (superseded note present) | **ACCEPTED** historical doc |
| D-15 | INFO | ML F1 ceiling is regex-label noise | **ACCEPTED** documented limitation |

## 4. Open risks (must be closed or formally accepted by owner)

1. **Persistence (F-06) — HIGH, residual multi-replica gap.**
   Default local/test runtime is in-memory `TenantStore`; in production with
   Postgres configured, state hydrates/flushes via the locked JSONB snapshot
   (`tenant_state_snapshots`) and now mirrors into / hydrates from the
   normalized RLS tables (`tenant-normalized-store.ts`, migration 002 + 003)
   in the same transaction. Snapshot flushes take an advisory lock + row-version
   check (D-02), so concurrent writers conflict rather than overwrite. Residual:
   requests still operate on the in-memory working set flushed at `onSend`, not
   per-request repository queries across replicas; no live-PG integration test
   was run here (injected-pool unit tests only). Multi-replica horizontal scale
   therefore remains open (`ADR-06`).
2. **KMS tenant boundary (F-11) — reduced, master-secret residual.** Per-org
   rings are implemented and verified (`qtrust-kms-org-<orgId>-v<n>`), so
   signature verification/rotation is tenant-isolated. The deployment master
   secret still derives every tenant ring: a master compromise affects all
   tenants, and HSM/external KMS integration is future work.
3. **Billing provider (F-12) — adapter implemented, owner gate remains.** Stripe-
   compatible checkout + signed webhook adapter is implemented and tested with
   mocks, gated by `QTRUST_BILLING_PROVIDER=stripe`, provider key, and
   `QTRUST_BILLING_PRICING_APPROVED=1`. No real provider account/charges, tax,
   invoice, or dunning handling was executed; owner must decide pricing and
   supply production keys.
4. **Pricing (F-08/CTO-I) — product resolved, commercial decision owner gate.**
   `/pricing` assurance-led model is canonical; in-product seat catalog is
   indicative and not purchasable with unsupported claims removed. Owner must
   approve any paid subscription pricing/enablement.
5. **ML runtime deployment (CTO-B) — compose strict, container unverified.**
   ONNX path, revision pin, hash check, and fail-closed compose settings
   (`QTRUST_CODEBERT_REVISION` required, `QTRUST_ML_ENV=production`,
   `QTRUST_ML_STRICT=1`) are in place, but no container build/staging `/health`
   `loaded:true` evidence exists (Docker daemon unavailable in this pass).
6. **Contracts + full Python suite (F-13).** `forge` absent; Windows App Control
   blocks sklearn native DLL and torch is absent. CI on Linux must supply the
   authoritative green run; local evidence is partial.
7. **Auth depth (CTO-J) — implemented; delivery residual.** Rotating refresh
   tokens (family reuse detection), email-verification tokens, and shared Redis
   revocation are implemented and tested. No built-in SMTP provider exists
   (optional `QTRUST_EMAIL_WEBHOOK_URL`, honest `delivered:false` otherwise);
   access-token revocation falls back to a process-local list in dev and is lost
   on restart without Redis; verification is not yet enforced for login.
8. **Invariant text change (CTO-L).** `AGENTS.md` invariant #1 was edited to add
   the `tenant` class by the implementer; owner should ratify or amend. Design is
   tested and documented in `docs/factory/ARCHITECTURE.md` (ADR-01).
9. **Independent agent coverage.** Subagents were unavailable; independent CTO
   documents exist, but no independent security-reviewer agent run was executed.

## 5. Recommendation

**Do not deploy publicly yet; merge remains owner-authorized.** All D-01..D-15
items are now implemented/recorded or reduced to owner gates: D-13 org-scoped
relay/write access (tenant keys + enterprise JWTs), F-11 per-tenant KMS rings,
CTO-J refresh tokens + email verification, F-06 normalized RLS mirror/hydrate
alongside the locked snapshot, F-12 env-gated Stripe-compatible adapter, F-08
canonical assurance-led pricing with indicative non-purchasable catalog, CTO-B
compose strictness, and privacy-safe analytics events are fixed and locally
tested. Remaining blockers are operational/owner: true multi-replica repository
CRUD (F-06 residual), real payment provider keys + paid pricing approval
(F-12/F-08), staging container verification (Docker daemon unavailable here),
fresh CI/contract/Python runs on the final commit, and merge/push/deploy
authorization. Owner gates: payments, pricing, merge, public deployment,
external comms.
