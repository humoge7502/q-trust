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

### Existing Compose Volumes (QT-98 Upgrade)

`/docker-entrypoint-initdb.d` scripts run only when the PostgreSQL data directory is initialized, so
role provisioning is not left to those scripts. Compose runs `postgres` -> `migrate` -> `db-role` ->
`api` for both fresh and existing volumes. `db-role` runs the idempotent
`ops/postgres/99_app_role.sh` after migrations on every startup:

```bash
docker compose up -d
docker compose logs migrate db-role
```

Set a `POSTGRES_APP_PASSWORD` distinct from the bootstrap `POSTGRES_PASSWORD`; the two must never be
the same. The one-shot `db-role` service creates/updates the `NOSUPERUSER NOCREATEDB NOCREATEROLE
NOREPLICATION NOBYPASSRLS` runtime role, revokes schema `CREATE`, grants DML only, revokes all
privileges on `schema_migrations`, and sets default privileges for future tables. The one-shot
`migrate` service receives the bootstrap/admin URI; the runtime API container explicitly clears
`POSTGRES_PASSWORD`, `POSTGRES_APP_PASSWORD` and `QTRUST_MIGRATION_DB_URL` from its inherited
environment. The runtime role must not own tenant tables; normalized sync/hydration verifies owner,
RLS and FORCE RLS flags.

| Variable | Service | Requirement |
|---|---|---|
| `NODE_ENV` | `api`, `frontend` | `production` |
| `POSTGRES_PASSWORD` | `postgres`, `migrate`, `db-role` | Bootstrap/admin password; never passed to the runtime API container |
| `POSTGRES_APP_USER` / `POSTGRES_APP_PASSWORD` | `db-role`, Compose interpolation | Restricted runtime role (`qtrust_app` default) and a password distinct from `POSTGRES_PASSWORD` |
| `QTRUST_PG_URL` | `api` | PostgreSQL 16 connection URI for the non-superuser role without `BYPASSRLS`, SSL enabled; Compose uses `POSTGRES_APP_USER` / `POSTGRES_APP_PASSWORD` |
| `QTRUST_MIGRATION_DB_URL` | `migrate` / deploy only | Owner/admin PostgreSQL URI for versioned migrations. Compose passes it only to the one-shot `migrate` container; the API runtime does not receive it. |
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

## 4. Database Migrations & Backup / Restore

### Applying Migrations (Versioned Runner)

Fresh Compose volumes initialize the legacy baseline from `schema.sql` plus `001`–`004` via
`/docker-entrypoint-initdb.d/`; the one-shot `migrate` service then adopts and versions that schema.
Do not mount newer numbered migrations into `docker-entrypoint-initdb.d` — the migrate service owns
all pending migrations.

The QT-85 runner uses immutable numbered files (`migrations/000_baseline.sql` plus numbered SQL
files) under a PostgreSQL advisory lock. Each migration and its `schema_migrations` version/checksum
row commit atomically; a changed checksum fails closed. Existing pre-versioned databases are
compared object-for-object against the baseline and historical migrations built in a rolled-back
scratch schema. Only a complete match is adopted, with all historical version rows inserted in one
transaction; a partial schema, missing table/column/index/constraint/RLS policy, or interrupted
adoption is refused or rolled back and can be re-run cleanly after repair or restore. Migration
`005_tenant_state_snapshots.sql` creates the snapshot table and adds its `version` column to existing
volumes as the admin-owned migration path.

```bash
# Development/source checkout
npm --prefix backend run migrate

# Built production artifact / runtime image
npm --prefix backend run migrate:prod
node backend/dist/db/migrate.js
```

`backend` `npm run build` copies `schema.sql` and `migrations/` into `dist/db/`, so the compiled
runner works without the source tree. Serverless deployments must run the migration command as a
deploy step before starting the new API revision.

