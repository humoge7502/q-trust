# Q-Trust Production Deployment Guide

## 1. Environment Separation

Q-Trust separates five operational profiles so demonstration settings never leak into production:

| Environment | Entry Point | Purpose |
|---|---|---|
| **Local Development** | `npm --prefix backend run dev` & `npm --prefix frontend run dev` | Local engineering & rapid iteration |
| **CI** | `.github/workflows/*.yml` | Automated unit, integration, contract, SAST, secret, and model-manifest gates |
| **Zero-Config Demo** | `docker compose -f docker-compose.demo.yml up -d --build` | Self-contained judge/prospect demo (NOT for production) |
| **Staging** | `docker-compose.yml` + staging secret manager + Base Sepolia | Pre-release verification & migration rehearsal |
| **Production** | Containerized cloud deployment (ECS / Cloud Run / Kubernetes) + Managed Postgres 16 + Managed Redis 7 | Independent, high-availability SaaS deployment (zero dependency on developer laptop or Cloudflare quick tunnels) |

## 2. Eliminating Laptop & Quick-Tunnel Dependencies

The October 2026 topology (`deploy/STATUS.md`) relied on a local Windows host running Docker + `cloudflared` quick tunnels. For production:

1. Deploy `api` (`backend/Dockerfile`), `frontend` (`frontend/Dockerfile`), `planner` (`planner/Dockerfile`), and `ml-inference` (`services/ml-inference/Dockerfile`) onto managed cloud container infrastructure (e.g., AWS ECS Fargate, Google Cloud Run, or Kubernetes).
2. Provision **Managed PostgreSQL 16** (with automated daily snapshots and point-in-time recovery) using a non-superuser application role without `BYPASSRLS`.
3. Provision **Managed Redis 7** with TLS and authentication (`QTRUST_REDIS_URL`) for shared JWT revocation, rate limiting, and webhook durability across replicas.
4. Configure stable DNS + TLS termination (reverse proxy / load balancer) and set `QTRUST_CORS_ORIGINS` to the exact production frontend origin(s).

## 3. Required Production Environment Variables

Never commit `.env` or place secrets in `NEXT_PUBLIC_*` variables. Production startup fails closed if required secrets are missing.

A non-production `NODE_ENV` is not an implicit local-development opt-in.
Staging/test/development deployments must supply the same real JWT/KMS/billing
secrets and known development placeholders are rejected (the purpose-scoped
peppers stay optional during the QT-90 transition; see below).
`QTRUST_LOCAL_DEV=1` permits disposable local/demo behavior (and is ignored
when `NODE_ENV=production`).

| Variable | Service | Requirement |
|---|---|---|
| `NODE_ENV` | `api`, `frontend` | `production` |
| `QTRUST_PG_URL` | `api` | PostgreSQL 16 connection URI (non-superuser role, SSL enabled) |
| `QTRUST_REDIS_URL` | `api`, `planner` | Authenticated Redis 7 URI (`rediss://...`) |
| `QTRUST_JWT_SECRET` | `api` | Random high-entropy secret (`>= 32` characters) |
| `QTRUST_TENANT_KEY_PEPPER` / `QTRUST_SCAN_TARGET_PEPPER` | `api` | Purpose-scoped peppers (`>= 16` chars when set); optional during transition — absent falls back to `QTRUST_JWT_SECRET` so existing tenant-key digests and scan-target labels keep working |
| `QTRUST_TENANT_KEY_PEPPER_PREVIOUS` | `api` | Optional comma-separated retired tenant peppers accepted during rotation (lazy rehash) |
| `QTRUST_KMS_MASTER_KEY` | `api` | 32-byte (64 hex char) envelope master key |
| `QTRUST_API_KEYS` | `api` | Comma-separated operator API keys (server-side only) |
| `QTRUST_CORS_ORIGINS` | `api` | Exact allowed frontend origin(s), e.g. `https://app.qtrust.example` |
| `QTRUST_PLANNER_URL` / `QTRUST_PLANNER_API_KEY` | `api`, `planner` | Internal planner endpoint + shared service key |
| `QTRUST_CODEBERT_URL` / `QTRUST_ML_API_KEY` | `api`, `ml-inference` | Internal ML endpoint + shared service key |
| `QTRUST_CODEBERT_REVISION` | `ml-inference` | Pinned Hugging Face commit SHA (`QTRUST_ML_STRICT=1` rejects `main`) |
| `QTRUST_BILLING_WEBHOOK_SECRET` | `api` | Stripe / billing provider webhook signing secret |
| `QTRUST_SCAN_ALLOWED_ROOTS` | `api` | Explicit read-only allowed filesystem scan roots |
| `QTRUST_BACKEND_URL` | `frontend` | Internal server-side URL for `/api/[...path]` proxy |

