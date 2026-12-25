"""Tests for the tracked repository root layout policy."""

import unittest

from scripts.check_repository_layout import allowed_entries, root_entries


class RepositoryLayoutTest(unittest.TestCase):
    def test_nested_files_collapse_to_one_directory(self):
        paths = b"backend/src/server.ts\0backend/package.json\0README.md\0"
        self.assertEqual(root_entries(paths), {"backend/", "README.md"})

    def test_root_file_is_distinct_from_directory(self):
        self.assertEqual(root_entries(b"docs\0"), {"docs"})
        self.assertEqual(root_entries(b"docs/index.md\0"), {"docs/"})

    def test_handles_spaces_and_newlines_without_splitting_paths(self):
        self.assertEqual(
            root_entries(b"new folder/file name\0odd\nname.md\0"),
            {"new folder/", "odd\nname.md"},
        )

    def test_allowlist_ignores_comments_and_blank_lines(self):
        self.assertEqual(
            allowed_entries("# approved\n\nREADME.md\n  backend/\n"),
            {"README.md", "backend/"},
        )

    def test_empty_index(self):
        self.assertEqual(root_entries(b""), set())


if __name__ == "__main__":
    unittest.main()
