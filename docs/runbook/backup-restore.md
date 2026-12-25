# Backup & Restore Runbook

Covers the Postgres read model (`qtrust-postgres` volume) and, for context,
the chain state that remains the source of truth. Losing the database is an
availability incident, **not** a data-integrity one: every row can be
re-derived from on-chain events (see the replay procedure in
[incident-response.md](incident-response.md)).

## What to back up

| Asset | Mechanism | Frequency | Notes |
|---|---|---|---|
| Postgres read model | `pg_dump` cron | Nightly | Small; fastest restore path |
| Postgres volume | Docker volume snapshot | Weekly + pre-upgrade | Point-in-time, larger |
| `.env` / secrets | Secrets manager export | On change | Contract addresses, API keys — never the raw repo file |
| Grafana/Prometheus data | `grafana-data`, `prometheus-data` volumes | Optional | Dashboards are re-provisionable from `ops/` |

On-chain state is **not** backed up — it lives on Base and is re-readable via
RPC at any time.

## pg_dump cron example

Nightly logical dump inside the container, written to a host directory:

```bash
# /etc/cron.d/qtrust-backup
0 2 * * * root docker exec qtrust-postgres pg_dump -U qtrust -Fc qtrust > /var/backups/qtrust/qtrust-$(date +\%F).dump && find /var/backups/qtrust -name 'qtrust-*.dump' -mtime +30 -delete
```

```bash
sudo chmod 644 /etc/cron.d/qtrust-backup && sudo mkdir -p /var/backups/qtrust
```

Restore from a dump:

```bash
docker exec -i qtrust-postgres dropdb -U qtrust --force qtrust
docker exec -i qtrust-postgres createdb -U qtrust qtrust
cat /var/backups/qtrust/qtrust-2026-08-24.dump | docker exec -i qtrust-postgres pg_restore -U qtrust -d qtrust
docker compose restart api   # indexer resumes from the restored cursor
```

## Automation: `scripts/backup_postgres.sh`

The cron above is the manual form. The repository ships a script that takes the
same dump and adds the two things the one-liner cannot: it proves the archive is
readable before blessing it, and it records a SHA-256 manifest beside the dump so
a later drill can prove it restored *that* artefact rather than a truncated or
substituted file.

```bash
# Dry run first — prints the plan and writes nothing.
scripts/backup_postgres.sh --dry-run

# Take a backup. Prunes dumps past the retention window (default 30 days).
scripts/backup_postgres.sh

# Overrides, if your layout differs from the defaults.
scripts/backup_postgres.sh --out /var/backups/qtrust --retention-days 90 --no-prune
```

| Setting | Flag | Environment variable | Default |
|---|---|---|---|
| Container | — | `QTRUST_PG_CONTAINER` | `qtrust-postgres` |
| Destination | `--out DIR` | `QTRUST_BACKUP_DIR` | `./backups` (gitignored) |
| Retention | `--retention-days N` | `QTRUST_BACKUP_RETENTION_DAYS` | `30` |
| Pruning | `--no-prune` | — | pruning enabled |
| User / database | — | `POSTGRES_USER` / `POSTGRES_DB` | `qtrust` / `qtrust` |

Order of operations, and why it matters:

1. `pg_dump -Fc` to the destination.
2. `pg_restore -l` against the archive — **a dump that cannot be listed cannot be
   restored**. This catches that while an operator is watching, not during an
   incident.
3. Size and SHA-256 recorded. The manifest is written **only after** step 2
   passes, so no manifest ever exists for a dump that failed its checks.
4. Prune dumps past the retention window, each **with its manifest** — an
   orphaned manifest describes a file that no longer exists and would mislead a
   drill.

Exit codes: `0` success, `1` a check failed, `2` bad usage or a missing
prerequisite. To use it from cron in place of the line above:

```bash
# /etc/cron.d/qtrust-backup
0 2 * * * root cd /opt/qtrust && QTRUST_BACKUP_DIR=/var/backups/qtrust ./scripts/backup_postgres.sh >> /var/log/qtrust-backup.log 2>&1
```

## Verification: `scripts/verify_backup_restore.sh`

A dump that has never been restored is an assumption, not a backup. `pg_dump`
exiting 0 means the file was written, not that it can be read back.

This script restores a dump into a **throwaway** container on a scratch port with
no volume mount, removes it on exit including on failure, and performs **no
writes** against the source database — every query it makes against the source is
a `SELECT`. It refuses to start if the scratch container name would collide with
the source container.

```bash
scripts/verify_backup_restore.sh                    # verify the newest dump
scripts/verify_backup_restore.sh --dump PATH        # verify a specific dump
scripts/verify_backup_restore.sh --dry-run          # print the plan only
scripts/verify_backup_restore.sh --allow-row-drift  # warn instead of failing
scripts/verify_backup_restore.sh --keep             # leave scratch container up
```

It checks, in order:

