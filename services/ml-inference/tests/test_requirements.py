from __future__ import annotations

import re
import shlex
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
REQUIREMENTS = ROOT / "services" / "ml-inference" / "requirements.txt"
CI_WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"


def _pins() -> dict[str, str]:
    pins: dict[str, str] = {}
    for raw in REQUIREMENTS.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        match = re.match(r"^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?==([^\s]+)$", line)
        if match:
            pins[match.group(1).lower()] = match.group(2)
    return pins


def _version(text: str) -> tuple[int, ...]:
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", text.strip())
    if match is None:
        raise ValueError(f"expected a stable three-part version, got {text!r}")
    return tuple(int(part) for part in match.groups())


def test_starlette_has_patched_security_floor() -> None:
    pins = _pins()
    assert "starlette" in pins
    assert _version(pins["starlette"]) >= (1, 3, 1)


def test_version_rejects_prerelease() -> None:
    with pytest.raises(ValueError):
        _version("1.3.1rc1")


def _assert_ci_install_matches(install_line: str, pins: dict[str, str]) -> None:
    tokens = shlex.split(install_line)
    for package in ("fastapi", "starlette", "pydantic"):
        assert f"{package}=={pins[package]}" in tokens


def test_ci_test_install_matches_requirement_pins() -> None:
    pins = _pins()
    workflow = CI_WORKFLOW.read_text(encoding="utf-8")
    install_line = next(line for line in workflow.splitlines() if "pip install fastapi==" in line)
    _assert_ci_install_matches(install_line, pins)


def test_ci_pin_match_is_exact_not_prefix() -> None:
    install_line = (
        "run: pip install fastapi==0.168.5 starlette==1.11.2 "
        "pydantic==2.14.40 pytest httpx"
    )
    with pytest.raises(AssertionError):
        _assert_ci_install_matches(install_line, _pins())
