# Q-Trust Production Baseline Audit

- **Audit Date:** 2026-12-24
- **Branch:** `gemini/production-platform` (branched from `feat/factory-saas-hardening` @ `41f9dc5`)
- **Main Branch Head:** `36cd6c5`
- **Frozen Scope Verified:** DeFy'27 Public Goods track (`TRK-02`) untouched; historical `reports/mission_*/` untouched; existing uncommitted user changes (`backend/src/services/certification.ts`, `backend/src/services/certification-bundle.ts`) preserved untouched.

## 1. Baseline Build & Test Results (Measured Locally)

| Component | Command | Result | Status |
|---|---|---|---|
| Backend TypeScript Build | `npm --prefix backend run build` | `tsc -p tsconfig.json` exit 0 | **Locally tested — PASS** |
| Backend Unit & Integration Tests | `npm --prefix backend test` | 64/64 files, **683 passed, 2 skipped** | **Locally tested — PASS** (matches `AGENTS.md`) |
| Frontend Unit & Policy Tests | `npm --prefix frontend test` | 46/46 files, **347 passed** | **Locally tested — PASS** (matches `AGENTS.md`) |
| Frontend Production Build | `npm --prefix frontend run build` | Blocked offline fetching Google Fonts (`Inter`, `Inter Tight`, `JetBrains Mono`) | **Environment-constrained offline** (verify with `tsc --noEmit` + online build) |
| Python Suite | `.venv\Scripts\python.exe -m pytest qtrust_ai scanner-service inspector sdk -q` | **508 passed, 18 skipped, 1 failed** | **1 offline-network failure** (`sdk/tests/test_client.py::TestCleartextRpcGuardHardening::test_https_remote_allowed` connecting to `https://sepolia.base.org`) |
| Smart Contracts (Foundry) | `forge test --root contracts` | `forge` not installed on this Windows host | **Not runnable locally** (requires Foundry installation / CI) |
| Secret Scanning (Gitleaks 8.30.1) | `gitleaks git --config .gitleaks.toml --redact --log-opts="main..HEAD"` | 29 commits scanned, **0 leaks found** | **Locally tested — PASS** |
| Secret Scanning (Recent 55 Commits) | `gitleaks git --config .gitleaks.toml --redact --log-opts="-n 60"` | 55 commits scanned, **0 leaks found** | **Locally tested — PASS** |

### Gitleaks Investigation Summary
- The prior Gitleaks failure on CI was traced to commit `6df99eb` (`fix(ci): metric count 246, gitleaks test-fixture allowlist, semgrep-safe test regex`), which allowlisted the deterministic in-process Fastify unit-test fixture `backend/tests/org-scoped-relay.test.ts` and the 32-hex placeholder fingerprint in `.gitleaks.toml`.
- Re-running `gitleaks 8.30.1` locally across `main..HEAD` (29 commits) and the last 55 commits reports **0 leaks found** with no broad allowlist expansion.

## 2. Architecture & Implementation Gap Audit

### What Is Already Strong (Preserved)
- **Backend (Fastify 5, TypeScript):** 14 route modules (`enterprise`, `billing`, `scanner`, `ai-migration`, `engine`, `dependencies`, `certify`, `assurance`, `auth`, `read`, `write`, `relay`, `webhooks`, `health`), AJV `coerceTypes: false` invariant, fail-closed `assessment-verifier.ts`, canonical commit-bound `repo-scan.ts`, per-tenant hybrid Ed25519 + ML-DSA-65 KMS (`kms-provider.ts`), rotating refresh tokens (`refresh-tokens.ts`), HMAC-SHA256 billing webhook verification (`billing.ts`), SHA-256 hash-chained audit logs (`tenant-store.ts`), PostgreSQL RLS migrations `001`–`003`.
- **Frontend (Next.js 16.5.1, React 19):** Same-origin default-deny API proxy (`api-route-policy.ts`) enforcing `public-read`, `public-compute`, `tenant`, and `operator` classes; public pages (`/`, `/scanner`, `/dashboard`, `/vendors`, `/passport`, `/v`, `/ledger`, `/evidence`, `/research`, `/demo`, `/pricing`, `/pqc-lab`, `/certify`, `/enterprise`).
- **Python & ML:** `inspector/`, `scanner-service/` (written-bytes extraction budgets), `qtrust_ai/` (honest `ml-fallback-hash` provenance), `planner/` (GNN/RL with `models.sha256` manifest enforcement), `sdk/`.
- **Contracts:** 11 Foundry contracts with EIP-712 deadlines, revocation anchor, timelocked governance.

### Verified Production Gaps Targeted for Implementation
1. **Enterprise Navigation Discoverability:** `/enterprise` is omitted from `frontend/src/components/site-header.client.tsx`, making the multi-tenant Enterprise Command Center unreachable from primary navigation.
2. **Incomplete RBAC Role Model & Member Lifecycle:** Backend supports only 4 roles (`owner`, `admin`, `security_engineer`, `auditor`) — missing `analyst` and `viewer` (read-only) required by Part 4.11. Member role updates (`PATCH /v1/enterprise/org/members/:membershipId`) and access revocation (`DELETE /v1/enterprise/org/members/:membershipId`) are missing.
3. **Disconnected Enterprise Backend Capabilities in UI:** Backend already implements `/v1/enterprise/org/members`, `/v1/enterprise/api-keys`, `/v1/enterprise/kms/*`, `/v1/enterprise/security/monitoring`, and `/v1/billing/enterprise-report`, yet `enterprise-dashboard.client.tsx` exposes none of them.
4. **Missing Migration What-If Simulator (Part 4.6):** No deterministic scenario comparison endpoint or UI for comparing current RSA/ECC estate against target PQC profiles (Hybrid ML-KEM-768 + X25519, Pure ML-KEM-768, CNSA 2.0 ML-KEM-1024 + ML-DSA-87, Hybrid ML-DSA-65 + Ed25519).
5. **Asset Inventory & CBOM Export Gaps (Part 4.3 & 4.13):** No `DELETE /v1/enterprise/projects/:projectId/assets/:assetId`, no tenant-scoped CycloneDX 1.6 CBOM export (`GET /v1/enterprise/projects/:projectId/cbom`), and no asset search/filtering in `/enterprise`.
6. **Frontend Session & ML Honesty Defects:**
   - `enterprise-dashboard.client.tsx` `handleLogout()` clears `sessionStorage` without calling `POST /v1/enterprise/auth/logout` to revoke the server-side JWT `jti` and refresh token.
   - `handleCreateProject()` passes the stale `selectedProjectId` instead of `res.project.id` to `refreshWorkspace()`.
   - AI Migration Assistant tab displays `"Analyzing with CodeBERTa v4..."` when invoking `/v1/ai/migrate/assist` (`deterministic-pattern-ast`), violating Invariant #3 (ML honesty).
7. **Production Documentation Suite:** `docs/production/` directory and its 7 required operational/architecture/security/release documents do not yet exist.
