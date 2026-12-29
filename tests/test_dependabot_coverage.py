"""Regression guard for Dependabot manifest coverage and update-flood controls."""
from __future__ import annotations

import json
import subprocess
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / ".github" / "dependabot.yml"
EXPECTED_ECOSYSTEMS = {"github-actions", "npm", "pip", "docker", "docker-compose"}
EXPECTED_MANIFEST_COUNT = 20
MAX_VERSION_UPDATE_PRS = 5
WEEKDAYS = {"monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"}
STAGGERED_WEEKDAYS = {"monday", "tuesday", "wednesday", "thursday"}


def tracked_files() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=ROOT, check=True, capture_output=True
    ).stdout
    return [item for item in out.decode("utf-8").split("\0") if item]


def _strip_comment(line: str) -> str:
    """Remove a YAML comment that sits outside quoted scalars.

    A ``#`` starts a comment only at the start of the line or after
    whitespace, and only when it is not inside a single- or double-quoted
    scalar. Values such as ``prefix: "chore(deps) #1"`` keep their ``#``.
    """
    quote: str | None = None
    index = 0
    while index < len(line):
        char = line[index]
        if quote is not None:
            if quote == '"' and char == "\\":
                index += 2
                continue
            if char == quote:
                quote = None
        elif char in ("'", '"'):
            quote = char
        elif char == "#" and (index == 0 or line[index - 1].isspace()):
            return line[:index]
        index += 1
    if quote is not None:
        raise ValueError(f"unterminated quoted scalar: {line!r}")
    return line


def _split_flow_items(inner: str) -> list[str]:
    """Split a flow sequence body on top-level commas, respecting quotes."""
    items: list[str] = []
    current: list[str] = []
    quote: str | None = None
    depth = 0
    for index, char in enumerate(inner):
        if quote is not None:
            current.append(char)
            if quote == '"' and char == "\\" and index + 1 < len(inner):
                continue
            if char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            quote = char
            current.append(char)
        elif char == "[":
            depth += 1
            current.append(char)
        elif char == "]":
            if depth == 0:
                raise ValueError(f"unexpected ']' in flow sequence: {inner!r}")
            depth -= 1
            current.append(char)
        elif char == "," and depth == 0:
            items.append("".join(current).strip())
            current = []
        else:
            current.append(char)
    if quote is not None:
        raise ValueError(f"unterminated quoted scalar in flow sequence: {inner!r}")
    if depth != 0:
        raise ValueError(f"unterminated nested flow sequence: {inner!r}")
    tail = "".join(current).strip()
    if tail or items:
        items.append(tail)
    return items


def _parse_scalar(value: str) -> Any:
    value = value.strip()
    if value.startswith("{"):
        raise ValueError(
            "flow mappings are not supported by this YAML subset parser; "
            f"use a block mapping instead of {value!r}"
        )
    if value.startswith("["):
        if not value.endswith("]"):
            raise ValueError(f"unterminated flow sequence: {value!r}")
        body = value[1:-1].strip()
        if not body:
            return []
        return [_parse_scalar(item) for item in _split_flow_items(body)]
    if value.endswith("]"):
        raise ValueError(f"unexpected ']' in scalar: {value!r}")
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    if value.isdigit():
        return int(value)
    if value in ("true", "false"):
        return value == "true"
    return value


def parse_config(text: str) -> dict[str, Any]:
    """Parse the small YAML subset used by dependabot.yml without third-party deps."""
    lines: list[tuple[int, str]] = []
    for raw in text.splitlines():
        cleaned = _strip_comment(raw).rstrip()
        stripped = cleaned.strip()
        if not stripped:
            continue
        lines.append((len(cleaned) - len(cleaned.lstrip(" ")), stripped))
    if not lines:
        raise ValueError("empty configuration")

    def parse_block(index: int, indent: int) -> tuple[Any, int]:
        if lines[index][1].startswith("- "):
            items: list[Any] = []
            while index < len(lines):
                line_indent, content = lines[index]
                if line_indent != indent or not content.startswith("- "):
                    break
                item = content[2:].strip()
                if ":" not in item:
                    items.append(_parse_scalar(item))
                    index += 1
                    continue
                key, _, rest = item.partition(":")
                key = key.strip()
                item_mapping: dict[str, Any] = {}
                index += 1
                if rest.strip():
                    item_mapping[key] = _parse_scalar(rest)
                elif index < len(lines) and lines[index][0] > indent:
                    item_mapping[key], index = parse_block(index, lines[index][0])
                else:
                    item_mapping[key] = None
                if index < len(lines) and lines[index][0] > indent:
                    extra, index = parse_block(index, lines[index][0])
                    if not isinstance(extra, dict):
                        raise ValueError(f"expected a mapping after {key!r}")
                    item_mapping.update(extra)
                items.append(item_mapping)
            return items, index

        mapping: dict[str, Any] = {}
        while index < len(lines):
            line_indent, content = lines[index]
            if line_indent != indent or content.startswith("- "):
                break
            if ":" not in content:
                raise ValueError(f"expected 'key: value', got {content!r}")
            key, _, rest = content.partition(":")
            key = key.strip()
            index += 1
            if rest.strip():
                mapping[key] = _parse_scalar(rest)
            elif index < len(lines) and lines[index][0] > indent:
                mapping[key], index = parse_block(index, lines[index][0])
            else:
                mapping[key] = None
        return mapping, index

    parsed, index = parse_block(0, lines[0][0])
    if index != len(lines):
        raise ValueError("did not consume the entire Dependabot configuration")
    if not isinstance(parsed, dict):
        raise ValueError("Dependabot configuration root must be a mapping")
    return parsed


