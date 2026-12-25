#!/usr/bin/env python3
"""Compatibility entry point; implementation: inspector/scripts/train_real_side_channel.py."""

if __package__:
    from ._forward import forward
else:
    from _forward import forward

forward(__name__, __file__, "inspector/scripts/train_real_side_channel.py")
