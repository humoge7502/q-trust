"""Tests for the post-quantum verification lab.

Two layers:

* **Backend-free** tests (spec table, record hashing, tamper detection) run
  everywhere, including CI machines with no PQC library installed.
* **Backend-dependent** tests skip with a reason when neither ``liboqs`` nor
  ``pqcrypto`` is importable, matching this repo's convention for optional
  local artifacts.
"""

from __future__ import annotations

import json

import pytest

from qtrust_inspector import pqc


def _require_backend() -> dict:
    status = pqc.backend_status()
    if not status["available"]:
        pytest.skip(f"no post-quantum backend installed: {status['detail']}")
    return status


# --------------------------------------------------------------------------
# Backend-free
# --------------------------------------------------------------------------


def test_spec_table_matches_published_standards():
    """The sizes we assert against must be the ones the standards specify."""
    expected = {
        "ML-KEM-768": ("FIPS 203", 1184, 2400, 1088),
        "ML-KEM-1024": ("FIPS 203", 1568, 3168, 1568),
        "ML-DSA-65": ("FIPS 204", 1952, 4032, 3309),
        "ML-DSA-87": ("FIPS 204", 2592, 4896, 4627),
        "SLH-DSA-SHA2-128s": ("FIPS 205", 32, 64, 7856),
    }
    rows = {row["name"]: row for row in pqc.list_algorithms()}
    for name, (standard, public, secret, artifact) in expected.items():
        row = rows[name]
        assert row["standard"] == standard
        assert row["public_key_bytes"] == public
        assert row["secret_key_bytes"] == secret
        assert row["artifact_bytes"] == artifact


def test_list_algorithms_marks_availability():
    rows = pqc.list_algorithms()
    assert rows, "standards table must not be empty"
    assert all(isinstance(row["available"], bool) for row in rows)


def test_unknown_algorithm_is_rejected():
    with pytest.raises(pqc.BackendUnavailable):
        pqc.benchmark_algorithm("ML-KEM-999", 1)


def test_iterations_must_be_positive():
    with pytest.raises(ValueError):
        pqc.benchmark_algorithm("ML-KEM-768", 0)


def test_record_hash_detects_a_single_edit():
    record = {
        "version": "qtrust.pqc-transition.v1",
        "created_at": "2026-12-11T00:00:00+00:00",
        "backend": {"name": "test", "version": "0", "available": True},
        "classical": [],
        "post_quantum": [],
        "summary": {"verdict": "migration target validated"},
    }
    record["record_hash"] = pqc.record_hash(record)

    assert pqc.verify_record(record)["valid"] is True

    tampered = json.loads(json.dumps(record))
    tampered["summary"]["verdict"] = "migration target validated but 3x faster"
    assert pqc.verify_record(tampered)["valid"] is False


def test_record_hash_is_stable_across_key_order():
    """Canonical JSON means dict ordering must not change the digest."""
    a = {"b": 1, "a": [1, 2], "c": {"y": 2, "x": 1}}
    b = {"c": {"x": 1, "y": 2}, "a": [1, 2], "b": 1}
    assert pqc.record_hash(a) == pqc.record_hash(b)


def test_missing_hash_is_invalid_not_valid():
    """An unsigned record must not pass. Empty string != computed digest."""
    assert pqc.verify_record({"summary": {}})["valid"] is False


# --------------------------------------------------------------------------
# Backend-dependent
# --------------------------------------------------------------------------


def test_ml_kem_768_roundtrip_and_forgery_rejection():
    _require_backend()
    measurement = pqc.benchmark_algorithm("ML-KEM-768", 5)

    assert measurement.spec_conformant is True, measurement.spec_mismatches
    assert measurement.public_key_bytes == 1184
    assert measurement.artifact_bytes == 1088
    assert measurement.roundtrip_ok is True
    # A single flipped ciphertext bit must not yield the same shared secret.
    assert measurement.tamper_rejected is True
    assert measurement.wrong_key_rejected is True


def test_ml_dsa_65_roundtrip_and_forgery_rejection():
    _require_backend()
    measurement = pqc.benchmark_algorithm("ML-DSA-65", 5)

    assert measurement.spec_conformant is True, measurement.spec_mismatches
    assert measurement.artifact_bytes == 3309
    assert measurement.roundtrip_ok is True
    assert measurement.tamper_rejected is True
    assert measurement.wrong_key_rejected is True


def test_slh_dsa_signature_size_matches_fips_205():
    _require_backend()
    measurement = pqc.benchmark_algorithm("SLH-DSA-SHA2-128s", 2)

    assert measurement.spec_conformant is True, measurement.spec_mismatches
    assert measurement.artifact_bytes == 7856
    assert measurement.roundtrip_ok is True


def test_transition_summary_compares_like_with_like():
    """A KEM ciphertext must never be reported as a signature-size delta."""
    _require_backend()
    record = pqc.run_transition(["ML-KEM-768", "ML-DSA-65"], 3)

    comparison = record.summary["signature_comparison"]
    assert comparison["post_quantum"]["algorithm"] == "ML-DSA-65"
    assert comparison["post_quantum"]["signature_bytes"] == 3309
    assert comparison["multiple"] > 1

    kem = record.summary["key_encapsulation"]
    assert kem["algorithm"] == "ML-KEM-768"
    assert kem["ciphertext_bytes"] == 1088


def test_transition_record_verifies_and_reports_scope():
    _require_backend()
    record = pqc.run_transition(["ML-DSA-65"], 3, include_classical=False)

    assert pqc.verify_record(record)["valid"] is True
    assert record.summary["all_conformant"] is True
    assert record.summary["all_reject_forgeries"] is True
    # The scope caveat is part of the artifact, not just the documentation.
    assert "does not make" in record.scope
    assert "quantum-resistant" in record.scope


def test_classical_baseline_is_quantum_vulnerable_and_measurable():
    _require_backend()
    baseline = pqc.benchmark_classical(3)

    by_name = {m.algorithm: m for m in baseline}
    assert "RSA-2048" in by_name
    assert by_name["RSA-2048"].artifact_bytes == 256
    assert by_name["RSA-2048"].family == "classical"
    assert by_name["RSA-2048"].roundtrip_ok is True
