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
| `QTRUST_TENANT_KEY_PEPPER` / `QTRUST_SCAN_TARGET_PEPPER` | `api` | Purpose-scoped peppers (`>= 16` chars when set); optional during transition — absent falls back to `QTRUST_JWT_SECRET` so existing tenant-key digests and scan-target labels keep working |
| `QTRUST_TENANT_KEY_PEPPER_PREVIOUS` | `api` | Optional comma-separated retired tenant peppers accepted during rotation (lazy rehash) |
| `QTRUST_KMS_MASTER_KEY` | `api` | 32-byte (64 hex char) envelope master key |
| `QTRUST_API_KEYS` | `api` | Comma-separated operator API keys (server-side only) |
| `QTRUST_CORS_ORIGINS` | `api` | Exact allowed frontend origin(s), e.g. `https://app.qtrust.example` |
| `QTRUST_PLANNER_URL` / `QTRUST_PLANNER_API_KEY` | `api`, `planner` | Internal planner endpoint + shared service key |
| `QTRUST_CODEBERT_URL` / `QTRUST_ML_API_KEY` | `api`, `ml-inference` | Internal ML endpoint + shared service key |
| `QTRUST_CODEBERT_REVISION` | `ml-inference` | Pinned Hugging Face commit SHA (`QTRUST_ML_STRICT=1` rejects `main`) |
| `QTRUST_BILLING_WEBHOOK_SECRET` | `api` | Stripe / billing provider webhook signing secret |
| `QTRUST_EMAIL_WEBHOOK_URL` | `api` | HTTPS email-delivery webhook required in production before the verified-email checkout/invitation gates can be satisfied; `http://` is rejected at startup. Optional `QTRUST_EMAIL_WEBHOOK_TOKEN` for bearer auth |
| `QTRUST_SCAN_ALLOWED_ROOTS` | `api` | Explicit read-only allowed filesystem scan roots |
| `QTRUST_BACKEND_URL` | `frontend` | Internal server-side URL for `/api/[...path]` proxy |

### Email-delivery prerequisite for the verified-email gate (QT-86)

Production `requireVerifiedEnterpriseEmail` gates paid checkout (`targetPlan`
`pro`/`enterprise`), member invitations, tenant API-key creation, and KMS key
rotation. Provision and validate email delivery **before** enabling these flows
in production:

1. Configure `QTRUST_EMAIL_WEBHOOK_URL` with an `https://` endpoint (and
   optional `QTRUST_EMAIL_WEBHOOK_TOKEN`). Startup (`assertRuntimeConfig()`)
   fails closed if a non-HTTPS URL is configured in production, and
   `deliverEmailToken` refuses to transmit tokens to a non-HTTPS URL.
2. Deploy, then verify a real user receives the verification link: request
   `POST /v1/enterprise/auth/email/verification-token` and confirm the response
   reports `delivered: true` and `providerConfigured: true` (production
   responses never include the token itself).
3. Only then onboard production users. Without email delivery, users cannot
   verify their address and gated actions return `403
   email_verification_required`; member invitation responses still report
   `delivered: false` rather than claiming success.
| `QTRUST_RELAYER_MIN_BALANCE_ETH`, `QTRUST_RELAYER_DAILY_SPEND_CAP_ETH`, `QTRUST_RELAYER_DAILY_SPEND_CAP_PER_ORG_ETH`, `QTRUST_RELAYER_MAX_BASE_FEE_GWEI` | `api` | Required positive thresholds when `QTRUST_RELAYER_PRIVATE_KEY` is set in production; global + per-org 24 h spend caps come from receipt gas costs |
| `QTRUST_RELAYER_MAX_QUEUE` / `QTRUST_RELAYER_QUEUE_TIMEOUT_MS` / `QTRUST_RELAYER_LOCK_TTL_MS` / `QTRUST_RELAYER_RECEIPT_TIMEOUT_MS` | `api` | Bounded EOA write queue, Redis nonce-lease TTL (defaults 32, 30 s, 60 s, 120 s), and receipt wait. The lease is renewed at TTL/3 while broadcasting and fenced immediately before each submit; lease loss fails closed. `QTRUST_REDIS_URL` is required in production for the distributed nonce lease across replicas; receipt polling/reconciliation runs outside the lease |
| `QTRUST_SCAN_ALLOWED_ROOTS` | `api` | Explicit read-only allowed filesystem scan roots |
| `QTRUST_BACKEND_URL` | `frontend` | Internal server-side URL for `/api/[...path]` proxy |

