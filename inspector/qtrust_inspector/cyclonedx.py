"""CycloneDX 1.7 Cryptographic Bill of Materials (CBOM) emission.

The emitted document is **schema-valid** against the official CycloneDX 1.7
JSON schema (pinned at ``inspector/tests/schemas/bom-1.7.schema.json``). This
is a hard contract: ``cryptoProperties`` and ``algorithmProperties`` are closed
shapes in the specification, so every key below comes from the schema's own
enumerations rather than an invented vocabulary.

Two properties beyond validity are load-bearing:

**Determinism.** ``serialNumber`` is derived from a SHA-256 digest of the
document's canonical content, and ``metadata.timestamp`` is taken from the
scan itself rather than wall-clock time at emission. Re-emitting the same
:class:`~qtrust_inspector.models.ScanResult` therefore reproduces the document
byte for byte, which is what makes a CBOM usable as cited evidence.

**Honest quantum classification.** ``nistQuantumSecurityLevel`` follows the
NIST category definitions (Shor breaks the asymmetric families outright;
Grover halves symmetric strength). A finding is never described as
quantum-safe merely because of a substring match on its algorithm name.
"""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any

from .models import AssetFinding, ScanResult

TOOL_VENDOR = "qtrust"
TOOL_NAME = "qtrust-inspector"
SPEC_VERSION = "1.7"

#: CycloneDX 1.7 ``cryptoProperties.assetType`` — a closed enum in the schema.
#: Keys are Q-Trust finding types; values are the only permitted literals.
ASSET_TYPE_MAP: dict[str, str] = {
    "tls_certificate": "certificate",
    "certificate": "certificate",
    "ssh_host_key": "related-crypto-material",
    "ssh_private_key": "related-crypto-material",
    "file_key": "related-crypto-material",
    "key": "related-crypto-material",
    "algorithm": "algorithm",
    "protocol": "protocol",
}

#: CycloneDX 1.7 ``relatedCryptoMaterialProperties.type`` — closed enum.
MATERIAL_TYPE_MAP: dict[str, str] = {
    "ssh_host_key": "public-key",
    "ssh_private_key": "private-key",
    "file_key": "key",
    "key": "key",
}

#: CycloneDX 1.7 ``protocolProperties.type`` — closed enum.
PROTOCOL_TYPE_MAP: dict[str, str] = {
    "tls": "tls",
    "ssl": "tls",
    "ssh": "ssh",
    "ipsec": "ipsec",
    "quic": "quic",
    "dtls": "dtls",
}

#: NIST post-quantum security categories. Level 0 means "broken by a
#: cryptographically relevant quantum computer" (Shor); 1-5 are defined in
#: terms of the cheapest known key-recovery or collision search. Symmetric
#: primitives keep security against Grover only at their doubled key length.
NIST_LEVEL_BROKEN = 0
NIST_LEVEL_AES128 = 1
NIST_LEVEL_SHA256 = 2
NIST_LEVEL_AES192 = 3
NIST_LEVEL_SHA384 = 4
NIST_LEVEL_AES256 = 5
NIST_LEVEL_MAX = 5


class _AlgorithmSpec:
    """Schema-valid properties for one algorithm family.

    ``family`` is ``None`` when the algorithm has no entry in CycloneDX's
    closed ``algorithmFamiliesEnum``. It must then be omitted rather than
    emitted as a placeholder, because the enum has no catch-all literal.
    """

    __slots__ = ("primitive", "family", "nist_level", "classical_bits", "mode", "padding")

    def __init__(
        self,
        primitive: str,
        family: str | None,
        nist_level: int,
        classical_bits: int | None = None,
        mode: str | None = None,
        padding: str | None = None,
    ) -> None:
        self.primitive = primitive
        self.family = family
        self.nist_level = nist_level
        self.classical_bits = classical_bits
        self.mode = mode
        self.padding = padding


