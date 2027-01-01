# Q-Trust SaaS Requirements & Acceptance Criteria (Factory Stage 3)

**Date:** 2026-12-21 (rev. 2026-12-22)
**Source inputs:** `PRODUCT.md`, `DESIGN.md`, `docs/ENTERPRISE_SAAS_ARCHITECTURE.md`,
`BUSINESS_MODEL.md`, `reports/independent_cto_audit_2026-12-21/00_CTO_REVIEW.md`,
and the existing test suite.

Each story carries testable acceptance criteria and an evidence status:
`MET` (test/artifact linked), `OPEN` (gap tracked in `.ecc/project-state.md`), or
`BLOCKED` (human gate).

## Functional user stories

### US-01 — Self-serve workspace onboarding (Free only)
As a security lead, I want to create an organization workspace and receive a
JWT so that I can evaluate Q-Trust without sales contact.
- AC-01.1 `POST /v1/billing/onboard` with org/owner/password returns 201 with
  organization, owner user, starter project, Free subscription, and access
  token. **MET** — `backend/tests/stage4-5-6-enterprise.test.ts`.
- AC-01.2 Passing a paid `planTier` to onboarding is rejected with HTTP 400
  `paid_plan_requires_billing` and creates no user/org. **MET** —
  `backend/tests/security-hardening.test.ts`.
- AC-01.3 Duplicate email returns 409 (case-insensitive normalization).
  **MET** — `tenant-store.ts` + route guard (tested through onboarding flow).
- AC-01.4 Login returns 401 for unknown user or bad password; returns 200
  with JWT + org for valid credentials. **MET** — `stage4-5-6-enterprise.test.ts`.

### US-02 — Role-based access control
As an organization owner, I want four roles so that auditors cannot mutate
state and only owners can rotate keys.
- AC-02.1 Roles `owner`, `admin`, `security_engineer`, `auditor` enforced by
  `requirePermission` on every enterprise route. **MET** —
  `backend/src/middleware/rbac.ts`.
- AC-02.2 Auditor can read projects/audit logs (200) and is denied project
  creation and KMS rotation (403 `rbac_forbidden`). **MET** —
  `stage4-5-6-enterprise.test.ts`.
- AC-02.3 Cross-tenant project read with another org's JWT returns 404 and
  never leaks data. **MET** — `stage4-5-6-enterprise.test.ts`; extended
  adversarial matrix in `backend/tests/cto-auth.test.ts` (see TEST_EVIDENCE).
- AC-02.4 Enterprise JWT tampering (alg=none, RS256, bad signature, expired,
  wrong issuer, org claim forgery) returns 401. **MET** — covered by
  `cto-auth.test.ts` / `security-hardening.test.ts`.

### US-03 — Tenant-isolated persistent data
As a CISO, I want my inventory and audit logs isolated per tenant and durable
across restarts and replicas.
- AC-03.1 PostgreSQL migration `002_enterprise_saas.sql` applies cleanly on
  Postgres 16 and RLS policies restrict rows to `current_setting('app.current_org_id')`,
  rejecting cross-tenant inserts. **MET (schema-level)** — live Postgres 16
  verification recorded in `docs/factory/TEST_EVIDENCE.md`.
- AC-03.2 Runtime `TenantStore` persists to Postgres and survives a process
  restart / multi-instance read. **OPEN — blocking SaaS gap (F-06).** Currently
  an in-memory `Map`; migrations/RLS are not wired into CRUD.

### US-04 — Dependency discovery and CBOM generation
As an application security engineer, I want cryptographic dependencies found
from manifests and emitted as a CycloneDX CBOM.
- AC-04.1 Parse `package.json`, `package-lock.json`, `requirements.txt`,
  `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml` with direct/transitive
  classification. **MET** — `backend/tests/dependency-discovery.test.ts`.
- AC-04.2 Reject path traversal filenames (400), unsupported/malformed
  manifests produce warnings, oversized payloads rejected (413). **MET**.
- AC-04.3 CBOM output has deterministic SHA-256 digest (`0x…`), honest detector
  provenance (`inference.ran=false`, `model=null`). **MET** — response schema
  and tests.
- AC-04.4 HTTP route is `requireApiKey`-gated; proxy classifies
  `POST /v1/scan/dependencies` as `operator` and GET ecosystems as
  `public-read`. **MET** — policy tests + CTO-A fix.

### US-05 — Post-quantum readiness & migration plan
As a security architect, I want a readiness score, HNDL exposure and a 3-wave
migration plan that are standards-correct and never fabricate compliance.
- AC-05.1 Algorithm normalization covers classical, broken, Grover-weakened,
  FIPS 203/204/205 parameter sets, CNSA 2.0 sets, and NIST SP 800-131A verdicts.
  **MET** — `cto-crypto-correctness.test.ts` golden table.
