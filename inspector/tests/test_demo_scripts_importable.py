"""Every module the demo scripts import must exist in this package.

The demo scripts under ``hackathon/demo/`` are the commands the submission
tells a judge to run. They were added to the repository without the inspector
modules they import, so a fresh clone failed at import time while the same
scripts ran fine on the author's machine (where the modules existed as
uncommitted files). Nothing in CI noticed, because no test ever imported them.

This test is deliberately static: it reads the demo sources and resolves the
``qtrust_inspector`` names they use. Importing the scripts for real would
execute the demo.
"""

from __future__ import annotations

import ast
import importlib
from pathlib import Path

import pytest

DEMO_DIR = Path(__file__).resolve().parents[2] / "hackathon" / "demo"
PACKAGE = "qtrust_inspector"


def _demo_scripts() -> list[Path]:
    if not DEMO_DIR.is_dir():
        pytest.skip(f"demo directory not present: {DEMO_DIR}")
    return sorted(DEMO_DIR.glob("*.py"))


def _unresolved(script: Path) -> list[str]:
    """Return the ``qtrust_inspector`` names *script* uses that do not resolve.

    Every name passed to ``importlib`` here is read from a checked-in demo file
    and filtered to the ``qtrust_inspector`` package first, so the dynamic
    imports below cannot reach outside the repository's own code.
    """
    tree = ast.parse(script.read_text(encoding="utf-8"), filename=str(script))
    problems: list[str] = []

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == PACKAGE or alias.name.startswith(f"{PACKAGE}."):
                    try:
                        importlib.import_module(alias.name)  # nosemgrep: python.lang.security.audit.non-literal-import.non-literal-import
                    except ImportError:
                        problems.append(alias.name)
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if module != PACKAGE and not module.startswith(f"{PACKAGE}."):
                continue
            try:
                package = importlib.import_module(module)  # nosemgrep: python.lang.security.audit.non-literal-import.non-literal-import
            except ImportError:
                problems.append(module)
                continue
            # ``from qtrust_inspector import pqc`` names a submodule;
            # ``from qtrust_inspector.models import AssetFinding`` names a symbol.
            for alias in node.names:
                if hasattr(package, alias.name):
                    continue
                try:
                    importlib.import_module(f"{module}.{alias.name}")  # nosemgrep: python.lang.security.audit.non-literal-import.non-literal-import
                except ImportError:
                    problems.append(f"{module}.{alias.name}")

    return sorted(set(problems))


@pytest.mark.parametrize("script", _demo_scripts(), ids=lambda p: p.name)
def test_demo_script_imports_resolve(script: Path) -> None:
    problems = _unresolved(script)
    assert not problems, (
        f"{script.name} uses names that do not exist in the repository: "
        f"{', '.join(problems)}"
    )


def test_demo_directory_has_scripts() -> None:
    assert _demo_scripts(), f"no demo scripts found in {DEMO_DIR}"
