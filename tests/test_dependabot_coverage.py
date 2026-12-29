"""Regression guard: every first-party dependency manifest has Dependabot coverage."""
from __future__ import annotations

import json
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / ".github" / "dependabot.yml"


def tracked_files() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=ROOT, check=True, capture_output=True
    ).stdout
    return [item for item in out.decode("utf-8").split("\0") if item]


def configured_updates() -> set[tuple[str, str]]:
    entries: set[tuple[str, str]] = set()
    ecosystem: str | None = None
    for raw in CONFIG.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("- package-ecosystem:"):
            ecosystem = line.split(":", 1)[1].strip().strip('"').strip("'")
        elif line.startswith("directory:") and ecosystem:
            directory = line.split(":", 1)[1].strip().strip('"').strip("'")
            entries.add((ecosystem, directory))
            ecosystem = None
    return entries


def package_json_has_dependencies(path: Path) -> bool:
    data = json.loads(path.read_text(encoding="utf-8"))
    return any(
        data.get(section)
        for section in (
            "dependencies",
            "devDependencies",
            "optionalDependencies",
            "peerDependencies",
        )
    )


class DependabotCoverageTests(unittest.TestCase):
    def test_config_is_version_2_and_has_no_duplicate_entries(self) -> None:
        text = CONFIG.read_text(encoding="utf-8")
        self.assertIn("version: 2", text)
        entries = configured_updates()
        self.assertEqual(len(entries), 16)

    def test_every_update_has_a_seven_day_cooldown(self) -> None:
        text = CONFIG.read_text(encoding="utf-8")
        self.assertEqual(text.count("default-days: 7"), len(configured_updates()))

    def test_first_party_manifests_are_covered(self) -> None:
        expected: set[tuple[str, str]] = {("github-actions", "/")}
        for rel in tracked_files():
            if rel.startswith("benchmarks/external/"):
                continue
            path = ROOT / rel
            name = path.name.lower()
            if name == "package.json" and package_json_has_dependencies(path):
                expected.add(("npm", f"/{path.parent.relative_to(ROOT).as_posix()}"))
            if name == "pyproject.toml" or (name.startswith("requirements") and name.endswith(".txt")):
                parent = path.parent.relative_to(ROOT).as_posix()
                expected.add(("pip", "/" if parent == "." else f"/{parent}"))
            if name == "dockerfile" or name.startswith("dockerfile."):
                expected.add(("docker", f"/{path.parent.relative_to(ROOT).as_posix()}"))

        missing = expected - configured_updates()
        self.assertFalse(missing, f"Uncovered dependency manifests: {sorted(missing)}")


if __name__ == "__main__":
    unittest.main()