- AC-05.2 ECDH/ECDHE/P-256/secp256r1 resolve to key-agreement (not signature);
  `RSA-OAEP-256` does not misparse key size; unknown algorithms are never
  counted as compliant. **MET** — `backend/tests/cto-crypto-correctness.test.ts`.
- AC-05.3 Mosca HNDL applies only to confidentiality primitives (KEM/KEX/
  encryption), not signature-only; empty estate returns N/A not 100/compliant;
  governance frameworks (DORA/NIS2/etc.) labelled gap-analysis, not legal
  compliance determination. **MET** — `cto-crypto-correctness.test.ts`.
- AC-05.4 `POST /v1/engine/identify`, `/readiness`, `/risk-analysis` are
  backend-open stateless compute (proxy `public-compute`). **MET** —
  `stage1-core-engine.test.ts` + policy tests.

### US-06 — AI migration assistant with honest provenance
As a developer, I want code classification and migration diffs that tell me
whether a transformer actually ran.
- AC-06.1 Classification response reports `inferenceRan`, `modelId`,
  `probability: null` on fallback; never fabricates ML probability. **MET** —
  `stage2-ai-migration.test.ts`.
- AC-06.2 Inference service defaults to the clean v4 model
  `KRISHNAPURI/q-trust-crypto-detector` (never legacy v1 `q-trust-codebert`),
  uses v4 calibration `T=1.841566`, pins model revision, enforces
  `QTRUST_ML_API_KEY` fail-closed in production, and runs on ONNX Runtime/
  PyTorch with a loadable path. **MET (code + tests)** — `ml-inference/app.py`,
  `cto-*` tests; **container load smoke test OPEN** (image not pulled/burned
  here; compose healthcheck provided).
- AC-06.3 Migration assist produces before/after snippets, unified diff,
  verification checklist for TypeScript/Python/Go/Java. **MET** —
  `stage2-ai-migration.test.ts`.

### US-07 — Hybrid PQC signing & KMS
As a compliance owner, I want envelope encryption and Ed25519+ML-DSA-65
signatures that fail closed.
- AC-07.1 AES-256-GCM envelope (`enc.v2.<keyId>...`) decrypts after key
  rotation. **MET** — `stage4-5-6-enterprise.test.ts`, `cto-kms.test.ts`.
- AC-07.2 Hybrid signature verification uses the registered public key for
  `keyId` and rejects forged envelopes / unknown keyIds / tampered payloads.
  **MET** — `security-hardening.test.ts`, `cto-kms.test.ts`.
- AC-07.3 Rotation survives restart (deterministic derivation from master key
  + persisted key-version metadata). **MET** — `cto-kms.test.ts`.
- AC-07.4 KMS keys are scoped per tenant. **OPEN** — currently one deployment-
  level key ring; documented single-tenant boundary.

### US-08 — Quotas, billing webhook, executive report
As a SaaS operator, I want enforced quotas and payment-provider-grade webhook
verification without letting callers self-upgrade.
- AC-08.1 Free plan enforces max 2 projects → third returns 402
  `quota_exceeded`; assets/seats/scans/ai queries/reports quotas enforced.
  **MET** — `stage4-5-6-enterprise.test.ts`.
- AC-08.2 `POST /v1/billing/checkout` never activates a paid plan from caller
  flags; returns `pending_payment`; only a signed webhook can activate paid
  tiers. **MET** — `security-hardening.test.ts`.
- AC-08.3 Webhook HMAC verified over raw request bytes; missing/invalid
  signature 401; a durable event inbox commits atomically with the subscription
  transition and acknowledges duplicates 2xx without repeating side effects;
  production missing secret fails closed.
  **MET** — `cto-hardening.test.ts`, `security-hardening.test.ts`,
  `qt100-billing-*`.
- AC-08.4 Executive report aggregates assets, readiness, compliance mapping,
  audit chain integrity, subscription utilization. **MET** —
  `stage4-5-6-enterprise.test.ts`.
- AC-08.5 Pricing catalog and paid-tier claims match shipped capabilities and
  one approved source of truth. **BLOCKED — human gate F-08 / CTO-I.** Current
  `$299/$1,499` catalog is a hypothesis and conflicts with `BUSINESS_MODEL.md`;
  no real payment provider exists.

### US-09 — Tamper-evident audit log
As an auditor, I want an append-only hash-chained audit trail that records who
acted, including JWT-authenticated users.
- AC-09.1 Per-org SHA-256 chain with `prevHash` + `entryHash`; verification
  detects tampering. **MET** — `tenant-store.ts` + `cto-hardening.test.ts`.
