# Deployment Readiness & Documentation Pass (Stages 10–11)

**Date:** 2026-12-21/22 · **Branch:** `feat/factory-saas-hardening`
**Verdict: NOT READY TO DEPLOY.** Local build/type/lint/test checks pass; no
container build, compose smoke test, staging environment, or production deploy
was performed. Deployment, pricing, payments, merge, and external
communications are owner gates.

## 1. Deployment topology (`docker-compose.yml`)

Services: `api` (Fastify), `frontend` (Next.js same-origin proxy), `postgres`,
`planner`, `ml-inference` (`127.0.0.1:8010`, ONNX/transformers), `redis`
(`127.0.0.1:6379`), and observability (`prometheus`, `alertmanager`, `grafana`).
Volumes: `postgres-data`, `redis-data`, `qtrust-data`, Grafana/Prometheus/
Alertmanager data. Network: `qtrust-net`.

Health/dependency wiring: `api` depends on Postgres and Redis health checks;
compose defines healthchecks for API/database/cache services. No reverse proxy
or TLS terminator is included in compose — production ingress/TLS must be
provided by the hosting layer.

## 2. Required configuration (fail-closed)

Compose requires these via `${VAR:?}` interpolation (no committed defaults):

| Variable | Requirement |
|---|---|
| `QTRUST_JWT_SECRET` | >= 32 characters; strict deployments throw if missing/weak or the known dev placeholder |
| `QTRUST_KMS_MASTER_KEY` | exactly 64 hex chars; KMS constructor throws in strict deployments otherwise |
| `QTRUST_BILLING_WEBHOOK_SECRET` | >= 16 characters; strict deployments fail closed without it |
| `QTRUST_ML_API_KEY` | required by ml-inference in production (503 without it) |
| `QTRUST_PLANNER_API_KEY` | required by compose for planner calls |
| `REDIS_PASSWORD` | required by compose; Redis started with auth |
| `POSTGRES_PASSWORD` | required by compose (`QTRUST_PG_URL` derived) |
| `QTRUST_SCAN_ALLOWED_ROOTS` | explicit filesystem scan roots |
| `GRAFANA_PASSWORD` | required by compose observability stack |

`QTRUST_LOCAL_DEV=1` is the only opt-in for disposable local development
(known dev secrets and keyless local auth). A bare
`NODE_ENV=development|test|staging` is **not** an opt-in. The flag is ignored
when `NODE_ENV=production`, which always behaves as a strict deployment.

Additional production settings to pin explicitly:
- `QTRUST_CODEBERT_MODEL_ID=KRISHNAPURI/q-trust-crypto-detector`
- `QTRUST_CODEBERT_REVISION=<commit SHA>` (compose defaults to `main`; strict
  ML mode refuses `main`)
- `QTRUST_ML_ENV=production` or `QTRUST_ML_STRICT=1` (enables fail-closed
  revision/key checks in `ml-inference/app.py`)
- `QTRUST_CODEBERT_TEMPERATURE=1.841566`, `QTRUST_CODEBERT_THRESHOLD=0.50`
- `QTRUST_CODEBERT_ONNX_PATH` and/or `QTRUST_CODEBERT_ONNX_SHA256` to pin the
  served ONNX artifact
- `QTRUST_TENANT_PERSISTENCE=1` (default enabled when `NODE_ENV=production`
  and Postgres configured) — snapshot durability only, see `SECURITY_REPORT.md`
  F-06
- `QTRUST_REDIS_URL` (or `REDIS_URL`, password from `REDIS_PASSWORD`) — shared
  access-token revocation and billing-webhook replay protection. Production
  fails closed when configured Redis is unreachable and logs a startup warning
  if a strict deployment has no Redis; process-local fallback is limited to
  explicit local development (D-06/D-08)