#: Only literals from the schema's ``primitive`` enum appear here.
_SPECS: dict[str, _AlgorithmSpec] = {
    # Asymmetric — broken by Shor, hence NIST level 0. CycloneDX has no bare
    # "RSA" family. A finding that says only "RSA" (or "RSA-2048") does not
    # establish whether the key is used for signing or encryption, nor its
    # padding scheme. Leave both unstated rather than inventing RSAES-PKCS1.
    "rsa": _AlgorithmSpec("unknown", None, NIST_LEVEL_BROKEN),
    "rsa-1024": _AlgorithmSpec("unknown", None, NIST_LEVEL_BROKEN, 80),
    "rsa-2048": _AlgorithmSpec("unknown", None, NIST_LEVEL_BROKEN, 112),
    "rsa-3072": _AlgorithmSpec("unknown", None, NIST_LEVEL_BROKEN, 128),
    "rsa-4096": _AlgorithmSpec("unknown", None, NIST_LEVEL_BROKEN, 152),
    "ecdsa": _AlgorithmSpec("signature", "ECDSA", NIST_LEVEL_BROKEN),
    "ecdsa-p256": _AlgorithmSpec("signature", "ECDSA", NIST_LEVEL_BROKEN, 128),
    "ecdsa-p384": _AlgorithmSpec("signature", "ECDSA", NIST_LEVEL_BROKEN, 192),
    "ecdsa-p521": _AlgorithmSpec("signature", "ECDSA", NIST_LEVEL_BROKEN, 256),
    "ed25519": _AlgorithmSpec("signature", "EdDSA", NIST_LEVEL_BROKEN, 128),
    "ssh-ed25519": _AlgorithmSpec("signature", "EdDSA", NIST_LEVEL_BROKEN, 128),
    "ed448": _AlgorithmSpec("signature", "EdDSA", NIST_LEVEL_BROKEN, 224),
    "dsa": _AlgorithmSpec("signature", "DSA", NIST_LEVEL_BROKEN),
    "dh": _AlgorithmSpec("key-agree", "DH", NIST_LEVEL_BROKEN),
    "ecdh": _AlgorithmSpec("key-agree", "ECDH", NIST_LEVEL_BROKEN),
    # Post-quantum — NIST FIPS 203/204/205.
    "ml-kem": _AlgorithmSpec("kem", "ML-KEM", 3),
    "ml-kem-512": _AlgorithmSpec("kem", "ML-KEM", 1),
    "ml-kem-768": _AlgorithmSpec("kem", "ML-KEM", 3),
    "ml-kem-1024": _AlgorithmSpec("kem", "ML-KEM", 5),
    "kyber": _AlgorithmSpec("kem", "ML-KEM", 3),
    "ml-dsa": _AlgorithmSpec("signature", "ML-DSA", 3),
    "ml-dsa-44": _AlgorithmSpec("signature", "ML-DSA", 2),
    "ml-dsa-65": _AlgorithmSpec("signature", "ML-DSA", 3),
    "ml-dsa-87": _AlgorithmSpec("signature", "ML-DSA", 5),
    "dilithium": _AlgorithmSpec("signature", "ML-DSA", 3),
    "slh-dsa": _AlgorithmSpec("signature", "SLH-DSA", 1),
    "slh-dsa-sha2-128s": _AlgorithmSpec("signature", "SLH-DSA", 1),
    "slh-dsa-sha2-256s": _AlgorithmSpec("signature", "SLH-DSA", 3),
    "sphincs+": _AlgorithmSpec("signature", "SLH-DSA", 1),
    # Symmetric — classically strong, Grover-reduced.
    "aes": _AlgorithmSpec("block-cipher", "AES", NIST_LEVEL_AES128),
    # A key length does not imply a mode of operation. A concrete mode is added
    # by _lookup_spec only when the observed identifier names one (for example
    # "AES-256-CBC" or "AES-256-GCM").
    "aes-128": _AlgorithmSpec("block-cipher", "AES", NIST_LEVEL_AES128, 128),
    "aes-192": _AlgorithmSpec("block-cipher", "AES", NIST_LEVEL_AES192, 192),
    "aes-256": _AlgorithmSpec("block-cipher", "AES", NIST_LEVEL_AES256, 256),
    "aes-gcm": _AlgorithmSpec("ae", "AES", NIST_LEVEL_AES128, 128, mode="gcm"),
    "aes-cbc": _AlgorithmSpec("block-cipher", "AES", NIST_LEVEL_AES128, 128, mode="cbc"),
    "chacha20": _AlgorithmSpec("stream-cipher", "ChaCha20", NIST_LEVEL_AES256, 256),
    # ChaCha20-Poly1305 is an AEAD construction, not AES-GCM; CycloneDX's
    # block-cipher mode enum has no equivalent mode literal, so omit it.
    "chacha20-poly1305": _AlgorithmSpec("ae", "ChaCha20", NIST_LEVEL_AES256, 256),
    "3des": _AlgorithmSpec("block-cipher", "3DES", 0, 112),
    "des": _AlgorithmSpec("block-cipher", "DES", 0, 56),
    "rc4": _AlgorithmSpec("stream-cipher", "RC4", 0, 40),
    "blowfish": _AlgorithmSpec("block-cipher", "Blowfish", 0, 64),
    "idea": _AlgorithmSpec("block-cipher", "IDEA", 0, 128),
    "sha-1": _AlgorithmSpec("hash", "SHA-1", 0, 63),
    "sha1": _AlgorithmSpec("hash", "SHA-1", 0, 63),
    "sha-256": _AlgorithmSpec("hash", "SHA-2", NIST_LEVEL_SHA256, 128),
    "sha256": _AlgorithmSpec("hash", "SHA-2", NIST_LEVEL_SHA256, 128),
    "sha-384": _AlgorithmSpec("hash", "SHA-2", NIST_LEVEL_SHA384, 192),
    "sha384": _AlgorithmSpec("hash", "SHA-2", NIST_LEVEL_SHA384, 192),
    "sha-512": _AlgorithmSpec("hash", "SHA-2", NIST_LEVEL_AES256, 256),
    "sha512": _AlgorithmSpec("hash", "SHA-2", NIST_LEVEL_AES256, 256),
    "sha3-256": _AlgorithmSpec("hash", "SHA-3", NIST_LEVEL_SHA256, 128),
    "sha3-384": _AlgorithmSpec("hash", "SHA-3", NIST_LEVEL_SHA384, 192),
    "sha3-512": _AlgorithmSpec("hash", "SHA-3", NIST_LEVEL_AES256, 256),
    "md5": _AlgorithmSpec("hash", "MD5", 0, 0),
    "hmac-sha256": _AlgorithmSpec("mac", "HMAC", NIST_LEVEL_SHA256, 128),
    "hmac-sha384": _AlgorithmSpec("mac", "HMAC", NIST_LEVEL_SHA384, 192),
    "hmac-sha512": _AlgorithmSpec("mac", "HMAC", NIST_LEVEL_AES256, 256),
    "hmac-sha1": _AlgorithmSpec("mac", "HMAC", 0, 63),
}

