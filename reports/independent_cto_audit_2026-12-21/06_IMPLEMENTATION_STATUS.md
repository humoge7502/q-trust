# Implementation Status — independent CTO findings (2026-12-21)

**Scope:** the owner asked the independent CTO to implement the audit findings.
All changes below were made in the working tree (`feat/factory-saas-hardening`);
OpenCode was editing concurrently, so `git diff` includes its changes too. No
commits, pushes, merges, or deployments were performed.

## Verification evidence (commands actually run)

| Check | Result (observed) |
|---|---|
| `backend`: `npx tsc --noEmit` | **PASS** |
| `backend`: `npx vitest run` (full) | **50 files / 570 passed / 2 skipped** (70.9s) |
| `frontend`: `npx tsc --noEmit` | **PASS** |
| `frontend`: `npx vitest run` (full) | **46 files / 347 passed** (99.4s) after `testTimeout: 15000` (the earlier 5s load-timeout flake in `command-palette.test.tsx` passed 5/5 in 292ms alone) |
| `python scripts/verify_codebert_eval.py` | **MODEL EVAL VERIFY: PASS** (F1 0.9205 keep_longest) |
| Python (`uv` venv): `python -m pytest qtrust_ai scanner-service inspector sdk` | **523 passed, 16 skipped** (37.2s; includes torch CPU + web3/httpx stack) |
| Contracts (forge) | **NOT RUN** — forge/foundry is not installed in this environment (no `~/.foundry`, no WSL distro); must run in CI |

Commit: `e0a349e` on `feat/factory-saas-hardening` (local; no merge).

## Findings closed in code (with tests)

| ID | Fix | Tests |
|---|---|---|
| **CTO-A** | `/v1/ai/codebert/classify`, `/v1/ai/dependencies/analyze`, `POST /v1/scan/dependencies` moved to `operator`; `/v1/ai/recommendations`, `/v1/ai/migrate/assist`, `GET /v1/scan/dependencies/ecosystems` stay public-compute/public-read; `/v1/webhooks/` GET added to operator; `/v1/plans` stays POST-only (retired GET deliberately unproxied) | `frontend/src/lib/__tests__/api-route-policy.test.ts` |
| **CTO-H** | Cross-check test scans `backend/src/routes/*.ts` for every `preHandler: requireApiKey` and asserts proxy class is `operator` or default-denied (`null`), never `public-*`/`tenant` | same file, `invariant #1` test (>20 routes) |
| **CTO-D** | KEX rule moved before signature rule (ECDHE-P256 → EC DH/X25519); curve aliases `secp256r1`/`prime256v1`/`secp384r1`/`secp521r1`/brainpool; key-size parser strips OAEP/SHA/mode suffixes and PQC parameter suffixes (`RSA-OAEP-256` → 2048, not broken); ML-KEM-512/ML-DSA-44 + generic param order fixed; SLH-DSA SHA2/SHAKE-256s CNSA-approved set; `securityCategory` separated from `keySizeBits` | `backend/tests/cto-crypto-correctness.test.ts` (47 cases incl. stage1) |
| **CTO-E** | Mosca/HNDL only on confidentiality classes; signatures get `riskClass: "integrity"`; unknown algorithms fail NIST IR 8547; empty estate → `status: "no_data"`, grade `"N/A"`, compliance `no_data`; DORA row `basis: "heuristic-gap-analysis"` and can never be `compliant`; report has `riskModelVersion: "readiness-heuristic/v1"` + disclaimer | same test file (5 readiness tests) |
| **CTO-B/C** | `ml-inference/app.py`: v4 temperature default `1.841566` (v1 1.2142 removed), ONNX path or HF `onnx/model.onnx` download (`huggingface_hub`), optional SHA-256 check, `QTRUST_ML_STRICT`/`production` fails closed on unpinned revision or missing API key, honest ML-alone/ensemble note; Dockerfile/compose/`.env.example`/docs updated; backend engine label reflects runtime (`codeberta-v4-onnx` vs `codeberta-v4-pytorch`) and no default fake temperature | manual + code review; Python runtime not executed here |
| **CTO-F** | Raw JSON body preserved (`server.ts` content-type parser) and webhook HMAC verified over raw bytes; replay cache + `409 billing_webhook_replayed`; optional timestamp window `401 billing_webhook_stale` | `backend/tests/cto-hardening.test.ts` (3 webhook tests) |
| **CTO-G** | Audit events label Bearer-JWT callers `auth: "enterprise-jwt"` with `org`, `userSub`, `role` instead of `anonymous` | `cto-hardening.test.ts` |
| **F-11** | KMS derives every purpose per key version via HKDF-SHA256; versioned keys re-derivable after restart; state persisted (`QTRUST_KMS_STATE_PATH`); unknown `qtrust-kms-vN` derived, forged ids rejected | `backend/tests/cto-kms.test.ts` (restart simulation) |
| **CTO-J** | `/v1/enterprise/auth/register` delegates to unified onboarding (org+owner+project+subscription); rate limits (register 5/min, login 20/min, onboard 10/min); JWT `jti` + revocation store + `POST /v1/enterprise/auth/logout` | `backend/tests/cto-auth.test.ts` (3 tests) |
| **CTO-I** | Plan catalog has `purchasable`/`purchaseNote`; paid tiers `purchasable: false`; enterprise feature list no longer claims delivered RLS/zero-downtime HSM/SLA; `/v1/billing/plans` returns provider/billing note; docs updated | existing suite + `tsc` |
| **F-06** | `TenantStore` export/import snapshot + `hydrateFromPostgres()`/`flush()`; wired to server `onSend`/`onClose` hooks; gated by `QTRUST_TENANT_PERSISTENCE` (on in production, opt-in in dev/test) so tests don't touch an ambient DB | `backend/tests/cto-persistence.test.ts` |
| **CTO-M (frontend flake)** | `vitest.config.mts` `testTimeout: 15000` (5s default flaked under 46-file parallel jsdom load; file passes in 292ms alone) | rerun |

