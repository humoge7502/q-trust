"""Keep published script entry points while implementations move to owners."""
from __future__ import annotations

import importlib.util
from pathlib import Path
import runpy
import sys


def forward(module_name: str, legacy_file: str, implementation: str) -> None:
    """Run the fixed, repository-relative target with the current interpreter.

    Direct execution keeps the working directory, environment, Python flags,
    argument values and exit status. Normal imports retain a real module
    under the original name (needed for existing script-to-script callers).
    No subprocess, shell interpolation or model/data initialization is added.
    """
    root = Path(legacy_file).resolve().parent.parent
    target = (root / implementation).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise RuntimeError(f"Missing or invalid script implementation: {implementation}")

    # Match Python's direct-script lookup order, with legacy shared helpers
    # still available. The canonical directory must win over root shims.
    sys.path.insert(0, str(target.parent))
    if module_name == "__main__":
        runpy.run_path(str(target), run_name="__main__")
        return

    spec = importlib.util.spec_from_file_location(module_name, target)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load {implementation}")
    previous = sys.modules.get(module_name)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        if previous is None:
            sys.modules.pop(module_name, None)
        else:
            sys.modules[module_name] = previous
        raise
