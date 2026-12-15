"""`__version__` must not drift from the packaged version.

Behaviour and module under test: `qtrust_inspector.__version__` (installed
metadata, with a literal fallback for an uninstalled source checkout) against
`inspector/pyproject.toml`, and the SDK's fallback literal in
`sdk/qtrust/__init__.py` against `sdk/pyproject.toml`. Both literals read
1.1.0 while the packages were at 2.2.x / 2.3.0 (found 2026-12-13).

The SDK is checked from source rather than imported: from the repository root
`import qtrust` resolves to the ML package `qtrust/`, not `sdk/qtrust`.

Existing tests for it: none.

Instruction (verbatim): "TELL IS MY PROJECT 100% STARTUP READY OR NOT AND WHAT
FURTHER IMPLEMENTATIONS DOES IT NEED and then implement everything and then stop".
"""
import re
import tomllib
from pathlib import Path

import qtrust_inspector

ROOT = Path(__file__).resolve().parents[2]
FALLBACK = re.compile(r'except PackageNotFoundError:\n\s+__version__ = "([^"]+)"')


def _packaged_version(pyproject):
    with open(ROOT / pyproject, "rb") as f:
        return tomllib.load(f)["project"]["version"]


def _fallback_literal(init_file):
    match = FALLBACK.search((ROOT / init_file).read_text(encoding="utf-8"))
    assert match, f"no fallback __version__ literal in {init_file}"
    return match.group(1)


def test_inspector_fallback_literal_matches_pyproject():
    assert _fallback_literal("inspector/qtrust_inspector/__init__.py") == _packaged_version("inspector/pyproject.toml")


def test_sdk_fallback_literal_matches_pyproject():
    assert _fallback_literal("sdk/qtrust/__init__.py") == _packaged_version("sdk/pyproject.toml")


def test_inspector_runtime_version_matches_pyproject():
    assert qtrust_inspector.__version__ == _packaged_version("inspector/pyproject.toml")
