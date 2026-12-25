#!/usr/bin/env python3
"""Compatibility entry point; implementation: paper/scripts/paper_codebert_config_sensitivity.py."""

if __package__:
    from ._forward import forward
else:
    from _forward import forward

forward(__name__, __file__, "paper/scripts/paper_codebert_config_sensitivity.py")