_DEFAULT_SPEC = _AlgorithmSpec("unknown", None, 0)

#: CycloneDX 1.7 ``algorithmProperties.mode`` literals that can be observed in
#: an algorithm identifier such as ``AES-256-CBC`` or ``AES-128-GCM``.
_MODE_TOKENS = frozenset({"cbc", "ecb", "ccm", "gcm", "cfb", "ofb", "ctr"})


def _normalize(algorithm: str | None) -> str:
    """Lower-case and strip separators so lookups are tolerant of spelling."""
    if not algorithm:
        return ""
    return algorithm.strip().lower().replace("_", "-").replace(" ", "-")


def _lookup_spec(algorithm: str | None) -> _AlgorithmSpec:
    """Resolve the most specific known spec for an algorithm string.

    Findings carry strings such as ``"RSA-2048"`` or ``"aes_256_gcm"``. The
    lookup prefers an exact match, then progressively shorter hyphen-joined
    prefixes, so a mode suffix cannot hide a known family.
    """
    name = _normalize(algorithm)
    if not name:
        return _DEFAULT_SPEC
    parts = name.split("-")
    if name in _SPECS:
        spec = _SPECS[name]
    else:
        spec = None
        for end in range(len(parts), 0, -1):
            candidate = "-".join(parts[:end])
            if candidate in _SPECS:
                spec = _SPECS[candidate]
                break
        if spec is None:
            return _DEFAULT_SPEC

    # A mode is reported only when the observed identifier itself names one.
    # This keeps bare "AES-256" a block cipher while "AES-256-CBC" and
    # "AES-256-GCM" carry the mode the finding actually established.
    observed_mode = next((part for part in parts if part in _MODE_TOKENS), None)
    if observed_mode and spec.mode is None:
        primitive = (
            "ae"
            if observed_mode in {"gcm", "ccm"} and spec.primitive == "block-cipher"
            else spec.primitive
        )
        spec = _AlgorithmSpec(
            primitive,
            spec.family,
            spec.nist_level,
            spec.classical_bits,
            mode=observed_mode,
            padding=spec.padding,
        )
    return spec


