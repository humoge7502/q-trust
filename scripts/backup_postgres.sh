#!/usr/bin/env bash
# Compatibility entry point; implementation: ops/scripts/backup_postgres.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec bash "$ROOT/ops/scripts/backup_postgres.sh" "$@"
