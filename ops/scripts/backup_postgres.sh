#!/usr/bin/env bash
# Q-Trust Postgres backup. Run from the repo root.
#
# Takes a custom-format logical dump of the Q-Trust read model, proves the
# archive is restorable, records a SHA-256 beside it, and prunes dumps past the
# retention window. This automates the manual cron in
# docs/runbook/backup-restore.md; that document remains the operator reference.
#
# The dump is NOT the source of truth. On-chain events are. A lost database is
# an availability incident, not a data-integrity one -- every row is re-derivable
# by replaying the chain. This script exists to make availability recovery fast
# and verifiable, not to protect records that would otherwise be lost.
#
# Usage:
#   scripts/backup_postgres.sh                     # dump + verify + prune
#   scripts/backup_postgres.sh --dry-run           # print the plan, change nothing
#   scripts/backup_postgres.sh --out DIR           # override destination
#   scripts/backup_postgres.sh --retention-days N  # override retention (default 30)
#   scripts/backup_postgres.sh --no-prune          # keep every dump
#
# Exit codes: 0 success, 1 a check failed, 2 bad usage or missing prerequisite.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${QTRUST_BACKUP_DIR:-$ROOT/backups}"
RETENTION_DAYS="${QTRUST_BACKUP_RETENTION_DAYS:-30}"
CONTAINER="${QTRUST_PG_CONTAINER:-qtrust-postgres}"
DB_USER="${POSTGRES_USER:-qtrust}"
DB_NAME="${POSTGRES_DB:-qtrust}"
DRY_RUN=0
PRUNE=1

# The usage block is delimited by markers rather than line numbers. A hardcoded
# range breaks silently every time the header is edited, and did: `sed -n
# '3,22p'` was one line too wide and printed `set -uo pipefail` as if it were
# help text.
usage() {
  sed -n '/^# Usage:/,/^# Exit codes:/p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --no-prune) PRUNE=0 ;;
    --out)
      [ $# -ge 2 ] || { echo "FAIL: --out needs a directory" >&2; exit 2; }
      OUT_DIR="$2"; shift ;;
    --retention-days)
      [ $# -ge 2 ] || { echo "FAIL: --retention-days needs a number" >&2; exit 2; }
      RETENTION_DAYS="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "FAIL: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

case "$RETENTION_DAYS" in
  ''|*[!0-9]*) echo "FAIL: --retention-days must be a non-negative integer" >&2; exit 2 ;;
esac

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP="$OUT_DIR/qtrust-$STAMP.dump"
MANIFEST="$OUT_DIR/qtrust-$STAMP.manifest.json"

if [ "$DRY_RUN" = "1" ]; then
  echo "DRY RUN -- nothing will be written."
  echo "  container  : $CONTAINER"
  echo "  database   : $DB_NAME (user $DB_USER)"
  echo "  destination: $DUMP"
  echo "  retention  : $RETENTION_DAYS days$([ "$PRUNE" = "1" ] || echo ' (pruning disabled)')"
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "FAIL: docker is not on PATH" >&2
  exit 2
fi

if ! docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true; then
  echo "FAIL: container '$CONTAINER' is not running." >&2
  echo "      Start the stack first: docker compose up -d postgres" >&2
  exit 2
fi

mkdir -p "$OUT_DIR" || { echo "FAIL: cannot create $OUT_DIR" >&2; exit 2; }

# -Fc is the custom format: compressed, version-portable, selectively
# restorable, and listable without a live server -- which is how the check
# below confirms the archive is readable before blessing it.
echo "Dumping $DB_NAME from $CONTAINER -> $DUMP"
if ! docker exec "$CONTAINER" pg_dump -U "$DB_USER" -Fc -d "$DB_NAME" > "$DUMP"; then
  echo "FAIL: pg_dump failed; discarding partial file" >&2
  rm -f "$DUMP"
  exit 1
fi

if [ ! -s "$DUMP" ]; then
  echo "FAIL: dump file is empty" >&2
  rm -f "$DUMP"
  exit 1
fi

# A dump that cannot be listed is a dump that cannot be restored. Check now,
# while the operator is watching, rather than during an incident.
if ! docker exec -i "$CONTAINER" pg_restore -l > /dev/null < "$DUMP"; then
  echo "FAIL: pg_restore cannot read the archive -- dump is unusable" >&2
  exit 1
fi

SIZE_BYTES="$(wc -c < "$DUMP" | tr -d ' ')"
CHECKSUM="$(sha256sum "$DUMP" | cut -d' ' -f1)"

# Written only after the checksum, so no manifest ever exists for a dump that
# failed verification. A restore drill uses this to prove it restored the
# artefact that was taken rather than a truncated or substituted file.
TABLES="$(docker exec "$CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';" 2>/dev/null)"
SERVER_VERSION="$(docker exec "$CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "SHOW server_version;" 2>/dev/null)"

cat > "$MANIFEST" <<JSON
{
  "database": "$DB_NAME",
  "user": "$DB_USER",
  "container": "$CONTAINER",
  "taken_at_utc": "$STAMP",
  "format": "pg_dump -Fc",
  "size_bytes": ${SIZE_BYTES:-0},
  "sha256": "$CHECKSUM",
  "public_table_count": ${TABLES:-0},
  "server_version": "${SERVER_VERSION:-unknown}",
  "dump_file": "$(basename "$DUMP")"
}
JSON

echo "  size     : $SIZE_BYTES bytes"
echo "  sha256   : $CHECKSUM"
echo "  tables   : ${TABLES:-unknown}"
echo "  manifest : $MANIFEST"

if [ "$PRUNE" = "1" ]; then
  # -mtime applies to whole days, so a same-day dump survives even with
  # --retention-days 0. Each dump is pruned with its manifest: an orphaned
  # manifest describes a file that no longer exists and would mislead a drill.
  PRUNED=0
  while IFS= read -r stale; do
    [ -n "$stale" ] || continue
    echo "  pruning  : $(basename "$stale")"
    rm -f "$stale" "${stale%.dump}.manifest.json"
    PRUNED=$((PRUNED + 1))
  done < <(find "$OUT_DIR" -maxdepth 1 -name 'qtrust-*.dump' -type f -mtime "+$RETENTION_DAYS" 2>/dev/null)
  if [ "$PRUNED" -eq 0 ]; then
    echo "  pruning  : nothing older than $RETENTION_DAYS days"
  fi
fi

echo "PASS: backup written and verified readable"
