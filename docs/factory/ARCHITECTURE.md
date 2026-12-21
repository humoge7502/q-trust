# Architecture Decision Record — Factory SaaS Hardening (Stage 4)

**Date:** 2026-12-21 · **Status:** Proposed (owner ratification required for
items marked **HUMAN GATE**).

## Context

The baseline commit (`f5cc56f`) added a 7-stage enterprise SaaS layer on top of
Q-Trust's existing scanner/planner/attestation core. An independent CTO audit
(`reports/independent_cto_audit_2026-12-21/`) and factory testing found
authorization, crypto-correctness, ML-deployment and persistence defects. This
ADR records the decisions taken and the remaining irreversible choices.

## Decisions taken (implemented + tested)

### ADR-01 — Add a `tenant` proxy route class (**HUMAN GATE: invariant update**)
- **Decision:** `frontend/src/lib/api-route-policy.ts` now has four classes:
  `public-read`, `public-compute`, `tenant`, `operator`. `tenant` forwards
  `Authorization: Bearer <JWT>` and NEVER attaches the server admin key.
- **Why:** enterprise/billing routes enforce their own JWT+RBAC; putting them
  under `public-compute` attached the server admin API key to them, and
  misstated the policy. AGENTS.md invariant #1 was updated to document the new
  class; owner must ratify the invariant text.
- **Rejected:** classifying them `operator` (requires an operator API key, which
  browser JWT users do not have).
- **Evidence:** `frontend/src/lib/__tests__/api-route-policy.test.ts`,
  `frontend/src/app/api/[...path]/route.test.ts` (asserts no `x-api-key` on
  tenant requests).

### ADR-02 — Fail-closed production configuration
- **Decision:** production startup throws on missing/weak `QTRUST_JWT_SECRET`,
  `QTRUST_KMS_MASTER_KEY`, or `QTRUST_BILLING_WEBHOOK_SECRET`; KMS master key
  must be 64 hex chars; compose files use required interpolation (`:?`) and no
  default secrets. `ml-inference` requires `QTRUST_ML_API_KEY` in production.
- **Why:** known defaults and ephemeral keys lose data and allow forgery.
- **Residual:** dev fallbacks remain only when `NODE_ENV !== "production"`.

### ADR-03 — Paid plan activation only via verified billing webhook (**HUMAN GATE: payments**)
- **Decision:** self-serve onboarding always starts Free; paid `planTier` on
  onboarding is rejected 400; checkout never activates a paid plan from caller
  flags and returns `pending_payment`; webhook HMAC is verified over raw bytes
  with replay protection; a real payment provider integration is deferred to
  owner decision.
- **Rejected:** "activateImmediately in dev/test" (accidentally default-on when
  provider key unset — the vulnerability fixed).
- **Residual:** no real provider/checkout URL; paid tiers are not purchasable.

### ADR-04 — Hybrid signature verification binds keys by `keyId`
- **Decision:** `verifyHybrid` resolves the registered key version by `keyId`,
  compares embedded public keys, and verifies against registered public keys
  only. Unknown key or mismatch fails closed. Key derivation uses HKDF-SHA256
  with per-purpose info strings; key version metadata persisted so rotation
  survives restart.
- **Why:** trusting envelope-embedded public keys allows trivial forgery.
- **Residual:** KMS key ring is deployment-global (single-tenant boundary) until
  per-tenant keys are implemented (F-11/CTO S-6).

### ADR-05 — RLS GUC alignment and schema reconciliation
- **Decision:** migration `002_enterprise_saas.sql` uses
  `current_setting('app.current_org_id', true)` (matching
  `withTenantTransaction`), adds `WITH CHECK`, `FORCE ROW LEVEL SECURITY`,
  subscriptions RLS, and columns matching the runtime record shapes.
- **Evidence:** applied on live Postgres 16; cross-tenant SELECT/INSERT denied
  for a non-superuser role (see `TEST_EVIDENCE.md`).
- **Residual:** runtime CRUD still loads/writes a single in-memory map (with
  optional Postgres singleton-snapshot hydration/flush in production); RLS is
  schema-ready but not the runtime query path. **Blocking SaaS gap F-06.**

## Open decisions (owner / next engineering cycle)