- AC-09.2 Enterprise JWT requests are audited with
  `auth: "enterprise-jwt"`, org, user sub, and role (not "anonymous").
  **MET** — `backend/src/plugins/audit.ts` + `cto-hardening.test.ts`.
- AC-09.3 Audit export format for external SIEM/auditors. **OPEN** — API returns
  JSON entries; no signed export/retention policy yet.

### US-10 — Proxy security invariant
As a platform operator, no anonymous browser request may receive the server
admin API key on any `requireApiKey` route.
- AC-10.1 Every backend route gated by `requireApiKey` is `operator` in
  `frontend/src/lib/api-route-policy.ts`, enforced by a machine cross-check
  test (CTO-H). **MET** — policy tests + backend/frontend route matrix test.
- AC-10.2 Enterprise/billing JWT routes are `tenant` class: proxy forwards
  `Authorization: Bearer` and never attaches `x-api-key`; tests assert no admin
  key in upstream headers. **MET** — `route.test.ts`, `api-route-policy.test.ts`.
- AC-10.3 Path traversal (`..`, encoded slashes, backslashes) rejected 400
  before policy match. **MET** — `route.test.ts`.

### US-11 — Accessible enterprise dashboard
As a keyboard/screen-reader user, I want all onboarding and workspace controls
labelled and WCAG 2.2 AA compliant.
- AC-11.1 `/enterprise` onboarding view has zero critical/serious axe
  violations (WCAG A/AA + best-practice). **MET** — `e2e/a11y-enterprise.spec.ts`
  desktop run passed.
- AC-11.2 Populated workspace tabs (overview, assets, AI assist, audit,
  billing) have zero critical/serious violations; each tab asserts fixture
  content rendered first (anti-vacuity). **MET** — same spec; fixed a real
  `text-slate-500` contrast failure (4.23:1 → ≥4.5:1).
- AC-11.3 Mobile viewport (375×812) also passes. **MET/VERIFY** — run recorded
  in TEST_EVIDENCE.

### US-12 — Fail-closed production configuration & deployability
As an operator, production must refuse to start with dev defaults or missing
secrets, and the stack must be described reproducibly.
- AC-12.1 `QTRUST_JWT_SECRET` (≥32 chars), `QTRUST_KMS_MASTER_KEY` (64 hex),
  `QTRUST_BILLING_WEBHOOK_SECRET` (≥16 chars), `QTRUST_ML_API_KEY` are
  required in production; dev fallbacks unreachable. **MET** —
  `enterprise-config.ts`, `security-hardening.test.ts`.
- AC-12.2 `docker-compose.yml` has no known default secrets; ml-inference env
  names match `app.py`; migrations mounted for fresh volumes. **MET** —
  compose diff + `docker compose config` check.
- AC-12.3 Staging deployment verified against a real Postgres/Redis/ML stack.
  **OPEN / NOT PERFORMED** — no staging environment authorized.

### US-13 — Reproducible model evaluation
As a reviewer, I want to recompute the headline model metrics from artifacts.
- AC-13.1 `python scripts/verify_codebert_eval.py` recomputes P/R/F1/accuracy
  from confusion matrices and asserts zero v4 leakage and headline F1 0.9205.
  **MET** — script PASS output in TEST_EVIDENCE.
- AC-13.2 Corpus/checkpoint on Hugging Face match the documented model of
  record (v4 `q-trust-crypto-detector`); legacy v1 `q-trust-codebert` marked
  superseded. **MET** — HF API/card inspection 2026-12-21.
- AC-13.3 Full `make eval` fetch-and-score pipeline against pinned dataset
  revision. **OPEN** — artifacts verified, but raw corpus/checkpoint are not in
  the repo and no pinned manifest hash file exists yet (CTO-K).

## Non-functional acceptance criteria

- **Performance (local, warm in-process benchmark):** dependency scan p95
  ≤ 250 ms for a representative 3-manifest bundle; readiness p95 ≤ 100 ms for
  a 50-asset estate; auth/login p95 ≤ 250 ms (scrypt cost dominates);
  health p95 ≤ 20 ms. Evidence in `docs/factory/PERFORMANCE.md`.
- **Security:** zero CRITICAL/HIGH findings unaddressed; open items must be
  listed with human-gate/owner acceptance in `docs/factory/SECURITY_REPORT.md`.
- **Tests:** backend + frontend suites green; Python/contract suites verified in
  CI or explicitly marked BLOCKED with environment reason.
- **Honesty:** no capability is advertised in catalog/docs unless a test or
  artifact backs it; pricing claims remain a human gate.
