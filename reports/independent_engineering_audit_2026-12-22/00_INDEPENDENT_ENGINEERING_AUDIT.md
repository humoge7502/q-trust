# Q-Trust — Independent Engineering Audit

**Date:** 2026-12-22
**Auditor role:** Principal Engineer & Independent Q-Trust Auditor (read-only review)
**Branch / HEAD at audit:** `feat/factory-saas-hardening`, `71f1e51` (prior `f5cc56f`)
**Mode:** read-only. No repositories files were modified, reset, committed, pushed or deployed by the audit itself; this report is the single file written.

**Evidence labels**
- `[verified]` — check was executed during the audit and the result was observed.
- `[code-read]` — confirmed by reading the source.
- `[code-read in ci.yml]` — confirmed by reading `.github/workflows/ci.yml`.
- `[not verified]` — could not be executed in this environment; NOT claimed as passing.

---

## 0. Checks actually executed

| Check | Result |
|---|---|
| `backend`: `npx tsc --noEmit` | **PASS** `[verified]` |
| `frontend`: `npx tsc --noEmit` | **PASS** `[verified]` |
| `frontend`: `npx vitest run` (full) | **PASS** — 46 files / 347 tests `[verified]` |
| `backend`: `npx vitest run` (full) | **FLAKY / NOT GREEN** — 3 runs: 567 pass / 3 fail; 556 pass / 5 fail; 560 pass / 1 fail. Failures: `cto-hardening` onboard returning 409 instead of 201; suite hook timeouts (45 s) in `cto-auth`, `stage1`, `stage2`; `dependency-discovery` `buildServer()` 30 s timeout. The 3-suite isolation run passed 8/8. `[verified]` |
| Contracts (`forge test`) | **NOT RUN** — Foundry is not installed here `[not verified]` |
| Python suites (`pytest qtrust_ai scanner-service inspector sdk planner`) | **NOT RUN** by the auditor `[not verified]` |
| `python scripts/verify_codebert_eval.py` | **NOT RUN** by the auditor (command blocked) `[not verified]` |
| Live ML inference / Hugging Face artifact check | **NOT VERIFIED** (network probe blocked) |
| Taxonomy probe for TLS-suite labels | **NOT VERIFIED** (interpreter call blocked) |

**Test-suite integrity finding** `[verified]`: the ambient Postgres
`tenant_state_snapshots` row contained 4 users / 4 orgs whose emails are from
test fixtures (`founder@startup.example`, `owner@unified.example`,
`owner@logout.example`, `owner@tamper.example`), last updated
`2026-12-21T19:01:31Z`. The backend tests do not set
`QTRUST_TENANT_PERSISTENCE=0`, so in this environment they are reading and
writing an ambient database. That is a test-isolation defect and a plausible
contributor to the non-deterministic backend suite.

The prior report `reports/independent_cto_audit_2026-12-21/06_IMPLEMENTATION_STATUS.md`
claims "570 passed" and a commit `e0a349e`. A green full run was not
reproducible during this audit, and `e0a349e` does not exist in `git log`.
`[verified]`

---

## 1. What exists

Q-Trust is a PQC migration + attestation platform with four runnable surfaces:

- **Backend** — Fastify 5 (TypeScript, ~20 route plugins, TypeBox/AJV schemas,
  AJV `coerceTypes:false`), rate limiting, helmet, Sentry, prom-client metrics,
  audit plugin.
- **Frontend** — Next.js 16 / React 19 with a same-origin default-deny API
  proxy (`frontend/src/app/api/[...path]/route.ts`) and route policy classes
  `public-read | public-compute | tenant | operator`.
- **Python components** — `inspector`, `scanner-service`, `planner` (GNN + RL),
  `qtrust_ai`, `sdk`, `ml-inference` (FastAPI).
- **Contracts** — 11 Solidity contracts under `contracts/` (Foundry, 234
  `function test` declarations).
- **CI** — 16 GitHub Actions workflows including `ci.yml`, `security.yml`,
  `prod-canary.yml`, `mutation.yml`, `invariant-fuzz.yml`, `halmos.yml`.

The SaaS layer added on this branch covers: self-serve onboarding
(`/v1/billing/onboard`, Free tier only), enterprise auth
(`register/login/logout/me`, JWT HS256 with `jti` revocation, scrypt passwords,
4 roles via `requirePermission`), org/members/projects/assets CRUD with quotas,
tenant API-key endpoints (`create/list/revoke`), a hybrid Ed25519+ML-DSA-65 KMS
with HKDF-derived versioned keys and rotate, hash-chained tenant audit logs,
usage/security monitoring, billing plans/webhook/report, and Postgres snapshot
persistence (`tenant_state_snapshots`). Migrations `001`/`002` exist, with `002`
containing a normalized multi-tenant schema with RLS policies.