def configured_directories(entry: dict[str, Any]) -> list[str]:
    if "directory" in entry and "directories" in entry:
        raise AssertionError("entry must not define both directory and directories")
    if "directory" in entry:
        return [str(entry["directory"])]
    directories = entry.get("directories")
    if isinstance(directories, list):
        return [str(directory) for directory in directories]
    raise AssertionError(f"no directory/directories configured: {entry!r}")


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
    @classmethod
    def setUpClass(cls) -> None:
        cls.config = parse_config(CONFIG.read_text(encoding="utf-8"))
        updates = cls.config.get("updates")
        if not isinstance(updates, list) or not all(isinstance(entry, dict) for entry in updates):
            raise AssertionError("dependabot.yml must contain an updates list of mappings")
        cls.entries: list[dict[str, Any]] = updates

    def test_config_is_version_2_with_one_entry_per_ecosystem(self) -> None:
        self.assertEqual(self.config.get("version"), 2)
        ecosystems = [entry.get("package-ecosystem") for entry in self.entries]
        self.assertEqual(len(ecosystems), len(set(ecosystems)), "duplicate ecosystem entries")
        self.assertEqual(set(ecosystems), EXPECTED_ECOSYSTEMS)

    def test_version_update_budget_is_one_open_pr_per_ecosystem(self) -> None:
        limits: list[int] = []
        for entry in self.entries:
            limit = entry.get("open-pull-requests-limit")
            self.assertIsInstance(limit, int)
            self.assertEqual(
                limit,
                1,
                f"{entry.get('package-ecosystem')} must cap open version-update PRs at 1",
            )
            limits.append(limit)
        self.assertLessEqual(sum(limits), MAX_VERSION_UPDATE_PRS)

    def test_groups_cover_version_updates_across_directories(self) -> None:
        for entry in self.entries:
            ecosystem = entry.get("package-ecosystem")
            directories = configured_directories(entry)
            groups = entry.get("groups")
            self.assertIsInstance(groups, dict, f"{ecosystem} must define version-update groups")
            assert isinstance(groups, dict)
            self.assertTrue(groups, f"{ecosystem} must define at least one version-update group")
            for group_name, group in groups.items():
                self.assertIsInstance(group, dict, f"{ecosystem}/{group_name} must be a mapping")
                assert isinstance(group, dict)
                # Security updates are repository-settings driven and must never
                # be folded into the version-update groups/limits.
                self.assertEqual(
                    group.get("applies-to"),
                    "version-updates",
                    f"{ecosystem}/{group_name} must apply only to version updates",
                )
                self.assertEqual(group.get("patterns"), ["*"])
                self.assertEqual(set(group.get("update-types", [])), {"minor", "patch"})
                if len(directories) > 1:
                    self.assertEqual(
                        group.get("group-by"),
                        "dependency-name",
                        f"{ecosystem} must group the same dependency across directories",
                    )
                else:
                    self.assertNotIn("group-by", group)

    def test_schedules_are_weekly_and_staggered(self) -> None:
        slots: list[tuple[str, Any]] = []
        days: set[str] = set()
        for entry in self.entries:
            schedule = entry.get("schedule")
            self.assertIsInstance(schedule, dict)
            assert isinstance(schedule, dict)
            self.assertEqual(schedule.get("interval"), "weekly")
            day = schedule.get("day")
            self.assertIn(day, WEEKDAYS)
            days.add(str(day))
            slots.append((str(day), schedule.get("time")))
        # Policy (docs/GITHUB_GOVERNANCE.md): weekly schedules are spread over
        # Monday through Thursday. Collapsing every entry onto one day, even
        # at different times or with distinct time slots, violates that.
        self.assertEqual(
            days,
            STAGGERED_WEEKDAYS,
            "weekly update schedules must cover Monday through Thursday",
        )
        self.assertEqual(len(slots), len(set(slots)), "update entries must not share a schedule slot")

    def test_every_update_entry_has_a_seven_day_cooldown(self) -> None:
        for entry in self.entries:
            cooldown = entry.get("cooldown")
            self.assertIsInstance(cooldown, dict)
            assert isinstance(cooldown, dict)
            self.assertEqual(
                cooldown.get("default-days"),
                7,
                f"{entry.get('package-ecosystem')} must retain the 7-day cooldown",
            )

    def test_first_party_manifests_are_covered(self) -> None:
        expected: set[tuple[str, str]] = set()

        def repo_dir(path: Path) -> str:
            parent = path.parent.relative_to(ROOT).as_posix()
            return "/" if parent == "." else f"/{parent}"

        for rel in tracked_files():
            if rel.startswith("benchmarks/external/"):
                continue
            path = ROOT / rel
            name = path.name.lower()
            if name == "package.json" and package_json_has_dependencies(path):
                expected.add(("npm", repo_dir(path)))
            if name == "pyproject.toml" or (name.startswith("requirements") and name.endswith(".txt")):
                expected.add(("pip", repo_dir(path)))
            if name == "dockerfile" or name.startswith("dockerfile."):
                expected.add(("docker", repo_dir(path)))
            if name in ("action.yml", "action.yaml"):
                # Composite/JavaScript actions declare their dependencies with
                # ``uses:`` steps; Dependabot only scans ``/.github/workflows``
                # and the root action from ``/``, so every other action
                # directory needs its own configured directory.
                action_text = path.read_text(encoding="utf-8")
                if any(
                    line.lstrip().startswith("- uses:")
                    or line.lstrip().startswith("uses:")
                    for line in action_text.splitlines()
                ):
                    expected.add(("github-actions", repo_dir(path)))
            if name.startswith("docker-compose") and name.endswith((".yml", ".yaml")):
                expected.add(("docker-compose", repo_dir(path)))

        configured: list[tuple[str, str]] = []
        for entry in self.entries:
            ecosystem = str(entry["package-ecosystem"])
            configured.extend((ecosystem, directory) for directory in configured_directories(entry))

        self.assertEqual(len(configured), len(set(configured)), "duplicate configured manifest locations")
        self.assertEqual(len(configured), EXPECTED_MANIFEST_COUNT)
        self.assertEqual(set(configured), expected)