1. the dump's SHA-256 against its manifest;
2. that the scratch container accepts an **authenticated** connection as the
   dump's role;
3. that `pg_restore` completes with no errors, with stderr surfaced so
   "restored but with errors" cannot pass;
4. that the set of tables in `public` matches the source exactly — two-way, so a
   missing *or* unexpected table fails;
5. that every table's `count(*)` matches the source exactly, rather than
   estimating from `pg_stat_user_tables`.

Step 2 exists for a specific reason. `pg_isready` answers before the Postgres
entrypoint has created `POSTGRES_USER`, and it checks the server rather than the
role — so a drill that trusted it reported ready and then died at the first
object with `role "qtrust" does not exist`. The container is therefore started
with `POSTGRES_USER` set to the dump's role, and readiness is an authenticated
`SELECT 1`.

`--allow-row-drift` downgrades check 5 to a warning. Use it when drilling against
a live database that took writes after the dump was taken — that produces drift
with a perfectly healthy restore. On a quiesced source, leave it off: exact
counts are the entire point.

The same round trip runs in CI as the `backup-drill` job, which builds the schema
from `backend/src/db/schema.sql`, applies the migrations, loads
`backend/src/db/seed/drill-seed.sql`, then runs both scripts — including a
negative assertion that drift is still rejected at exit 1, so a check that has
stopped rejecting bad input fails the build.

## Volume snapshot alternative

For point-in-time copies (e.g. before a risky migration):

```bash
docker compose stop api webhook            # quiesce writers
docker run --rm -v qtrust_postgres-data:/data -v /var/backups/qtrust:/backup \
  alpine tar czf /backup/postgres-data-$(date +%F).tgz -C /data .
docker compose start api webhook
```

Restore: stop the stack, swap the volume contents back, start.

> Prefer `pg_dump` for routine backups: it is version-portable and validates
> implicitly on restore, whereas raw volume tars must match the Postgres major
> version (16).

## RPO / RTO targets

| Metric | Target | Achieved by |
|---|---|---|
| **RPO** (max data loss) | 24 h with nightly dumps; ~0 for indexed data (replayable from chain) | Cron above; chain is source of truth |
| **RTO** (max restore time) | < 1 h for full DB loss | `pg_restore` of a nightly dump (< minutes for current data sizes) + container restart + indexer catch-up |
| Read-model staleness during rebuild | Minutes–hours depending on chain history | Backfill runs 2000-block batches until head |

## Restore drill — step by step

Run this quarterly against a scratch instance (never prod). Goal: prove a
nightly dump actually restores and matches the chain.

1. **Start a throwaway stack** with an empty DB:
   ```bash
   docker compose up -d postgres
   ```
2. **Load the dump:**
   ```bash
   cat /var/backups/qtrust/qtrust-LATEST.dump | \
     docker exec -i qtrust-postgres pg_restore -U qtrust -d qtrust --clean --if-exists
   ```
3. **Row-count verification** vs on-chain event counts:
   ```sql
   SELECT 'assets' AS t, COUNT(*) FROM assets
   UNION ALL SELECT 'attestations', COUNT(*) FROM attestations
   UNION ALL SELECT 'migrations', COUNT(*) FROM migrations
   UNION ALL SELECT 'audits', COUNT(*) FROM audits;
   ```
   ```bash
   # Per contract, count events from genesis:
   cast logs --address $QTRUST_ASSET_REGISTRY_ADDRESS \
     "CBOMRegistered(bytes32,address,bytes32,string,uint256)" \
     --from-block 0 --to-block latest --rpc-url $RPC_URL | grep -c blockHash
   ```
   Every SQL count must equal its on-chain event count.
4. **Spot-check integrity:** pick one `asset_id` from SQL and verify it live:
   ```bash
   curl -s localhost:3001/v1/assets/<ASSET_ID> | jq .
   cast call $QTRUST_ASSET_REGISTRY_ADDRESS "getAsset(bytes32)" <ASSET_ID> --rpc-url $RPC_URL
   ```
5. **Cursor sanity:** `SELECT key, block FROM indexer_state;` — each cursor
   must be ≤ current chain head and ≥ the deployment block.
6. **Record the drill** in the checklist below; investigate any mismatch via
   the indexer replay procedure before trusting the backup rotation.

## Quarterly drill checklist

- [ ] Latest nightly dump restores into a clean container without errors
- [ ] Row counts match on-chain event counts for all four registries
- [ ] One asset round-trips through `/v1/assets/:id` and `cast call getAsset`
- [ ] Indexer cursors are sane after restart (no negative lag, no gaps)
- [ ] Backup retention prune job deleted only files older than 30 days
- [ ] Restore took < 1 h end-to-end (measured, recorded below)
- [ ] Secrets restore verified: `.env` values load and `/health` reports relayer
- [ ] Drill date + duration + operator logged here: `_DATE_ / _DURATION_ / _OPERATOR_`
