#!/usr/bin/env python3
"""Compatibility entry point; implementation: planner/scripts/strengthen_planner_outcome.py."""

if __package__ == "scripts":
    from ._forward import forward
else:
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from _forward import forward

forward(globals(), "planner/scripts/strengthen_planner_outcome.py")