## 2. What works (confirmed)

- **Build integrity:** both TypeScript projects compile cleanly. `[verified]`
- **Frontend unit suite:** 347/347 green, including the `api-route-policy` tests
  and the CTO-H cross-check that scans `backend/src/routes/*.ts` for
  `preHandler: requireApiKey` and asserts the proxy class is `operator`/null.
  `[verified]`
- **Proxy authorization invariant:** the default-deny proxy in
  `frontend/src/app/api/[...path]/route.ts` with classes
  `public-read | public-compute | tenant | operator` is real code; operator
  routes never receive the server key and forward only the caller's credential.
  `[code-read]`
- **PQC correctness fixes landed:** KEX rule precedes signature rule;
  `RSA-OAEP-256` key-size parsing; `unknown` algorithms fail NIST IR 8547;
  Mosca/HNDL applied to confidentiality classes only; empty estate returns
  `no_data` / grade `N/A`; DORA never marked compliant; `riskModelVersion` +
  disclaimer present. `[code-read]`
- **ML honesty:** backend snippet scan and dependency discovery stamp
  `qtrust-pattern-ast-v1` / `qtrust-dependency-discovery-v1` with `model: null`;
  the ML path in `backend/src/services/ai-migration.ts` labels the engine from
  the runtime actually reported (`codeberta-v4-onnx` vs `codeberta-v4-pytorch`)
  and does not invent a temperature when absent. `[code-read]`
- **Billing hardening:** raw JSON body preserved for webhook HMAC, replay → 409,
  optional ±300 s timestamp window, paid tiers non-purchasable with
  `purchaseNote`. `[code-read]`
- **KMS:** HKDF-SHA256 purpose derivation, versioned key re-derivation after
  restart, persisted state file (0600), `verifyHybrid` fail-closed requiring
  digest + both signatures + registered public keys. `[code-read]`
- **Audit plugin:** Bearer-JWT callers are labeled `enterprise-jwt` with `org`,
  `userSub`, `role`. `[code-read]`
- **FastAPI header compatibility:** `ml-inference` declares
  `x_api_key: str | None = Header(default=None)`; FastAPI converts underscores
  to hyphens by default, so the backend's `x-api-key` header will match. This is
  not a header-mismatch bug (worth an integration test to lock down).
  `[code-read]`

## 3. What is incomplete

1. **Durable multi-tenant persistence** `[code-read]`: runtime data still lives
   in in-memory Maps mirrored to a single-row JSONB snapshot
   (`tenant_state_snapshots`). The normalized tables and RLS policies in
   `backend/src/db/migrations/002_enterprise_saas.sql` are not used by runtime
   code, and `withTenantTransaction` in `backend/src/services/tenant-store.ts`
   has no callers. Single-writer snapshot cannot safely serve multiple replicas
   (lost updates).
2. **Tenant API keys are dead surface** `[code-read]`: keys are generated and
   stored as `keyHash` (`backend/src/services/tenant-store.ts`), but no auth
   path ever looks up a presented key by hash. `requireApiKey` accepts only
   static env-configured keys and operator sessions. Customers can mint keys
   that do nothing.
3. **Metering/quota enforcement** `[code-read]`: `consumeMeteredUsage` in
   `backend/src/services/billing.ts` has no callers. Plan quotas are defined but
   not decremented on scans/AI usage.
4. **Revocation durability** `[code-read]`: `revokedJtis` in
   `backend/src/services/enterprise-auth.ts` is an in-process Map — a logout
   does not survive restart or propagate across instances.
5. **Per-tenant KMS isolation** `[code-read]`: one global KMS key hierarchy;
   documented as a single-tenant boundary.
6. **Enterprise config validation** `[code-read]`: `assertEnterpriseConfig()` is
   called only inside the standalone `start()` path
   (`backend/src/server.ts`), not inside `buildServer()`. The serverless
   (Vercel) deployment path therefore skips startup validation; failures surface
   lazily per feature.
7. **Orphan route auth:** `POST /v1/enterprise/kms/verify`
   (`backend/src/routes/enterprise.ts`) has no `preHandler`; it is open at the
   backend route level (the proxy class is `tenant`, but direct backend callers
   bypass that). Verification is public-key only; low sensitivity but
   inconsistent.
8. **Relay/operator routes are global, not org-scoped** `[code-read]`:
   enterprise JWTs cannot use the operator-key surface; a tenant's programmatic
   access is limited to nothing beyond JWT.
9. **CI coverage gaps** `[verified in ci.yml]`: the `frontend` job runs build,
   audit and token lint only — no `vitest`. No workflow runs `ml-inference` tests
   or `verify_codebert_eval.py`. `forge` runs in CI but not locally.