- Payment provider (F-12, optional until owner approves paid pricing):
  `QTRUST_BILLING_PROVIDER=stripe`, `QTRUST_BILLING_PROVIDER_KEY`,
  `QTRUST_BILLING_PRICING_APPROVED=1`, `QTRUST_STRIPE_WEBHOOK_SECRET` (or the
  shared `QTRUST_BILLING_WEBHOOK_SECRET`), optional
  `QTRUST_BILLING_SUCCESS_URL` / `QTRUST_BILLING_CANCEL_URL`. Without these,
  paid checkout stays `pending_payment` and reports `purchasable: false`
- Email verification and invitation/recovery delivery (QT-86):
  `QTRUST_EMAIL_WEBHOOK_URL` (HTTPS URL in production; startup rejects
  `http://`) + optional `QTRUST_EMAIL_WEBHOOK_TOKEN`. In production this must
  be provisioned and validated **before** relying on the verified-email gate:
  without it, verification/invitation delivery reports `delivered: false`,
  tokens are never returned in production responses, and unverified users
  cannot pass paid checkout or member-invitation gates (`403
  email_verification_required`). If absent outside production, delivery stays
  honestly reported as `delivered: false`, `providerConfigured: false`.
- `QTRUST_TENANT_KEY_PEPPER` (>=16 chars) — HMAC pepper for `qt_ent_` tenant
  API-key digests; falls back to `QTRUST_JWT_SECRET`
- Email verification delivery (CTO-J, optional): `QTRUST_EMAIL_WEBHOOK_URL`
  (+ optional `QTRUST_EMAIL_WEBHOOK_TOKEN`); absent → `delivered: false`,
  `providerConfigured: false` (no fake success)
- `QTRUST_TENANT_KEY_PEPPER` and `QTRUST_SCAN_TARGET_PEPPER` (optional;
  >=16 chars when set) — purpose-scoped HMAC peppers wired through
  `docker-compose.yml` and the secret manager. Existing production
  and strict staging deployments are NOT rejected when they are absent: each
  store falls back to `QTRUST_JWT_SECRET`, the previous effective pepper, so
  pre-existing tenant-key digests and scan-target labels keep working.
  Explicit short values (<16 chars) and known development placeholders are
  rejected outside explicit local development (`QTRUST_LOCAL_DEV=1`); local
  dev may use the deterministic fallback. For a compatible
  cutover, first set both dedicated values to the previous effective pepper
  (normally the current `QTRUST_JWT_SECRET`) in one release; do not generate
  fresh random values during rollout. After that, rotating the JWT secret no
  longer affects tenant keys or scan labels. For tenant-key rotation, set
  `QTRUST_TENANT_KEY_PEPPER_PREVIOUS` to the retired pepper(s)
  (comma-separated accepted) and use a fresh current pepper; successful
  legacy lookups are rehashed to the current pepper. Scan-target hashes
  cannot be re-derived from stored labels, so changing that pepper is an
  explicit history-segmentation decision (old labels remain, new scans use
  the new pepper). If previous material was lost, existing tenant keys must
  be reissued; scan-target history cannot be restored.

`.env.example` documents secret tiers and placeholders; it contains no real
secrets. `.gitignore` excludes `.env`, local caches, and build output.

## 3. CI / automation present in repo

Workflows under `.github/workflows/`: `ci.yml`, `security.yml`, `mutation.yml`,
`invariant-fuzz.yml`, `halmos.yml`, `crypto-gate-selftest.yml`, `pqc-scan.yml`,
`docs.yml`, `actionlint.yml`, `scorecard.yml`, `release.yml`,
`release-drafter.yml`, `publish-docker.yml`, `publish-pypi.yml`,
`prod-canary.yml`, `vercel-promote.yml`.

GitHub-hosted runners are the authoritative environment for checks this Windows
workstation could not run: Foundry contract tests (`forge` absent here), full
Python suite with torch/Linux wheels (Windows Application Control blocked a
sklearn DLL locally; torch absent), and container/staging checks. The factory
added frontend `vitest`, `python scripts/verify_codebert_eval.py`, and a
dedicated `ml-inference` job (installs fastapi/pydantic/pytest/httpx and runs
`pytest ml-inference/tests/`) to `ci.yml` (D-09). A fresh CI run on the final
commit was not observed in this session; do not claim green CI without checking
the workflow run for the pushed commit.