class ParserSubsetTests(unittest.TestCase):
    """The stdlib parser must not silently mis-read valid YAML edits."""

    def test_trailing_comment_is_stripped_from_scalars_and_sequences(self) -> None:
        parsed = parse_config(
            "version: 2 # config version\n"
            "updates:\n"
            "  - package-ecosystem: \"npm\" # ecosystem\n"
            "    directories: [\"/backend\", \"/frontend\"] # dirs\n"
            "    open-pull-requests-limit: 1 # cap\n"
        )
        self.assertEqual(parsed["version"], 2)
        entry = parsed["updates"][0]
        self.assertEqual(entry["package-ecosystem"], "npm")
        self.assertEqual(entry["directories"], ["/backend", "/frontend"])
        self.assertEqual(entry["open-pull-requests-limit"], 1)

    def test_hash_inside_quotes_is_preserved(self) -> None:
        parsed = parse_config('version: 2\nprefix: "chore(deps) #1" # real comment\n')
        self.assertEqual(parsed["prefix"], "chore(deps) #1")

    def test_flow_sequence_is_parsed(self) -> None:
        parsed = parse_config('version: 2\nupdates:\n  - patterns: ["*", "foo"]\n')
        self.assertEqual(parsed["updates"][0]["patterns"], ["*", "foo"])

    def test_unsupported_flow_mapping_is_rejected_clearly(self) -> None:
        with self.assertRaisesRegex(ValueError, "flow mappings are not supported"):
            parse_config("version: 2\nupdates:\n  - groups: {a: b}\n")

    def test_unterminated_flow_sequence_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "unterminated flow sequence"):
            parse_config("version: 2\nupdates:\n  - patterns: [a, b\n")


if __name__ == "__main__":
    unittest.main()
