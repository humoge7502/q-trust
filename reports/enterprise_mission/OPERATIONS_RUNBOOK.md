# Operations Runbook

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Basis:** the alerts, metric names and runbook paths below were read from this
  repository. Nothing is invented.

## 1. Health and readiness

| Endpoint | Meaning | Use |
|---|---|---|
| `/health` | Process is alive. No dependency checks. | Container liveness. **Not** for load-balancer routing. |
| `/ready` (`/v1/ready`) | Datastore reachable, safe to serve. | Readiness probe and LB membership. |

The container `HEALTHCHECK` targets `/ready`. Routing traffic on `/health` sends
requests to a process that is up and unable to serve.

## 2. What is monitored, and by what name

Metrics are emitted from `backend/src/plugins/metrics.ts`. The rule set lives at
`ops/prometheus/alert_rules.yml`; routing at `ops/alertmanager/alertmanager.yml`.

| Alert | Condition | Severity |
|---|---|---|
| `ApiHighErrorRate` | 5xx ratio > 5% over 5m | critical |
| `ApiHighP99Latency` | p99 > 1s over 10m | warning |
| `ApiProcessDown` | `up{job="qtrust-api"} == 0` for 2m | critical |
| `IndexerLagHigh` | `indexer_lag_blocks > 50` for 5m | warning |
| `RpcPoolExhausted` | all pool endpoints unhealthy for 2m | critical |
| `RelayRateLimitSurge` | > 20 relay 429s/min for 1m | warning |

Each alert carries a `runbook:` annotation pointing into `docs/runbook/`. Those
files exist — this document summarises response; it does not replace them.

## 3. Severity matrix

Defined in `docs/runbook/incident-response.md`. The alert annotations map to
it directly: `ApiProcessDown` and `RpcPoolExhausted` are SEV2 (service down);
`ApiHighErrorRate`, `ApiHighP99Latency` and `RelayRateLimitSurge` are SEV3
(degraded); `IndexerLagHigh` uses the indexer replay procedure.

## 4. Response by alert

**`ApiProcessDown`** — check container state and restart count. A crash-loop
means the *previous* restart's logs hold the cause; read those before
restarting again. Confirm `/ready` returns healthy, not merely `/health`.

**`ApiHighErrorRate`** — correlate the 5xx burst against deploy time. If it
begins within minutes of a release, roll back the image rather than
debugging forward under load.

**`ApiHighP99Latency`** — the annotation names the two usual causes: RPC pool
health and Postgres lag. Check `rpc_pool_unhealthy_endpoints` against
`rpc_pool_endpoints_total` first; a partially-degraded pool silently adds
retry latency.

**`RpcPoolExhausted`** — every endpoint is in cooldown, so reads and writes are
both failing. This is not a Q-Trust bug until the upstream RPC recovers; the
correct first action is confirming an independent RPC can reach chain head.

**`IndexerLagHigh`** — the Postgres read model is behind chain head. Read
endpoints serve stale data but remain consistent. Follow the replay procedure
in `docs/runbook/incident-response.md`; do not truncate the cursor.

**`RelayRateLimitSurge`** — 429s above 20/min on `/v1/relay*`. Either abuse or
an SDK retry loop. Distinguish by client IP and user agent before adding
limits; a retry loop is a client bug that rate limiting will not fix.

## 5. Backup and restore

`docs/runbook/backup-restore.md` covers the Postgres read model.

> **Key property, stated plainly:** losing this database is an **availability**
> incident, not an integrity one. Every row is re-derivable from on-chain
> events. Do not treat a restore-drill gap as data loss.

## 6. Key rotation

`docs/runbook/issuer-key-rotation.md` governs the Ed25519 key behind
`POST /v1/certify` and `POST /v1/credentials/issue` (`QTRUST_VC_ISSUER_KEY` in
`backend/src/services/issuer.ts`). The issuer DID is the `did:key` of the
corresponding public key, and `<did>#key-1` is the verification method written
into every proof — so rotation changes the issuer identity that verifiers
resolve. Rotate on a published schedule and announce the new DID before
retiring the old one.

## 7. The revocation hazard

In any topology with more than one backend replica, `QTRUST_REDIS_URL` is
mandatory. Without it the process logs `[QTRUST_PROCESS_LOCAL_FALLBACK]` and
token revocation becomes process-local: a token revoked on instance A stays
valid on instance B. This warning was observed in this build's own test output.

If you see that log line in any shared environment, treat it as a security
incident, not a configuration nit.

## 8. Data handling

- `QTRUST_ALLOW_DEV_ISSUER` must be **off** in every shared environment.
- On-chain records are **hash-only**. No secrets, private keys, confidential
  source or customer data may be written on-chain — this is an invariant, not
  a guideline.
- KMS material stays behind `backend/src/services/kms-provider.ts`.

## 9. Routine operations

| Job | Command |
|---|---|
| Regenerate ABIs after a contract change | `python scripts/generate_abis.py` |
| Pristine-clone reproduction | `bash scripts/clean_clone_check.sh` |
| Route reachability | `node scripts/verify_live_routes.mjs` |
| Python lint (CI contract) | `ruff check .` |

`clean_clone_check.sh` is the strongest single check: it exports a clean tree,
builds a fresh venv, and asserts the tamper test actually reports the bundle
invalid. Run it before any release.

## 10. Escalation

No on-call rotation, paging provider or SLA is configured in this repository.
Alertmanager routes to a receiver defined in `ops/alertmanager/alertmanager.yml`.
Wiring a human pager is **OWNER ACTION** — until it is done, alerts are visible
in Grafana but nobody is woken.
