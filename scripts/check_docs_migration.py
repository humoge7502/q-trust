"""Validate and assemble the non-deploying Phase 3 Pages candidate.

MkDocs remains the production source. This candidate keeps the complete
legacy build byte-for-byte and mounts VitePress under /q-trust/next/.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]


def nav_pages(value):
    """Yield all Markdown paths in a MkDocs nav tree."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from nav_pages(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from nav_pages(item)
    else:
        raise ValueError(f"Unexpected nav entry: {value!r}")


def validate_reference(root: Path, next_site: Path) -> int:
    nav = yaml.safe_load((root / "mkdocs.yml").read_text(encoding="utf-8"))["nav"]
    expected = set(nav_pages(nav)) - {"index.md"}  # legacy homepage stays at /
    manifest = json.loads((root / "docs-v2/reference-pages.json").read_text(encoding="utf-8"))
    paths = [item["path"] for section in manifest for item in section["items"]]
    if len(paths) != len(set(paths)):
        raise ValueError("Duplicate reference page in manifest")
    missing = expected - set(paths)
    if missing:
        raise ValueError(f"Missing MkDocs nav pages: {sorted(missing)}")
    for path in paths:
        if Path(path).is_absolute() or ".." in Path(path).parts or not path.endswith(".md"):
            raise ValueError(f"Invalid reference path: {path}")
        original = root / "docs" / path
        generated = root / "docs-v2/reference" / path
        if original.read_bytes() != generated.read_bytes():
            raise ValueError(f"Generated source differs from canonical source: {path}")
        rendered = next_site / "reference" / Path(path).with_suffix(".html")
        if not rendered.is_file():
            raise ValueError(f"Missing VitePress page: {rendered}")
    case_study = "case-studies/demo_cbom_example_com.json"
    if (root / "docs" / case_study).read_bytes() != (
        next_site / "reference" / case_study
    ).read_bytes():
        raise ValueError("Case study data differs from canonical source")
    return len(paths)


def files_in(directory: Path) -> set[Path]:
    return {path.relative_to(directory) for path in directory.rglob("*") if path.is_file()}


def assemble(legacy: Path, next_site: Path, output: Path) -> tuple[int, int]:
    """Create fresh output; never overwrite either build or any legacy URL."""
    for site in (legacy, next_site):
        if not (site / "index.html").is_file():
            raise ValueError(f"Missing site homepage: {site}")
    legacy, next_site, output = (p.resolve() for p in (legacy, next_site, output))
    if output.exists() or any(output.is_relative_to(site) for site in (legacy, next_site)):
        raise ValueError("Candidate output must be a new directory outside the input builds")
    if (legacy / "next").exists():
        raise ValueError("Legacy site already owns /next/; refusing route collision")
    # VitePress assets must use the intended Pages mount, not the root site.
    if '/q-trust/next/assets/' not in (next_site / "index.html").read_text(encoding="utf-8"):
        raise ValueError("VitePress was not built for /q-trust/next/")
    original_files = files_in(legacy)
    shutil.copytree(legacy, output)
    shutil.copytree(next_site, output / "next")
    for path in original_files:
        if (legacy / path).read_bytes() != (output / path).read_bytes():
            raise ValueError(f"Existing legacy URL changed: {path}")
    next_files = files_in(next_site)
    for path in next_files:
        if (next_site / path).read_bytes() != (output / "next" / path).read_bytes():
            raise ValueError(f"VitePress output changed: {path}")
    return len(original_files), len(next_files)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy", type=Path, required=True)
    parser.add_argument("--vitepress", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    count = validate_reference(ROOT, args.vitepress)
    legacy_count, next_count = assemble(args.legacy, args.vitepress, args.output)
    print(f"Validated {count} canonical reference pages; preserved {legacy_count} legacy files "
          f"and mounted {next_count} VitePress files under /next/.")


if __name__ == "__main__":
    main()
