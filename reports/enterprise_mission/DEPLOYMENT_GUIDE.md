# Deployment Guide

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Basis:** every service name, path, port and command below was read from this
  repository during this session. Nothing here is aspirational. Where a step needs a
  credential or hosted account, it is marked **OWNER ACTION** and left to the human.

## 1. What actually deploys

Measured by parsing the service keys of `docker-compose.yml`:

| Service | Role |
|---|---|
| `api` | Fastify 5 backend (`backend/`) |
| `frontend` | Next.js 16.5.1 (`frontend/`) |
| `postgres` | Primary datastore; migrations mounted as init scripts |
| `planner` | FastAPI + PyG planner (`planner/`) |
| `ml-inference` | Detector inference surface (`ml-inference/`) |
| `redis` | Shared state, rate-limit counters, JWT revocation |
| `prometheus` | Metrics scrape |
| `alertmanager` | Alert routing |
| `grafana` | Dashboards |

Named volumes: `redis-data`, `postgres-data`, `qtrust-data`, `prometheus-data`,
`alertmanager-data`, `grafana-data`. Network: `qtrust-net`.

A reduced stack exists for zero-config demo — `docker-compose.demo.yml` — carrying only
`api`, `frontend`, `qtrust-demo-data`, `qtrust-demo-net`. `AGENTS.md` documents it as
needing no `.env`:

```bash
docker compose -f docker-compose.demo.yml up -d --build
```

## 2. Runtime requirements

- **Node ≥ 22.15.0** — declared `engines` in both `backend/package.json` and
  `frontend/package.json`.
- **Python 3.12** for the Python components (the venv here is 3.12.10).
- **Foundry** for contracts — *not* on `PATH` by default. `AGENTS.md` documents the
  prefix: `export PATH="$HOME/.foundry/bin:$PATH"`.
- **Docker Compose** for the multi-service topology.

## 3. Database migrations

Migrations are mounted into Postgres's init directory rather than run by the app.
Measured from `docker-compose.yml`:

```yaml
- ./backend/src/db/migrations/003_enterprise_auth.sql:/docker-entrypoint-initdb.d/03_enterprise_auth.sql:ro
- ./backend/src/db/migrations/004_enterprise_roles_expansion.sql:/docker-entrypoint-initdb.d/04_enterprise_roles_expansion.sql:ro
```

Migration 004 is the enterprise RBAC expansion. It is idempotent — `DROP CONSTRAINT IF
EXISTS` then re-`ADD` a `CHECK` covering
`owner | admin | security_engineer | analyst | auditor | viewer`, wrapped in
`BEGIN`/`COMMIT`.

> **Operational caveat, stated plainly:** Postgres init scripts run **only against an
> empty data directory**. On an existing volume, 004 will not apply itself. Applying it
> to a live database is a deliberate, owner-approved operation — **this mission ran it
> against no database**. The SQL is non-destructive (it widens a `CHECK` and preserves
> rows), but executing it is **OWNER ACTION**.

## 4. Environment

`.env.example` exists at the repository root and carries **names, not values**. The
application reads the `QTRUST_*` family; representative variables observed in source:

`QTRUST_DATA_DIR`, `QTRUST_EVIDENCE_DB_PATH`, `QTRUST_AUDIT_LOG`, `QTRUST_CORS_ORIGINS`,
`QTRUST_CHAIN_ID`, `QTRUST_BASE_SEPOLIA_RPC`, `QTRUST_ASSET_REGISTRY_ADDRESS`,
`QTRUST_EAS_SCHEMA_UID`, `QTRUST_EAS_SIGNER_KEY`, `QTRUST_API_KEYS`, `QTRUST_REDIS_URL`,
`QTRUST_ALLOW_DEV_ISSUER`, `QTRUST_DID_ALLOWED_HOSTS`, `QTRUST_CODEBERT_URL`, plus
`DATABASE_URL`, `NODE_ENV`, `PORT`, `GITHUB_TOKEN`.

