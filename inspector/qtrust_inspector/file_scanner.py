from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import dsa, ec, ed448, ed25519, rsa, x25519
from cryptography.hazmat.primitives.serialization import load_pem_private_key, load_ssh_public_key

from .models import AssetFinding

# Curves that carry a canonical label in the risk engine's algorithm database.
_CURVE_LABELS: dict[str, str] = {
    "secp192r1": "ECDSA-P192",
    "secp256r1": "ECDSA-P256",
    "secp384r1": "ECDSA-P384",
    "secp521r1": "ECDSA-P521",
}


def _public_key_facts(cert: x509.Certificate) -> tuple[str, int | None]:
    """Return ``(algorithm_label, key_size)`` for a certificate's *subject* key.

    This reads the public key the certificate actually carries, not its
    signature algorithm. The distinction matters: a certificate signed with
    SHA256withRSA can hold an EC subject key, and an RSA-1024 and an RSA-4096
    certificate previously both reported as the bare string ``"RSA"`` — which
    made the two indistinguishable to the risk engine and collapsed the entire
    migration-priority ranking. The labels returned here are the ones
    ``ALGORITHM_VULNERABILITY_DB`` keys on (``RSA-2048``, ``ECDSA-P256``, …).
    """
    pub = cert.public_key()
    if isinstance(pub, rsa.RSAPublicKey):
        return f"RSA-{pub.key_size}", pub.key_size
    if isinstance(pub, ec.EllipticCurvePublicKey):
        curve = pub.curve.name
        return _CURVE_LABELS.get(curve, "ECDSA"), pub.key_size
    if isinstance(pub, ed25519.Ed25519PublicKey):
        return "Ed25519", 256
    if isinstance(pub, ed448.Ed448PublicKey):
        return "Ed448", 456
    if isinstance(pub, x25519.X25519PublicKey):
        return "X25519", 256
    if isinstance(pub, dsa.DSAPublicKey):
        return f"DSA-{pub.key_size}", pub.key_size
    return "unknown", None


def _algorithm_from_cert(cert: x509.Certificate) -> str:
    """Backwards-compatible accessor returning just the algorithm label."""
    return _public_key_facts(cert)[0]


def _cert_criticality(algorithm: str, key_size: int | None, expired: bool) -> str:
    """Grade a certificate's *classical* weakness (quantum risk is scored separately)."""
    if expired:
        return "critical"
    if algorithm.startswith("RSA-") and key_size is not None and key_size < 2048:
        return "critical"
    if algorithm.startswith("DSA-") or algorithm == "ECDSA-P192":
        return "critical"
    if algorithm.startswith("RSA-") and key_size is not None and key_size < 3072:
        return "high"
    return "medium"


def _name_cn(name: x509.Name) -> str | None:
    for attr in name.get_attributes_for_oid(x509.NameOID.COMMON_NAME):
        return attr.value
    return None


def _private_key_facts(key) -> tuple[str, int | None]:
    """Return ``(algorithm_label, key_size)`` for a private key object.

    Private keys were previously emitted with no algorithm at all, which made
    them the one asset class the risk engine could not score — despite being the
    most sensitive thing a scan can find. The label set matches
    ``ALGORITHM_VULNERABILITY_DB`` so these score like their certificates do.
    """
    if isinstance(key, rsa.RSAPrivateKey):
        return f"RSA-{key.key_size}", key.key_size
    if isinstance(key, ec.EllipticCurvePrivateKey):
        curve = key.curve.name
        return _CURVE_LABELS.get(curve, "ECDSA"), key.key_size
    if isinstance(key, ed25519.Ed25519PrivateKey):
        return "Ed25519", 256
    if isinstance(key, ed448.Ed448PrivateKey):
        return "Ed448", 456
    if isinstance(key, x25519.X25519PrivateKey):
        return "X25519", 256
    if isinstance(key, dsa.DSAPrivateKey):
        return f"DSA-{key.key_size}", key.key_size
    return "unknown", None


