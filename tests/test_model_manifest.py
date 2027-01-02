"""Regression tests for model manifest coverage in the security CI gate."""

import hashlib
from pathlib import Path
import subprocess
import shutil
import tempfile
import unittest

from scripts.check_model_manifest import check_manifest


class ModelManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)

    def track(self, path, content):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content)
        subprocess.run(["git", "add", "--", path], cwd=self.root, check=True)

    @staticmethod
    def entry(path, content=b"model"):
        return f"{hashlib.sha256(content).hexdigest()}  {path}\n"

    def test_complete_manifest(self):
        self.track("nested/model.pt", b"model")
        self.track("models.sha256", self.entry("nested/model.pt").encode())
        self.assertEqual(check_manifest(self.root), [])

    def test_new_tracked_checkpoint_must_be_listed(self):
        self.track("old.pt", b"model")
        self.track("new.pt", b"new")
        self.track("models.sha256", self.entry("old.pt").encode())
        self.assertTrue(any("new.pt" in e for e in check_manifest(self.root)))

    def test_duplicate_stale_and_malformed_entries(self):
        self.track("model.pt", b"model")
        manifest = self.entry("model.pt") * 2 + self.entry("missing.pt") + "invalid\n"
        self.track("models.sha256", manifest.encode())
        errors = "\n".join(check_manifest(self.root))
        for expected in ("duplicate", "missing.pt", "invalid checksum"):
            self.assertIn(expected, errors)

    def test_empty_or_untracked_manifest_fails(self):
        self.assertTrue(check_manifest(self.root))
        self.track("model.pt", b"model")
        (self.root / "models.sha256").write_text(self.entry("model.pt"))
        self.assertTrue(any("must be tracked" in e for e in check_manifest(self.root)))

    def test_verification_rejects_changed_bytes_and_update_recovers(self):
        source = Path(__file__).resolve().parent.parent / "scripts"
        (self.root / "scripts").mkdir()
        for name in ("check_model_manifest.py", "verify_models.sh"):
            shutil.copy(source / name, self.root / "scripts" / name)
        self.track("model.pt", b"model")
        self.track("models.sha256", self.entry("model.pt").encode())
        command = ["bash", "scripts/verify_models.sh"]
        self.assertEqual(subprocess.run(command, cwd=self.root, capture_output=True).returncode, 0)
        (self.root / "model.pt").write_bytes(b"changed")
        self.assertNotEqual(subprocess.run(command, cwd=self.root, capture_output=True).returncode, 0)
        subprocess.run(command + ["--update"], cwd=self.root, check=True, capture_output=True)
        self.assertEqual(subprocess.run(command, cwd=self.root, capture_output=True).returncode, 0)

    def test_missing_worktree_file_fails(self):
        self.track("model.pt", b"model")
        self.track("models.sha256", self.entry("model.pt").encode())
        (self.root / "model.pt").unlink()
        self.assertTrue(any("regular file" in e for e in check_manifest(self.root)))


if __name__ == "__main__":
    unittest.main()