Rules that matter:

- **Never commit a populated `.env`.** `.env.example` carries names, not values.
- **`QTRUST_ALLOW_DEV_ISSUER` must be off in any shared environment.** It relaxes issuer
  validation; leaving it on in staging is a trust defect, not a convenience.
- **`QTRUST_REDIS_URL` is mandatory for any topology with more than one backend replica.**
  Without it the backend logs `[QTRUST_PROCESS_LOCAL_FALLBACK]` and JWT revocation becomes
  process-local — a token revoked on instance A stays valid on instance B. This warning was
  observed verbatim in the backend suite's own output during this session.
- **KMS material stays behind `backend/src/services/kms-provider.ts`.** Do not inline keys
  into compose files or image layers.

## 5. Build and start — from the real `package.json` scripts

Backend:

```bash
npm --prefix backend run build      # tsc -p tsconfig.json
npm --prefix backend run start      # node dist/server.js
```

Frontend:

```bash
npm --prefix frontend run build     # next build
npm --prefix frontend run start     # next start
```

## 6. Health surface

From `backend/src/routes/health.ts`: liveness is `/health` — deliberately dependency-free
— and readiness is `/ready`, with a `/v1/ready` alias. The container `HEALTHCHECK`
targets `/ready`, so an orchestrator will not route traffic to an instance that cannot
reach its datastore.

**Do not point a load balancer at `/health`.** It answers "the process is alive", not
"this instance can serve". Using it for routing sends traffic to a process that is up and
broken.

## 7. Contracts

`forge` requires Foundry on `PATH`. Base Sepolia (testnet) is configured through
`[rpc_endpoints] base_sepolia` and `[etherscan]` in `contracts/foundry.toml`, both reading
`QTRUST_BASE_SEPOLIA_RPC` and `QTRUST_BASESCAN_API_KEY` from the environment.

ABIs are generated and must be regenerated after any contract change:

```bash
python scripts/generate_abis.py     # idempotent
```

> **Mainnet is out of scope.** It must not be attempted without explicit authorization
> and independent security review. Contracts are testnet-only, and this guide does not
> weaken that.

## 8. Hosted deployment

`render.yaml` declares a Render blueprint with services `qtrust-backend`,
`qtrust-evidence`, `qtrust-planner` (private service), `qtrust-redis`, `qtrust-postgres`.
`deploy/` holds PowerShell helpers: `deploy-contracts.ps1`, `deploy-render.ps1`,
`ensure-local-stack.ps1`, `smoke-test.ps1`, `vercel-backend.ps1`.

Deploying to any of these requires account credentials this mission does not hold and did
not use. **OWNER ACTION.**

## 9. Post-deploy verification

```bash
node scripts/verify_live_routes.mjs    # route-by-route reachability
bash scripts/clean_clone_check.sh      # pristine-export reproduction
```

`clean_clone_check.sh` is the stronger check: it exports a clean tree with `git archive`,
creates a fresh venv, installs `inspector` + `sdk` + `pqcrypto`, and runs the three demo
stages. It exits 0 only when every stage runs and `out/cbom.json`, `out/bundle.json`,
`out/pqc-transition.json` and `out/passport.json` are all present and non-empty — and it
greps the logs to confirm the tamper test actually reported the bundle invalid.

## 10. Rollback

- **Application:** redeploy the previous image tag. Migrations 001–003 are additive.
  Migration 004 only widens a `CHECK`; rolling it back would require removing roles from
  live rows, so **do not** attempt a schema rollback without a data plan.
- **Contracts:** `contracts/src/` includes upgrade paths exercised by `Upgrade.t.sol` and
  `UpgradeAuth.t.sol`. Contract rollback is a governance operation, not a deploy-time one.

## 11. What this guide does not claim

No step in this document was executed against a hosted environment during this mission.
The local equivalent — discovery → CBOM → risk → planning → attestation → verification —
**was** executed end to end and is recorded in `TESTING_AND_BENCHMARK_REPORT.md`.
