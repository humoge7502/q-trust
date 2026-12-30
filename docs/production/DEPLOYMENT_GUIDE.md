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
| `QTRUST_MIGRATION_DB_URL` | `migrate` / deploy | Owner/admin PostgreSQL URI for versioned SQL migrations. Compose passes it only to the one-shot `migrate` container; the API runtime receives `QTRUST_PG_URL` only. |
| `QTRUST_REDIS_URL` | `api`, `planner` | Authenticated Redis 7 URI (`rediss://...`) |
| `QTRUST_JWT_SECRET` | `api` | Random high-entropy secret (`>= 32` characters) |
| `QTRUST_KMS_MASTER_KEY` | `api` | 32-byte (64 hex char) envelope master key |
| `QTRUST_KMS_INIT_MODE` | `api` | `existing` (default) after custody is initialized; set `bootstrap` only for the first boot of a brand-new deployment |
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
6. `backend/src/db/migrations/006_kms_key_state.sql` (Shared KMS custody: `kms_key_rings`, `kms_key_versions`)
7. `backend/src/db/migrations/009_indexer_readiness.sql` (indexer readiness/cursor columns)
8. `backend/src/db/migrations/017_indexer_leader_leases.sql` (idempotent `indexer_leader_lease` and `processed_blocks` DDL)
9. `backend/src/db/migrations/018_indexer_dead_letters.sql` (indexer event claims and poison-event dead letters)
10. `backend/src/db/migrations/019_indexer_reorg_reconstruction.sql` (reorg `created_block_number` reconstruction)

The baseline schema and legacy files `001`–`004` remain available to
`/docker-entrypoint-initdb.d/` for fresh instances. The versioned migration
runner (below) owns all upgrades: Compose's one-shot `migrate` service applies
the numbered migrations in version order with the owner/service role before
the API starts (on existing databases as well as fresh ones). Migration 006
(QT-64 KMS custody) and indexer migrations 009, 017, 018 and 019 are
intentionally **not** mounted into initdb: initdb runs before the one-shot
migrate service, so extra runtime-owned tables on a fresh volume would no
longer match the frozen legacy baseline `schema.sql` + `001`–`004` that the
QT-85 runner adopts. Existing databases must run the migration runner before
starting the indexer or KMS. Migration `005` is reserved for the tenant
snapshot migration. The indexer runtime role is DML-only and must not execute
schema DDL; a missing or outdated schema disables indexing and falls back to
direct RPC reads until the migration runner has applied the indexer-owned
tables and columns.

**KMS custody operations (QT-64):** PostgreSQL is required in production so KMS key state is shared across replicas. Grant the non-superuser application role `SELECT, INSERT, UPDATE` on `kms_key_rings` and `kms_key_versions` (runtime code performs no DDL). On the first boot of a brand-new deployment only, set `QTRUST_KMS_INIT_MODE=bootstrap`; after initial state exists, set it back to `existing` (or remove it). `QTRUST_KMS_INIT_MODE=existing` with a missing table/state fails closed instead of minting fresh keys, and boot refuses to bootstrap over an existing deployment. If a pre-shared-custody `kms-state.json` exists at `QTRUST_KMS_STATE_PATH` (or `QTRUST_DATA_DIR/kms-state.json`) while the PostgreSQL KMS tables are empty, one replica imports it transactionally on first boot before serving; keep that file/volume mounted for that upgrade. Back up/restore both KMS tables with the rest of the database; losing them or `QTRUST_KMS_MASTER_KEY` loses random tenant key material. Apply `006_kms_key_state.sql` via the QT-85 migration runner (or an operator applying the numbered migration before boot); it is intentionally not mounted in Postgres initdb.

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
runtime's `.env` file. The API container explicitly clears both `POSTGRES_PASSWORD` and
`QTRUST_MIGRATION_DB_URL`, but with default Compose values both the `api` and `migrate` URLs are
still derived from `POSTGRES_USER`/`POSTGRES_PASSWORD`, so the API receives the bootstrap
credential in `QTRUST_PG_URL`. Clearing the two variables does not remove a credential already
embedded in `QTRUST_PG_URL`. Setting `QTRUST_PG_URL` in `.env` alone has no effect on Compose
because the `environment:` block overrides `env_file`; use `QTRUST_COMPOSE_PG_URL` (read by the
base file and the auto-loaded override) to point the API at a separately provisioned database, and
keep `QTRUST_MIGRATION_DB_URL` for the owner connection. Default Compose values therefore do
**not** separate credentials: full runtime/migration role separation (a distinct least-privilege
application role) is delivered by the QT-98 `db-role` provisioning rollout stacked on this migration
runner. Never give the runtime container the bootstrap-admin credential in production.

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
