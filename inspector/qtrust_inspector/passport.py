"""Quantum Readiness Passport -- a signed, independently checkable claim.

A scan result is a private artefact. A passport is the public, minimal
statement a third party can verify: *this project had these cryptographic
assets, this many need migration, this many migrations were verified, and the
evidence has not been altered since.*

Design rules that make the passport worth trusting
--------------------------------------------------
1. **Verified is not predicted.** ``verified_migrations`` is an explicit input.
   Nothing in this module derives it from a roadmap, a priority score, or a
   plan. A passport that counted intent as completion would be worthless to the
   auditor it is meant to convince.
2. **The score is auditable.** Weights and definitions ship inside the document
   under ``methodology``. A reader can recompute the number by hand from the
   counts in the same file.
3. **The signature proves integrity, not authority.** An embedded public key
   proves the document was not edited after signing and that the holder
   controls the key. Whether that key belongs to the issuer is a separate
   question, answered by resolving the issuer DID against a trust anchor --
   reported as ``signature_trusted``, deliberately distinct from
   ``signature_valid``.
4. **It expires.** A readiness claim from eight months ago is a liability, not
   an asset, so every passport carries ``expires_at`` and a revocation pointer.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Sequence

from .models import AssetFinding
from .risk_engine import (
    QuantumVulnerability,
    RiskLevel,
    calculate_migration_priority,
    calculate_risk_score,
)

__all__ = [
    "PASSPORT_VERSION",
    "PassportError",
    "PassportInputs",
    "build_passport",
    "findings_from_cbom",
    "generate_keypair",
    "passport_hash",
    "sign_passport",
    "verify_passport",
]

PASSPORT_VERSION = "qtrust.quantum-readiness-passport.v1"

#: Scoring weights. They sum to 100 and are published inside every passport so
#: the number can be recomputed from the counts in the same document.
WEIGHTS: dict[str, int] = {
    "pqc_coverage": 45,
    "migration_progress": 25,
    "classical_hygiene": 20,
    "evidence_integrity": 10,
}

#: Anything at or above this risk score is surfaced for human review.
REVIEW_THRESHOLD = 60.0

BANDS = (
    (85.0, "PQC-ready"),
    (60.0, "On track"),
    (30.0, "At risk"),
    (0.0, "Critical"),
)


class PassportError(ValueError):
    """Raised when a passport cannot be built or verified."""


@dataclass
class PassportInputs:
    """Everything the passport is allowed to know.

    ``verified_migrations`` entries are expected to come from on-chain
    attestation records. Each entry is a mapping; the passport keeps only
    non-sensitive fields and hashes the rest.
    """

    project: str
    findings: Sequence[AssetFinding]
    cbom: dict[str, Any]
    issuer_did: str
    verified_migrations: Sequence[dict[str, Any]] = field(default_factory=tuple)
    evidence_anchored: bool = False
    ttl_days: int = 30
    revocation_url: str = ""
    now: datetime | None = None


def _canonical(payload: Any) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()


def _digest(payload: Any) -> str:
    return "0x" + hashlib.sha256(_canonical(payload)).hexdigest()


def _band(score: float) -> str:
    for threshold, label in BANDS:
        if score >= threshold:
            return label
    return "Critical"


def _ratio(numerator: float, denominator: float, *, empty: float = 1.0) -> float:
    """Guard against the 0/0 that would otherwise read as total failure."""
    if denominator <= 0:
        return empty
    return max(0.0, min(1.0, numerator / denominator))


# --------------------------------------------------------------------------
# Signing
# --------------------------------------------------------------------------


def generate_keypair() -> tuple[str, str]:
    """Return ``(private_key_hex, public_key_hex)`` for Ed25519 passport signing."""
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import (
        Encoding,
        NoEncryption,
        PrivateFormat,
        PublicFormat,
    )

    private_key = Ed25519PrivateKey.generate()
    private_hex = private_key.private_bytes(
        Encoding.Raw, PrivateFormat.Raw, NoEncryption()
    ).hex()
    public_hex = private_key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    return private_hex, public_hex


def _public_from_private(private_key_hex: str) -> str:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    key = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(private_key_hex))
    return key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()


def sign_passport(passport: dict[str, Any], private_key_hex: str) -> dict[str, Any]:
    """Attach an Ed25519 signature over the canonical passport body."""
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(private_key_hex))
    body = {k: v for k, v in passport.items() if k not in ("signature", "passport_hash")}
    digest = _digest(body)
    signed = dict(passport)
    signed["passport_hash"] = digest
    signed["signature"] = {
        "type": "Ed25519Signature2020",
        "created": datetime.now(timezone.utc).isoformat(),
        "verification_method": f"{passport.get('issuer', '')}#ed25519",
        "public_key_hex": _public_from_private(private_key_hex),
        "value": key.sign(bytes.fromhex(digest[2:])).hex(),
    }
    return signed


def passport_hash(passport: dict[str, Any]) -> str:
    """Recompute the digest a passport claims to have."""
    body = {k: v for k, v in passport.items() if k not in ("signature", "passport_hash")}
    return _digest(body)


# --------------------------------------------------------------------------
# Scoring
# --------------------------------------------------------------------------


def _classify(findings: Sequence[AssetFinding]) -> tuple[list[dict], dict[str, int]]:
    """Score every finding and bucket it. Return (scored rows, counts)."""
    rows: list[dict[str, Any]] = []
    counts = {
        "discovered": len(findings),
        "pqc_ready": 0,
        "migration_candidates": 0,
        "needs_review": 0,
        "classically_compliant": 0,
        "asymmetric": 0,
        "symmetric": 0,
    }

    for finding in findings:
        risk = calculate_risk_score(finding)
        priority = calculate_migration_priority(finding, risk_score=risk)
        vulnerability = risk.quantum_vulnerability

        is_asymmetric = vulnerability in (
            QuantumVulnerability.BROKEN,
            QuantumVulnerability.WEAKENED,
            QuantumVulnerability.PQC_READY,
        )
        if is_asymmetric:
            counts["asymmetric"] += 1
        else:
            counts["symmetric"] += 1

        if vulnerability is QuantumVulnerability.PQC_READY:
            counts["pqc_ready"] += 1
        if vulnerability in (QuantumVulnerability.BROKEN, QuantumVulnerability.WEAKENED):
            counts["migration_candidates"] += 1
        if risk.risk_level in (RiskLevel.CRITICAL, RiskLevel.HIGH) or risk.overall_risk_score >= REVIEW_THRESHOLD:
            counts["needs_review"] += 1
        if risk.nist_800_131a_compliant:
            counts["classically_compliant"] += 1

        rows.append(
            {
                "asset": finding.location,
                "asset_type": finding.asset_type,
                "algorithm": finding.algorithm or "unknown",
                "key_size": finding.key_size,
                "vulnerability": vulnerability.value,
                "risk_score": round(risk.overall_risk_score, 1),
                "migration_priority": round(priority, 1),
                "recommended_replacement": risk.recommended_replacement,
            }
        )
    return rows, counts


def _count_verified_migrations(
    migrations: Iterable[dict[str, Any]], rows: Sequence[dict[str, Any]]
) -> tuple[list[dict], list[str]]:
    """Keep only migrations that carry verifiable provenance.

    A migration without a transaction hash or an attestation id is a claim, not
    a record, and is dropped with a reason rather than counted.
    """
    known_assets = {row["asset"] for row in rows}
    accepted: list[dict] = []
    rejected: list[str] = []
    seen: set[str] = set()

    for entry in migrations:
        asset = str(entry.get("asset") or entry.get("asset_id") or "").strip()
        reference = str(entry.get("tx_hash") or entry.get("attestation_id") or "").strip()
        target = str(entry.get("algorithm_to") or entry.get("replacement") or "").strip()
        if not asset:
            rejected.append("migration entry has no asset reference")
            continue
        if not reference:
            rejected.append(f"{asset}: no tx_hash or attestation_id, so it cannot be verified")
            continue
        if asset in seen:
            rejected.append(f"{asset}: duplicate migration record")
            continue
        seen.add(asset)
        accepted.append(
            {
                "asset": asset,
                "algorithm_from": entry.get("algorithm_from", ""),
                "algorithm_to": target,
                "tx_hash": reference,
                "verified_at": entry.get("verified_at", ""),
                "in_current_scan": asset in known_assets,
            }
        )
    return accepted, rejected


def _score(counts: dict[str, int], verified_count: int, evidence_anchored: bool,
           cbom_hash: str) -> tuple[float, dict[str, Any]]:
    asymmetric = counts["asymmetric"]
    candidates = counts["migration_candidates"]

    pqc_coverage = _ratio(counts["pqc_ready"], asymmetric, empty=1.0)
    # Progress is verified / candidates. A project with nothing to migrate is
    # complete, not failing -- hence empty=1.0.
    migration_progress = _ratio(verified_count, candidates, empty=1.0)
    # Cap at 1.0: an estate cannot exceed full hygiene by verifying extras.
    classical_hygiene = _ratio(counts["classically_compliant"], counts["discovered"], empty=1.0)

    if not cbom_hash:
        evidence_integrity = 0.0
    elif evidence_anchored:
        evidence_integrity = 1.0
    else:
        evidence_integrity = 0.5

    components = {
        "pqc_coverage": round(pqc_coverage * 100, 1),
        "migration_progress": round(migration_progress * 100, 1),
        "classical_hygiene": round(classical_hygiene * 100, 1),
        "evidence_integrity": round(evidence_integrity * 100, 1),
    }
    score = round(
        sum(components[name] * WEIGHTS[name] for name in WEIGHTS) / 100.0, 1
    )
    return score, components


def _methodology() -> dict[str, Any]:
    return {
        "version": PASSPORT_VERSION,
        "weights": dict(WEIGHTS),
        "components": {
            "pqc_coverage": (
                "Share of asymmetric assets already using a PQC algorithm. "
                "Symmetric assets are excluded: they are not the migration driver."
            ),
            "migration_progress": (
                "Verified migrations divided by migration candidates. Only records "
                "with a transaction hash or attestation id count. Planned work never counts."
            ),
            "classical_hygiene": (
                "Share of all discovered assets that already satisfy NIST SP 800-131A."
            ),
            "evidence_integrity": (
                "100 when the CBOM hash is anchored on-chain, 50 when only hashed "
                "locally, 0 when absent."
            ),
        },
        "review_threshold": REVIEW_THRESHOLD,
        "bands": [{"min": threshold, "label": label} for threshold, label in BANDS],
        "limits": (
            "This score measures cryptographic migration posture, not overall "
            "security. It does not assess application logic, access control, or "
            "whether the scanned code is the code that runs in production."
        ),
    }


# --------------------------------------------------------------------------
# Build / verify
# --------------------------------------------------------------------------


def build_passport(inputs: PassportInputs, *, private_key_hex: str | None = None) -> dict[str, Any]:
    """Build (and optionally sign) a Quantum Readiness Passport."""
    now = inputs.now or datetime.now(timezone.utc)
    rows, counts = _classify(inputs.findings)
    verified, rejected = _count_verified_migrations(inputs.verified_migrations, rows)

    cbom_hash = _digest(inputs.cbom) if inputs.cbom else ""
    score, components = _score(counts, len(verified), inputs.evidence_anchored, cbom_hash)

    by_algorithm: dict[str, int] = {}
    for row in rows:
        by_algorithm[row["algorithm"]] = by_algorithm.get(row["algorithm"], 0) + 1

    priorities = sorted(rows, key=lambda r: r["migration_priority"], reverse=True)

    passport: dict[str, Any] = {
        "version": PASSPORT_VERSION,
        "project": inputs.project,
        "issuer": inputs.issuer_did,
        "issued_at": now.isoformat(),
        "expires_at": (now + timedelta(days=inputs.ttl_days)).isoformat(),
        "revocation": {
            "url": inputs.revocation_url,
            "status": "active",
            "checked_at": now.isoformat(),
        },
        "readiness": {
            "score": score,
            "band": _band(score),
            "components": components,
        },
        "assets": {
            "discovered": counts["discovered"],
            "needs_review": counts["needs_review"],
            "migration_candidates": counts["migration_candidates"],
            "verified_migrations": len(verified),
            "pqc_ready": counts["pqc_ready"],
            "asymmetric": counts["asymmetric"],
            "symmetric": counts["symmetric"],
        },
        "algorithms": dict(sorted(by_algorithm.items(), key=lambda kv: (-kv[1], kv[0]))),
        "top_priorities": priorities[:5],
        "verified_migration_records": verified,
        "rejected_migration_records": rejected,
        "evidence": {
            "cbom_hash": cbom_hash,
            "anchored_on_chain": bool(inputs.evidence_anchored),
        },
        "methodology": _methodology(),
    }

    if private_key_hex:
        return sign_passport(passport, private_key_hex)
    return passport


def verify_passport(
    passport: dict[str, Any],
    *,
    trust_anchor_public_key: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Check integrity, signature, expiry and revocation.

    Returns a structured verdict rather than raising, because the caller is
    usually a verification page that needs to explain *why* something failed.
    """
    reasons: list[str] = []
    body_hash = passport_hash(passport)
    claimed_hash = str(passport.get("passport_hash") or "")
    integrity_ok = bool(claimed_hash) and claimed_hash.lower() == body_hash.lower()
    if not claimed_hash:
        reasons.append("passport carries no hash, so it is unsigned")
    elif not integrity_ok:
        reasons.append("passport contents changed after signing (hash mismatch)")

    signature = passport.get("signature") or {}
    signature_valid = False
    signature_trusted: bool | None = None
    if signature:
        try:
            from cryptography.exceptions import InvalidSignature
            from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

            embedded = str(signature.get("public_key_hex") or "")
            key_hex = trust_anchor_public_key or embedded
            if not key_hex:
                reasons.append("signature block has no public key")
            else:
                key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(key_hex))
                try:
                    key.verify(
                        bytes.fromhex(str(signature.get("value") or "")),
                        bytes.fromhex(claimed_hash[2:]),
                    )
                    signature_valid = True
                except (InvalidSignature, ValueError):
                    reasons.append("Ed25519 signature does not verify against the stated key")
            if trust_anchor_public_key is not None:
                signature_trusted = signature_valid and (
                    str(trust_anchor_public_key).lower() == embedded.lower()
                )
                if not signature_trusted:
                    reasons.append("signing key does not match the expected trust anchor")
        except Exception as exc:  # noqa: BLE001 - malformed hex is a verification failure
            reasons.append(f"signature block could not be parsed: {exc}")
    else:
        reasons.append("passport is not signed")

    current = now or datetime.now(timezone.utc)
    expired = False
    expires_at = passport.get("expires_at")
    if expires_at:
        try:
            expired = datetime.fromisoformat(str(expires_at)) < current
            if expired:
                reasons.append(f"passport expired at {expires_at}")
        except ValueError:
            reasons.append("expires_at is not a valid timestamp")
    else:
        reasons.append("passport has no expiry")

    revoked = str((passport.get("revocation") or {}).get("status", "active")).lower() == "revoked"
    if revoked:
        reasons.append("passport has been revoked")

    return {
        "valid": integrity_ok and signature_valid and not expired and not revoked,
        "integrity_ok": integrity_ok,
        "signature_valid": signature_valid,
        "signature_trusted": signature_trusted,
        "expired": expired,
        "revoked": revoked,
        "computed_hash": body_hash,
        "claimed_hash": claimed_hash,
        "score": (passport.get("readiness") or {}).get("score"),
        "band": (passport.get("readiness") or {}).get("band"),
        "reasons": reasons,
    }


