"""Tests for the Quantum Readiness Passport.

The properties under test are the ones a judge or auditor would actually
attack: can the score be recomputed, can an unverified migration inflate it,
can an edited document still verify, and does an expired or revoked passport
still pass.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from qtrust_inspector.models import AssetFinding
from qtrust_inspector.passport import (
    PASSPORT_VERSION,
    WEIGHTS,
    PassportInputs,
    build_passport,
    findings_from_cbom,
    generate_keypair,
    passport_hash,
    sign_passport,
    verify_passport,
)


def _estate() -> list[AssetFinding]:
    return [
        AssetFinding(asset_type="tls_certificate", host="api.demo.io", port=443,
                     algorithm="RSA", key_size=2048),
        AssetFinding(asset_type="tls_certificate", host="legacy.demo.io", port=443,
                     algorithm="RSA", key_size=1024),
        AssetFinding(asset_type="ssh_host_key", host="bastion.demo.io", port=22,
                     algorithm="Ed25519"),
        AssetFinding(asset_type="signing_key", host="release", algorithm="ML-DSA-65"),
        AssetFinding(asset_type="file_key", host="backup.enc", algorithm="AES-256"),
    ]


def _inputs(**overrides) -> PassportInputs:
    findings = overrides.pop("findings", _estate())
    base = {
        "project": "demo-protocol",
        "findings": findings,
        "cbom": {"assets": [f.model_dump() for f in findings]},
        "issuer_did": "did:qtrust:demo",
    }
    base.update(overrides)
    return PassportInputs(**base)


# --------------------------------------------------------------------------
# Scoring
# --------------------------------------------------------------------------


def test_score_is_recomputable_from_the_counts_in_the_document():
    passport = build_passport(_inputs())
    components = passport["readiness"]["components"]
    expected = round(sum(components[name] * WEIGHTS[name] for name in WEIGHTS) / 100.0, 1)
    assert passport["readiness"]["score"] == expected


def test_weights_are_published_and_sum_to_100():
    passport = build_passport(_inputs())
    weights = passport["methodology"]["weights"]
    assert weights == WEIGHTS
    assert sum(weights.values()) == 100


def test_verified_migration_without_provenance_is_rejected_not_counted():
    passport = build_passport(
        _inputs(verified_migrations=[{"asset": "api.demo.io:443", "algorithm_to": "ML-KEM-768"}])
    )
    assert passport["assets"]["verified_migrations"] == 0
    assert any("cannot be verified" in reason for reason in passport["rejected_migration_records"])


def test_verified_migration_with_tx_hash_is_counted():
    passport = build_passport(
        _inputs(
            verified_migrations=[
                {
                    "asset": "api.demo.io:443",
                    "algorithm_from": "RSA",
                    "algorithm_to": "ML-KEM-768",
                    "tx_hash": "0x" + "ab" * 32,
                }
            ]
        )
    )
    assert passport["assets"]["verified_migrations"] == 1
    assert passport["rejected_migration_records"] == []


def test_duplicate_migration_records_do_not_double_count():
    entry = {"asset": "api.demo.io:443", "tx_hash": "0x" + "ab" * 32}
    passport = build_passport(_inputs(verified_migrations=[entry, dict(entry)]))
    assert passport["assets"]["verified_migrations"] == 1
    assert any("duplicate" in reason for reason in passport["rejected_migration_records"])


def test_planned_work_cannot_raise_the_score():
    """Two identical estates, one with a verified migration: only the second moves."""
    base = build_passport(_inputs())
    improved = build_passport(
        _inputs(
            verified_migrations=[
                {"asset": "api.demo.io:443", "tx_hash": "0x" + "cd" * 32},
                {"asset": "legacy.demo.io:443", "tx_hash": "0x" + "ef" * 32},
            ]
        )
    )
    assert improved["readiness"]["score"] > base["readiness"]["score"]
    assert base["assets"]["verified_migrations"] == 0


def test_estate_with_nothing_to_migrate_scores_full_progress():
    findings = [
        AssetFinding(asset_type="signing_key", host="release", algorithm="ML-DSA-65"),
        AssetFinding(asset_type="file_key", host="backup.enc", algorithm="AES-256"),
    ]
    passport = build_passport(_inputs(findings=findings, evidence_anchored=True))
    assert passport["assets"]["migration_candidates"] == 0
    assert passport["readiness"]["components"]["migration_progress"] == 100.0
    assert passport["readiness"]["band"] == "PQC-ready"


def test_evidence_integrity_reflects_anchoring():
    local = build_passport(_inputs(evidence_anchored=False))
    anchored = build_passport(_inputs(evidence_anchored=True))
    assert local["readiness"]["components"]["evidence_integrity"] == 50.0
    assert anchored["readiness"]["components"]["evidence_integrity"] == 100.0
    assert anchored["readiness"]["score"] > local["readiness"]["score"]


def test_missing_cbom_scores_zero_evidence():
    passport = build_passport(_inputs(cbom={}))
    assert passport["readiness"]["components"]["evidence_integrity"] == 0.0


def test_top_priorities_are_ordered_by_migration_priority():
    passport = build_passport(_inputs())
    priorities = [row["migration_priority"] for row in passport["top_priorities"]]
    assert priorities == sorted(priorities, reverse=True)
    # RSA-1024 is already classically weak, so it must outrank RSA-2048.
    assert passport["top_priorities"][0]["asset"] == "legacy.demo.io:443"


# --------------------------------------------------------------------------
# Integrity
# --------------------------------------------------------------------------


def test_signed_passport_verifies():
    private_key, _ = generate_keypair()
    passport = build_passport(_inputs(), private_key_hex=private_key)
    result = verify_passport(passport)
    assert result["valid"] is True
    assert result["signature_valid"] is True
    assert result["reasons"] == []


def test_unsigned_passport_does_not_verify():
    passport = build_passport(_inputs())
    result = verify_passport(passport)
    assert result["valid"] is False
    assert result["signature_valid"] is False


def test_editing_the_score_breaks_the_signature():
    private_key, _ = generate_keypair()
    passport = build_passport(_inputs(), private_key_hex=private_key)
    passport["readiness"]["score"] = 99.9
    result = verify_passport(passport)
    assert result["valid"] is False
    assert result["integrity_ok"] is False


def test_editing_a_count_breaks_the_signature():
    private_key, _ = generate_keypair()
    passport = build_passport(_inputs(), private_key_hex=private_key)
    passport["assets"]["verified_migrations"] = 3
    assert verify_passport(passport)["integrity_ok"] is False


def test_resigning_after_an_edit_produces_a_valid_but_different_document():
    """Integrity is not authority: the issuer key can sign anything it likes."""
    private_key, public_key = generate_keypair()
    passport = build_passport(_inputs(), private_key_hex=private_key)
    passport["readiness"]["score"] = 99.9
    resigned = sign_passport(passport, private_key)

    assert verify_passport(resigned)["valid"] is True
    assert verify_passport(resigned, trust_anchor_public_key=public_key)["signature_trusted"] is True

    _, other_key = generate_keypair()
    pinned = verify_passport(resigned, trust_anchor_public_key=other_key)
    assert pinned["valid"] is False
    assert pinned["signature_trusted"] is False


def test_passport_hash_ignores_the_signature_block():
    private_key, _ = generate_keypair()
    passport = build_passport(_inputs(), private_key_hex=private_key)
    assert passport_hash(passport) == passport["passport_hash"]


# --------------------------------------------------------------------------
# Time and revocation
# --------------------------------------------------------------------------


def test_expired_passport_does_not_verify():
    private_key, _ = generate_keypair()
    issued = datetime.now(timezone.utc) - timedelta(days=60)
    passport = build_passport(_inputs(now=issued, ttl_days=30), private_key_hex=private_key)

    assert verify_passport(passport)["valid"] is False
    result = verify_passport(passport)
    assert result["expired"] is True
    assert any("expired" in reason for reason in result["reasons"])


def test_passport_valid_inside_its_window():
    private_key, _ = generate_keypair()
    issued = datetime.now(timezone.utc) - timedelta(days=1)
    passport = build_passport(_inputs(now=issued, ttl_days=30), private_key_hex=private_key)
    assert verify_passport(passport)["valid"] is True


def test_revoked_passport_does_not_verify():
    private_key, _ = generate_keypair()
    passport = build_passport(_inputs(), private_key_hex=private_key)
    passport["revocation"]["status"] = "revoked"
    resigned = sign_passport(passport, private_key)
    result = verify_passport(resigned)
    assert result["valid"] is False
    assert result["revoked"] is True


# --------------------------------------------------------------------------
# Shape
# --------------------------------------------------------------------------


def test_passport_is_json_serialisable_and_versioned():
    passport = build_passport(_inputs())
    assert passport["version"] == PASSPORT_VERSION
    assert json.loads(json.dumps(passport)) == passport


def test_passport_separates_discovered_candidates_and_verified():
    passport = build_passport(_inputs())
    assets = passport["assets"]
    assert assets["discovered"] == 5
    assert assets["migration_candidates"] == 3
    assert assets["verified_migrations"] == 0
    assert assets["discovered"] >= assets["migration_candidates"] >= assets["verified_migrations"]


def test_methodology_states_its_own_limits():
    passport = build_passport(_inputs())
    limits = passport["methodology"]["limits"]
    assert "not overall" in limits


# --------------------------------------------------------------------------
# Input shapes
# --------------------------------------------------------------------------


def test_reads_a_real_cyclonedx_cbom():
    """The scanner emits ``components``, not ``assets``; the passport must read it."""
    cbom = {
        "bomFormat": "CycloneDX",
        "specVersion": "1.7",
        "components": [
            {
                "type": "cryptographic-asset",
                "name": "tls_certificate:pki/api-gateway-rsa2048.pem",
                "cryptoProperties": {
                    "assetType": "certificate",
                    "algorithmProperties": {"name": "RSA-2048", "scheme": "RSA-2048",
                                            "strength": "2048"},
                    "quantumSafe": False,
                    "certificates": [
                        {
                            "issuer": "api.example.in",
                            "subject": "api.example.in",
                            "serialNumber": "1234",
                            "notAfter": "2027-10-07T11:29:40+00:00",
                            "expired": False,
                        }
                    ],
                },
                "properties": [{"name": "qtrust:criticality", "value": "high"}],
                "hashes": [{"alg": "SHA-256", "content": "ab" * 32}],
            }
        ],
    }
    findings = findings_from_cbom(cbom)
    assert len(findings) == 1
    finding = findings[0]
    assert finding.asset_type == "certificate"
    assert finding.algorithm == "RSA-2048"
    assert finding.key_size == 2048
    assert finding.host == "api.example.in"
    assert finding.criticality == "high"
    assert finding.expired is False


def test_cyclonedx_component_survives_missing_optional_fields():
    cbom = {"components": [{"type": "cryptographic-asset", "name": "opaque-asset"}]}
    findings = findings_from_cbom(cbom)
    assert findings[0].algorithm is None
    # Falls back to the component type rather than inventing an asset type.
    assert findings[0].asset_type == "cryptographic-asset"
    assert findings[0].key_size is None


def test_unrecognised_shape_is_rejected_loudly():
    with pytest.raises(Exception):
        findings_from_cbom({"nothing": "useful"})


@pytest.mark.parametrize("ttl", [1, 30, 365])
def test_ttl_is_honoured(ttl):
    passport = build_passport(_inputs(ttl_days=ttl))
    issued = datetime.fromisoformat(passport["issued_at"])
    expires = datetime.fromisoformat(passport["expires_at"])
    assert (expires - issued).days == ttl

def test_classical_security_level_does_not_overwrite_key_size():
    """RSA-2048 has 112 classical security bits -- not 2048, and not 112.

    ``key_size`` must stay the size of the key material. Reading
    ``classicalSecurityLevel`` first made every RSA-2048 asset re-import with
    ``key_size = 112``, which silently corrupts an estate's key-size
    distribution on any CBOM round-trip.
    """
    cbom = {
        "bomFormat": "CycloneDX",
        "specVersion": "1.7",
        "components": [
            {
                "type": "cryptographic-asset",
                "name": "web-tls",
                "cryptoProperties": {
                    "assetType": "certificate",
                    "algorithmProperties": {
                        "algorithmFamily": "RSA",
                        "parameterSetIdentifier": 2048,
                        "classicalSecurityLevel": 112,
                    },
                    "certificateProperties": {"subjectName": "api.example.in"},
                },
            }
        ],
    }

    finding = findings_from_cbom(cbom)[0]

    assert finding.key_size == 2048
    assert finding.classical_security_level == 112


def test_key_size_is_unset_when_only_strength_is_declared():
    """A CBOM that declares strength but no parameter set must not fabricate.

    ``classicalSecurityLevel`` alone does not identify a key size, so the
    finding reports no key size rather than inventing one from the strength.
    """
    cbom = {
        "components": [
            {
                "type": "cryptographic-asset",
                "name": "opaque",
                "cryptoProperties": {
                    "algorithmProperties": {"algorithmFamily": "RSA",
                                            "classicalSecurityLevel": 128},
                },
            }
        ]
    }

    finding = findings_from_cbom(cbom)[0]

    assert finding.key_size is None
    assert finding.classical_security_level == 128