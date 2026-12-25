"""Test staged-object inventory behavior and fail-closed manifest validation."""

import subprocess
import tempfile
import unittest
from pathlib import Path

from scripts.check_artifact_inventory import (
    THRESHOLD_BYTES,
    collect,
    indexed_blobs,
    object_sizes,
    unique_keys,
    validate_manifest,
)


def manifest(files):
    return {"threshold_bytes": THRESHOLD_BYTES, "files": files}


class ArtifactInventoryTest(unittest.TestCase):
    def setUp(self):
        self.entry = {"bytes": THRESHOLD_BYTES, "git_blob": "a" * 40,
                      "category": "approved-other"}

    def test_exact_inventory(self):
        files = {"file.bin": self.entry}
        self.assertEqual(validate_manifest(manifest(files), files), [])

    def test_new_removed_and_modified_artifacts(self):
        updated = {**self.entry, "git_blob": "b" * 40}
        actual = {"changed.bin": updated, "new.bin": self.entry}
        expected = {"changed.bin": self.entry, "removed.bin": self.entry}
        problems = validate_manifest(manifest(expected), actual)
        self.assertEqual(len(problems), 3)
        self.assertTrue(any("Unapproved" in p for p in problems))
        self.assertTrue(any("obsolete" in p for p in problems))
        self.assertTrue(any("Changed" in p for p in problems))

    def test_invalid_category_and_threshold(self):
        invalid = {**self.entry, "category": "needs-review"}
        self.assertTrue(validate_manifest(manifest({"bad.bin": invalid}), {}))
        with self.assertRaises(ValueError):
            validate_manifest({"threshold_bytes": 0, "files": {}}, {})

    def test_duplicates_in_manifest_rejected(self):
        with self.assertRaises(ValueError):
            unique_keys([("same", 1), ("same", 2)])

    def test_gitlink_skipped_and_conflict_rejected(self):
        self.assertEqual(indexed_blobs(
            b"160000 abc 0\tcontracts/lib/submodule\0"
            b"100644 def 0\tspace and\ttab\nname\0"
        ), {"space and\ttab\nname": "def"})
        with self.assertRaises(ValueError):
            indexed_blobs(b"100644 abc 2\tconflict\0")

    def test_missing_object_rejected(self):
        with self.assertRaises(ValueError):
            object_sizes(b"abc missing\n", {"abc"})
        with self.assertRaises(ValueError):
            object_sizes(b"", {"abc"})

    def test_actual_git_index_ignores_untracked_and_worktree_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            (root / "large.bin").write_bytes(b"x" * THRESHOLD_BYTES)
            (root / "copy.bin").write_bytes(b"x" * THRESHOLD_BYTES)
            (root / "small.bin").write_bytes(b"z")
            subprocess.run(["git", "add", "."], cwd=root, check=True)
            (root / "large.bin").write_bytes(b"changed but not staged")
            (root / "untracked.bin").write_bytes(b"x" * THRESHOLD_BYTES)
            actual, total, duplicates = collect(root)
            self.assertEqual(set(actual), {"large.bin", "copy.bin"})
            self.assertEqual(total, 2 * THRESHOLD_BYTES + 1)
            self.assertEqual(list(duplicates.values()), [["copy.bin", "large.bin"]])


if __name__ == "__main__":
    unittest.main()