def passport_summary(passport: dict[str, Any]) -> dict[str, Any]:
    """Flat view for CLI tables and dashboards."""
    readiness = passport.get("readiness") or {}
    assets = passport.get("assets") or {}
    return {
        "project": passport.get("project", ""),
        "score": readiness.get("score", 0),
        "band": readiness.get("band", ""),
        "discovered": assets.get("discovered", 0),
        "needs_review": assets.get("needs_review", 0),
        "migration_candidates": assets.get("migration_candidates", 0),
        "verified_migrations": assets.get("verified_migrations", 0),
        "cbom_hash": (passport.get("evidence") or {}).get("cbom_hash", ""),
        "expires_at": passport.get("expires_at", ""),
    }


def to_json(passport: dict[str, Any]) -> str:
    return json.dumps(passport, indent=2, sort_keys=False)


def from_json(text: str) -> dict[str, Any]:
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise PassportError(f"passport is not valid JSON: {exc}") from exc


def _int_or_none(value: Any) -> int | None:
    try:
        return int(str(value))
    except (TypeError, ValueError):
        return None


def _property_map(component: dict[str, Any]) -> dict[str, str]:
    props = component.get("properties") or []
    return {
        str(item.get("name")): str(item.get("value"))
        for item in props
        if isinstance(item, dict) and item.get("name")
    }


