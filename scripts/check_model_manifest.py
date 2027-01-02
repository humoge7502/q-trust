#!/usr/bin/env python3
"""Require the model checksum manifest to cover every tracked .pt file."""

import os
from pathlib import Path
import re
import subprocess
import sys

ENTRY = re.compile(r"([0-9a-fA-F]{64}) [ *](.+)")
ESCAPES = {"\\": "\\", "n": "\n", "r": "\r"}


def parse_entry_path(line: str) -> str | None:
    """Return the checkpoint path in a checksum record, or None if malformed."""
    escaped = line.startswith("\\")
    if escaped:
        line = line[1:]
    match = ENTRY.fullmatch(line)
    if not match:
        return None
    path = match.group(2)
    if not escaped:
        # Ordinary records have no escapes; GNU prefixes escaped records with
        # a backslash before the digest.
        return None if "\\" in path else path
    decoded: list[str] = []
    index = 0
    while index < len(path):
        char = path[index]
        if char != "\\":
            decoded.append(char)
            index += 1
            continue
        if index + 1 >= len(path) or path[index + 1] not in ESCAPES:
            return None
        decoded.append(ESCAPES[path[index + 1]])
        index += 2
    return "".join(decoded)


def check_manifest(root: Path) -> list[str]:
    """Return coverage and format errors; sha256sum checks the actual bytes."""
    tracked = subprocess.run(
        ["git", "ls-files", "--cached", "-z"], cwd=root,
        check=True, stdout=subprocess.PIPE,
    ).stdout
    paths = {os.fsdecode(p) for p in tracked.split(b"\0") if p}
    models = {p for p in paths if p.endswith(".pt")}
    errors: list[str] = []
    if "models.sha256" not in paths:
        errors.append("models.sha256 must be tracked by Git")
    if not models:
        errors.append("no tracked .pt checkpoints found")
    try:
        # Decode manually and split only on LF: str.splitlines() would also
        # split on U+2028, which GNU sha256sum writes literally in filenames.
        text = (root / "models.sha256").read_bytes().decode("utf-8")
    except (OSError, UnicodeError) as exc:
        return errors + [f"cannot read models.sha256: {exc}"]

    entries: set[str] = set()
    for number, line in enumerate(text.split("\n"), 1):
        if line.endswith("\r"):
            line = line[:-1]
        if not line or line.startswith("#"):
            continue
        path = parse_entry_path(line)
        if path is None:
            errors.append(f"models.sha256:{number}: invalid checksum entry")
            continue
        if path in entries:
            errors.append(f"models.sha256:{number}: duplicate entry {path!r}")
        entries.add(path)

    for path in sorted(models - entries):
        errors.append(f"tracked checkpoint missing from manifest: {path!r}")
    for path in sorted(entries - models):
        errors.append(f"manifest entry is not a tracked checkpoint: {path!r}")
    for path in sorted(models):
        file = root / path
        if file.is_symlink() or not file.is_file():
            errors.append(f"checkpoint must be a regular file: {path!r}")
    return errors


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    try:
        errors = check_manifest(root)
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"Cannot inspect tracked checkpoints: {exc}", file=sys.stderr)
        return 1
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        return 1
    print("Model manifest covers exactly the tracked checkpoints.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
