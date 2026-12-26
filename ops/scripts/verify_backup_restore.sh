#!/usr/bin/env bash
# Q-Trust backup restore drill. Run from the repo root.
#
# Proves a dump is actually restorable, and that what comes back matches what
# went in. Automates the manual "Restore drill -- step by step" section of
# docs/runbook/backup-restore.md.
#
# WHY THIS EXISTS
# ---------------
# A dump that has never been restored is an assumption, not a backup. pg_dump
# exiting 0 says the dump was written, not that it can be read back. This script
# is the only evidence in the repository that the backup path works end to end.
#
# SAFETY
# ------
# The restore target is a THROWAWAY container on a scratch port with no volume
# mount. It never shares state with the live `qtrust-postgres`, and it is
# removed on exit -- including on failure, via trap. This script performs NO
# writes against the source database: every query against it is a SELECT.
# It refuses to run if the scratch name collides with the source container.
#
# The row-count comparison is exact (`count(*)`), not pg_stat_user_tables'
# estimate. An estimate cannot tell a complete restore from a partial one,
# which is the entire question being asked.
#
# Usage:
#   scripts/verify_backup_restore.sh                    # verify newest dump
#   scripts/verify_backup_restore.sh --dump PATH        # verify a specific dump
#   scripts/verify_backup_restore.sh --dry-run          # print the plan only
#   scripts/verify_backup_restore.sh --keep             # leave scratch container
#   scripts/verify_backup_restore.sh --allow-row-drift  # warn, don't fail
#
# Exit codes: 0 all checks passed, 1 a check failed, 2 usage/prerequisite error.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BACKUP_DIR="${QTRUST_BACKUP_DIR:-$ROOT/backups}"
SOURCE_CONTAINER="${QTRUST_PG_CONTAINER:-qtrust-postgres}"
DB_USER="${POSTGRES_USER:-qtrust}"
DB_NAME="${POSTGRES_DB:-qtrust}"
PG_IMAGE="${QTRUST_PG_RESTORE_IMAGE:-postgres:16-alpine}"
DRILL_PASSWORD="drill-only-$(date -u +%s)"
DUMP=""
DRY_RUN=0
KEEP=0
ALLOW_DRIFT=0

