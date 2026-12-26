#!/usr/bin/env python3
"""Compatibility entry point; implementation: inspector/scripts/train_real_side_channel.py."""

if __package__ == "scripts":
    from ._forward import forward
else:
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from _forward import forward

forward(globals(), "inspector/scripts/train_real_side_channel.py")
