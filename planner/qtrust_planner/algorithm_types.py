"""Torch-free cryptographic algorithm taxonomy.

Leaf module with no third-party imports. Callers that only need to classify
an algorithm name — the pure helpers in ``data_generator``, the outcome
simulator's estate builder, and their tests — can import from here without
pulling in torch or torch_geometric.

Why this module exists: ``data_generator`` imports torch at module scope.
``outcome_sim`` imports helpers from ``data_generator``, so anything importing
``outcome_sim`` inherits the torch requirement. On a host without those
wheels, importing ``.model`` raises ``ModuleNotFoundError`` during collection,
which aborts the *entire* pytest session rather than skipping only the tests
that actually need tensors. Extracting the pure definitions here lets those
suites run.

The implementation was previously duplicated verbatim in ``model`` and
``model_v3``; this module is now the single definition, and both re-export it.
"""
from __future__ import annotations

# Algorithm type encoding (used as a one-hot-ish scalar feature).
# The model is agnostic to the actual mapping; we just need a consistent integer.
ALGORITHM_TYPE_MAP = {
    "RSA": 0,
    "ECC": 1,
    "DSA": 2,
    "DH": 3,
    "ECDH": 4,
    "ECDSA": 5,
    "EdDSA": 6,
    "SHA": 7,
    "AES": 8,
    "HMAC": 9,
    "ChaCha20": 10,
    "ML-KEM": 11,   # post-quantum KEM (already PQC)
    "ML-DSA": 12,   # post-quantum DSA (already PQC)
    "SLH-DSA": 13,  # post-quantum hash-based (already PQC)
    "Unknown": 14,
}


def encode_algorithm_type(algorithm: str) -> int:
    """Map an algorithm name to an integer type code."""
    algorithm = algorithm.upper()
    _MAP_UPPER = {k.upper(): v for k, v in ALGORITHM_TYPE_MAP.items()}
    if algorithm in _MAP_UPPER:
        return _MAP_UPPER[algorithm]
    # X.509 signature OID names ("sha256WithRSAEncryption") and OpenSSL
    # display names start with the *hash* — match the signature algorithm
    # before falling back to prefix matching, so real TLS certs map to the
    # underlying key type (RSA/ECDSA/EdDSA), not "SHA".
    if "WITHRSA" in algorithm or algorithm.startswith("RSA"):
        return ALGORITHM_TYPE_MAP["RSA"]
    if "ECDSA" in algorithm:
        return ALGORITHM_TYPE_MAP["ECDSA"]
    if "ED25519" in algorithm or "ED448" in algorithm:
        return ALGORITHM_TYPE_MAP["EdDSA"]
    if "ID-ECPUBLICKEY" in algorithm or algorithm == "EC":
        return ALGORITHM_TYPE_MAP["ECC"]
    if "ML-KEM" in algorithm or "MLKEM" in algorithm or algorithm == "KYBER":
        return ALGORITHM_TYPE_MAP["ML-KEM"]
    if "ML-DSA" in algorithm or "MLDSA" in algorithm or algorithm == "DILITHIUM":
        return ALGORITHM_TYPE_MAP["ML-DSA"]
    if "SLH-DSA" in algorithm or "SLHDSA" in algorithm or "SPHINCS" in algorithm:
        return ALGORITHM_TYPE_MAP["SLH-DSA"]
    if "X25519" in algorithm or "X448" in algorithm:
        return ALGORITHM_TYPE_MAP["ECDH"]
    for prefix, code in _MAP_UPPER.items():
        if algorithm.startswith(prefix):
            return code
    return ALGORITHM_TYPE_MAP["Unknown"]


def _is_pqc_algorithm(algorithm_name: str) -> bool:
    """Return True if the algorithm name is a NIST PQC standard."""
    return algorithm_name.startswith(("ML-KEM", "ML-DSA", "SLH-DSA", "HQC", "FALCON"))


# Maps CBOM criticality strings to the 1-5 integer scale used by the
# synthetic generator (randint(1, 5)).
CRITICALITY_SCORES = {"low": 1, "medium": 2, "high": 3, "critical": 4}

# Default key sizes when a real asset record omits key_size.
_DEFAULT_KEY_SIZE = {"ECC": 256, "ECDSA": 256, "ECDH": 256, "EdDSA": 256, "SHA": 256}
