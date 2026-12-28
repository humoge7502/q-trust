"""Guard the vendored inspector copy against silent drift.

``scanner-service/lib/qtrust_inspector/models.py`` is a vendored copy of
``inspector/qtrust_inspector/models.py``. Nothing imports both at once, so a
field added to the real model and missed in the copy only surfaces as a
runtime parity failure deep inside a scan comparison -- which is exactly how
``test_full_scan_of_demo_estate_matches_local_inspector`` broke. This test
fails at review time instead.
"""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SOURCE = REPO_ROOT / "inspector" / "qtrust_inspector" / "models.py"
VENDORED = REPO_ROOT / "scanner-service" / "lib" / "qtrust_inspector" / "models.py"


def test_vendored_models_match_inspector_source():
    assert SOURCE.is_file(), f"missing inspector source: {SOURCE}"
    assert VENDORED.is_file(), f"missing vendored copy: {VENDORED}"
    assert VENDORED.read_bytes() == SOURCE.read_bytes(), (
        "scanner-service/lib/qtrust_inspector/models.py has drifted from "
        "inspector/qtrust_inspector/models.py. Re-copy the source file "
        "(they must stay byte-identical) so scanner findings keep matching "
        "the inspector's."
    )