**QT-90 pepper cutover (compatible upgrade):**
1. Existing production deployments may upgrade with `QTRUST_TENANT_KEY_PEPPER` and `QTRUST_SCAN_TARGET_PEPPER` still unset. Both stores fall back to `QTRUST_JWT_SECRET` (the previous effective pepper), so existing tenant-key digests and scan-target labels keep working and boot is not rejected.
2. Before rotating `QTRUST_JWT_SECRET`, set both dedicated peppers to that same previous effective value (normally the current `QTRUST_JWT_SECRET`, `>= 16` chars) in one release. Do **not** generate fresh random values here: that would invalidate stored tenant-key digests and silently segment scan-target labels.
3. Once the dedicated values are in place, `QTRUST_JWT_SECRET` can be rotated without affecting tenant keys or scan labels. To rotate the tenant pepper later, set `QTRUST_TENANT_KEY_PEPPER` to a fresh value and `QTRUST_TENANT_KEY_PEPPER_PREVIOUS` to the retired value(s); successful legacy lookups are lazily rehashed to the current pepper. Remove the previous value after the transition window.
4. Scan-target labels are one-way and cannot be re-derived from history: changing `QTRUST_SCAN_TARGET_PEPPER` to a different value intentionally starts new labels for future scans while old rows remain. If previous pepper material is lost, existing tenant keys must be explicitly reissued; scan-target history cannot be restored. Never put these secrets in `NEXT_PUBLIC_*` variables.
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
6. `backend/src/db/migrations/005_tenant_state_snapshots.sql` (tenant snapshot state and versioning)
7. `backend/src/db/migrations/009_indexer_readiness.sql` (indexer readiness/cursor columns)
8. `backend/src/db/migrations/011_billing_webhook_inbox.sql` (Durable billing webhook inbox committed atomically with subscription updates)
9. `backend/src/db/migrations/017_indexer_leader_leases.sql` (idempotent `indexer_leader_lease` and `processed_blocks` DDL)
10. `backend/src/db/migrations/018_indexer_dead_letters.sql` (indexer event claims and poison-event dead letters)
11. `backend/src/db/migrations/019_indexer_reorg_reconstruction.sql` (reorg `created_block_number` reconstruction)

Numbered migrations from `005` onward are applied by the QT-85 migration
runner; the billing inbox (`011`) and indexer schema migrations (`009`, `017`,
`018`, `019`) are not mounted into `/docker-entrypoint-initdb.d/`.

The baseline schema and legacy files `001`–`004` remain available to
`/docker-entrypoint-initdb.d/` for fresh instances. The versioned migration
runner (below) owns all upgrades: Compose's one-shot `migrate` service applies
the numbered migrations in version order with the owner/service role before
the API starts (on existing databases as well as fresh ones). Migrations 005,
009, 011 (billing webhook inbox), 017, 018 and 019 are intentionally **not** mounted into initdb:
initdb runs before the one-shot migrate service, so extra indexer-owned tables
on a fresh volume would no longer match the frozen legacy baseline
`schema.sql` + `001`–`004` that the QT-85 runner adopts. Existing databases
must run the migration runner before starting the indexer. The indexer runtime
role is DML-only and must not execute schema DDL; a missing or outdated schema
disables indexing and falls back to direct RPC reads until the migration
runner has applied the indexer-owned tables and columns.

Migration `005_tenant_state_snapshots.sql` creates the snapshot table and adds
its `version` column to existing volumes as the admin-owned migration path.
The QT-98 `db-role` provisioning below makes the API runtime role DML-only and
never grants schema DDL.

The same rule applies to `015_webhook_outbox_leases.sql`: it is intentionally
**not** mounted into initdb — the versioned migration runner (below) adopts the
baseline schema + 001–004 and then applies migration 015 at boot, so a fresh
Compose volume stays compatible with the frozen legacy baseline used for adoption.

### Existing Databases (Migration 015 via the Versioned Runner)
The webhook outbox (`backend/src/services/webhook.ts`) is DML-only at runtime and never
issues DDL. Migration `015_webhook_outbox_leases.sql` adds the durable webhook outbox lease
columns and due/lease indexes; like every other migration it is applied by the versioned
migration runner (the Compose `migrate` service, or `npm --prefix backend run migrate` with
`QTRUST_MIGRATION_DB_URL` set to a database-owner connection). A database created before
migration 015 must run the migration runner before deploying this release — otherwise every
outbox insert/claim fails closed (`column "lease_owner" ... does not exist`) and deliveries
fall back to non-durable inline sends:

```bash
# Apply pending migrations (including 015) as the database owner.
export QTRUST_MIGRATION_DB_URL='postgres://qtrust:***@localhost:5433/qtrust'
npm --prefix backend run migrate
```

The file is idempotent (`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`) and
preserves existing `webhook_outbox` rows. Do not grant the application role DDL
privileges to work around a missing migration — runtime DDL stays disabled.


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
`.env` alone has no effect on Compose because the `environment:` block overrides `env_file`. In
hosted mode set `QTRUST_COMPOSE_APP_PG_URL` (application-role runtime DSN) for the API and
`QTRUST_COMPOSE_ADMIN_PG_URL` (owner-role DSN) for the `migrate` and `db-role` services; a single
shared DSN cannot satisfy both roles. The API container always clears `QTRUST_MIGRATION_DB_URL`
so it never receives the owner connection.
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
