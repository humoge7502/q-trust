#!/usr/bin/env python3
"""Compatibility entry point; implementation: planner/scripts/sweep_gnn.py."""

if __package__:
    from ._forward import forward
else:
    from _forward import forward

forward(__name__, __file__, "planner/scripts/sweep_gnn.py")