**QT-90 pepper cutover (compatible upgrade):**
1. Existing production deployments may upgrade with `QTRUST_TENANT_KEY_PEPPER` and `QTRUST_SCAN_TARGET_PEPPER` still unset. Both stores fall back to `QTRUST_JWT_SECRET` (the previous effective pepper), so existing tenant-key digests and scan-target labels keep working and boot is not rejected.
2. Before rotating `QTRUST_JWT_SECRET`, set both dedicated peppers to that same previous effective value (normally the current `QTRUST_JWT_SECRET`, `>= 16` chars) in one release. Do **not** generate fresh random values here: that would invalidate stored tenant-key digests and silently segment scan-target labels.
3. Once the dedicated values are in place, `QTRUST_JWT_SECRET` can be rotated without affecting tenant keys or scan labels. To rotate the tenant pepper later, set `QTRUST_TENANT_KEY_PEPPER` to a fresh value and `QTRUST_TENANT_KEY_PEPPER_PREVIOUS` to the retired value(s); successful legacy lookups are lazily rehashed to the current pepper. Remove the previous value after the transition window.
4. Scan-target labels are one-way and cannot be re-derived from history: changing `QTRUST_SCAN_TARGET_PEPPER` to a different value intentionally starts new labels for future scans while old rows remain. If previous pepper material is lost, existing tenant keys must be explicitly reissued; scan-target history cannot be restored. Never put these secrets in `NEXT_PUBLIC_*` variables.

## 4. Database Migrations & Backup / Restore

### Applying Migrations (Idempotent Order)
1. `backend/src/db/schema.sql`
2. `backend/src/db/migrations/001_dependency_scans.sql`
3. `backend/src/db/migrations/002_enterprise_saas.sql` (Multi-tenant schema + FORCE RLS)
4. `backend/src/db/migrations/003_enterprise_auth.sql` (Email verification + rotating refresh tokens)
5. `backend/src/db/migrations/004_enterprise_roles_expansion.sql` (6-role RBAC: `owner`, `admin`, `security_engineer`, `analyst`, `auditor`, `viewer`)

All 5 files are mounted into `/docker-entrypoint-initdb.d/` in `docker-compose.yml` for fresh instances.

### Backup & Restore Verification Procedure
```bash
# Logical backup (custom format, compressed)
pg_dump --format=custom --no-owner --no-privileges "$QTRUST_PG_URL" -f "qtrust-backup-$(date -u +%Y%m%dT%H%M%SZ).dump"

# Restore drill into isolated verification database
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$QTRUST_RESTORE_TEST_PG_URL" qtrust-backup-*.dump
```

## 5. Health Checks & Observability

- **API Liveness / Readiness:** `GET /health` and `GET /v1/health`
- **Planner Liveness:** `GET /v1/planner/health`
- **Metrics & Alerting:** Prometheus (`ops/prometheus/prometheus.yml`, `alert_rules.yml`), Alertmanager (`ops/alertmanager/alertmanager.yml`), and Grafana (`ops/grafana/provisioning`) are included in `docker-compose.yml`.

## 6. Local Quick Launch & Verification

```bash
# 1. Start backend (dev/local)
npm --prefix backend run build
npm --prefix backend run dev

# 2. Start frontend (pointing /api proxy to local backend)
# Set QTRUST_BACKEND_URL=http://127.0.0.1:3001 in frontend/.env.local
npm --prefix frontend run dev

# 3. Open Enterprise Command Center
# http://localhost:3000/enterprise
```
