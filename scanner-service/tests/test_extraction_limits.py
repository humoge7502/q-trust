"""Mission 4 R-4: extraction budget must charge ACTUAL bytes written.

Previous behavior charged declared sizes, so entries declaring size=0
while streaming megabytes bypassed the total cap (disk-DoS). These tests
build archives whose headers lie, exceed caps on written bytes, or try
traversal/symlink escapes, and assert ValidationError + clean teardown.
"""
import io
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scanner-service" / "lib"))

from scan_core import (  # noqa: E402
    MAX_EXTRACTED_BYTES,
    MAX_FILE_BYTES,
    ValidationError,
    _extract_tar,
    _extract_zip,
)


def _tar_blob(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mtime = 0
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _zip_blob(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            zf.writestr(name, data)
    return buf.getvalue()


def test_normal_archive_extracts(tmp_path):
    blob = _tar_blob([("repo/a.txt", b"hello"), ("repo/b.txt", b"x" * 1000)])
    _extract_tar(blob, tmp_path)
    assert (tmp_path / "repo" / "a.txt").read_bytes() == b"hello"
    assert (tmp_path / "repo" / "b.txt").stat().st_size == 1000


def test_total_written_bytes_cap_enforced(tmp_path, monkeypatch):
    import scan_core

    monkeypatch.setattr(scan_core, "MAX_EXTRACTED_BYTES", 1024)
    # 8 chunks of 512 B = 4096 B written > 1024 cap (declared == actual here,
    # but enforcement must trip on written accumulation across files).
    entries = [(f"repo/f{i}.bin", b"x" * 512) for i in range(8)]
    with pytest.raises(ValidationError):
        _extract_tar(_tar_blob(entries), tmp_path)


def test_per_file_written_cap_enforced(tmp_path, monkeypatch):
    import scan_core

    monkeypatch.setattr(scan_core, "MAX_FILE_BYTES", 1024)
    blob = _tar_blob([("repo/big.bin", b"y" * 4096)])
    with pytest.raises(ValidationError):
        _extract_tar(blob, tmp_path)
    # partial file cleaned up
    assert not (tmp_path / "repo" / "big.bin").exists() or (tmp_path / "repo" / "big.bin").stat().st_size <= 1024


def test_lying_declared_size_cannot_bypass_total(tmp_path, monkeypatch):
    """Unit-level proof: a stream yielding MORE than declared is charged
    by actual bytes written and trips the total cap mid-copy.

    (At the tar layer, Python's tarfile bounds reads by header size, so
    the lying-header vector manifests as many under-declared members;
    the binding invariant lives in _write_member's written-charging,
    exercised here directly with an over-delivering stream.)
    """
    import scan_core

    monkeypatch.setattr(scan_core, "MAX_EXTRACTED_BYTES", 2048)
    monkeypatch.setattr(scan_core, "MAX_FILE_BYTES", 1024 * 1024)

    class OverDelivering:
        """Declares small; yields 8192 bytes regardless."""

        def __init__(self, n):
            self._left = n

        def read(self, size=-1):
            if self._left <= 0:
                return b""
            take = min(512, self._left)
            self._left -= take
            return b"z" * take

    budget = scan_core._Budget()
    with pytest.raises(ValidationError):
        scan_core._write_member(
            OverDelivering(8192), tmp_path / "lie.bin", budget, declared_size=0
        )
    # partial file cleaned up by the fail-closed path
    assert not (tmp_path / "lie.bin").exists()
    assert budget.bytes > 2048  # charged by written bytes, not declared 0


def test_path_traversal_entries_refused(tmp_path):
    blob = _tar_blob([("../evil.txt", b"pwned"), ("repo/ok.txt", b"fine")])
    _extract_tar(blob, tmp_path)
    assert not (tmp_path.parent / "evil.txt").exists()
    assert (tmp_path / "repo" / "ok.txt").exists()


def test_zip_symlink_skipped(tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zi = zipfile.ZipInfo("repo/link")
        zi.external_attr = 0o120777 << 16  # symlink mode
        zf.writestr(zi, "/etc/passwd")
        zf.writestr("repo/real.txt", "data")
    _extract_zip(buf.getvalue(), tmp_path)
    assert not (tmp_path / "repo" / "link").exists()
    assert (tmp_path / "repo" / "real.txt").exists()


def test_file_count_cap(tmp_path, monkeypatch):
    import scan_core

    monkeypatch.setattr(scan_core, "MAX_FILES", 3)
    entries = [(f"repo/f{i}.txt", b"x") for i in range(10)]
    with pytest.raises(ValidationError):
        _extract_tar(_tar_blob(entries), tmp_path)


def test_caps_constants_sane():
    assert MAX_FILE_BYTES >= 1024
    assert MAX_EXTRACTED_BYTES >= MAX_FILE_BYTES