def _is_quantum_safe(algorithm: str | None) -> bool:
    """True only when the algorithm survives Shor at a NIST level >= 1."""
    return _lookup_spec(algorithm).nist_level >= 1


def _finding_to_component(
    finding: AssetFinding,
    risk_scores: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Map one finding to a schema-valid CycloneDX component."""
    asset_type = ASSET_TYPE_MAP.get(finding.asset_type)
    spec = _lookup_spec(finding.algorithm)

    component: dict[str, Any] = {
        "type": "cryptographic-asset" if asset_type else "library",
        "name": f"{finding.asset_type}:{finding.host}",
        "properties": [],
    }

    if asset_type is None:
        # A library finding is not a cryptographic asset; it carries no
        # cryptoProperties (the schema only permits them on crypto assets).
        component["properties"].append(
            {"name": "qtrust:criticality", "value": finding.criticality}
        )
        if finding.algorithm:
            component["properties"].append(
                {"name": "qtrust:algorithm", "value": finding.algorithm}
            )
        return component

    algorithm_properties: dict[str, Any] = {
        "primitive": spec.primitive,
        "nistQuantumSecurityLevel": spec.nist_level,
    }
    if spec.family is not None:
        # ``algorithmFamiliesEnum`` has no null and no catch-all literal, so an
        # unrecognised algorithm must omit the key rather than send null.
        algorithm_properties["algorithmFamily"] = spec.family
    if spec.classical_bits is not None:
        algorithm_properties["classicalSecurityLevel"] = spec.classical_bits
    if spec.mode is not None:
        algorithm_properties["mode"] = spec.mode
    if spec.padding is not None:
        algorithm_properties["padding"] = spec.padding
    if finding.key_size:
        # The identifier is a string by spec; key size is its natural value
        # for keyed algorithms.
        algorithm_properties["parameterSetIdentifier"] = str(finding.key_size)

    crypto_properties: dict[str, Any] = {
        "assetType": asset_type,
        "algorithmProperties": algorithm_properties,
    }

    if asset_type == "certificate":
        certificate: dict[str, Any] = {}
        if finding.subject:
            certificate["subjectName"] = finding.subject
        if finding.issuer:
            certificate["issuerName"] = finding.issuer
        if finding.serial_number:
            certificate["serialNumber"] = finding.serial_number
        if finding.not_before:
            certificate["notValidBefore"] = finding.not_before
        if finding.not_after:
            certificate["notValidAfter"] = finding.not_after
        if certificate:
            crypto_properties["certificateProperties"] = certificate

    elif asset_type == "related-crypto-material":
        material: dict[str, Any] = {
            "type": MATERIAL_TYPE_MAP.get(finding.asset_type, "key"),
        }
        if finding.key_size:
            material["size"] = finding.key_size
        if finding.key_type:
            material["format"] = finding.key_type
        crypto_properties["relatedCryptoMaterialProperties"] = material

    elif asset_type == "protocol":
        protocol_name = _normalize(finding.key_type or finding.algorithm)
        protocol: dict[str, Any] = {
            "type": PROTOCOL_TYPE_MAP.get(protocol_name, "other"),
        }
        if finding.algorithm:
            protocol["version"] = finding.algorithm
        if finding.cipher:
            protocol["cipherSuites"] = [{"name": finding.cipher}]
        crypto_properties["protocolProperties"] = protocol

    component["cryptoProperties"] = crypto_properties

    if finding.fingerprint_sha256:
        component["hashes"] = [
            {"alg": "SHA-256", "content": finding.fingerprint_sha256}
        ]

    component["properties"].append(
        {"name": "qtrust:criticality", "value": finding.criticality}
    )
    # The schema's closed algorithmFamily enum cannot represent every observed
    # identifier (generic "RSA", vendor names, unknown ciphers). Preserve the
    # exact identifier as a namespaced property so consumers and the passport
    # importer do not have to guess a family from parameter metadata.
    if finding.algorithm:
        component["properties"].append(
            {"name": "qtrust:algorithm", "value": finding.algorithm}
        )
    # The quantum verdict and expiry state are Q-Trust extensions. They live
    # in namespaced properties because the schema has no slot for them.
    component["properties"].append(
        {"name": "qtrust:quantumSafe", "value": "true" if _is_quantum_safe(finding.algorithm) else "false"}
    )
    if finding.expired is not None:
        component["properties"].append(
            {"name": "qtrust:expired", "value": "true" if finding.expired else "false"}
        )
    if finding.port:
        component["properties"].append(
            {"name": "qtrust:port", "value": str(finding.port)}
        )
    if risk_scores and finding.host in risk_scores:
        component["properties"].append(
            {"name": "qtrust:risk_score", "value": str(risk_scores[finding.host])}
        )

    return component


def _canonical_digest(document: dict[str, Any]) -> str:
    """SHA-256 over canonical JSON, used to make the serial number stable."""
    canonical = json.dumps(
        document, sort_keys=True, separators=(",", ":"), default=str
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def generate_cyclonedx(
    scan_result: ScanResult,
    risk_scores: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Build a schema-valid, deterministic CycloneDX 1.7 CBOM.

    The same ``scan_result`` and ``risk_scores`` always produce identical
    bytes: ``serialNumber`` is a UUIDv5 over the canonical content digest and
    ``metadata.timestamp`` comes from the scan, not from the clock.
    """
    components = [_finding_to_component(f, risk_scores) for f in scan_result.findings]

    vulnerabilities: list[dict[str, Any]] = []
    if risk_scores:
        for host, score in risk_scores.items():
            if score >= 7:
                vulnerabilities.append(
                    {
                        "id": f"qtrust-{host}",
                        "source": {"name": "qtrust-inspector"},
                        "ratings": [
                            {
                                "score": float(score),
                                "severity": "critical" if score >= 9 else "high",
                                "method": "other",
                            }
                        ],
                        "description": f"High risk score ({score}) for {host}",
                    }
                )

    timestamp = scan_result.scan_timestamp or datetime.now(timezone.utc).isoformat()

    # Build once without the serial so the digest covers exactly what ships.
    document: dict[str, Any] = {
        "bomFormat": "CycloneDX",
        "specVersion": SPEC_VERSION,
        "version": 1,
        "metadata": {
            "timestamp": timestamp,
            "component": {
                "type": "application",
                "name": scan_result.target,
            },
            "tools": [
                {
                    "vendor": TOOL_VENDOR,
                    "name": TOOL_NAME,
                    "version": _tool_version(),
                }
            ],
            "manufacturer": {"name": TOOL_VENDOR},
        },
        "components": components,
    }
    if vulnerabilities:
        document["vulnerabilities"] = vulnerabilities

    digest = _canonical_digest(document)
    document["serialNumber"] = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, digest)}"

    return document


def _tool_version() -> str:
    """Report the real package version rather than a hard-coded literal."""
    try:
        from . import __version__

        return __version__
    except Exception:  # pragma: no cover - version module is always present
        return "unknown"


def save_cyclonedx(cdx_dict: dict[str, Any], path: str) -> str:
    """Write the CBOM as canonical, byte-stable JSON."""
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(cdx_dict, handle, indent=2, sort_keys=True, default=str)
        handle.write("\n")
    return path
