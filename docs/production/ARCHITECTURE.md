# Q-Trust Enterprise Production Architecture

## 1. System Overview

Q-Trust is a multi-tenant Post-Quantum Cryptography (PQC) migration, risk intelligence, and cryptographic attestation platform. Its core evidence lifecycle is:

`Repository → Immutable Commit Resolution → Multi-Engine Analysis → Deterministic Evidence → Bound Assessment Manifest → Public On-Chain Anchor → Independent Verification → Revocation/Supersession → Updated Trust Passport`

Blockchain attestation runs in the background as a tamper-evident trust anchor; enterprise operators interact primarily with security scorecards, CBOM inventory, deterministic migration simulation, compliance gap mapping, RBAC governance, and executive reporting.

## 2. Service Topology

| Layer | Implementation | Responsibility |
|---|---|---|
| **Web Frontend** | `frontend/` (Next.js 16.5.1, React 19, TypeScript) | Same-origin default-deny API proxy (`/api/[...path]`), Enterprise Command Center (`/enterprise`), Scanner (`/scanner`), Executive Dashboard (`/dashboard`), Trust Passport (`/passport`, `/v/[id]`), Certification Verifier (`/certify`), Evidence Ledger (`/evidence`, `/ledger`). |
| **Backend API** | `backend/` (Fastify 5, TypeScript, TypeBox, AJV `coerceTypes: false`) | Multi-tenant Enterprise SaaS APIs (`/v1/enterprise/*`), Commercial Billing & Reporting (`/v1/billing/*`), Scanner orchestration (`/v1/scan/*`), AI Migration Intelligence (`/v1/ai/*`), Risk & Compliance Engine (`/v1/risk/*`, `/v1/compliance/*`, `/v1/engine/*`), Certification & Verification (`/v1/certify/*`, `/v1/evidence/*`), Relayer & On-Chain Indexer. |
| **Data & Cache** | PostgreSQL 16 (`001`–`004` baseline + append-only migrations + FORCE RLS) & Redis 7 | Tenant-scoped persistence (`organizations`, `users`, `memberships`, `tenant_api_keys`, `projects`, `crypto_assets`, `enterprise_audit_logs`, `subscriptions`, `usage_records`, `enterprise_refresh_tokens`), shared JWT revocation, rate limiting, and webhook state. |
| **Cryptographic Scanner** | `inspector/` & `scanner-service/` (Python) | Source, dependency, TLS, certificate, configuration, and binary cryptographic inspection emitting CycloneDX 1.6 CBOM and SARIF with written-bytes extraction budgets. |
| **AI / ML Services** | `planner/` (FastAPI + PyG GNN/RL), `services/ml-inference/` (CodeBERTa v4), embedded ONNX twin | Dependency-aware migration planning with `models.sha256` manifest verification (`QTRUST_ENFORCE_MODEL_MANIFEST=1`), strict pinned HF revisions (`QTRUST_ML_STRICT=1`), and honest fallback provenance (`qtrust-pattern-ast-v1` / `ml-fallback-hash`). |
| **On-Chain Registries** | `contracts/` (Foundry, Solidity 0.8.24, Base L2) | 11 contracts: 9 registries + `QTrustGovernance` (timelocked) + `RevocationAnchor`, EIP-712 deadlines, slot-9 `ManifestBinding`. |

## 3. Multi-Tenant & RBAC Architecture

- **Tenant Boundary:** Every enterprise route authenticates a signed HMAC-SHA256 Bearer JWT (`iss: "qtrust-enterprise"`) carrying `{ sub, email, orgId, role, jti, iat, exp }`. All CRUD queries scope strictly by `claims.orgId` in application logic and are backed by PostgreSQL `FORCE ROW LEVEL SECURITY` (`app.current_org_id`).
- **6-Role RBAC Matrix (`backend/src/middleware/rbac.ts` + Migration `004`):**
  - `owner`: Full organization, member, API key, project, asset, audit, billing, KMS sign & KMS rotate permissions.
  - `admin`: All permissions except `kms:rotate`; blocked from inviting, promoting, demoting, or removing `owner` accounts.
  - `security_engineer`: Projects R/W, Assets R/W, Audit R, KMS Sign.
  - `analyst`: Projects R, Assets R/W, Audit R.
  - `auditor`: Projects R, Assets R, Audit R.
  - `viewer`: Strict read-only (`projects:read`, `assets:read`).
- **Session Revocation:** Logout calls `POST /v1/enterprise/auth/logout`, revoking both the JWT `jti` (in Redis when configured; fails closed in production if Redis is configured but unreachable) and the rotating refresh token family. QT-108 binds new access JWTs to `familyId` and `familyExp`; logout, refresh-token reuse, and member removal revoke the whole family and write shared `qtrust:enterprise:revoked-family:<familyId>` markers in Redis when `QTRUST_REDIS_URL` is configured (authoritative across replicas; a configured-but-unavailable Redis fails closed in production). Without Redis, the process-local revocation map and TenantStore snapshot are the documented single-instance fallback. Legacy access tokens minted before this rollout have no `familyId` claim and remain valid only until their normal 8-hour `exp` (or explicit `jti` revocation); they are not retroactively family-bound, and clients obtain a family-bound token on their next login or refresh.

## 4. Deterministic What-If Migration Simulator

`backend/src/services/migration-simulator.ts` (`POST /v1/enterprise/projects/:projectId/simulate`) runs `evaluatePostQuantumReadiness` against baseline project assets and projected target algorithms across 4 profiles (`hybrid_ml_kem_768`, `pure_fips_203_204`, `cnsa_2_0_high_assurance`, `wave1_critical_only`) and configurable CRQC horizons (1–30 years). Projections are explicitly tagged `mode: "simulated_projection"`, `mutatesLiveState: false`, and never alter live assets.

## 5. Preserved Core Invariants

1. **Proxy Authorization Invariant (`frontend/src/lib/api-route-policy.ts`):** `public-*` only for backend-open routes; `tenant` forwards Bearer JWT without lending server admin keys; `operator` requires caller-owned key or short-lived session token.
2. **AJV Strict Typing (`backend/src/server.ts`):** `ajv: { customOptions: { coerceTypes: false } }`.
3. **ML Honesty:** Deterministic pattern-AST assist (`qtrust-pattern-ast-v1`) is explicitly labeled as deterministic, never as live CodeBERTa inference.
4. **Verifier Fail-Closed (`backend/src/services/assessment-verifier.ts`):** Infrastructure outage, missing trusted issuers, or incomplete evidence never yields `VALID`.
5. **Commit-Bound Manifests (`backend/src/services/repo-scan.ts`):** Commit SHA resolved before tarball fetch; never scans mutable refs as immutable evidence.
6. **Frozen Scope:** DeFy'27 Public Goods track (`TRK-02`) and historical `reports/mission_*/` remain completely untouched.
