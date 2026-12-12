#!/usr/bin/env python3
"""Generate a realistic, disposable cryptographic estate to scan.

Every certificate below is a *real* X.509 certificate with a real key, written
to disk. The source files contain real crypto API calls in four languages. The
config files contain real cipher-suite directives.

Nothing here is a mock: the scanner parses the actual DER/PEM and the actual
source, exactly as it would in a customer environment. The estate is small
because the demo has to fit on a projector, not because it is synthetic.

Usage:
    python build_estate.py [--out ./estate]
"""
from __future__ import annotations

import argparse
import datetime as dt
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
from cryptography.x509.oid import NameOID

# (filename, common name, key builder, signature hash, days of validity, org)
# The 2048-bit / P-256 entries are deliberate legacy fixtures: the key-size
# spectrum (1024→2048→4096, EC256→EC384) is what the scanner demo audits.
CERTS = [
    # Deliberately weak fixture: the demo estate is a legacy payments estate,
    # and this certificate exists so the scanner has a sub-2048-bit RSA asset
    # to find. It signs nothing and the key never leaves out/estate/.
    ("legacy-payments-rsa1024.pem", "payments.legacy.internal", lambda: rsa.generate_private_key(public_exponent=65537, key_size=1024), hashes.SHA256(), 400, "Bharat Payments Ltd"),  # nosemgrep: python.cryptography.security.insufficient-rsa-key-size.insufficient-rsa-key-size
    ("api-gateway-rsa2048.pem", "api.bharatpay.in", lambda: rsa.generate_private_key(public_exponent=65537, key_size=2048), hashes.SHA256(), 300, "Bharat Payments Ltd"),  # nosemgrep: python.cryptography.security.insufficient-rsa-key-size.insufficient-rsa-key-size
    ("core-banking-rsa2048.pem", "core.bharatpay.in", lambda: rsa.generate_private_key(public_exponent=65537, key_size=2048), hashes.SHA256(), 90, "Bharat Payments Ltd"),  # nosemgrep: python.cryptography.security.insufficient-rsa-key-size.insufficient-rsa-key-size
    ("hsm-signing-rsa4096.pem", "sign.hsm.bharatpay.in", lambda: rsa.generate_private_key(public_exponent=65537, key_size=4096), hashes.SHA256(), 720, "Bharat Payments Ltd"),
    ("mobile-tls-ec256.pem", "m.bharatpay.in", lambda: ec.generate_private_key(ec.SECP256R1()), hashes.SHA256(), 200, "Bharat Payments Ltd"),  # nosemgrep: python.cryptography.security.insufficient-ec-key-size.insufficient-ec-key-size
    ("partner-mtls-ec384.pem", "mtls.partner.bharatpay.in", lambda: ec.generate_private_key(ec.SECP384R1()), hashes.SHA384(), 365, "Bharat Payments Ltd"),
    ("modern-api-ed25519.pem", "modern-api.bharatpay.in", ed25519.Ed25519PrivateKey.generate, None, 365, "Bharat Payments Ltd"),
    ("expiring-vendor-rsa2048.pem", "vendor.kyc-partner.in", lambda: rsa.generate_private_key(public_exponent=65537, key_size=2048), hashes.SHA256(), 12, "KYC Partner Pvt Ltd"),  # nosemgrep: python.cryptography.security.insufficient-rsa-key-size.insufficient-rsa-key-size
]


def build_cert(path: Path, cn: str, key, hash_alg, days: int, org: str) -> None:
    subject = issuer = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, org),
            x509.NameAttribute(NameOID.COMMON_NAME, cn),
        ]
    )
    now = dt.datetime.now(dt.timezone.utc)
    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=30))
        .not_valid_after(now + dt.timedelta(days=days))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
    )
    cert = builder.sign(key, hash_alg)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (path.with_suffix(".key")).write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )


SOURCES = {
    "services/payments/charge_router.py": '''"""Charge routing service — legacy RSA tokenisation."""
from cryptography.hazmat.primitives.asymmetric import rsa, padding
from cryptography.hazmat.primitives import hashes

CARD_TOKEN_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def tokenise(pan: bytes) -> bytes:
    return CARD_TOKEN_KEY.public_key().encrypt(
        pan,
        padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None),
    )
''',
    "services/payments/settlement.py": '''"""End-of-day settlement signing."""
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import hashes

SETTLEMENT_KEY = ec.generate_private_key(ec.SECP256R1())


def sign_batch(digest: bytes) -> bytes:
    return SETTLEMENT_KEY.sign(digest, ec.ECDSA(hashes.SHA256()))
''',
    "services/kyc/handler.ts": '''// KYC document signing — Node crypto
import crypto from "node:crypto";

export function issueKycReceipt(payload: string) {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return crypto.createSign("SHA256").update(payload).sign(privateKey, "base64");
}
''',
    "services/ledger/DoubleEntry.java": '''package in.bharatpay.ledger;

import java.security.KeyPairGenerator;
import java.security.Signature;

public class DoubleEntry {
    public static void sign() throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
        kpg.initialize(2048);
        Signature sig = Signature.getInstance("SHA256withRSA");
        sig.initSign(kpg.generateKeyPair().getPrivate());
    }
}
''',
    "services/notify/webhook.go": '''package notify

import (
	"crypto/rsa"
	"crypto/rand"
	"crypto"
)

func SignWebhook(priv *rsa.PrivateKey, body []byte) ([]byte, error) {
	h := crypto.SHA256.New()
	h.Write(body)
	return rsa.SignPKCS1v15(rand.Reader, priv, crypto.SHA256, h.Sum(nil))
}
''',
    "services/vault/seal.py": '''"""Vault seal wrapping — AES-128, legacy."""
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

def seal(key: bytes, iv: bytes, data: bytes) -> bytes:
    cipher = Cipher(algorithms.AES(key), modes.CBC(iv))
    return cipher.encryptor().update(data)
''',
}

CONFIGS = {
    "deploy/nginx/api-gateway.conf": '''server {
    listen 443 ssl;
    server_name api.bharatpay.in;
    ssl_certificate     /etc/ssl/api-gateway-rsa2048.pem;
    ssl_certificate_key /etc/ssl/api-gateway-rsa2048.key;
    ssl_protocols       TLSv1 TLSv1.1 TLSv1.2;
    ssl_ciphers         ECDHE-RSA-AES128-SHA:DES-CBC3-SHA:RC4-SHA;
    ssl_prefer_server_ciphers on;
}
''',
    "deploy/k8s/payments.yaml": '''apiVersion: v1
kind: ConfigMap
metadata:
  name: payments-crypto
data:
  SIGNING_ALG: "RSA-2048"
  TLS_MIN_VERSION: "TLSv1.0"
  CIPHER_SUITE: "TLS_RSA_WITH_AES_128_CBC_SHA"
''',
}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(Path(__file__).parent / "estate"))
    args = ap.parse_args()
    root = Path(args.out)
    if root.exists():
        import shutil

        shutil.rmtree(root)
    root.mkdir(parents=True)

    for name, cn, keyfn, hash_alg, days, org in CERTS:
        build_cert(root / "pki" / name, cn, keyfn(), hash_alg, days, org)

    for rel, body in SOURCES.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8")

    for rel, body in CONFIGS.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8")

    n_files = sum(1 for _ in root.rglob("*") if _.is_file())
    print(f"estate built: {n_files} files at {root}")


if __name__ == "__main__":
    main()
