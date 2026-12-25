# Q-Trust Production Implementation Plan

- **Branch:** `gemini/production-platform`
- **Last Updated:** 2026-12-24

## Execution Checklist

### P0 — Preserve & Establish Correctness
- [x] Inspect repository, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `frontend/AGENTS.md`, `deploy/STATUS.md`, `.gitleaks.toml`, `docker-compose.yml`
- [x] Create dedicated feature branch `gemini/production-platform` preserving uncommitted user changes
- [x] Run baseline builds and test suites (backend 683/683, frontend 347/347, python 508/509 offline, gitleaks 0 leaks)
- [x] Document baseline findings in `docs/production/BASELINE_AUDIT.md`

### P1 & P2 — Complete Enterprise Application & Vertical Slices
- [x] **RBAC & Multi-Tenant Member Lifecycle (Backend + DB Migration 004):**
  - Expand `EnterpriseRole` to `owner | admin | security_engineer | analyst | auditor | viewer` in `enterprise-auth.ts`, `rbac.ts`, `enterprise.ts`, and `004_enterprise_roles_expansion.sql` (mounted in `docker-compose.yml`)
  - Add `PATCH /v1/enterprise/org/members/:membershipId` (role change with last-owner and owner-escalation guards)
  - Add `DELETE /v1/enterprise/org/members/:membershipId` (access revocation with last-owner guard)
  - Add `DELETE /v1/enterprise/projects/:projectId/assets/:assetId`
- [x] **Deterministic Migration What-If Simulator (Backend):**
  - Implement `backend/src/services/migration-simulator.ts` (deterministic scenario engine comparing current estate vs target PQC profiles with explicit simulated projection metadata, compatibility overhead, rollback requirements, and Mosca HNDL deltas)
  - Expose `POST /v1/enterprise/projects/:projectId/simulate` (RBAC `projects:read`)
- [x] **Tenant-Scoped CycloneDX 1.6 CBOM Export (Backend):**
  - Expose `GET /v1/enterprise/projects/:projectId/cbom` (RBAC `assets:read`) generating real CycloneDX 1.6 CBOM JSON from persisted project assets
- [x] **Enterprise Command Center Full Vertical UI Integration (Frontend):**
  - Add `Enterprise` to primary navigation (`site-header.client.tsx`) and update `site-header.test.tsx`
  - Upgrade `enterprise-dashboard.client.tsx` to connect ALL real backend capabilities:
    1. Fix `handleLogout()` to call `POST /v1/enterprise/auth/logout` (revoking access JWT + refresh token)
    2. Fix `handleCreateProject()` to select newly created project ID
    3. Fix ML honesty label on AI Migration Assist (`deterministic-pattern-ast`, never claiming CodeBERTa inference)
    4. Add **Search & Filter** (algorithm, criticality, migration status), **Delete Asset**, and **Export CycloneDX CBOM** to Asset Inventory
    5. Add **What-If Simulator** tab wired to `POST /v1/enterprise/projects/:projectId/simulate`
    6. Add **Team & Access (RBAC + API Keys)** tab wired to `/v1/enterprise/org/members` (list, invite, change role, revoke) and `/v1/enterprise/api-keys` (list, create with one-time reveal, revoke)
    7. Add **KMS & Security Monitoring** tab wired to `/v1/enterprise/kms/status`, `/sign`, `/verify`, `/rotate`, and `/v1/enterprise/security/monitoring`
    8. Wire **Download Executive Report** button to `GET /v1/billing/enterprise-report`

### P3 — Testing, Security Hardening & Verification
- [x] Write comprehensive backend tests (`backend/tests/production-enterprise.test.ts`) covering:
  - 6-role RBAC enforcement (`owner`, `admin`, `security_engineer`, `analyst`, `auditor`, `viewer`)
  - Member role update, access revocation, last-owner protection, non-owner privilege escalation rejection
  - Cross-tenant isolation on members, assets, CBOM export, and simulator
  - Deterministic What-If Simulator calculations & non-mutation of live assets
  - CycloneDX 1.6 CBOM export structure & asset deletion
- [x] Write frontend component tests (`frontend/src/components/__tests__/enterprise-dashboard.test.tsx`) verifying Enterprise Command Center auth, tabs, simulator, RBAC team management, API keys, KMS, and server-side logout
- [x] Run full backend build + tests (65/65 files, 685 passed, 2 skipped), frontend TypeScript check + tests (47/47 files, 348 passed), Python tests (508 passed, 18 skipped, 1 offline-network failure), and Gitleaks check (0 leaks)

### P4 — Production Documentation & Release Readiness
- [x] Write `docs/production/ARCHITECTURE.md`
- [x] Write `docs/production/SECURITY_REVIEW.md`
- [x] Write `docs/production/TEST_REPORT.md`
- [x] Write `docs/production/DEPLOYMENT_GUIDE.md`
- [x] Write `docs/production/RELEASE_CHECKLIST.md`
- [x] Update `AGENTS.md` test baselines to reflect new counts (685 backend, 348 frontend)
- [x] Produce final completion report with honest verification levels and owner-only actions
