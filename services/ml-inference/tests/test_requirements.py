from __future__ import annotations

import re
from pathlib import Path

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
    return tuple(int(part) for part in re.findall(r"\d+", text)[:3])


def test_starlette_has_patched_security_floor() -> None:
    pins = _pins()
    assert "starlette" in pins
    assert _version(pins["starlette"]) >= (1, 3, 1)


def test_ci_test_install_matches_requirement_pins() -> None:
    pins = _pins()
    workflow = CI_WORKFLOW.read_text(encoding="utf-8")
    install_line = next(line for line in workflow.splitlines() if "pip install fastapi==" in line)
    for package in ("fastapi", "starlette", "pydantic"):
        assert f"{package}=={pins[package]}" in install_line
