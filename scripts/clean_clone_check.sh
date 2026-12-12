#!/usr/bin/env bash
# Clean-clone reproduction check.
#
# Phase 1 gate: "three unfamiliar engineers reproduce the core workflow."
# This script is what they run. It exports a pristine tree (no .venv, no
# node_modules, no build output), installs only what the demo needs, and runs
# the three demo stages. If a module was never committed, this fails — which is
# exactly the defect class it exists to catch.
#
#   bash scripts/clean_clone_check.sh                      # check the working tree
#   bash scripts/clean_clone_check.sh /path/to/q-trust-push --ref main
#   bash scripts/clean_clone_check.sh . --keep             # keep the temp dir
#
# Exit 0 only when all three stages run and produce their artifacts.

set -uo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REF=""
KEEP=0
PYTHON_BIN="${PYTHON:-python}"

while [ $# -gt 0 ]; do
  case "$1" in
    --ref) REF="${2:-}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) SRC="$(cd "$1" && pwd)"; shift ;;
  esac
done

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\033[31mFAIL\033[0m %s\n' "$*"; FAILED=1; }
ok() { printf '\033[32mPASS\033[0m %s\n' "$*"; }
FAILED=0

TMP="$(mktemp -d 2>/dev/null || mktemp -d -t qtrustclone)"
cleanup() {
  if [ "$KEEP" -eq 1 ]; then
    echo "kept export at $TMP/checkout"
  else
    rm -rf "$TMP"
  fi
}
trap cleanup EXIT

say "1/5 Export a pristine tree from $SRC${REF:+ @$REF}"
mkdir -p "$TMP/checkout"
if [ -n "$REF" ] || [ -d "$SRC/.git" ]; then
  REFARG="${REF:-HEAD}"
  if git -C "$SRC" archive "$REFARG" 2>/dev/null | tar -x -C "$TMP/checkout"; then
    ok "git archive $REFARG"
  else
    fail "git archive $REFARG failed"
    exit 1
  fi
else
  ( cd "$SRC" && tar --exclude=.git --exclude=.venv --exclude=node_modules \
      --exclude=__pycache__ --exclude=.next --exclude=out --exclude='*.egg-info' \
      -cf - . ) | tar -x -C "$TMP/checkout"
  ok "copied working tree (no .git)"
fi

cd "$TMP/checkout/hackathon/demo" || { fail "hackathon/demo missing from the export"; exit 1; }
rm -rf out

say "2/5 Create an isolated virtual environment"
if ! "$PYTHON_BIN" -m venv "$TMP/venv"; then
  fail "could not create a virtual environment with $PYTHON_BIN"
  exit 1
fi
if [ -x "$TMP/venv/bin/python" ]; then VPY="$TMP/venv/bin/python"; else VPY="$TMP/venv/Scripts/python.exe"; fi
# `inspector[pqc]` as a bare path is rejected by pip, so the extra is
# installed as its own requirement: pqcrypto (PQClean wheels) for run_pqc.py.
if "$VPY" -m pip install --quiet --disable-pip-version-check \
     "$TMP/checkout/inspector" "$TMP/checkout/sdk" pqcrypto; then
  ok "installed inspector + sdk (+ pqcrypto) and their declared dependencies"
else
  fail "dependency install failed"
  echo "    If pip tried to compile cryptography from source, the interpreter is probably 32-bit"
  echo "    (no prebuilt wheels). Re-run with a 64-bit interpreter: PYTHON=/path/to/python bash $0 ..."
fi

export PYTHONPATH="$TMP/checkout/inspector:$TMP/checkout/sdk"
export PYTHONIOENCODING=utf-8

say "3/5 build_estate.py"
if "$VPY" build_estate.py; then ok "estate built"; else fail "build_estate.py exited non-zero"; fi
[ -d estate ] && ok "estate/ created" || fail "estate/ was not created"

say "4/5 run_demo.py"
DEMO_LOG="$TMP/demo.log"
if "$VPY" run_demo.py 2>&1 | tee "$DEMO_LOG"; then ok "discovery, scoring and sealed bundle ran"; else fail "run_demo.py exited non-zero"; fi

say "5/5 run_pqc.py"
PQC_LOG="$TMP/pqc.log"
if "$VPY" run_pqc.py 2>&1 | tee "$PQC_LOG"; then ok "PQC measurement, passport and tamper test ran"; else fail "run_pqc.py exited non-zero"; fi

if grep -qi "bundle valid = False\|bundle valid: False\|INVALID" "$PQC_LOG" "$DEMO_LOG" 2>/dev/null; then
  ok "tamper test detected the modified bundle"
else
  echo "NOTE: could not confirm the tamper-detection line in the output — read the log."
fi

for artifact in cbom.json bundle.json pqc-transition.json passport.json; do
  if [ -s "out/$artifact" ]; then
    ok "out/$artifact present"
  else
    fail "out/$artifact missing or empty"
  fi
done

say "Result"
if [ "$FAILED" -eq 0 ]; then
  echo "Clean-clone reproduction: PASS — an unfamiliar engineer can run the core workflow."
  exit 0
fi
echo "Clean-clone reproduction: FAIL — fix the failure above before claiming reproducibility."
exit 1
