#!/usr/bin/env python3
"""Check indexed component entry points and contract-sensitive configuration.

This is a structural guard, not a deployment or runtime test. Paths and
configuration are read from the Git index so untracked local files cannot
satisfy a missing tracked entry point.
"""
from __future__ import annotations

import json
from pathlib import Path, PurePosixPath
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "scripts/component-boundaries.json"
KINDS = {"app", "service", "library", "research", "integration", "infrastructure"}
POLICIES = {"external-root", "published-root", "import-root", "evidence-root", "relocated"}


def valid_path(value: str) -> bool:
    path = PurePosixPath(value)
    return (
        bool(value) and not path.is_absolute() and ".." not in path.parts
        and path.as_posix() == value and value != "." and "\\" not in value
    )


def validate(manifest: dict, tracked: set[str], read_text) -> list[str]:
    errors = []
    if manifest.get("schema") != 1:
        return ["Unsupported component manifest schema"]

    roots = set()
    ids = set()
    for component in manifest["components"]:
        cid, root = component["id"], component["root"]
        if cid in ids:
            errors.append(f"Duplicate component id: {cid}")
        ids.add(cid)
        if not valid_path(root):
            errors.append(f"Invalid component root: {root}")
            continue
        if any(root == p or root.startswith(p + "/") or p.startswith(root + "/") for p in roots):
            errors.append(f"Overlapping component root: {root}")
        roots.add(root)
        if component["kind"] not in KINDS or component["path_policy"] not in POLICIES:
            errors.append(f"Invalid kind or path policy: {cid}")
        if not component["reason"].strip() or not component["entrypoints"]:
            errors.append(f"Missing entrypoints or policy rationale: {cid}")
        for filename in component["entrypoints"]:
            if not valid_path(filename):
                errors.append(f"Invalid entrypoint: {cid}: {filename}")
            elif f"{root}/{filename}" not in tracked:
                errors.append(f"Missing tracked entrypoint: {root}/{filename}")

    for group, policy in manifest["managed_groups"].items():
        if not valid_path(group):
            errors.append(f"Invalid managed group: {group}")
            continue
        children = {path[len(group) + 1:].split("/", 1)[0]
                    for path in tracked if path.startswith(group + "/")}
        expected = set(policy["root_files"]) | {
            root[len(group) + 1:].split("/", 1)[0]
            for root in roots if root.startswith(group + "/")
        }
        if children != expected:
            errors.append(f"Managed group {group}: unexpected {sorted(children - expected)}, "
                          f"missing {sorted(expected - children)}")

    for retired in manifest["retired_roots"]:
        if not valid_path(retired):
            errors.append(f"Invalid retired root: {retired}")
        elif any(path == retired or path.startswith(retired + "/") for path in tracked):
            errors.append(f"Retired root reintroduced: {retired}")

    for file, required in manifest["required_config_lines"].items():
        if not valid_path(file) or file not in tracked:
            errors.append(f"Missing tracked integration configuration: {file}")
            continue
        lines = {line.strip() for line in read_text(file).splitlines()}
        for line in required:
            if line not in lines:
                errors.append(f"Integration reference missing in {file}: {line}")

    return errors


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def main() -> int:
    try:
        paths = git("ls-files", "--cached", "-z").decode("utf-8", errors="surrogateescape")
        tracked = set(paths.split("\0")) - {""}

        def read_text(path: str) -> str:
            return git("show", f":{path}").decode("utf-8")

        manifest = json.loads(read_text(MANIFEST))
        errors = validate(manifest, tracked, read_text)
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, TypeError) as exc:
        print(f"Unable to inspect component boundaries: {exc}", file=sys.stderr)
        return 1
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        print("Update the owning component and all affected integration paths together.", file=sys.stderr)
        return 1
    print(f"Component boundaries OK: {len(manifest['components'])} components, "
          f"{len(manifest['required_config_lines'])} integration configurations.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
