# sdk/tests/test_did.py
"""Tests for did:web resolver."""
import pytest

from qtrust.did import DIDDocument, DIDResolver


def test_did_to_url_simple():
    resolver = DIDResolver()
    url = resolver._did_to_url("did:web:example.com")
    assert url == "https://example.com/.well-known/did.json"


def test_did_to_url_with_path():
    resolver = DIDResolver()
    url = resolver._did_to_url("did:web:example.com:users:alice")
    assert url == "https://example.com/users/alice/did.json"


def test_did_to_url_percent_decodes_segments():
    # did:web spec: path segments are percent-encoded in the DID.
    resolver = DIDResolver()
    url = resolver._did_to_url("did:web:example.com:user%3Aalice")
    assert url == "https://example.com/user:alice/did.json"


@pytest.mark.parametrize(
    "did",
    [
        "did:web:example.com:..:admin",  # literal traversal
        "did:web:example.com:%2E%2E:admin",  # encoded traversal
        "did:web:example.com:a%2Fb",  # encoded slash in segment
        "did:web:example.com:.%2e",  # mixed-case encoded dot
        "did:web:example.com::double",  # empty segment
    ],
)
def test_did_to_url_rejects_traversal_segments(did):
    # Audit G-7: a DID string must never smuggle path traversal into the
    # fetched URL.
    resolver = DIDResolver()
    with pytest.raises(ValueError, match="Invalid did:web path segment"):
        resolver._did_to_url(did)


def test_parse_did():
    resolver = DIDResolver()
    method, identifier, fragment = resolver._parse_did("did:web:example.com#key-1")
    assert method == "web"
    assert identifier == "example.com"
    assert fragment == "key-1"


def test_parse_did_no_fragment():
    resolver = DIDResolver()
    method, identifier, fragment = resolver._parse_did("did:web:example.com")
    assert method == "web"
    assert identifier == "example.com"
    assert fragment is None


def test_parse_did_invalid():
    resolver = DIDResolver()
    with pytest.raises(ValueError, match="Invalid DID"):
        resolver._parse_did("not-a-did")


def test_did_document_model():
    doc = DIDDocument(
        id="did:web:example.com",
        verificationMethod=[{
            "id": "did:web:example.com#key-1",
            "type": "Ed25519VerificationKey2020",
            "controller": "did:web:example.com",
            "publicKeyMultibase": "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK",
        }],
        authentication=["did:web:example.com#key-1"],
    )
    assert doc.id == "did:web:example.com"
    assert len(doc.verificationMethod) == 1
    assert len(doc.authentication) == 1


def test_get_verification_key():
    resolver = DIDResolver()
    doc = DIDDocument(
        id="did:web:example.com",
        verificationMethod=[{
            "id": "did:web:example.com#key-1",
            "type": "Ed25519VerificationKey2020",
        }],
    )
    key = resolver.get_verification_key(doc, "did:web:example.com#key-1")
    assert key["id"] == "did:web:example.com#key-1"


def test_get_verification_key_default():
    resolver = DIDResolver()
    doc = DIDDocument(
        id="did:web:example.com",
        verificationMethod=[{
            "id": "did:web:example.com#key-1",
            "type": "Ed25519VerificationKey2020",
        }],
    )
    key = resolver.get_verification_key(doc)
    assert key["type"] == "Ed25519VerificationKey2020"


def test_get_verification_key_not_found():
    resolver = DIDResolver()
    doc = DIDDocument(id="did:web:example.com", verificationMethod=[])
    with pytest.raises(ValueError, match="no verification methods"):
        resolver.get_verification_key(doc)
