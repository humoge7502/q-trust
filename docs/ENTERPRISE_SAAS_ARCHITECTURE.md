# Q-Trust Enterprise Post-Quantum Cybersecurity SaaS Architecture

This document describes the 7-stage enterprise SaaS architecture implemented in Q-Trust while preserving all existing scanning, planner, and on-chain attestation workflows.

## Stage 1 — Core Cybersecurity Engine
- **Dependency Discovery** (`backend/src/services/dependency-discovery.ts`, `backend/src/routes/dependencies.ts`): Parses `package.json`, `package-lock.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, and `pom.xml` to map direct and transitive cryptographic packages to NIST PQC remediation targets.
- **Cryptographic Algorithm Identification** (`backend/src/services/crypto-identifier.ts`): Normalizes classical, broken, Grover-weakened, and NIST FIPS 203/204/205 algorithms with CNSA 2.0 and NIST SP 800-131A compliance verdicts.
- **Post-Quantum Readiness Scoring & Migration Risk Analysis** (`backend/src/services/pqc-readiness.ts`, `backend/src/routes/engine.ts`): Computes 0–100 readiness scores, letter grades, Mosca's Theorem ($X + Y > Z$) HNDL breach detection, compliance gap matrices (NIST IR 8547, CNSA 2.0, NIST SP 800-131A, EU DORA), and 3-wave migration roadmaps.

## Stage 2 — AI Migration Intelligence
- **CodeBERTa v4 Inference Microservice** (`ml-inference/app.py`, `ml-inference/Dockerfile`): FastAPI service serving `KRISHNAPURI/q-trust-crypto-detector` (ONNX Runtime / PyTorch) with temperature-calibrated softmax ($T = 1.2142$).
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
- **Proxy Policy** (`frontend/src/lib/api-route-policy.ts`, `frontend/src/app/api/[...path]/route.ts`): Safely forwards Bearer JWT tokens and `GET`/`POST`/`PATCH`/`DELETE` methods for `/v1/engine/*`, `/v1/ai/*`, `/v1/enterprise/*`, and `/v1/billing/*` while keeping operator API key boundaries intact.

## Stage 4 & Stage 5 — Multi-Tenant Backend, Database & Enterprise Security
- **Database Migrations** (`backend/src/db/migrations/001_dependency_scans.sql`, `002_enterprise_saas.sql`): Adds `organizations`, `users`, `memberships`, `tenant_api_keys`, `projects`, `crypto_assets`, `enterprise_audit_logs`, `subscriptions`, and `usage_records` with PostgreSQL Row-Level Security (`app.current_org_id`).
- **Authentication & RBAC** (`backend/src/services/enterprise-auth.ts`, `backend/src/middleware/rbac.ts`): Per-user salted `scryptSync` password hashing, HS256 JWT tokens, and 4-role RBAC (`owner`, `admin`, `security_engineer`, `auditor`).
- **Enterprise KMS & Hybrid PQC Signing** (`backend/src/services/kms-provider.ts`): Versioned AES-256-GCM envelope encryption (`enc.v2.*`) with zero-downtime key rotation and fail-closed hybrid `Ed25519` + NIST FIPS 204 `ML-DSA-65` signing/verification.
- **Tamper-Evident Audit Logs & Security Monitoring** (`backend/src/services/tenant-store.ts`, `backend/src/routes/enterprise.ts`): Per-tenant SHA-256 hash-chained audit logs with continuous integrity verification.

## Stage 6 — SaaS Commercialization
- **Subscriptions, Quotas & Billing** (`backend/src/services/billing.ts`, `backend/src/routes/billing.ts`):
  - Free ($0/mo), Security Pro ($299/mo), and Enterprise PQC ($1,499/mo) tiers with enforced resource quotas (`402 quota_exceeded`).
  - Self-serve onboarding (`POST /v1/billing/onboard`), checkout (`POST /v1/billing/checkout`), HMAC-SHA256 verified billing webhooks (`POST /v1/billing/webhook`), and executive reports (`GET /v1/billing/enterprise-report`).

## Stage 7 — Production Readiness & Verification
- **Deployment** (`docker-compose.yml`): Added `ml-inference` container (`:8010`), wired `QTRUST_CODEBERT_URL=http://ml-inference:8010`, enterprise JWT/KMS/billing environment variables, and automatic PostgreSQL migration mounting.
- **Verification Commands**:
  ```bash
  # Backend typecheck & full test suite
  cd backend && npm run typecheck && npx vitest run

  # Frontend typecheck
  cd frontend && npx tsc --noEmit
  ```