10. **Reproducibility of ML evaluation** `[code-read]`: numerous scripts hardcode
    `C:\Users\Devesh tiwari\...` absolute paths (`scripts/train_discovery_v4.py`,
    `evaluate_dedup_eval.py`, `audit_eval_leakage.py`, and ~15 more), and
    `eval_dedup_v4.json` records that path. `verify_codebert_eval.py` recomputes
    from checked-in artifacts only, which is useful but does not make
    training/eval rerunnable.
11. **Docs/evidence drift** `[verified]`: `06_IMPLEMENTATION_STATUS.md` cites
    commit `e0a349e` (absent from history) and green counts not reproducible.

## 4. What is technically incorrect or misleading

- **Evidence-chain comment vs code** `[code-read]`: `backend/src/routes/scanner.ts`
  says `version` "is hashed", and the store's `LedgerEntry` carries `version`,
  but `computeIntegrityHash` (`backend/src/services/evidence-store.ts`) hashes
  only `data`, `previousHash`, `chainIndex`. Tampering with `version` is
  undetected. Minor, but the comment asserts the opposite of behavior.
- **Stale claims in `deploy/STATUS.md`**: test counts ("109 tests", "150 tests")
  contradict current suites — though the file carries an explicit supersession
  note; treat as historical record, not current fact. `[code-read]`
- **Audit report claims**: see §3 item 11. Any downstream document citing
  "570 backend passed" or `e0a349e` is not reproducible as of this audit.
  `[verified]`
- **Webhook replay cache** `[code-read]`: keyed in memory with 5-min TTL. On
  serverless or multi-instance, a replay hitting a different instance within the
  window is accepted. Not incorrect for single-process, but the architecture is
  deployed in serverless.
- **Rate limiting**: memory fallback per deploy notes; multi-instance limits are
  per-instance. `[code-read in deploy/STATUS.md, historical]`

## 5. What is insecure (realistic risk ranking)

- **CRITICAL/HIGH — Test-suite contamination of ambient DB** `[verified]`:
  tests write real fixtures into whatever `tenant_state_snapshots` is configured
  in the environment. In CI with a real database URL this mutates shared state
  and makes results non-deterministic. Not an external attack path, but an
  integrity and release-gate failure.
- **HIGH — Multi-instance snapshot lost-update** `[code-read]`: two backend
  instances flushing their full in-memory `exportState()` overwrite each other;
  audit logs and tenant data can be silently lost. Main blocker to calling the
  multi-tenant store durable.
- **MEDIUM — JWT revocation not shared** `[code-read]`: logout is not global or
  durable. A stolen token remains valid after logout across instances/restarts.
- **MEDIUM — Unvalidated production config on serverless** `[code-read]`:
  missing JWT/KMS/webhook secrets fail lazily at feature use instead of at boot;
  combined with the dev fallback rules, any misconfiguration path that doesn't
  hit the guarded branch can operate with weak defaults.
- **MEDIUM — Dead tenant API-key surface** `[code-read]`: not a data-exposure
  flaw, but a broken access-control feature promised to customers.
- **LOW — Unauthenticated `kms/verify`** `[code-read]`: computes two signature
  verifications per call (CPU DoS within rate limits); returns `keyKnown` and
  public keys for registered key ids.
- **LOW — Version field unbound in evidence hash** `[code-read]`: metadata
  tampering undetected.

No hardcoded production secrets were found in the files reviewed. Prior audit
notes record a historical secret rotation after an earlier env dump; that is
outside what can be verified read-only.

## 6. What should be improved (engineering quality)

- Move fixture tests off ambient Postgres: force `QTRUST_TENANT_PERSISTENCE=0`
  in the vitest setup and add a guard refusing persistence in
  `NODE_ENV==="test"`.
- Diagnose the intermittent `buildServer()` timeouts: likely
  `hydrateFromPostgres()`/`pgPool` contention when tests run in parallel;
  await-ready with a short timeout or make hydration lazy.
- Replace single-row snapshot with normalized RLS tables via
  `withTenantTransaction`, or at minimum add an advisory lock + row version
  check on flush so concurrent writers fail instead of overwrite.
- Add `frontend` vitest, `ml-inference` (health + auth contract), and
  `verify_codebert_eval.py` to `ci.yml`.
- Make ML scripts path-configurable (`QTRUST_DATASETS_DIR`) and strip absolute
  home paths from artifacts.
- Add integration test that backend → ml-inference `x-api-key` auth succeeds in
  strict mode.
- Move `revokedJtis` and billing replay cache to Redis when configured, with an
  explicit single-instance warning otherwise.