Monitoring hooks already in code: Fastify structured logs + audit plugin
(`QTRUST_AUDIT_LOG`), Prometheus `/metrics` (`registerMetrics`), Sentry hooks,
and the compose Prometheus/Alertmanager/Grafana stack. Product analytics events
from `docs/factory/LAUNCH_CHECKLIST.md` §3 are emitted server-side as
allowlisted structured logs (`services/analytics.ts`) for workspace, auth,
scan, readiness, AI assist, billing, KMS verify, audit chain, and quota events
(`analytics-events.test.ts`); `signup_started` (client form) and
`migration_plan_exported` (no export endpoint) remain marked TODO.

## 4. Documentation pass (what changed / what remains)

Updated or added in this factory run:
- `docs/factory/REQUIREMENTS.md`, `CUSTOMER_DISCOVERY.md`, `UNIT_ECONOMICS.md`,
  `ARCHITECTURE.md`, `MODEL_EVALUATION.md`, `SECURITY_REPORT.md`,
  `TEST_EVIDENCE.md`, `PERFORMANCE.md`, `LAUNCH_CHECKLIST.md`, this file.
- `docs/ENTERPRISE_SAAS_ARCHITECTURE.md` updated for 4-class proxy policy,
  raw-body webhook, KMS rotation, snapshot persistence caveat, and "paid tiers
  not purchasable / prices indicative".
- `AGENTS.md` invariant #1 updated to list `tenant` class (owner ratification
  pending, CTO-L).

Known documentation drift the owner must resolve before launch:
1. **Pricing:** resolved in product (`ADR-08`): `/pricing` assurance-led model
   is canonical; in-product `PLAN_CATALOG` seat tiers are labelled indicative
   and not purchasable with unsupported claims removed. Owner must still decide
   paid subscription prices/enablement before enabling billing.
2. **Persistence claims:** docs say snapshot + normalized RLS mirror are
   durable with single-writer semantics; any marketing copy implying per-request
   Postgres RLS isolation across replicas or horizontal scaling must be struck
   until `ADR-06` option A lands. Snapshot flushes use an advisory lock +
   row-version check (D-02) and mirror into normalized RLS tables in the same
   transaction (F-06: `tenant-normalized-store.ts`, migrations 002/003), but
   requests still work on the in-memory set flushed at `onSend`.
3. **Test counts:** `AGENTS.md` is reconciled to current locally verified counts
   (backend 633 passed/2 skipped, frontend 347). Contracts/Python expectations
   remain unverified locally.
4. **HF model identity:** `KRISHNAPURI/q-trust-codebert` is legacy v1 (leaky);
   model of record is `KRISHNAPURI/q-trust-crypto-detector` (v4, ensemble F1
   0.9205 dedup; ML-alone ~0.9047). Do not pair 0.9205 with transformer-only
   inference.
5. **Compliance wording:** framework rows are heuristic gap analysis, not legal
   compliance determinations; DORA row never reports compliant.

## 5. Deployment checklist summary

Required before any staging/production deploy (owner action):
- [ ] Owner approves pricing model, merge, and deployment window.
- [ ] Green CI on final commit (backend/frontend/contracts/Python + security).
- [ ] Build pinned images, set all required secrets via secret manager, set
      `QTRUST_CODEBERT_REVISION` SHA (now required by compose) + strict ML mode
      (compose sets `QTRUST_ML_ENV=production`, `QTRUST_ML_STRICT=1`) + ONNX hash.
- [ ] Run compose stack in staging; verify `/health` (API + ml-inference
      `loaded:true`), onboarding, scan, readiness, audit chain, KMS sign/verify.
- [ ] Verify Postgres migration + RLS with non-superuser app role and snapshot
      restore across restart; document single-writer limitation.
- [ ] Rehearse rollback (previous image tag, DB restore, feature flags).
- [ ] Publish only tested capability claims; no customer logos/SLA without
      written approval.

See `docs/factory/LAUNCH_CHECKLIST.md` for launch gates, analytics event spec,
launch-day runbook, and external-communications gate.
