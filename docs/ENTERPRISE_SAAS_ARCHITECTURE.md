# Q-Trust Enterprise Post-Quantum Cybersecurity SaaS Architecture

This document describes the 7-stage enterprise SaaS architecture implemented in Q-Trust while preserving all existing scanning, planner, and on-chain attestation workflows.

## Stage 1 — Core Cybersecurity Engine
- **Dependency Discovery** (`backend/src/services/dependency-discovery.ts`, `backend/src/routes/dependencies.ts`): Parses `package.json`, `package-lock.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, and `pom.xml` to map direct and transitive cryptographic packages to NIST PQC remediation targets.
- **Cryptographic Algorithm Identification** (`backend/src/services/crypto-identifier.ts`): Normalizes classical, broken, Grover-weakened, and NIST FIPS 203/204/205 algorithms with CNSA 2.0 and NIST SP 800-131A compliance verdicts.
- **Post-Quantum Readiness Scoring & Migration Risk Analysis** (`backend/src/services/pqc-readiness.ts`, `backend/src/routes/engine.ts`): Computes 0–100 readiness scores, letter grades, Mosca's Theorem ($X + Y > Z$) HNDL breach detection, compliance gap matrices (NIST IR 8547, CNSA 2.0, NIST SP 800-131A, EU DORA), and 3-wave migration roadmaps.

## Stage 2 — AI Migration Intelligence
- **CodeBERTa v4 Inference Microservice** (`ml-inference/app.py`, `ml-inference/Dockerfile`): FastAPI service serving `KRISHNAPURI/q-trust-crypto-detector` (ONNX Runtime preferred, optional PyTorch fallback) with v4 temperature scaling ($T = 1.841566$, from `qtrust_ai/artifacts/calibration_v4.json` — the legacy v1 value 1.2142 must not be used). The service reports ML-alone provenance: the published 0.9205 F1 is the deterministic+transformer ensemble metric (ML-alone ~0.9047). Production requires `QTRUST_ML_STRICT=1` with a pinned `QTRUST_CODEBERT_REVISION` SHA and `QTRUST_ML_API_KEY`.
- **AI Migration Service & Routes** (`backend/src/services/ai-migration.ts`, `backend/src/routes/ai-migration.ts`):
  - `POST /v1/ai/codebert/classify` — Classifies code snippets with honest provenance (`codebert-onnx` vs `heuristic-fallback`).
  - `POST /v1/ai/dependencies/analyze` — Combines dependency discovery with prioritized AI remediation plans.
  - `POST /v1/ai/recommendations` — Generates structured PQC migration recommendations.
  - `POST /v1/ai/migrate/assist` — Produces concrete before/after code diffs for TypeScript, Python, Go, and Java.

## Stage 3 — Enterprise Dashboard
- **Next.js App Router Page** (`frontend/src/app/enterprise/page.tsx`, `frontend/src/components/enterprise-dashboard.client.tsx`):
  - Organization onboarding & JWT sign-in.
  - Project management & cryptographic asset inventory with live migration status updates.
  - Executive PQC readiness scorecard, compliance posture cards, and 3-wave risk visualizations.
  - Interactive CodeBERTa AI migration diff assistant.
  - Tamper-evident audit log viewer and subscription/quota management panel.
- **Proxy Policy** (`frontend/src/lib/api-route-policy.ts`, `frontend/src/app/api/[...path]/route.ts`): classes are `public-read`, `public-compute`, `tenant`, `operator`. Invariant #1 (enforced by `api-route-policy.test.ts`, which scans backend `requireApiKey` routes): every `requireApiKey` route is `operator` or default-denied, never `public-*`. `/v1/ai/recommendations` and `/v1/ai/migrate/assist` are backend-open (public-compute); `/v1/ai/codebert/classify`, `/v1/ai/dependencies/analyze` and `POST /v1/scan/dependencies` are `operator`. `/v1/enterprise/*` and `/v1/billing/*` are `tenant` (Bearer JWT + RBAC, server admin key never attached).

## Stage 4 & Stage 5 — Multi-Tenant Backend, Database & Enterprise Security
- **Database Migrations** (`backend/src/db/migrations/001_dependency_scans.sql`, `002_enterprise_saas.sql`): Adds `organizations`, `users`, `memberships`, `tenant_api_keys`, `projects`, `crypto_assets`, `enterprise_audit_logs`, `subscriptions`, and `usage_records` with PostgreSQL Row-Level Security (`app.current_org_id`).
- **Authentication & RBAC** (`backend/src/services/enterprise-auth.ts`, `backend/src/middleware/rbac.ts`): Per-user salted `scrypt2` hashing (N=32768, with legacy `scrypt` verification), HS256 JWT tokens, and 6-role RBAC (`owner`, `admin`, `security_engineer`, `analyst`, `auditor`, `viewer`). Organization invitations use signed, expiring, single-use invitation tokens (accepted `jti`s are persisted in the tenant snapshot) redeemed via `/v1/enterprise/auth/invitations/accept` (no admin-supplied invitee password); password recovery uses single-use tokens bound to an opaque credential version derived from the canonical stored password hash and rotated on reset. Credential versions are therefore authoritative in the normalized `users.password_hash` state, with no snapshot fallback when canonical records exist; access-token gates, login, password recovery and refresh-token checks read the durable authority (normalized tables, or the durable snapshot only for legacy schema-less deployments) and fail closed when it is unavailable. Password reset, invitation consumption and refresh rotation serialize on the locked singleton snapshot row and sync normalized tables in the same transaction, so a reset or accepted invitation on one replica invalidates sessions/refresh and rejects replays on a stale replica. Login accepts an optional `orgId` and requires explicit organization selection for multi-org users. Invitation, API-key creation, KMS rotation and paid checkout require verified email in production or when `QTRUST_REQUIRE_EMAIL_VERIFICATION=1`.
- **Enterprise KMS & Hybrid PQC Signing** (`backend/src/services/kms-provider.ts`): Versioned AES-256-GCM envelope encryption (`enc.v2.*`) with HKDF-SHA256 domain-separated subkeys, durable rotation (versions re-derivable from the master after restart; state in `QTRUST_KMS_STATE_PATH`), and fail-closed hybrid `Ed25519` + NIST FIPS 204 `ML-DSA-65` signing/verification. Scope: keys are deployment-global (single-tenant KMS); per-org keys are a follow-up.
- **Tamper-Evident Audit Logs & Security Monitoring** (`backend/src/services/tenant-store.ts`, `backend/src/routes/enterprise.ts`): Per-tenant SHA-256 hash-chained audit logs with continuous integrity verification.

## Stage 6 — SaaS Commercialization
- **Subscriptions, Quotas & Billing** (`backend/src/services/billing.ts`, `backend/src/routes/billing.ts`):
  - Free ($0/mo), Security Pro ($299/mo), and Enterprise PQC ($1,499/mo) tiers with enforced resource quotas (`402 quota_exceeded`). **Paid tiers are NOT purchasable** (`purchasable: false`): no payment provider is integrated; paid activation requires an owner-approved provider and a signed webhook. Prices are indicative only and subject to owner approval.
  - Self-serve onboarding starts on Free only (`POST /v1/billing/onboard`; `/v1/enterprise/auth/register` now delegates to the same path). Checkout (`POST /v1/billing/checkout`) returns a pending handle for paid tiers. Billing webhooks (`POST /v1/billing/webhook`) verify HMAC-SHA256 over the **raw request bytes** with a durable event inbox committed atomically with the subscription transition, idempotent 2xx duplicate acknowledgement, and an optional timestamp guard. Executive reports: `GET /v1/billing/enterprise-report`.
- Persistence note: when PostgreSQL is configured (`PG_URL`/`DATABASE_URL`), `TenantStore` hydrates from and flushes to a durable `tenant_state_snapshots` table (state is flushed before responses via an `onSend` hook), so tenant data survives a restart. The normalized per-table schema + Row-Level Security in `002_enterprise_saas.sql` remains the target for query-level isolation. Auth lifecycle transitions (password reset, invitation acceptance/consumption, refresh rotation) are authoritative across replicas via the locked snapshot row and normalized sync; other tenant mutations still use the single-writer snapshot optimistic lock, so general horizontal scaling of all tenant writes is not yet claimed.

### QT-86 cross-PR integration notes
- **#373 (QT-98, normalized hydration/RLS fail-closed):** merge #373's restricted-role/schema checks around `syncNormalizedState`/`hydrateNormalizedState`; the QT-86 normalized auth reader (`readNormalizedAuthUser`) intentionally reads the same `users`/`memberships` tables and should inherit the same fail-closed role/schema contract. No new migration number is invented here; credential versions reuse the existing `password_hash` column and invitation ids reuse the existing snapshot row.
- **#360 (QT-108, durable refresh-family revocation):** #360 adds its own migration 014 and dialog for durable family markers. On merge, wire password reset and invitation/member lifecycle revocations to `revokeRefreshFamilyShared` for affected families as defense in depth. QT-86 already rotates the credential version (invalidating old access tokens) and atomically revokes refresh-token rows; its refresh rotation result carries an optional `familyId` for this wiring. The two mechanisms compose rather than replace each other.
- **#387 (QT-61, async password KDF offload):** #397 and #387 both touch `hashPasswordAsync` in `enterprise-auth.ts`, but #397 uses the `scrypt2$` format while #387's helper uses legacy `scrypt$`. Resolve the merge by keeping a single exported helper that preserves `scrypt2$` for new hashes and legacy `scrypt` verification/fallback semantics; do not leave duplicate same-name definitions, and update `billing.ts`/`routes/enterprise.ts` call sites to the merged helper.

## Stage 7 — Production Readiness & Verification
- **Deployment** (`docker-compose.yml`): Added `ml-inference` container (`:8010`), wired `QTRUST_CODEBERT_URL=http://ml-inference:8010`, enterprise JWT/KMS/billing environment variables, and automatic PostgreSQL migration mounting.
- **Verification Commands**:
  ```bash
  # Backend typecheck & full test suite
  cd backend && npm run typecheck && npx vitest run

  # Frontend typecheck
  cd frontend && npx tsc --noEmit
  ```
