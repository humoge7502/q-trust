"""CycloneDX 1.7 conformance — validated against the official JSON schema.

The schema files in ``inspector/tests/schemas/`` are pinned copies of the
CycloneDX specification, vendored so the gate runs offline and cannot drift
silently when upstream changes. This is the only test in the suite that
proves the emitted CBOM is a CycloneDX document rather than a document that
merely claims to be one.

History: the previous version of this file asserted the emitter's own
invented vocabulary (``cryptoProperties.quantumSafe``, ``assetType: "key"``,
``algorithmProperties.name``) and never loaded a schema, so it passed while
the CBOM was invalid in 30 places. A conformance test that validates the
code against itself cannot catch a conformance defect.
"""
from __future__ import annotations

import copy
import json
import re
import uuid
from pathlib import Path

import jsonschema
import pytest
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT7

from qtrust_inspector.cyclonedx import generate_cyclonedx, save_cyclonedx
from qtrust_inspector.models import AssetFinding, ScanResult
from qtrust_inspector.passport import findings_from_cbom

SCHEMA_DIR = Path(__file__).parent / "schemas"
BOM_SCHEMA_PATH = SCHEMA_DIR / "bom-1.7.schema.json"
DEFS_SCHEMA_PATH = SCHEMA_DIR / "cryptography-defs.schema.json"

