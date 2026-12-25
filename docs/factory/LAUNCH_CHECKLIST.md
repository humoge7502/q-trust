# Launch Readiness Checklist — Q-Trust SaaS (Factory Stage 12)

**Date:** 2026-12-21 · **Status: NOT READY FOR PUBLIC LAUNCH.**
This is a gated checklist for the owner; no external communications, pricing
publication, paid activation, or production deployment may occur without
explicit owner approval (human gates).

## 1. Launch gates (must all be true before any public launch)

- [ ] **Owner decision on pricing model** (H1 assurance vs H2 seat SaaS):
      single source of truth across `/pricing`, `BUSINESS_MODEL.md`,
      `billing.ts`, README/docs. *(Human gate F-08 / CTO-I.)*
- [ ] **Persistent multi-tenant store** (Postgres + RLS wired into CRUD, restart
      + cross-tenant tests green). *(F-06 / ADR-06.)*
- [ ] **Per-tenant KMS keys** or explicit single-tenant product boundary.
      *(F-11 / ADR-07.)*
- [ ] **Real payment provider** only if paid self-serve is launched; webhook
      raw-body HMAC + replay protection already implemented and tested.
      *(Human gate: payments.)*
- [ ] **Taxonomy + readiness correctness** tests green; compliance outputs
      labelled "gap analysis, not a legal determination"; empty/unknown estates
      never marked compliant.
- [ ] **ML inference service loads v4 model** with pinned revision/hash,
      v4 temperature 1.841566, fail-closed API key; `/health` reports
      `loaded:true` in staging.
- [ ] **Python + contract suites** verified in CI (or explicit documented gap)
      on a clean checkout.
- [ ] **Staging environment verification**: full docker-compose stack with
      Postgres/Redis/ML, smoke tests, rollback procedure rehearsed.
      *(Requires owner authorization — no production access used here.)*
- [ ] **Security review sign-off**: no open CRITICAL/HIGH without written
      owner acceptance; secrets rotated; gitleaks clean; Semgrep/Trivy CI green.
- [ ] **Legal pages / DPA / data-retention policy** and truthful capability
      matrix published (strike unbuilt tier claims).

## 2. Beta / design-partner launch (after gates above; owner-run)

- [ ] 3–5 design-partner conversations completed using the interview script in
      `docs/factory/CUSTOMER_DISCOVERY.md`; notes stored honestly.
- [ ] Paid-pilot offer defined (one price hypothesis; no public list price
      required) and approved by owner.
- [ ] Onboarding runbook: create org, import manifests/CBOM, generate readiness
      report, verify audit chain, export report.
- [ ] Support channel + response expectation documented (no SLA claim unless
      staffed).
- [ ] Incident rollback: DB backup/restore, feature-flag disable, previous
      container tag pinned.

## 3. Analytics & product instrumentation (events to implement/verify)

Existing telemetry: Fastify structured logs + audit plugin, Prometheus
`/metrics` (`registerMetrics`), Sentry hooks, `enterprise_audit_logs` hash chain,
`usage_records` metering (`scans`, `ai_queries`, `reports`, `kms_signs`).

Define these product events (privacy-safe: no code content, no secrets):

| Event | Trigger | Properties (allowlist) | Why | Status |
|---|---|---|---|---|
| `signup_started` | `/enterprise` onboarding form focus/first submit | `source` | funnel top | **TODO** (client-side; no frontend analytics sink) |
| `workspace_created` | 201 from `/v1/billing/onboard` or `/auth/register` | `plan_tier=free`, `has_initial_project` | activation | **Implemented** |
| `login_succeeded` / `login_failed` | auth route result | `role`, no email in analytics | auth health | **Implemented** |
| `dependency_scan_completed` | `/v1/scan/dependencies` 200 | `ecosystems_count`, `crypto_dep_count`, `quantum_vulnerable_count`, `duration_ms` | core value event | **Implemented** |
| `readiness_report_generated` | `/v1/engine/readiness` or scorecard | `asset_count`, `readiness_bucket`, `horizon_years` | value moment | **Implemented** |
| `migration_plan_exported` | plan/roadmap/report export | `format`, `asset_count` | activation/retention | **TODO** (no server export endpoint yet) |
| `ai_assist_requested` | `/v1/ai/migrate/assist` 200 | `language`, `detector_engine`, `inference_ran`, `duration_ms` | ML cost + honesty | **Implemented** (honest deterministic engine / `inference_ran:false`) |
| `checkout_started` / `checkout_pending` | `/v1/billing/checkout` | `target_plan`, `billing_cycle`, `provider_configured` | pricing validation | **Implemented** |
| `subscription_activated` | verified webhook (internal or Stripe) | `plan_tier`, `billing_cycle` | revenue | **Implemented** |
| `audit_chain_verified` | `/v1/enterprise/audit-logs` | `verified`, `entry_count` | trust | **Implemented** |
| `kms_sign_verified` | `/v1/enterprise/kms/verify` | `valid`, `key_known` | PQC usage | **Implemented** |
| `quota_exceeded` | 402 responses | `resource`, `plan_tier` | upgrade triggers | **Implemented** |

**Acceptance:** each event above is either implemented with a test or clearly
marked TODO in the launch tracker; they must not include source code, tokens,
passwords, or full emails. Implemented server events are allowlisted and
privacy-tested in `backend/tests/analytics-events.test.ts` (structured log
line `analytics.event`; no third-party SDK or network call).

## 4. Launch-day runbook (only after owner approval)

1. Confirm CI green on merge commit (`ci.yml`, `security.yml`).
2. Snapshot DB + verify restore; confirm migrations applied and `FORCE RLS`
   policies active with non-superuser app role.
3. Set production secrets via secret manager (JWT/KMS/webhook/ML/planner/API
   keys; no defaults). Confirm `assertEnterpriseConfig` passes.
4. Deploy containers with pinned image tags/digests; run `/health` + smoke check
   (onboard free workspace, run dependency scan, generate readiness, verify
   audit chain, sign+verify KMS payload).
5. Announce only capabilities that are tested and live; state "no paying
   customers" until true; do not quote customer logos without written consent.
6. Rollback trigger: error rate > 5% or `/health` degraded > 5 min → revert to
   previous image tag + restore DB backup if migration changed schema.

## 5. External communications gate

- [ ] Press/social/community posts, Product Hunt, HN, investor updates, customer
      emails, Hugging Face model-card edits, public issues/PRs to other repos:
      **owner approval required** (human gate). No outreach has been performed
      by this factory run.
