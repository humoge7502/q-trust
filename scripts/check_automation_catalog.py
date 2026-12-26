#!/usr/bin/env python3
"""Check indexed automation ownership and show literal caller references.

References are a discovery aid, not a complete call graph: dynamic commands
and external consumers cannot be inferred from a repository text search.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path, PurePosixPath
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
CATALOG = "scripts/automation-catalog.json"


def valid_path(value: str) -> bool:
    path = PurePosixPath(value)
    return (bool(value) and not path.is_absolute() and ".." not in path.parts
            and path.as_posix() == value and value != "." and "\\" not in value)


def expected_shim(target: str) -> str:
    """The only allowed legacy shim bodies; actual behavior lives at target."""
    if target.endswith(".py"):
        return (
            '#!/usr/bin/env python3\n'
            f'"""Compatibility entry point; implementation: {target}."""\n\n'
            'if __package__ == "scripts":\n    from ._forward import forward\n'
            'else:\n    import sys\n    from pathlib import Path\n'
            '    sys.path.insert(0, str(Path(__file__).resolve().parent))\n'
            '    from _forward import forward\n\n'
            f'forward(globals(), "{target}")\n'
        )
    if target.endswith(".sh"):
        return (
            '#!/usr/bin/env bash\n'
            f'# Compatibility entry point; implementation: {target}.\n'
            'set -euo pipefail\n'
            'ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"\n'
            f'exec bash "$ROOT/{target}" "$@"\n'
        )
    raise ValueError(f"Unsupported forwarding target: {target}")


def validate(catalog: dict, tracked: dict[str, str], read_text) -> list[str]:
    if catalog.get("schema") != 1:
        return ["Unsupported automation catalog schema"]
    errors = []
    seen = set()
    implementations = set()
    for entry in catalog["entries"]:
        legacy, target = entry["entrypoint"], entry["implementation"]
        if not valid_path(legacy) or not valid_path(target) or not legacy.startswith("scripts/"):
            errors.append(f"Invalid catalog path: {legacy} -> {target}")
            continue
        if legacy in seen:
            errors.append(f"Duplicate entrypoint: {legacy}")
        seen.add(legacy)
        if target in implementations:
            errors.append(f"Duplicate implementation: {target}")
        implementations.add(target)
        if not entry["owner"].strip() or not entry["lifecycle"].strip():
            errors.append(f"Missing owner/lifecycle: {legacy}")
        for path in {legacy, target}:
            if tracked.get(path) not in {"100644", "100755"}:
                errors.append(f"Missing tracked regular file: {path}")
        if legacy == target:
            continue
        if not target.startswith(entry["owner"] + "/scripts/"):
            errors.append(f"Implementation outside owner: {target}")
        if PurePosixPath(legacy).suffix != PurePosixPath(target).suffix:
            errors.append(f"Entrypoint and implementation types differ: {legacy}")
        if legacy.endswith(".sh") and (tracked.get(legacy) != "100755" or tracked.get(target) != "100755"):
            errors.append(f"Shell entrypoint/implementation must be executable: {legacy}")
        if legacy in tracked and read_text(legacy) != expected_shim(target):
            errors.append(f"Compatibility shim changed: {legacy}")
    return errors


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def indexed_paths() -> dict[str, str]:
    result = {}
    for record in git("ls-files", "--stage", "-z").split(b"\0"):
        if not record:
            continue
        metadata, path = record.split(b"\t", 1)
        mode, _, stage = metadata.decode("ascii").split()
        if stage != "0":
            raise ValueError("Unmerged Git index")
        result[path.decode("utf-8", errors="surrogateescape")] = mode
    return result


def references(path: str, target: str) -> list[str]:
    args = ["git", "grep", "--cached", "-I", "-l", "-z", "-F", "-e", path]
    if path != target:
        args.extend(["-e", target])
    args.extend(["--", ".", f":!{CATALOG}", ":!scripts/README.md", f":!{path}"])
    if target != path:
        args.append(f":!{target}")
    result = subprocess.run(args, cwd=ROOT, capture_output=True)
    if result.returncode not in (0, 1):
        raise RuntimeError(f"git grep failed for {path}")
    return [p.decode("utf-8", errors="surrogateescape") for p in result.stdout.split(b"\0") if p]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--references", action="store_true",
                        help="print the current indexed literal callers as JSON")
    args = parser.parse_args()
    try:
        tracked = indexed_paths()

        def read_text(path: str) -> str:
            return git("show", f":{path}").decode("utf-8")

        catalog = json.loads(read_text(CATALOG))
        errors = validate(catalog, tracked, read_text)
        if errors:
            print("\n".join(errors), file=sys.stderr)
            return 1
        entries = catalog["entries"]
        extra = sorted(path for path in tracked if path.startswith("scripts/")
                       and path.count("/") == 1 and path not in {e["entrypoint"] for e in entries})
        # This is informational to allow independent PRs that add cross-cutting
        # scripts to merge in either order. Existing tracked mappings are strict.
        if extra:
            print(f"Uncatalogued root entries (review ownership): {', '.join(extra)}", file=sys.stderr)
        if args.references:
            print(json.dumps([dict(e, references=references(e["entrypoint"], e["implementation"]))
                              for e in entries], indent=2))
        else:
            print(f"Automation catalog OK: {len(entries)} entries, "
                  f"{sum(e['entrypoint'] != e['implementation'] for e in entries)} relocated implementations.")
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"Unable to inspect automation catalog: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
