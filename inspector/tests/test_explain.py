"""Tests for migration narration.

The two things worth protecting here are (a) the brief never claims work is
done that was not, and (b) no source code or file path ever reaches a prompt.
Both are asserted directly rather than trusted to review.
"""

from __future__ import annotations

import json

import pytest

from qtrust_inspector.explain import (
    PROMPT_FIELDS,
    build_prompt,
    deterministic_explanation,
    explain,
    redact,
)


def _rows() -> list[dict]:
    return [
        {
            "asset": "legacy.demo.io:443",
            "asset_type": "tls_certificate",
            "algorithm": "RSA",
            "key_size": 1024,
            "vulnerability": "broken",
            "risk_score": 84.0,
            "migration_priority": 74.2,
            "recommended_replacement": "ML-DSA-87 or ML-KEM-1024",
        },
        {
            "asset": "api.demo.io:443",
            "asset_type": "tls_certificate",
            "algorithm": "RSA",
            "key_size": 2048,
            "vulnerability": "broken",
            "risk_score": 70.0,
            "migration_priority": 55.0,
            "recommended_replacement": "ML-DSA-87 or ML-KEM-1024",
        },
        {
            "asset": "backup.enc",
            "asset_type": "file_key",
            "algorithm": "AES-256",
            "key_size": 256,
            "vulnerability": "safe",
            "risk_score": 5.0,
            "migration_priority": 0.0,
            "recommended_replacement": "No replacement needed",
        },
    ]


# --------------------------------------------------------------------------
# Deterministic path
# --------------------------------------------------------------------------


def test_brief_only_counts_assets_that_actually_migrate():
    result = deterministic_explanation(_rows(), "demo")
    assert result.findings_used == 2
    assert "2 assets need migration" in result.text
    assert "A further 1 asset already use" in result.text or "A further 1 asset" in result.text


def test_brief_never_offers_to_replace_a_safe_asset():
    text = deterministic_explanation(_rows(), "demo").text
    assert "No replacement needed" not in text


def test_brief_starts_with_the_highest_priority_asset():
    text = deterministic_explanation(_rows(), "demo").text
    assert text.index("legacy.demo.io:443") < text.index("api.demo.io:443")


def test_brief_names_the_target_algorithm():
    text = deterministic_explanation(_rows(), "demo").text
    assert "ML-DSA-87" in text


def test_brief_states_the_consensus_caveat():
    text = deterministic_explanation(_rows(), "demo").text
    assert "consensus layer" in text


def test_clean_estate_says_so_without_inventing_work():
    clean = [
        {
            "asset": "release",
            "asset_type": "signing_key",
            "algorithm": "ML-DSA-65",
            "vulnerability": "pqc_ready",
            "migration_priority": 0.0,
            "recommended_replacement": "No replacement needed",
        }
    ]
    result = deterministic_explanation(clean, "demo")
    assert result.findings_used == 0
    assert "no cryptographic assets requiring migration" in result.text


def test_empty_scan_is_handled():
    result = deterministic_explanation([], "demo")
    assert result.findings_used == 0
    assert "no cryptographic assets" in result.text


def test_redaction_hides_hostnames_but_keeps_advice():
    redacted = redact(_rows())
    blob = json.dumps(redacted)
    assert "legacy.demo.io" not in blob
    assert "api.demo.io" not in blob
    assert "tls_certificate-1" in blob
    assert "ML-DSA-87" in blob


# --------------------------------------------------------------------------
# Privacy
# --------------------------------------------------------------------------


def test_prompt_contains_only_allowlisted_fields():
    _system, user = build_prompt(_rows(), "demo")
    payload = json.loads(user[user.index("{"):])
    for finding in payload["findings"]:
        assert set(finding) <= set(PROMPT_FIELDS) | {"label"}


def test_prompt_does_not_leak_hostnames_by_default():
    _system, user = build_prompt(_rows(), "demo")
    assert "demo.io" not in user


def test_prompt_does_not_leak_file_paths_even_when_hosts_are_allowed():
    rows = [
        {
            "asset": "/home/dev/project/secrets/server.key",
            "asset_type": "private_key",
            "algorithm": "RSA",
            "key_size": 2048,
            "vulnerability": "broken",
            "risk_score": 80.0,
            "migration_priority": 70.0,
            "recommended_replacement": "ML-DSA-65",
        }
    ]
    _system, user = build_prompt(rows, "demo", include_hosts=True)
    assert "secrets/server.key" not in user
    assert "private_key" in user


def test_prompt_carries_the_no_false_claims_instruction():
    system, _user = build_prompt(_rows(), "demo")
    assert "Never claim a migration is complete" in system


def test_prompt_truncates_long_estates():
    rows = [
        {
            "asset_type": "tls_certificate",
            "algorithm": "RSA",
            "vulnerability": "broken",
            "migration_priority": 50.0,
            "recommended_replacement": "ML-DSA-65",
        }
        for _ in range(40)
    ]
    _system, user = build_prompt(rows, "demo", limit=5)
    payload = json.loads(user[user.index("{"):])
    assert len(payload["findings"]) == 5
    assert payload["total_findings"] == 40


# --------------------------------------------------------------------------
# Provider behaviour
# --------------------------------------------------------------------------


def test_unconfigured_llm_falls_back_and_says_why(monkeypatch):
    monkeypatch.delenv("QTRUST_LLM_API_KEY", raising=False)
    monkeypatch.delenv("QTRUST_LLM_BASE_URL", raising=False)

    result = explain(_rows(), "demo", provider="auto")
    assert result.source == "deterministic"
    assert result.degraded_reason
    assert result.text


def test_explicit_deterministic_provider_never_degrades(monkeypatch):
    monkeypatch.setenv("QTRUST_LLM_API_KEY", "x")
    monkeypatch.setenv("QTRUST_LLM_BASE_URL", "https://example.invalid/v1")

    result = explain(_rows(), "demo", provider="deterministic")
    assert result.source == "deterministic"
    assert result.degraded_reason == ""


def test_llm_failure_degrades_to_the_deterministic_brief(monkeypatch):
    monkeypatch.setenv("QTRUST_LLM_API_KEY", "x")
    # Port 9 on localhost is the discard port: connection refused, fast, offline.
    monkeypatch.setenv("QTRUST_LLM_BASE_URL", "http://127.0.0.1:9/v1")

    result = explain(_rows(), "demo", provider="llm", timeout=1.0)
    assert result.source == "deterministic"
    assert "LLM call failed" in result.degraded_reason
    assert result.text


def test_llm_requested_but_unconfigured_is_reported_as_such(monkeypatch):
    monkeypatch.delenv("QTRUST_LLM_API_KEY", raising=False)
    monkeypatch.delenv("QTRUST_LLM_BASE_URL", raising=False)

    result = explain(_rows(), "demo", provider="llm")
    assert "LLM requested" in result.degraded_reason


def test_explanation_serialises():
    payload = deterministic_explanation(_rows(), "demo").to_dict()
    assert json.loads(json.dumps(payload))["source"] == "deterministic"


@pytest.mark.parametrize("count", [1, 2, 5])
def test_finding_count_matches_actionable_rows(count):
    rows = _rows()[:count]
    result = deterministic_explanation(rows, "demo")
    actionable = sum(1 for r in rows if r["vulnerability"] in ("broken", "weakened"))
    assert result.findings_used == actionable
