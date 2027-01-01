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
- **Decision:** strict-deployment startup throws on missing/weak
  `QTRUST_JWT_SECRET`, `QTRUST_KMS_MASTER_KEY`, or
  `QTRUST_BILLING_WEBHOOK_SECRET` and on known development placeholders; KMS
  master key must be 64 hex chars; compose files use required interpolation
  (`:?`) and no default secrets. `ml-inference` requires `QTRUST_ML_API_KEY` in
  production.
- **Why:** known defaults and ephemeral keys lose data and allow forgery.
- **Residual:** dev fallbacks require `QTRUST_LOCAL_DEV=1` outside production;
  a non-production `NODE_ENV` alone is not an opt-in, and the flag is ignored
  in production.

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
- **Residual:** runtime CRUD still works on an in-memory map; since F-06 the
  same state is mirrored into the normalized RLS tables inside the snapshot
  transaction and hydrated from them on boot (migration 002 + 003), but reads
  are not per-request repository queries across replicas. Snapshot flush is
  version-checked + advisory-locked (D-02). **Multi-replica horizontal scale
  remains open (F-06 residual).**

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
  `TenantStore`, preferring the normalized tables (`organizations`, `users`,
  `memberships`, `projects`, `crypto_assets`, `tenant_api_keys`,
  `enterprise_audit_logs`, `subscriptions`, `usage_records`, and migration-003
  `enterprise_refresh_tokens`) with a fallback to the singleton
  `tenant_state_snapshots` row. Flush runs one transaction holding an advisory
  lock, checks/bumps the snapshot row version (D-02 conflict on stale writer),
  writes the snapshot, and mirrors the same state into the normalized tables
  with `set_config('app.current_org_id', …)` per tenant (F-06). Residual:
  requests still read/write the in-memory working set flushed at `onSend`;
  normalized tables are not queried per request, so multi-replica horizontal
  scaling is not yet supported and flush failures still log/return best-effort
  rather than blocking user mutations. Live-PG integration test has not been
  executed in this environment (no running Postgres); unit tests use injected
  fakes.
- **Note:** `withTenantTransaction` is the RLS transaction helper used by the
  normalized mirror/hydrate path; tenant API keys are verified by `requireApiKey`
  (D-03, keyed-HMAC lookup, org-scoped); per-tenant KMS rings are live (F-11).

### ADR-07 — Per-tenant KMS vs deployment-global key ring (**implemented**)
- **Decision:** per-organization KMS rings: key ids
  `qtrust-kms-org-<orgId>-v<n>` derived from the deployment master with the
  full key id in the HKDF info string. Enterprise routes list/sign/verify/rotate
  only through the caller's org ring; cross-org verification returns invalid.
  The legacy global ring (`qtrust-kms-v<n>`) remains for envelope compatibility
  and existing tests; persisted org keys are tracked separately from the global
  active key.
- **Residual:** HSM/external KMS vendor integration and key material rotation
  of the deployment master remain future work; master secret compromise still
  affects all tenants.

### ADR-08 — Pricing model: assurance-led vs seat SaaS (**resolved in product**)
- **Decision:** the published commercial offer is the assurance-led model on
  `/pricing` (`BUSINESS_MODEL.md`: Open → Validity Report → Certification →
  OEM). The in-product `PLAN_CATALOG` seat tiers are explicitly labelled
  "Indicative only — not purchasable" in API responses and the enterprise
  dashboard, backed by the single backend catalog (no hardcoded UI prices).
  Unsupported claims (dedicated RLS runtime, SSO, HSM, SLA) were removed from
  catalog feature text.
- **Owner gate remaining:** setting actual paid subscription prices / enabling
  purchase (`QTRUST_BILLING_PRICING_APPROVED=1`) stays an owner decision.

### ADR-09 — Registration and auth hardening (**implemented**)
- **Decision:** unified onboarding path (register delegates to the same flow),
  per-route limits, tampered-JWT rejection, and D-06 shared Redis revocation.
  CTO-J adds opaque rotating refresh tokens (30-day default, SHA-256 hash
  stored, family reuse detection revokes the family; `POST
  /v1/enterprise/auth/refresh`) and stateless email-verification tokens (`POST
  /v1/enterprise/auth/email/verification-token` + `/email/verify`, user record
  `emailVerified`). Email delivery is honest: optional
  `QTRUST_EMAIL_WEBHOOK_URL`; without it `delivered: false`,
  `providerConfigured: false` (no fake success).
- **Residual:** no built-in SMTP provider; email verification is not mandatory
  for free-tier login; refresh tokens persist via snapshot/normalized tables.

### ADR-10 — ML inference deployment boundary
- **Decision:** ml-inference serves the clean v4 model
  (`KRISHNAPURI/q-trust-crypto-detector`), temperature `1.841566` (v4
  calibration; ECE ≈0.388 so "temperature-scaled" not "well-calibrated"), pinned
  revision, fail-closed API key. Backend reports actual runtime (ONNX/PyTorch)
  and null probability on fallback. 0.9205 is the **ensemble** F1 (ML-alone
  ≈0.9047) and must be reported separately. CTO-B compose now fails closed:
  `QTRUST_CODEBERT_REVISION` is required (no `main` default) and
  `QTRUST_ML_ENV=production` + `QTRUST_ML_STRICT=1` are set for the
  `ml-inference` service.
- **Residual:** ONNX model artifact is not baked into the image yet; no
  container/ staging `/health loaded:true` evidence was captured (Docker
  daemon unavailable in this pass).

## Scalability & multi-tenancy summary

| Concern | State | Verdict |
|---|---|---|
| Tenant isolation (API layer) | `claims.orgId` on every query; cross-tenant tests; RLS schema verified; normalized RLS tables now mirrored/hydrated alongside the versioned snapshot | PARTIAL (in-memory working set; snapshot single-writer) |
| Persistence / failover | optional Postgres locked snapshot + normalized RLS mirror/hydrate in production; default local in-memory | **PARTIAL — blocking for multi-instance** |
| Stateless horizontal scale | working set in memory flushed at request end + per-org KMS rings derived from a deployment master | **FAIL** |
| Rate limiting | Redis-backed when configured, per-IP+route+key bucket | PASS (with Redis) |
| Billing provider | Stripe-compatible checkout session + signed webhook adapter implemented, env-gated; paid pricing remains owner gate | PASS (adapter tested with mocks; no real charges) |
| Observability | Fastify logs, Prometheus metrics, Sentry hooks, audit plugin, allowlisted analytics events | PARTIAL (no staging dashboards/SLA) |
| KMS per-tenant | per-org derived key rings (`qtrust-kms-org-<id>-v<n>`) with isolated verify/rotate | PASS (locally tested; HSM integration future) |
| Deployment | docker-compose full stack incl. strict ml-inference; no staging verification | PARTIAL |
