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

| Variable | Service | Requirement |
|---|---|---|
| `NODE_ENV` | `api`, `frontend` | `production` |
| `QTRUST_PG_URL` | `api` | PostgreSQL 16 connection URI (non-superuser role, SSL enabled) |
| `QTRUST_REDIS_URL` | `api`, `planner` | Authenticated Redis 7 URI (`rediss://...`) |
| `QTRUST_JWT_SECRET` | `api` | Random high-entropy secret (`>= 32` characters) |
| `QTRUST_KMS_MASTER_KEY` | `api` | 32-byte (64 hex char) envelope master key |
| `QTRUST_API_KEYS` | `api` | Comma-separated operator API keys (server-side only) |
| `QTRUST_CORS_ORIGINS` | `api` | Exact allowed frontend origin(s), e.g. `https://app.qtrust.example` |
| `QTRUST_PLANNER_URL` / `QTRUST_PLANNER_API_KEY` | `api`, `planner` | Internal planner endpoint + shared service key |
| `QTRUST_CODEBERT_URL` / `QTRUST_ML_API_KEY` | `api`, `ml-inference` | Internal ML endpoint + shared service key |
| `QTRUST_CODEBERT_REVISION` | `ml-inference` | Pinned Hugging Face commit SHA (`QTRUST_ML_STRICT=1` rejects `main`) |
| `QTRUST_BILLING_WEBHOOK_SECRET` | `api` | Stripe / billing provider webhook signing secret |
| `QTRUST_SCAN_ALLOWED_ROOTS` | `api` | Explicit read-only allowed filesystem scan roots |
| `QTRUST_BACKEND_URL` | `frontend` | Internal server-side URL for `/api/[...path]` proxy |

When chain contracts are configured, `GET /ready` also requires at least one
replica to hold a live indexer leader lease. Followers retry automatically and
take over after `QTRUST_INDEXER_LEASE_TTL_MS` (default 15000 ms); tune with
`QTRUST_INDEXER_HEARTBEAT_MS` (default 5000 ms) and
`QTRUST_INDEXER_FOLLOWER_RETRY_MS` (default 2000 ms). Write transactions are
fenced to the current lease epoch, so a disconnected or paused former leader
cannot race the new leader.

## 4. Database Migrations & Backup / Restore

### Applying Migrations (Idempotent Order)
1. `backend/src/db/schema.sql`
2. `backend/src/db/migrations/001_dependency_scans.sql`
3. `backend/src/db/migrations/002_enterprise_saas.sql` (Multi-tenant schema + FORCE RLS)
4. `backend/src/db/migrations/003_enterprise_auth.sql` (Email verification + rotating refresh tokens)
5. `backend/src/db/migrations/004_enterprise_roles_expansion.sql` (6-role RBAC: `owner`, `admin`, `security_engineer`, `analyst`, `auditor`, `viewer`)
6. `backend/src/db/migrations/017_indexer_leader_leases.sql` (idempotent `indexer_leader_lease` and `processed_blocks` DDL)

The first five files are mounted into `/docker-entrypoint-initdb.d/` in
`docker-compose.yml` for fresh instances. Until the versioned migration runner
(#377) is integrated, apply `017_indexer_leader_leases.sql` with the
owner/service role after the baseline migrations on both fresh and existing
databases. The indexer runtime role is DML-only and must not execute schema
DDL; a missing or outdated schema disables indexing and falls back to direct
RPC reads. Migration 017 preserves existing `processed_blocks` rows and leaves
#369's indexer readiness/cursor columns and #392's reorg-reconstruction
columns in their own numbered migrations.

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
