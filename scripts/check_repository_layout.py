#!/usr/bin/env python3
"""Reject unapproved tracked top-level files and directories."""

from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "scripts" / "repository-root-layout.txt"


def root_entries(paths: bytes) -> set[str]:
    """Use Git's NUL-delimited paths; ignore untracked local files."""
    result = set()
    for raw in paths.split(b"\0"):
        if raw:
            top, sep, _ = raw.decode("utf-8", errors="surrogateescape").partition("/")
            result.add(top + sep)
    return result


def allowed_entries(text: str) -> set[str]:
    return {
        line.strip()
        for line in text.splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    }


def main() -> int:
    try:
        paths = subprocess.check_output(
            ["git", "ls-files", "--cached", "-z"], cwd=ROOT
        )
        tracked = root_entries(paths)
        allowed = allowed_entries(MANIFEST.read_text(encoding="utf-8"))
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"Unable to inspect repository layout: {exc}", file=sys.stderr)
        return 1

    unexpected = tracked - allowed
    stale = allowed - tracked
    if unexpected or stale:
        for entry in sorted(unexpected):
            print(f"Unapproved root entry: {entry!r}", file=sys.stderr)
        for entry in sorted(stale):
            print(f"Remove obsolete root allowance: {entry!r}", file=sys.stderr)
        print(
            "Place new work in the owning directory or update "
            "scripts/repository-root-layout.txt with a reviewed justification.",
            file=sys.stderr,
        )
        return 1

    print(f"Repository layout OK: {len(tracked)} approved tracked root entries.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
