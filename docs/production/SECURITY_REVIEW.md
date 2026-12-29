# Q-Trust Production Security Review

- **Review Date:** 2026-12-24
- **Branch:** `gemini/production-platform`
- **Status:** Internal engineering security review completed; **independent third-party security audit NOT YET PERFORMED (Owner Action Required)**.

## 1. Secret Scanning (Gitleaks) Investigation

- **Tool:** `gitleaks 8.30.1` with `.gitleaks.toml`
- **Root Cause of Prior CI Failure:** Commit `6df99eb` identified and resolved the prior false positive by allowlisting the deterministic in-process Fastify unit test file (`backend/tests/org-scoped-relay.test.ts`) and a 32-hex placeholder fingerprint (`a1b2c3d4e5f60718293a4b5c6d7e8f90`) used in component tests.
- **Verification on Current Head:**
  - `gitleaks git --config .gitleaks.toml --redact --log-opts="main..HEAD"` -> 29 commits scanned, **0 leaks found**.
  - `gitleaks git --config .gitleaks.toml --redact --log-opts="-n 60"` -> 55 commits scanned, **0 leaks found**.
- **Safety Controls Preserved:** `dev-key-guard` CI job continues rejecting Anvil/Foundry deterministic keys outside test files; `.env` was never read, modified, or committed; no secrets placed in `NEXT_PUBLIC_*`.

## 2. Security Hardening Assessment (25-Area Checklist)

| Domain | Control Status | Evidence / Notes |
|---|---|---|
| 1. Auth & Session Security | **Hardened & Locally Tested** | `scryptSync` per-user 16-byte salted passwords; HMAC-SHA256 JWTs with `jti`; rotating refresh tokens with reuse-detection family revocation; `EnterpriseDashboard` logout now calls `POST /v1/enterprise/auth/logout` to revoke server-side `jti` + refresh token. |
| 2. Authorization & IDOR | **Hardened & Locally Tested** | 6-role RBAC matrix (`owner`, `admin`, `security_engineer`, `analyst`, `auditor`, `viewer`) enforced server-side via `requirePermission()`. Added non-owner privilege-escalation guard (`owner_role_restricted`) and last-owner demotion/removal guard (`last_owner_protected`). |
| 3. Tenant Isolation | **Hardened & Locally Tested** | All enterprise endpoints scope by `claims.orgId`; cross-tenant asset deletion, CBOM export, and What-If simulation verified returning 404 in `backend/tests/production-enterprise.test.ts`. PostgreSQL `FORCE ROW LEVEL SECURITY` defined in `002_enterprise_saas.sql`. |
| 4. SSRF & Repo Scanning | **Verified in Code** | `repo-scan.ts` resolves immutable commit SHA before fetching source; private IP/redirect guards and `QTRUST_SCAN_ALLOWED_ROOTS` restrict targets. |
| 5. SQL Injection | **Verified in Code** | Parameterized PostgreSQL queries (`$1`, `$2`, ...) across `tenant-normalized-store.ts` and `indexer.ts`. |
| 6. XSS & CSP | **Verified in Code** | React auto-escaping; strict CSP (`object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`); operator session token exchange avoids holding raw static API keys in browser. |
| 7. CSRF & Proxy Isolation | **Verified & Locally Tested** | Same-origin default-deny proxy (`api-route-policy.ts`) enforces `public-read`, `public-compute`, `tenant`, `operator` classes (96 proxy & policy tests pass). |
| 8. Path Traversal & Archive Bombs | **Verified in Code** | `scanner-service/lib/scan_core.py` enforces written-bytes extraction budgets per chunk and unlinks partials on failure. |
| 9. Input Validation & AJV | **Verified & Locally Tested** | Fastify v5 `ajv: { customOptions: { coerceTypes: false } }` prevents silent type coercion; TypeBox schemas validate all request bodies. |
| 10. Rate Limiting | **Verified & Locally Tested** | Per-route rate limits (`auth/register` 5/min, `auth/login` 20/min, `auth/refresh` 30/min, `billing/onboard` 10/min); `resolveTrustProxy()` does not trust forwarded headers by default. |
| 11. Webhook Signatures | **Verified & Locally Tested** | Billing webhooks require HMAC-SHA256 verification + replay protection (`billing.ts`); paid plans never activate from checkout creation alone. |
| 12. Per-Tenant KMS & Keys | **Verified & Locally Tested** | Per-tenant envelope KMS (`Hybrid-Ed25519-MLDSA65`) with versioned key rotation (`owner`-only) and `audit` logging. External HSM/Cloud KMS integration remains a production owner task. |
| 13. Audit Trail Integrity | **Verified & Locally Tested** | Append-only SHA-256 hash-chained `enterprise_audit_logs` recording auth, member role/revocation, API key, asset CRUD, CBOM export, and KMS actions without logging secrets. |
| 14. Smart Contracts | **Preserved (CI-Gated)** | 11 contracts include EIP-712 deadlines (`QT-25`), revocation anchor, and timelocked governance. `forge` is not installed on this Windows host; run `forge test --root contracts` and Slither in CI. |
| 15. ML Model Supply Chain | **Verified in Code** | `docker-compose.yml` enforces `QTRUST_ENFORCE_MODEL_MANIFEST=1` (`models.sha256`) and `QTRUST_ML_STRICT=1` with pinned HF revision SHA. Fixed UI provenance label so deterministic pattern-AST assist never claims CodeBERTa inference. |

## 3. Remaining Security & Owner-Gated Actions

1. **Independent Third-Party Security Audit & Penetration Test** (not yet conducted — Owner Action Required).
2. **Production Secrets Provisioning & Rotation:** Configure strong unique values for `QTRUST_JWT_SECRET`, `QTRUST_KMS_MASTER_KEY`, `QTRUST_BILLING_WEBHOOK_SECRET`, `QTRUST_STRIPE_WEBHOOK_SECRET` (distinct from the internal billing secret), `QTRUST_PLANNER_API_KEY`, `QTRUST_ML_API_KEY`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, and `QTRUST_CORS_ORIGINS` in a production secret manager.
3. **Cloud HSM / External KMS Backing:** Wire `QTRUST_KMS_PROVIDER` to AWS KMS / GCP Cloud KMS / Vault Transit for production multi-region key custody.
4. **Non-Superuser Postgres Runtime Role:** Ensure the production Postgres role used by `QTRUST_PG_URL` does NOT have `SUPERUSER` or `BYPASSRLS` so `FORCE ROW LEVEL SECURITY` cannot be bypassed.
5. **Runtime Normalized RLS Cutover:** Note in `billing.ts` that `tenant-store.ts` currently persists via per-tenant Postgres snapshots; full per-table RLS CRUD runtime cutover is recommended before high-concurrency multi-replica scale-out.