def _private_key_finding(path: Path, key) -> AssetFinding:
    """Build a scored finding for an on-disk private key."""
    algorithm, key_size = _private_key_facts(key)
    # An unencrypted private key on disk is already a critical exposure; a
    # classically weak key makes it worse, so both land at critical.
    criticality = _cert_criticality(algorithm, key_size, expired=False)
    if criticality != "critical":
        criticality = "critical" if key_size is not None and key_size < 2048 else "high"
    return AssetFinding(
        asset_type="private_key",
        host=str(path),
        algorithm=algorithm,
        key_type="asymmetric",
        key_size=key_size,
        criticality=criticality,
        metadata={"encrypted": False, "key_class": type(key).__name__},
    )


def _cert_finding(path: Path, cert: x509.Certificate) -> AssetFinding:
    """Build a fully-populated finding from a parsed certificate."""
    algorithm, key_size = _public_key_facts(cert)

    # cryptography exposes naive UTC properties on older releases and
    # *_utc on newer ones; prefer the tz-aware pair when present.
    not_before = getattr(cert, "not_valid_before_utc", None) or cert.not_valid_before.replace(
        tzinfo=timezone.utc
    )
    not_after = getattr(cert, "not_valid_after_utc", None) or cert.not_valid_after.replace(
        tzinfo=timezone.utc
    )
    now = datetime.now(timezone.utc)
    expired = not_after < now
    days_to_expiry = (not_after - now).days

    return AssetFinding(
        asset_type="tls_certificate",
        host=str(path),
        algorithm=algorithm,
        key_type="asymmetric",
        key_size=key_size,
        criticality=_cert_criticality(algorithm, key_size, expired),
        fingerprint_sha256=cert.fingerprint(hashes.SHA256()).hex(),
        issuer=_name_cn(cert.issuer),
        subject=_name_cn(cert.subject),
        serial_number=str(cert.serial_number),
        not_before=not_before.isoformat(),
        not_after=not_after.isoformat(),
        expired=expired,
        metadata={
            "signature_algorithm": cert.signature_algorithm_oid._name
            if hasattr(cert.signature_algorithm_oid, "_name")
            else str(cert.signature_algorithm_oid),
            "days_to_expiry": days_to_expiry,
            "organization": next(
                (a.value for a in cert.subject.get_attributes_for_oid(x509.NameOID.ORGANIZATION_NAME)),
                None,
            ),
        },
    )


def scan_pem_files(directory: str) -> Iterator[AssetFinding]:
    """Scan a directory for PEM files (certificates and keys)."""
    path_obj = Path(directory)
    if not path_obj.exists():
        return

    patterns = ["**/*.pem", "**/*.crt", "**/*.key", "**/*.cert"]
    for pattern in patterns:
        for path in path_obj.glob(pattern):
            try:
                content = path.read_bytes()
                # Try Certificate (PEM first, then DER)
                try:
                    from cryptography.x509 import load_pem_x509_certificate
                    cert = load_pem_x509_certificate(content)
                    yield _cert_finding(path, cert)
                    continue
                except Exception:
                    pass

                try:
                    cert = x509.load_der_x509_certificate(content)
                    yield _cert_finding(path, cert)
                    continue
                except Exception:
                    pass

                # Try Private Key
                try:
                    key = load_pem_private_key(content, password=None)
                    yield _private_key_finding(path, key)
                    continue
                except Exception:
                    pass

            except Exception:
                continue

def scan_ssh_directory(ssh_dir: str = "~/.ssh") -> Iterator[AssetFinding]:
    """Scan ~/.ssh for public keys."""
    ssh_path = Path(ssh_dir).expanduser()
    if not ssh_path.exists():
        return
    for key_file in ssh_path.glob("*.pub"):
        try:
            content = key_file.read_bytes()
            load_ssh_public_key(content)
            yield AssetFinding(
                asset_type="ssh_key",
                host=str(key_file),
                criticality="medium"
            )
        except Exception:
            continue