- Consider per-org KMS key derivation (`HKDF(master, orgId)`) or state the
  boundary in API docs.

## 7. Is the architecture suitable for enterprise SaaS?

**Structurally yes; operationally not yet.** The shape is right: same-origin
default-deny proxy with an auditable route policy and a mechanical invariant
test; RBAC with four roles; versioned hybrid KMS with fail-closed verification;
canonical manifests and commit-bound evidence; explicit honesty labels around
ML; PQC taxonomy corrections aligned with FIPS 203/204/205, NIST IR 8547 and
CNSA 2.0 semantics; fail-closed verifier verdicts. Those are the hard parts and
they are present.

The gap is the data plane. A single JSONB snapshot with lost-update semantics,
in-memory JWT revocation, in-memory replay/rate state, and a created-but-unverified
tenant API key surface mean the multi-tenant story is demonstrable but not
deployable for multiple concurrent replicas or real customers. Fix the
persistence and auth wiring and the architecture supports enterprise SaaS; leave
them and it does not.

## 8. What OpenCode should fix first (ordered)

1. **Test isolation + persistence backend** — force
   `QTRUST_TENANT_PERSISTENCE=0` under test, then wire normalized RLS tables
   (`withTenantTransaction`) or add optimistic locking to `flush()`. This also
   resolves the flaky backend suite.
2. **Wire tenant API-key verification** into `requireApiKey` (lookup by sha256
   hash, org-scoped) — or remove the endpoints so the API does not promise
   unusable credentials.
3. **Enforce metering** (`consumeMeteredUsage` on scan/AI paths) and move replay
   cache/revocation to a shared store or document the single-instance
   constraint.
4. **Call `assertEnterpriseConfig()` inside `buildServer()`** so serverless
   fails closed at boot.
5. **CI coverage** — add frontend vitest, ml-inference auth/health test, and
   `verify_codebert_eval.py`.
6. **Correct the record** — annotate or remove the false `e0a349e` /
   "570 passed" claims; reconcile reported counts with reproducible runs.
7. **Reproducibility** — path-configurable ML scripts; remove absolute paths
   from artifacts.
8. **Small hardening** — auth or explicit public designation for `kms/verify`;
   include `version` in the evidence integrity hash; fix the misleading comment.

---

## Defect list

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| D-01 | **Critical** | Backend full suite not green and non-deterministic; tests read/write ambient Postgres snapshot (test fixtures found in `tenant_state_snapshots`). | `[verified]` |
| D-02 | **High** | Single-row JSONB snapshot persistence without cross-instance concurrency control → lost updates; normalized RLS schema and `withTenantTransaction` unused. | `[code-read]` |
| D-03 | **High** | Tenant API keys created/stored but never verified by any auth path. | `[code-read]` |
| D-04 | **High** | Verification records claim commit `e0a349e` and 570 green tests; commit absent from history; counts not reproducible. | `[verified]` |
| D-05 | **Medium** | `consumeMeteredUsage` never called — plan quotas/metering unenforced. | `[code-read]` |
| D-06 | **Medium** | `revokedJtis` in-process only — logout not durable or cross-instance. | `[code-read]` |
| D-07 | **Medium** | `assertEnterpriseConfig()` only in standalone path; serverless `buildServer()` skips it. | `[code-read]` |
| D-08 | **Medium** | Billing webhook replay cache and rate-limit fallback are in-memory. | `[code-read]` |
| D-09 | **Medium** | Frontend vitest, ml-inference tests, and `verify_codebert_eval.py` absent from CI. | `[verified in ci.yml]` |
| D-10 | **Medium** | ML scripts/artifacts hardcode `C:\Users\Devesh tiwari\...`; eval not reproducible from repo. | `[code-read]` |
| D-11 | **Low** | `POST /v1/enterprise/kms/verify` has no auth preHandler; returns `keyKnown`. | `[code-read]` |
| D-12 | **Low** | `version` not included in evidence integrity hash despite comment saying it is. | `[code-read]` |
| D-13 | **Low** | Relay/operator surface is global-key-only; enterprise JWTs have no org-scoped access to it. | `[code-read]` |
| D-14 | **Low** | `deploy/STATUS.md` stale counts (superseded note present). | `[code-read]` |
| D-15 | **Info** | ML `eval_dedup_v4.json` F1 0.9205 / ECE ~0.39 relies on regex-derived labels — accuracy ceiling is label noise, not architecture. | `[code-read]` |

**Not verified in this environment (must be run in CI or by owner):** Foundry
contract tests (234 test functions); Python suites (inspector, scanner-service,
planner, qtrust_ai, sdk, ml-inference); `verify_codebert_eval.py`; Hugging Face
model artifact presence/SHA for the pinned revision; TLS-suite label taxonomy
probe.
