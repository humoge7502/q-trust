#!/usr/bin/env python3
"""Inventory and validate large Git-index blobs without reading their payloads."""

import argparse
from collections import defaultdict
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "scripts" / "large-artifacts.json"
THRESHOLD_BYTES = 1024 * 1024
CATEGORIES = {
    "packaged-model",
    "deployed-media",
    "benchmark-corpus",
    "validation-vectors",
    "approved-other",
}


def classify(path: str) -> str:
    if path.startswith(("backend/assets/planner/", "planner-service/lib/")):
        return "packaged-model"
    if path.startswith("frontend/public/media/"):
        return "deployed-media"
    if path.startswith("benchmarks/external/"):
        return "benchmark-corpus"
    if path.startswith("inspector/data/acvp/"):
        return "validation-vectors"
    return "needs-review"


def indexed_blobs(index: bytes) -> dict[str, str]:
    """Parse NUL-delimited Git index records; skip submodule gitlinks."""
    blobs = {}
    for record in index.split(b"\0"):
        if not record:
            continue
        metadata, raw_path = record.split(b"\t", 1)
        mode, oid, stage = metadata.decode("ascii").split()
        if stage != "0":
            raise ValueError("unmerged index entries; resolve conflicts first")
        if mode == "160000":
            continue
        path = raw_path.decode("utf-8", errors="surrogateescape")
        blobs[path] = oid
    return blobs


def object_sizes(output: bytes, requested: set[str]) -> dict[str, int]:
    sizes = {}
    for line in output.decode("ascii").splitlines():
        fields = line.split()
        if len(fields) != 3 or fields[1] != "blob":
            raise ValueError(f"missing or non-blob index object: {line!r}")
        oid, _, size = fields
        sizes[oid] = int(size)
    if set(sizes) != requested:
        raise ValueError("Git did not return every requested blob")
    return sizes


def collect(root: Path) -> tuple[dict, int, dict]:
    blobs = indexed_blobs(
        subprocess.check_output(["git", "ls-files", "--stage", "-z"], cwd=root)
    )
    oids = set(blobs.values())
    response = subprocess.check_output(
        ["git", "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
        input="".join(f"{oid}\n" for oid in sorted(oids)).encode("ascii"),
        cwd=root,
    )
    sizes = object_sizes(response, oids)
    inventory = {}
    duplicates = defaultdict(list)
    for path, oid in sorted(blobs.items()):
        size = sizes[oid]
        if size >= THRESHOLD_BYTES:
            inventory[path] = {"bytes": size, "git_blob": oid, "category": classify(path)}
            duplicates[oid].append(path)
    return inventory, sum(sizes[oid] for oid in blobs.values()), {
        oid: paths for oid, paths in duplicates.items() if len(paths) > 1
    }


def unique_keys(pairs: list[tuple]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate manifest key: {key!r}")
        result[key] = value
    return result


def validate_manifest(manifest: dict, actual: dict) -> list[str]:
    if not isinstance(manifest, dict) or set(manifest) != {"threshold_bytes", "files"}:
        raise ValueError("invalid artifact manifest schema")
    if manifest["threshold_bytes"] != THRESHOLD_BYTES:
        raise ValueError("unexpected artifact threshold")
    expected = manifest["files"]
    if not isinstance(expected, dict):
        raise ValueError("manifest files must be an object keyed by path")
    problems = []
    for path, entry in expected.items():
        if (
            not isinstance(entry, dict)
            or set(entry) != {"bytes", "git_blob", "category"}
            or not isinstance(entry["bytes"], int)
            or entry["bytes"] < THRESHOLD_BYTES
            or not isinstance(entry["git_blob"], str)
            or entry["category"] not in CATEGORIES
        ):
            problems.append(f"Invalid inventory entry: {path!r}")
    for path in sorted(actual.keys() - expected.keys()):
        problems.append(f"Unapproved large artifact: {path!r} ({actual[path]['bytes']} bytes)")
    for path in sorted(expected.keys() - actual.keys()):
        problems.append(f"Remove obsolete inventory entry: {path!r}")
    for path in sorted(actual.keys() & expected.keys()):
        entry = expected[path]
        if isinstance(entry, dict) and any(
            entry.get(key) != actual[path][key] for key in ("bytes", "git_blob")
        ):
            problems.append(f"Changed large artifact requires review: {path!r}")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--inventory", action="store_true",
        help="Print a candidate inventory; review categories and changes before committing.",
    )
    args = parser.parse_args()
    try:
        actual, total, duplicates = collect(ROOT)
        if args.inventory:
            print(json.dumps({"threshold_bytes": THRESHOLD_BYTES, "files": actual}, indent=2))
            return 0
        manifest = json.loads(MANIFEST.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
        problems = validate_manifest(manifest, actual)
    except (OSError, subprocess.CalledProcessError, ValueError, TypeError) as exc:
        print(f"Unable to validate large artifacts: {exc}", file=sys.stderr)
        return 1
    if problems:
        print("\n".join(problems), file=sys.stderr)
        print("Review artifact provenance, necessity and inventory changes.", file=sys.stderr)
        return 1
    print(f"Artifact inventory OK: {len(actual)} large files; {total / 2**20:.2f} MiB tracked.")
    for paths in duplicates.values():
        print("Retained large duplicate (review before moving): " + ", ".join(paths))
    return 0


if __name__ == "__main__":
    sys.exit(main())
