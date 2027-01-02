#!/usr/bin/env bash
# Verify the tracked .pt checkpoints and their complete checksum manifest.
# Usage: scripts/verify_models.sh [--update]
set -euo pipefail
cd "$(dirname "$0")/.."

MANIFEST="models.sha256"

if [[ "${1:-}" == "--update" ]]; then
    # Write atomically so a failed generation cannot truncate the old manifest.
    tmp=$(mktemp "${MANIFEST}.tmp.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    git ls-files -z -- '*.pt' | xargs -0 -r sha256sum -- > "$tmp"
    if [[ ! -s "$tmp" ]]; then
        echo "ERROR: no tracked checkpoints found" >&2
        exit 1
    fi
    mv "$tmp" "$MANIFEST"
    echo "Regenerated $MANIFEST"
    exit 0
fi

# Checking only the listed hashes misses newly tracked checkpoints.
python3 scripts/check_model_manifest.py
sha256sum --check --quiet "$MANIFEST"
echo "OK: all tracked model checkpoints match $MANIFEST"