def _from_cyclonedx(component: dict[str, Any]) -> AssetFinding:
    """Map one CycloneDX 1.7 ``cryptographic-asset`` component.

    Fields are read defensively. A CBOM produced by a different tool will be
    missing most of them, and a missing field should degrade the finding, not
    abort the build. Both the spec-native location and the legacy Q-Trust
    location are accepted, so passports keep working against CBOMs emitted
    before the conformance fix.
    """
    crypto = component.get("cryptoProperties") or {}
    algo = crypto.get("algorithmProperties") or {}

    # Certificate details: spec-native ``certificateProperties`` first, then
    # the legacy ``certificates[0]`` array shape.
    cert_props = crypto.get("certificateProperties") or {}
    if not cert_props:
        legacy_certs = crypto.get("certificates") or []
        if legacy_certs and isinstance(legacy_certs[0], dict):
            cert_props = legacy_certs[0]

    material = crypto.get("relatedCryptoMaterialProperties") or {}
    props = _property_map(component)

    hashes = component.get("hashes") or []
    fingerprint = hashes[0].get("content") if hashes and isinstance(hashes[0], dict) else None

    subject = cert_props.get("subjectName") or cert_props.get("subject")
    issuer = cert_props.get("issuerName") or cert_props.get("issuer")
    not_after = cert_props.get("notValidAfter") or cert_props.get("notAfter")
    host = subject or material.get("id") or str(component.get("name") or "unknown")

    parameter_set = algo.get("parameterSetIdentifier")
    # The exact identifier observed by the scanner is carried in a namespaced
    # property because the schema's closed algorithmFamily enum cannot express
    # generic ("RSA") or unknown names. Prefer it so a CBOM round-trip cannot
    # rewrite the finding into a different family. Fall back to the family and
    # parameter set for CBOMs produced by other tools or older Q-Trust builds.
    declared_algorithm = props.get("qtrust:algorithm")
    if declared_algorithm:
        algorithm = declared_algorithm
    else:
        family = algo.get("algorithmFamily") or algo.get("name") or algo.get("scheme")
        algorithm = family
        if family and parameter_set:
            algorithm = f"{family}-{parameter_set}"

    # ``quantumSafe`` is not a spec field; the verdict lives in the namespaced
    # property. Fall back to the legacy location for older CBOMs.
    declared_quantum_safe = props.get("qtrust:quantumSafe")
    if declared_quantum_safe is not None:
        quantum_safe: bool | None = declared_quantum_safe == "true"
    else:
        legacy = crypto.get("quantumSafe", component.get("quantumSafe"))
        quantum_safe = legacy if isinstance(legacy, bool) else None

    expired_prop = props.get("qtrust:expired")
    expired: bool | None
    if expired_prop is not None:
        expired = expired_prop == "true"
    else:
        legacy_expired = cert_props.get("expired")
        expired = legacy_expired if isinstance(legacy_expired, bool) else None

    # ``key_size`` is the size of key material (RSA-2048 -> 2048). It is NOT
    # the NIST security strength: RSA-2048 offers 112 classical bits, and
    # those are different numbers. Reading ``classicalSecurityLevel`` first
    # turned every RSA-2048 asset into ``key_size = 112`` on re-import.
    key_size = _int_or_none(parameter_set)
    if key_size is None:
        key_size = _int_or_none(material.get("size"))
    if key_size is None:
        key_size = _int_or_none(algo.get("strength"))

    # Strength is carried in its own field so it survives the round-trip
    # without overwriting the key size.
    classical_security_level = _int_or_none(algo.get("classicalSecurityLevel"))

    return AssetFinding(
        asset_type=str(crypto.get("assetType") or component.get("type") or "unknown"),
        host=host,
        port=_int_or_none(props.get("qtrust:port")),
        algorithm=algorithm,
        key_type=material.get("type") or algo.get("scheme"),
        key_size=key_size,
        classical_security_level=classical_security_level,
        criticality=props.get("qtrust:criticality", "medium"),
        fingerprint_sha256=fingerprint,
        expired=expired,
        not_after=not_after,
        issuer=issuer,
        subject=subject,
        serial_number=cert_props.get("serialNumber"),
        metadata={
            "component_name": component.get("name"),
            "declared_risk_score": props.get("qtrust:risk_score"),
            "quantum_safe": quantum_safe,
        },
    )


