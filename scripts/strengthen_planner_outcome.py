#!/usr/bin/env python3
"""Compatibility entry point; implementation: planner/scripts/strengthen_planner_outcome.py."""

if __package__:
    from ._forward import forward
else:
    from _forward import forward

forward(__name__, __file__, "planner/scripts/strengthen_planner_outcome.py")