The `migrate` container receives only `QTRUST_MIGRATION_DB_URL`; it does not inherit the API
runtime's `.env` file. The API container explicitly clears `POSTGRES_PASSWORD`,
`POSTGRES_APP_PASSWORD` and `QTRUST_MIGRATION_DB_URL`, and with QT-98's `db-role` service its
default `QTRUST_PG_URL` is derived from the distinct least-privilege `POSTGRES_APP_USER` /
`POSTGRES_APP_PASSWORD` role (never the bootstrap-admin credential). Setting `QTRUST_PG_URL` in
`.env` alone has no effect on Compose because the `environment:` block overrides `env_file`; use
`QTRUST_COMPOSE_PG_URL` (read by the base file and the auto-loaded override) to point the API at a
separately provisioned database, and keep `QTRUST_MIGRATION_DB_URL` for the owner connection.
`db-role` runs after `migrate` on every startup (including existing volumes) and grants only DML to
the runtime role; never give the runtime container the bootstrap-admin credential in production.

```bash
# Development/source checkout from the repository root. The CLI reads
# QTRUST_MIGRATION_DB_URL (or QTRUST_PG_URL) from the process environment and does
# not load backend/.env, so export it first. Compose publishes Postgres on host port 5433.
export QTRUST_MIGRATION_DB_URL='postgres://qtrust:<owner-password>@localhost:5433/qtrust'
npm --prefix backend run migrate

# Built production artifact from the repository root
npm --prefix backend run migrate:prod
node backend/dist/db/migrate.js

# Inside the built runtime image (WORKDIR /app)
npm run migrate:prod
node dist/db/migrate.js
```

`backend` `npm run build` copies `schema.sql` and `migrations/` into `dist/db/`, so the compiled
runner works without the source tree. Serverless deployments must run the migration command as a
deploy step before starting the new API revision.

### Versioned Migration Runner (QT-85)

The migration runner uses immutable numbered files (`migrations/000_baseline.sql` plus the
numbered migrations); `schema.sql` is no longer checksum-locked. Compose runs a one-shot `migrate`
container with the owner connection before the API starts, so the API runtime never receives the
administrative credential. Each file is applied under a PostgreSQL advisory lock, recorded in
`schema_migrations` with its SHA-256 checksum, and rolled back atomically on failure; a changed
previously-applied file fails with a checksum mismatch. Existing pre-versioned databases (for
example old Compose volumes initialized by `schema.sql` + `001`–`004`) are compared object-for-object
against the immutable baseline and historical migrations built in a rolled-back scratch schema. Only
a complete match is adopted, with all five historical version/checksum rows inserted in one
transaction. A partial schema, missing table/column/index/constraint/RLS policy, or interrupted
adoption is refused or rolled back and can be re-run cleanly after repair or restore.

The `migrate` container receives only `QTRUST_MIGRATION_DB_URL`; it does not inherit the API
runtime's `.env` file. The API container explicitly clears `POSTGRES_PASSWORD`,
`POSTGRES_APP_PASSWORD` and `QTRUST_MIGRATION_DB_URL`, and with QT-98's `db-role` service its
default `QTRUST_PG_URL` is derived from the distinct least-privilege `POSTGRES_APP_USER` /
`POSTGRES_APP_PASSWORD` role (never the bootstrap-admin credential). Setting `QTRUST_PG_URL` in
`.env` alone has no effect on Compose because the `environment:` block overrides `env_file`; use
`QTRUST_COMPOSE_PG_URL` (read by the base file and the auto-loaded override) to point the API at a
separately provisioned database, and keep `QTRUST_MIGRATION_DB_URL` for the owner connection.
`db-role` runs after `migrate` on every startup (including existing volumes) and grants only DML to
the runtime role; never give the runtime container the bootstrap-admin credential in production.

```bash
# Development/source checkout from the repository root. The CLI reads
# QTRUST_MIGRATION_DB_URL (or QTRUST_PG_URL) from the process environment and does
# not load backend/.env, so export it first. Compose publishes Postgres on host port 5433.
export QTRUST_MIGRATION_DB_URL='postgres://qtrust:<owner-password>@localhost:5433/qtrust'
npm --prefix backend run migrate

# Built production artifact from the repository root
npm --prefix backend run migrate:prod
node backend/dist/db/migrate.js

# Inside the built runtime image (WORKDIR /app)
npm run migrate:prod
node dist/db/migrate.js
```

`backend` `npm run build` copies `schema.sql` and `migrations/` into `dist/db/`, so the compiled
runner works without the source tree. Serverless deployments must run the migration command as a
deploy step before starting the new API revision.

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