URN_UUID_RE = re.compile(
    r"^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)

#: Every asset type the scanner can emit, including the ones the old test
#: fixture missed. The "unknown algorithm" case exists because the schema has
#: no catch-all for ``algorithmFamily``.
_FINDINGS = [
    AssetFinding(
        asset_type="tls_certificate",
        host="example.com",
        port=443,
        algorithm="RSA-2048",
        key_size=2048,
        criticality="high",
        issuer="CN=Test Root CA",
        subject="CN=example.com",
        serial_number="04:aa:bb",
        not_before="2026-01-01T00:00:00Z",
        not_after="2027-01-01T00:00:00Z",
        expired=False,
        fingerprint_sha256="ab" * 32,
    ),
    AssetFinding(asset_type="ssh_host_key", host="git.example.com", port=22, algorithm="ssh-ed25519"),
    AssetFinding(asset_type="ssh_private_key", host="/root/.ssh/id_rsa", algorithm="RSA-4096", key_size=4096),
    AssetFinding(asset_type="file_key", host="/opt/app/key.pem", algorithm="ECDSA-P256", key_size=256),
    AssetFinding(asset_type="algorithm", host="src/app.py", algorithm="MD5"),
    AssetFinding(asset_type="algorithm", host="src/pqc.py", algorithm="ML-KEM-768", key_size=768),
    AssetFinding(asset_type="algorithm", host="src/new.py", algorithm="Totally-Unknown-Cipher"),
    AssetFinding(asset_type="algorithm", host="src/aes.py", algorithm="AES-256-GCM", key_size=256),
    AssetFinding(asset_type="protocol", host="tls://example.com", algorithm="1.3", key_type="tls", cipher="TLS_AES_256_GCM_SHA384"),
    AssetFinding(asset_type="library", host="node_modules/openssl", algorithm="OpenSSL", vendor="OpenSSL"),
]


def _load_schema() -> dict:
    return json.loads(BOM_SCHEMA_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def validator() -> jsonschema.Draft7Validator:
    """A validator whose ``$ref`` to the cryptography defs resolves offline.

    ``Resource.from_contents`` needs a real specification to detect — passing
    ``None`` raises ``AttributeError`` before any validation runs.
    """
    defs = json.loads(DEFS_SCHEMA_PATH.read_text(encoding="utf-8"))
    registry = Registry().with_resource(
        "cryptography-defs.schema.json",
        Resource.from_contents(defs, default_specification=DRAFT7),
    )
    return jsonschema.Draft7Validator(_load_schema(), registry=registry)


def _scan(algorithm: str | None = None, asset_type: str = "algorithm") -> ScanResult:
    return ScanResult(
        target="example.com",
        findings=[AssetFinding(asset_type=asset_type, host="h", algorithm=algorithm)],
    )


def _errors(validator: jsonschema.Draft7Validator, bom: dict) -> list[str]:
    """Return human-readable schema violations, empty when conformant."""
    return [
        f"/{'/'.join(str(p) for p in e.absolute_path)}: {e.message}"
        for e in sorted(validator.iter_errors(bom), key=lambda e: list(e.absolute_path))
    ]


class TestSchemaConformance:
    """The emitted document must validate against the real schema."""

    def test_full_fixture_is_conformant(self, validator):
        bom = generate_cyclonedx(ScanResult(target="example.com", findings=_FINDINGS), {"example.com": 9})
        assert _errors(validator, bom) == []

    def test_empty_findings_is_conformant(self, validator):
        bom = generate_cyclonedx(ScanResult(target="empty.com"))
        assert _errors(validator, bom) == []
        assert bom["components"] == []

    @pytest.mark.parametrize(
        "algorithm",
        [
            "RSA-1024", "RSA-2048", "RSA-4096", "ECDSA-P256", "Ed25519", "ssh-ed25519",
            "ML-KEM-512", "ML-KEM-768", "ML-KEM-1024", "ML-DSA-44", "ML-DSA-65",
            "SLH-DSA-SHA2-128s", "AES-128", "AES-256", "ChaCha20-Poly1305", "3DES",
            "DES", "RC4", "Blowfish", "SHA-1", "SHA-256", "SHA-384", "MD5",
            "HMAC-SHA256", "unknown-cipher", "", None,
        ],
    )
    def test_every_algorithm_is_conformant(self, validator, algorithm):
        """No algorithm string — known, unknown, empty, or absent — may
        produce an invalid document. The old emitter emitted
        ``algorithmFamily: "unknown"`` here, which the enum forbids."""
        bom = generate_cyclonedx(_scan(algorithm))
        assert _errors(validator, bom) == []

    @pytest.mark.parametrize(
        "asset_type",
        ["tls_certificate", "ssh_host_key", "ssh_private_key", "file_key", "algorithm", "protocol", "library", "mystery"],
    )
    def test_every_asset_type_is_conformant(self, validator, asset_type):
        bom = generate_cyclonedx(_scan("RSA-2048", asset_type))
        assert _errors(validator, bom) == []

    def test_serial_number_is_valid_urn_uuid(self, validator):
        bom = generate_cyclonedx(_scan("RSA-2048"))
        assert URN_UUID_RE.match(bom["serialNumber"])
        uuid.UUID(bom["serialNumber"].removeprefix("urn:uuid:"))


class TestDeterminism:
    """A CBOM used as evidence must reproduce byte for byte."""

    def test_same_input_same_bytes(self):
        scan = ScanResult(target="example.com", findings=_FINDINGS)
        first = json.dumps(generate_cyclonedx(scan, {"example.com": 9}), sort_keys=True)
        second = json.dumps(generate_cyclonedx(scan, {"example.com": 9}), sort_keys=True)
        assert first == second

    def test_serial_number_is_content_derived(self):
        scan = ScanResult(target="example.com", findings=_FINDINGS)
        assert generate_cyclonedx(scan)["serialNumber"] == generate_cyclonedx(scan)["serialNumber"]

    def test_different_findings_change_serial(self):
        a = generate_cyclonedx(_scan("RSA-2048"))
        b = generate_cyclonedx(_scan("ML-KEM-768"))
        assert a["serialNumber"] != b["serialNumber"]

    def test_different_target_changes_serial(self):
        a = generate_cyclonedx(ScanResult(target="a.com", findings=[]))
        b = generate_cyclonedx(ScanResult(target="b.com", findings=[]))
        assert a["serialNumber"] != b["serialNumber"]

    def test_saved_file_is_byte_stable(self, tmp_path):
        scan = ScanResult(target="example.com", findings=_FINDINGS)
        one, two = tmp_path / "one.json", tmp_path / "two.json"
        save_cyclonedx(generate_cyclonedx(scan), str(one))
        save_cyclonedx(generate_cyclonedx(scan), str(two))
        assert one.read_bytes() == two.read_bytes()

    def test_emission_does_not_mutate_findings(self):
        scan = ScanResult(target="example.com", findings=_FINDINGS)
        before = copy.deepcopy([f.model_dump() for f in scan.findings])
        generate_cyclonedx(scan, {"example.com": 9})
        assert [f.model_dump() for f in scan.findings] == before


class TestNoLegacyVocabulary:
    """The fields that made the document invalid must not come back."""

    def test_no_unnamespaced_quantum_safe(self):
        bom = generate_cyclonedx(_scan("RSA-2048"))
        for component in bom["components"]:
            assert "quantumSafe" not in component
            assert "quantumSafe" not in component.get("cryptoProperties", {})

    def test_no_legacy_algorithm_property_keys(self):
        bom = generate_cyclonedx(_scan("RSA-2048"))
        allowed = {
            "primitive", "algorithmFamily", "parameterSetIdentifier", "curve",
            "ellipticCurve", "executionEnvironment", "implementationPlatform",
            "certificationLevel", "mode", "padding", "cryptoFunctions",
            "classicalSecurityLevel", "nistQuantumSecurityLevel",
        }
        for component in bom["components"]:
            props = component.get("cryptoProperties", {}).get("algorithmProperties")
            if props is not None:
                assert set(props) <= allowed, f"legacy keys: {set(props) - allowed}"

    def test_no_component_count(self):
        assert "componentCount" not in generate_cyclonedx(ScanResult(target="x"))["metadata"]

    def test_no_legacy_certificate_key(self):
        bom = generate_cyclonedx(
            ScanResult(target="x", findings=[_FINDINGS[0]])
        )
        crypto = bom["components"][0]["cryptoProperties"]
        assert "certificates" not in crypto
        assert "certificateProperties" in crypto


class TestObservedAlgorithmProperties:
    """The emitter must not turn an observation into a stronger claim."""

    @staticmethod
    def _component(algorithm: str, key_size: int | None = None) -> dict:
        finding = AssetFinding(
            asset_type="algorithm",
            host="h",
            algorithm=algorithm,
            key_size=key_size,
        )
        return generate_cyclonedx(
            ScanResult(target="example.com", findings=[finding])
        )["components"][0]

    @staticmethod
    def _properties(component: dict) -> dict[str, str]:
        return {p["name"]: p["value"] for p in component["properties"]}

    @pytest.mark.parametrize("algorithm", ["RSA", "RSA-2048", "RSA-4096"])
    def test_rsa_without_a_scheme_does_not_claim_scheme_or_padding(self, algorithm):
        component = self._component(algorithm, 2048 if algorithm != "RSA" else None)
        algo = component["cryptoProperties"]["algorithmProperties"]
        assert algo["primitive"] == "unknown"
        assert "algorithmFamily" not in algo
        assert "padding" not in algo
        assert self._properties(component)["qtrust:algorithm"] == algorithm

    @pytest.mark.parametrize("algorithm", ["AES", "AES-128", "AES-192", "AES-256"])
    def test_bare_aes_does_not_claim_a_mode(self, algorithm):
        component = self._component(algorithm)
        algo = component["cryptoProperties"]["algorithmProperties"]
        assert algo["algorithmFamily"] == "AES"
        assert "mode" not in algo
        assert self._properties(component)["qtrust:algorithm"] == algorithm

    @pytest.mark.parametrize(
        ("algorithm", "primitive", "mode"),
        [
            ("AES-128-CBC", "block-cipher", "cbc"),
            ("AES-256-CBC", "block-cipher", "cbc"),
            ("AES-256-GCM", "ae", "gcm"),
            ("AES-128-GCM", "ae", "gcm"),
            ("AES-256-CTR", "block-cipher", "ctr"),
        ],
    )
    def test_explicit_aes_mode_is_reported(self, algorithm, primitive, mode):
        component = self._component(algorithm, 256)
        algo = component["cryptoProperties"]["algorithmProperties"]
        assert algo["primitive"] == primitive
        assert algo["mode"] == mode
        assert self._properties(component)["qtrust:algorithm"] == algorithm

    def test_chacha20_poly1305_is_ae_not_gcm(self):
        component = self._component("ChaCha20-Poly1305", 256)
        algo = component["cryptoProperties"]["algorithmProperties"]
        assert algo["primitive"] == "ae"
        assert algo["algorithmFamily"] == "ChaCha20"
        assert "mode" not in algo
        assert self._properties(component)["qtrust:algorithm"] == "ChaCha20-Poly1305"

    def test_unknown_algorithm_identifier_is_preserved(self):
        algorithm = "Totally-Unknown-Cipher"
        component = self._component(algorithm)
        algo = component["cryptoProperties"]["algorithmProperties"]
        assert algo["primitive"] == "unknown"
        assert "algorithmFamily" not in algo
        assert self._properties(component)["qtrust:algorithm"] == algorithm


class TestPassportSemanticRoundTrip:
    """Schema-valid emission must also survive re-import without corruption."""

    @pytest.mark.parametrize(
        ("algorithm", "key_size", "expected_mode", "expected_classical"),
        [
            ("RSA", None, None, None),
            ("RSA-2048", 2048, None, 112),
            ("AES-256", 256, None, 256),
            ("AES-256-CBC", 256, "cbc", 256),
            ("AES-256-GCM", 256, "gcm", 256),
            ("AES-128-GCM", 128, "gcm", 128),
            ("ChaCha20-Poly1305", 256, None, 256),
            ("Totally-Unknown-Cipher", None, None, None),
        ],
    )
    def test_roundtrip_preserves_identifier_and_key_size(
        self, validator, algorithm, key_size, expected_mode, expected_classical
    ):
        finding = AssetFinding(
            asset_type="algorithm",
            host="h",
            algorithm=algorithm,
            key_size=key_size,
        )
        bom = generate_cyclonedx(
            ScanResult(target="example.com", findings=[finding])
        )
        assert _errors(validator, bom) == []

        algorithm_properties = bom["components"][0]["cryptoProperties"][
            "algorithmProperties"
        ]
        assert algorithm_properties.get("mode") == expected_mode

        restored = findings_from_cbom(json.loads(json.dumps(bom)))
        assert len(restored) == 1
        assert restored[0].algorithm == algorithm
        assert restored[0].key_size == key_size
        assert restored[0].classical_security_level == expected_classical


class TestSemantics:
    """Schema validity is necessary, not sufficient — the values must be right."""

    def test_quantum_verdict_property(self):
        bom = generate_cyclonedx(_scan("RSA-2048"))
        props = {p["name"]: p["value"] for p in bom["components"][0]["properties"]}
        assert props["qtrust:quantumSafe"] == "false"

    def test_pqc_is_quantum_safe(self):
        bom = generate_cyclonedx(_scan("ML-KEM-768"))
        props = {p["name"]: p["value"] for p in bom["components"][0]["properties"]}
        assert props["qtrust:quantumSafe"] == "true"

    def test_hmac_sha256_is_not_flagged_weak(self):
        """HMAC-SHA256 was in WEAK_ALGORITHMS, which inverted its verdict."""
        bom = generate_cyclonedx(_scan("HMAC-SHA256"))
        props = {p["name"]: p["value"] for p in bom["components"][0]["properties"]}
        assert props["qtrust:quantumSafe"] == "true"

    def test_aes_is_quantum_safe(self):
        bom = generate_cyclonedx(_scan("AES-256"))
        props = {p["name"]: p["value"] for p in bom["components"][0]["properties"]}
        assert props["qtrust:quantumSafe"] == "true"

    def test_key_size_becomes_parameter_set_identifier(self):
        bom = generate_cyclonedx(
            ScanResult(target="x", findings=[AssetFinding(asset_type="algorithm", host="h", algorithm="RSA-4096", key_size=4096)])
        )
        props = bom["components"][0]["cryptoProperties"]["algorithmProperties"]
        assert props["parameterSetIdentifier"] == "4096"

    def test_certificate_uses_spec_field_names(self):
        bom = generate_cyclonedx(ScanResult(target="x", findings=[_FINDINGS[0]]))
        cert = bom["components"][0]["cryptoProperties"]["certificateProperties"]
        assert cert["issuerName"] == "CN=Test Root CA"
        assert cert["subjectName"] == "CN=example.com"
        assert cert["notValidAfter"] == "2027-01-01T00:00:00Z"

    def test_key_material_has_material_properties(self):
        bom = generate_cyclonedx(
            ScanResult(target="x", findings=[AssetFinding(asset_type="ssh_private_key", host="/k", algorithm="RSA-4096", key_size=4096)])
        )
        crypto = bom["components"][0]["cryptoProperties"]
        assert crypto["assetType"] == "related-crypto-material"
        assert crypto["relatedCryptoMaterialProperties"]["type"] == "private-key"
        assert crypto["relatedCryptoMaterialProperties"]["size"] == 4096

    def test_protocol_has_protocol_properties(self):
        bom = generate_cyclonedx(
            ScanResult(target="x", findings=[AssetFinding(asset_type="protocol", host="h", algorithm="1.3", key_type="tls")])
        )
        crypto = bom["components"][0]["cryptoProperties"]
        assert crypto["assetType"] == "protocol"
        assert crypto["protocolProperties"]["type"] == "tls"

    def test_tool_version_is_the_package_version(self):
        from qtrust_inspector import __version__

        bom = generate_cyclonedx(ScanResult(target="x"))
        assert bom["metadata"]["tools"][0]["version"] == __version__

    def test_high_risk_produces_vulnerability(self):
        bom = generate_cyclonedx(_scan("RSA-1024"), {"h": 9})
        assert bom["vulnerabilities"][0]["ratings"][0]["severity"] == "critical"