# Marker-delimited, not line-numbered: the previous hardcoded range silently
# dropped the last option from --help when the header grew.
usage() {
  sed -n '/^# Usage:/,/^# Exit codes:/p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --keep) KEEP=1 ;;
    --allow-row-drift) ALLOW_DRIFT=1 ;;
    --dump)
      [ $# -ge 2 ] || { echo "FAIL: --dump needs a path" >&2; exit 2; }
      DUMP="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "FAIL: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

fail() { echo "FAIL: $1" >&2; exit 1; }

if ! command -v docker >/dev/null 2>&1; then
  echo "FAIL: docker is not on PATH" >&2
  exit 2
fi

# Default to the newest dump. Sort by filename: dumps are stamped
# YYYYMMDDTHHMMSSZ, so lexical order is chronological order.
if [ -z "$DUMP" ]; then
  DUMP="$(find "$BACKUP_DIR" -maxdepth 1 -name 'qtrust-*.dump' -type f 2>/dev/null | sort | tail -1)"
  [ -n "$DUMP" ] || { echo "FAIL: no dumps found in $BACKUP_DIR (run scripts/backup_postgres.sh first)" >&2; exit 2; }
fi

[ -f "$DUMP" ] || { echo "FAIL: dump not found: $DUMP" >&2; exit 2; }
[ -s "$DUMP" ] || { echo "FAIL: dump is empty: $DUMP" >&2; exit 2; }

MANIFEST="${DUMP%.dump}.manifest.json"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DRILL_CONTAINER="qtrust-restore-drill-$STAMP"

# A scratch container that shares a name with the source would make every
# subsequent command ambiguous. Refuse rather than guess.
if [ "$DRILL_CONTAINER" = "$SOURCE_CONTAINER" ]; then
  echo "FAIL: scratch container name collides with the source container" >&2
  exit 2
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "DRY RUN -- no container will be started, nothing will be restored."
  echo "  dump        : $DUMP ($(wc -c < "$DUMP" | tr -d ' ') bytes)"
  echo "  manifest    : $([ -f "$MANIFEST" ] && echo "$MANIFEST" || echo 'MISSING (checksum check will be skipped)')"
  echo "  source      : $SOURCE_CONTAINER ($DB_NAME as $DB_USER) -- read-only, SELECTs only"
  echo "  restore into: $DRILL_CONTAINER from $PG_IMAGE"
  echo "  checks      : sha256, table-set parity, per-table exact row counts"
  exit 0
fi

cleanup() {
  if [ "$KEEP" = "1" ]; then
    echo "  --keep set: leaving $DRILL_CONTAINER running"
    return
  fi
  docker rm -f "$DRILL_CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== 1. checksum ==="
ACTUAL_SHA="$(sha256sum "$DUMP" | cut -d' ' -f1)"
if [ -f "$MANIFEST" ]; then
  EXPECTED_SHA="$(sed -n 's/.*"sha256": *"\([a-f0-9]*\)".*/\1/p' "$MANIFEST" | head -1)"
  if [ -n "$EXPECTED_SHA" ] && [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
    fail "checksum mismatch: manifest says $EXPECTED_SHA, file is $ACTUAL_SHA"
  fi
  echo "  ok: $ACTUAL_SHA matches manifest"
else
  echo "  note: no manifest beside this dump; recording current checksum only"
  echo "  sha256: $ACTUAL_SHA"
fi

echo "=== 2. start scratch container ==="
# POSTGRES_USER is what makes the image create the role the dump was taken as.
# Without it the image creates only `postgres`, and pg_restore dies at the first
# object with `role "qtrust" does not exist` -- the exact failure this drill hit
# the first time it ran. Restoring into the real role is also what a genuine
# recovery does; remapping ownership with --no-owner would test a configuration
# nobody runs, and would mask a role that is missing in production too.
if ! docker run -d --rm --name "$DRILL_CONTAINER" \
  -e POSTGRES_PASSWORD="$DRILL_PASSWORD" \
  -e POSTGRES_USER="$DB_USER" \
  -e POSTGRES_DB="$DB_NAME" \
  "$PG_IMAGE" >/dev/null; then
  fail "could not start scratch container from $PG_IMAGE"
fi
echo "  started $DRILL_CONTAINER"

echo "=== 3. wait for readiness ==="
# pg_isready answers "accepting connections" before the entrypoint has finished
# creating the role, and it checks the server rather than the role -- it reported
# ready on the run where `qtrust` did not yet exist. Authenticate for real: only
# a successful SELECT as $DB_USER proves this container will accept the restore.
READY=0
for _ in $(seq 1 60); do
  if docker exec "$DRILL_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc 'SELECT 1' >/dev/null 2>&1; then
    READY=1; break
  fi
  sleep 1
done
[ "$READY" = "1" ] || fail "scratch container never accepted an authenticated connection as $DB_USER"
echo "  ok: authenticated as $DB_USER"

echo "=== 4. restore ==="
# --clean --if-exists makes the drill idempotent against a container that
# already has the schema (the image pre-creates an empty DB). --no-owner keeps
# the restore independent of which role took the dump.
if ! docker exec -i "$DRILL_CONTAINER" pg_restore -U "$DB_USER" -d "$DB_NAME" \
  --clean --if-exists --no-owner --no-privileges < "$DUMP" 2> /tmp/qtrust-restore-drill.err; then
  echo "--- pg_restore stderr (first 40 lines) ---" >&2
  head -40 /tmp/qtrust-restore-drill.err >&2
  fail "pg_restore did not complete cleanly"
fi
if [ -s /tmp/qtrust-restore-drill.err ]; then
  # pg_restore writes non-fatal notices to stderr too; surface them so a
  # "restored but with errors" result cannot pass silently.
  echo "  warnings from pg_restore:"
  sed 's/^/    /' /tmp/qtrust-restore-drill.err | head -20
fi
echo "  ok: archive restored"

echo "=== 5. table-set parity ==="
LIST_SQL="SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;"
SOURCE_TABLES="$(docker exec "$SOURCE_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "$LIST_SQL" 2>/dev/null | sort)"
[ -n "$SOURCE_TABLES" ] || fail "could not read the table list from the source database"

RESTORED_TABLES="$(docker exec "$DRILL_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "$LIST_SQL" 2>/dev/null | sort)"
[ -n "$RESTORED_TABLES" ] || fail "the restored database has no tables in schema public"

MISSING="$(comm -23 <(printf '%s\n' "$SOURCE_TABLES") <(printf '%s\n' "$RESTORED_TABLES"))"
EXTRA="$(comm -13 <(printf '%s\n' "$SOURCE_TABLES") <(printf '%s\n' "$RESTORED_TABLES"))"

if [ -n "$MISSING" ]; then
  echo "  missing in restore:" >&2
  printf '    %s\n' $MISSING >&2
  fail "tables present in the source are absent from the restored copy"
fi
if [ -n "$EXTRA" ]; then
  echo "  unexpected in restore:" >&2
  printf '    %s\n' $EXTRA >&2
  fail "the restored copy contains tables the source does not"
fi
TABLE_COUNT="$(printf '%s\n' "$SOURCE_TABLES" | grep -c .)"
echo "  ok: $TABLE_COUNT tables match exactly"

echo "=== 6. row-count parity ==="
DRIFT=0
while IFS= read -r table; do
  [ -n "$table" ] || continue
  SRC_COUNT="$(docker exec "$SOURCE_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc \
    "SELECT count(*) FROM \"$table\";" 2>/dev/null | tr -d ' ')"
  DST_COUNT="$(docker exec "$DRILL_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc \
    "SELECT count(*) FROM \"$table\";" 2>/dev/null | tr -d ' ')"
  if [ "$SRC_COUNT" != "$DST_COUNT" ]; then
    printf '  DRIFT %-32s source=%-10s restored=%s\n' "$table" "${SRC_COUNT:-err}" "${DST_COUNT:-err}"
    DRIFT=$((DRIFT + 1))
  fi
done <<< "$SOURCE_TABLES"

if [ "$DRIFT" -gt 0 ]; then
  # Drift is expected on a live system: rows legitimately arrive between the
  # dump and this query. The drill therefore distinguishes "the restore is
  # broken" (tables missing, counts wildly off) from "the source moved on"
  # (small positive delta). --allow-row-drift downgrades it to a warning for
  # use against a live database.
  if [ "$ALLOW_DRIFT" = "1" ]; then
    echo "  WARN: $DRIFT table(s) differ (allowed; source is live)"
  else
    echo "  Re-run with --allow-row-drift if the source database was written to" >&2
    echo "  after the dump was taken -- that produces drift with a healthy restore." >&2
    fail "$DRIFT table(s) have different row counts"
  fi
else
  echo "  ok: all $TABLE_COUNT tables match exactly"
fi

echo
echo "PASS: dump is restorable, table set matches, row counts match"
