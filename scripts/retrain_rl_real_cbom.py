#!/usr/bin/env python3
"""Compatibility entry point; implementation: planner/scripts/retrain_rl_real_cbom.py."""

if __package__:
    from ._forward import forward
else:
    from _forward import forward

forward(__name__, __file__, "planner/scripts/retrain_rl_real_cbom.py")