### ADR-06 — Persistence: Postgres-backed TenantStore vs single-instance demo **HUMAN GATE (scope)**
- **Options:**
  - **A (recommended for production):** async repository backed by Postgres
    (`projects`, `crypto_assets`, `enterprise_audit_logs`, `subscriptions`,
    `usage_records`, `organizations`, `users`, `memberships`, `tenant_api_keys`)
    using `withTenantTransaction` + RLS; write all CRUD through it; tests with a
    real Postgres service. Effort: ~2–4 dev-days plus migration/route refactor.
  - **B (interim):** explicitly downgrade all pricing/docs to "single-instance
    reference deployment, data resets on restart"; keep RLS migration for
    future. Zero code risk, but not sellable as multi-tenant SaaS.
- **Current behavior (updated):** default local/test runtime uses in-memory
  `Map`s. When `QTRUST_PG_URL`/`DATABASE_URL` is configured and
  `NODE_ENV=production` (or `QTRUST_TENANT_PERSISTENCE=1`), `server.ts` hydrates
  `TenantStore` from a singleton JSONB row in `tenant_state_snapshots` and flushes
  on `onSend`/`onClose` when the serialized state hash changes. This gives
  single-writer restart durability (snapshot export/import round-trip is tested;
  live-DB restart integration test not yet run) but **not** query-level RLS
  isolation, failover, or horizontal scaling. Flush failures only log a warning.
  Do not market as durable multi-tenant/horizontally scalable SaaS.
- **Note:** `withTenantTransaction` is defined but unused by CRUD; tenant API
  keys are created/hashed yet never authenticated by any middleware.

### ADR-07 — Per-tenant KMS vs deployment-global key ring **HUMAN GATE (scope)**
- **Options:** wrap a per-org key (KEK derived from master + org id) and keep a
  per-org active version id; or keep deployment-global keys and document the
  single-tenant boundary. Rotation metadata is now durable, but key material is
  still shared across all orgs.

### ADR-08 — Pricing model: assurance-led vs seat SaaS **HUMAN GATE (pricing)**
- **Context:** `BUSINESS_MODEL.md` + `/pricing` describe Open → Validity Report
  ($15–40k) → Certification ($60–250k/yr) → OEM and reject per-seat pricing;
  `billing.ts` catalog defines $0/$299/$1,499 monthly SaaS tiers and advertises
  capabilities not yet built (dedicated RLS, zero-downtime KMS/HSM, SLA).
- **Decision required:** pick one canonical catalog; until then, paid tiers must
  be labelled "not purchasable" and unsupported feature claims struck from
  customer-facing copy (CTO-I).

### ADR-09 — Registration and auth hardening **HUMAN GATE (scope) + next cycle**
- Two account-creation endpoints exist (`/v1/enterprise/auth/register` now
  delegates to the same onboarding path as `/v1/billing/onboard`); logout token
  revocation and tampered-JWT rejection are tested (`cto-auth.test.ts`), but the
  revocation set is in-memory; no email verification; JWT HS256 8h without
  refresh-token flow; per-route login/onboarding rate limits added in hardening
  pass. Decision: add email verification + durable revocation/refresh before
  public launch.

### ADR-10 — ML inference deployment boundary
- **Decision:** ml-inference serves the clean v4 model
  (`KRISHNAPURI/q-trust-crypto-detector`), temperature `1.841566` (v4
  calibration; ECE ≈0.388 so "temperature-scaled" not "well-calibrated"), pinned
  revision, fail-closed API key. Backend reports actual runtime (ONNX/PyTorch)
  and null probability on fallback. 0.9205 is the **ensemble** F1 (ML-alone
  ≈0.9047) and must be reported separately.
- **Residual:** ONNX model artifact is not baked into the image yet; compose
  container must be smoke-tested with network access to HF or a mounted model.

## Scalability & multi-tenancy summary

| Concern | State | Verdict |
|---|---|---|
| Tenant isolation (API layer) | `claims.orgId` on every query; cross-tenant tests; RLS schema verified; runtime uses singleton snapshot, not per-table RLS | PARTIAL (works in-process; snapshot single-writer) |
| Persistence / failover | optional Postgres singleton snapshot hydrate/flush in production; default local in-memory; RLS CRUD unused | **PARTIAL — blocking for multi-instance** |
| Stateless horizontal scale | API holds org/user/project/audit/subscription state in memory (single-writer snapshot) + KMS key ring in memory/metadata file | **FAIL** |
| Rate limiting | Redis-backed when configured, per-IP+route+key bucket | PASS (with Redis) |
| Billing provider | none; webhook receiver hardened | BLOCKED (owner/payments) |
| Observability | Fastify logs, Prometheus metrics, Sentry hooks, audit plugin | PARTIAL (no staging dashboards/SLA) |
| KMS per-tenant | global key ring | PARTIAL / documented boundary |
| Deployment | docker-compose full stack incl. ml-inference; no staging verification | PARTIAL |
