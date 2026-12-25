"""Tests for the docs migration compatibility artifact."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.check_docs_migration import assemble, nav_pages


class DocsMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.legacy = self.root / "legacy"
        self.next = self.root / "vitepress"
        self.output = self.root / "candidate"
        self.legacy.mkdir()
        self.next.mkdir()
        (self.legacy / "index.html").write_text("old homepage")
        (self.legacy / "guide").mkdir()
        (self.legacy / "guide/index.html").write_text("old guide with anchor")
        (self.next / "index.html").write_text('<script src="/q-trust/next/assets/app.js"></script>')

    def test_nav_nested(self):
        self.assertEqual(list(nav_pages([{"Home": "index.md"}, {"Guides": [
            {"Start": "guide/start.md"}
        ]}])), ["index.md", "guide/start.md"])

    def test_preserves_old_pages_and_mounts_new_site(self):
        self.assertEqual(assemble(self.legacy, self.next, self.output), (2, 1))
        self.assertEqual((self.output / "guide/index.html").read_text(), "old guide with anchor")
        self.assertEqual((self.output / "next/index.html").read_bytes(),
                         (self.next / "index.html").read_bytes())

    def test_rejects_path_collision(self):
        (self.legacy / "next").mkdir()
        with self.assertRaisesRegex(ValueError, "route collision"):
            assemble(self.legacy, self.next, self.output)
        self.assertFalse(self.output.exists())

    def test_requires_correct_base(self):
        (self.next / "index.html").write_text('<script src="/q-trust/assets/app.js"></script>')
        with self.assertRaisesRegex(ValueError, "not built for"):
            assemble(self.legacy, self.next, self.output)

    def test_never_overwrites_output(self):
        self.output.mkdir()
        with self.assertRaisesRegex(ValueError, "new directory"):
            assemble(self.legacy, self.next, self.output)

    def test_requires_both_homepages(self):
        (self.next / "index.html").unlink()
        with self.assertRaisesRegex(ValueError, "Missing site homepage"):
            assemble(self.legacy, self.next, self.output)


if __name__ == "__main__":
    unittest.main()
