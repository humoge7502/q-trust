"""Keep published script entry points while implementations move to owners."""
from __future__ import annotations

import importlib.util
from pathlib import Path
import runpy
import sys


class _NamespaceModule:
    """A module-like view whose ``__dict__`` is the caller's namespace."""

    def __init__(self, namespace: dict) -> None:
        self.__dict__ = namespace


def forward(namespace: dict, implementation: str) -> None:
    """Run the fixed, repository-relative target with the current interpreter.

    Direct execution preserves CLI behavior. Imports execute in the caller's
    original module namespace, including modules created via
    spec_from_file_location/module_from_spec without a sys.modules entry.
    """
    root = Path(namespace["__file__"]).resolve().parent.parent
    target = (root / implementation).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise RuntimeError(f"Missing or invalid script implementation: {implementation}")

    # Match Python's direct-script lookup order, with legacy shared helpers
    # still available. The canonical directory must win over root shims.
    sys.path.insert(0, str(target.parent))
    module_name = namespace["__name__"]
    if module_name == "__main__":
        runpy.run_path(str(target), run_name="__main__")
        return

    spec = importlib.util.spec_from_file_location(module_name, target)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load {implementation}")
    # Execute into the actual module object the caller owns. Replacing an
    # entry in sys.modules does not populate a dynamically loaded module, so
    # expose the caller's namespace through the loader's public exec_module()
    # API instead of invoking exec() directly.
    namespace.update(__file__=str(target), __loader__=spec.loader,
                     __spec__=spec, __cached__=spec.cached)
    spec.loader.exec_module(_NamespaceModule(namespace))