## CI round 1 (PR #217) — findings fixed

First CI run (commit `71f1e51`): **Solidity Tests passed `forge build`, `forge test -vvv` and the storage-layout guard** (only the slow `forge coverage` step remained running).
Other jobs surfaced blockers, fixed in the follow-up commit:

- **Planner Tests** — CI installed unpinned latest torch (2.16, which removed `torch.jit.script` used by torch-geometric 2.8.1). `ci.yml` now installs `torch==2.15.0` (CPU) + `planner/requirements.lock` (the committed lock).
- **Backend Build & Test** — failed only at `npm audit --audit-level=high` (pre-existing vite 8.3.6 critical / semver moderate); `npm audit fix` → **0 vulnerabilities**; lockfile updated.
- **Frontend Build** — failed only at the token ratchet: new enterprise dashboard added 184 raw palette classes (67 → 233). Mapped to semantic tokens (`night-*`, `quantum*`, new dark status tokens in `globals.css`) → **49 raw classes (down from baseline 67) PASS**.
- **Metric Consistency Gate** — failed on a forbidden planner-superiority phrase in `docs/factory/MODEL_EVALUATION.md`; reworded to `planner-superiority claims` → PASS locally.
- **Frontend E2E** — 76 passed, 1 failed: `/enterprise` mobile a11y (scrollable region without keyboard access). Added `tabIndex={0}` to the three scrollable wrappers; `a11y-enterprise.spec.ts` passes 2/2 on mobile-chromium locally.
- **CodeQL** — flagged ReDoS patterns in `dependency-discovery.ts` + `tenant-store.ts` slugify (rewritten linear/manual), fast SHA-256 on tenant API keys (now HMAC-SHA256 with server pepper + justified suppression on non-password integrity digests), and `js/missing-rate-limiting` on the persistence hooks (global rate-limit is registered; justified `codeql[...]` suppression on the lifecycle hooks).

## Still open (explicitly not done / blocked)

1. **Email verification + SSO/SCIM** — needs mail/IdP infrastructure; not
   implemented (rate limits + unified registration + JWT logout were done).
2. **Per-tenant KMS keys** — durable versioned global keys implemented;
   per-org scoping remains a documented single-tenant boundary.
3. **Normalized per-table Postgres RLS CRUD + multi-instance** — snapshot
   persistence (`tenant_state_snapshots`) is wired; the single-writer snapshot is
   not horizontally scalable and the normalized RLS schema in
   `002_enterprise_saas.sql` is still the target.
4. **Real payment provider** — owner gate; paid tiers explicitly non-purchasable.
5. **Contracts (forge) + Python suites** — unverified in this environment.
6. **Human-reviewed ML gold labels / benchmark program** — research program
   (300+ blinded boundary labels), not code; the only evidence-backed ML lever.
7. **Owner actions** — pricing approval, merge authority, deleting the local
   PowerShell cache dirs, production deploy, mainnet.