def findings_from_cbom(data: dict[str, Any]) -> list[AssetFinding]:
    """Coerce a scan result, a CBOM, or CycloneDX output into ``AssetFinding``.

    Three shapes reach this function in practice: the inspector's scan output
    (``findings``), a simplified CBOM (``assets``), and real CycloneDX 1.7
    (``components``). Accepting all three means a passport can be built from a
    pipeline artefact without a conversion step someone has to remember.
    """
    if isinstance(data.get("findings"), list):
        return [AssetFinding(**item) for item in data["findings"]]

    assets = data.get("assets")
    if isinstance(assets, list):
        mapped: list[AssetFinding] = []
        for item in assets:
            mapped.append(
                AssetFinding(
                    asset_type=item.get("type") or item.get("asset_type") or "unknown",
                    host=item.get("host") or item.get("name") or "unknown",
                    port=item.get("port"),
                    algorithm=item.get("algorithm"),
                    key_type=item.get("key_type"),
                    key_size=item.get("key_size"),
                    vendor=item.get("vendor"),
                    criticality=item.get("criticality", "medium"),
                    fingerprint_sha256=item.get("fingerprint_sha256"),
                    expired=item.get("expired"),
                    not_after=item.get("not_after"),
                    metadata=item.get("metadata") or {},
                )
            )
        return mapped

    components = data.get("components")
    if isinstance(components, list):
        return [
            _from_cyclonedx(component)
            for component in components
            if isinstance(component, dict)
        ]

    raise PassportError(
        "input has no 'findings', 'assets' or 'components' array"
    )
