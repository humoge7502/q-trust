# sdk/qtrust/__init__.py
"""Q-Trust SDK -- Post-Quantum Cryptography migration."""
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _distribution_version

from .bundle import (
    BundleVerification,
    VerificationChecklist,
    verify_bundle,
    verify_bundle_file,
)
from .cbom_models import (
    CostEstimate,
    CycloneDXBOM,
    CycloneDXComponent,
    EvidenceEntry,
    EvidenceLedger,
    MigrationPhase,
    convert_to_cyclonedx,
    generate_evidence_ledger,
    generate_migration_roadmap,
)
from .did import DIDDocument, DIDResolver
from .ipfs import PinataClient
from .risk import (
    ComplianceEngine,
    ComplianceFramework,
    ComplianceResult,
    ComplianceRule,
    QuantumVulnerability,
    RiskScore,
    RiskScoringEngine,
)
from .schema import CBOM, AssetRecord, CBOMEntry, MigrationRecord, ProductAttestation, VendorInfo
from .trust import Conflict, EvidenceContribution, TrustAssessment, TrustEvaluator
from .vc import (
    VCIssuer,
    VCPresenter,
    VCVerificationResult,
    VCVerifier,
    VerifiableCredential,
    VerifiablePresentation,
)


def __getattr__(name: str) -> object:
    """Lazily import ``QTrustClient`` so offline verifiers need no web3 stack.

    ``sdk/qtrust/bundle.py`` is documented as an offline verifier (``pip install
    base58 pynacl``). Importing ``qtrust.bundle`` imports this package first, so
    an eager ``from .client import QTrustClient`` (which imports ``web3`` and
    ``eth_account``) made offline verification impossible without a full chain
    toolchain. ``QTrustClient`` remains a top-level attribute and still raises
    the normal ``ImportError`` from ``web3`` if used without it installed.
    """
    if name == "QTrustClient":
        from .client import QTrustClient

        return QTrustClient
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


try:
    # The version in pyproject.toml, as installed. The literal only serves a
    # source checkout that was never installed; a test keeps the two equal.
    __version__ = _distribution_version("qtrust-sdk")
except PackageNotFoundError:
    __version__ = "2.3.1"
__all__ = [
    "BundleVerification",
    "CBOM",
    "CBOMEntry",
    "AssetRecord",
    "CostEstimate",
    "Conflict",
    "ComplianceEngine",
    "ComplianceFramework",
    "ComplianceResult",
    "ComplianceRule",
    "CycloneDXBOM",
    "CycloneDXComponent",
    "DIDDocument",
    "DIDResolver",
    "EvidenceContribution",
    "EvidenceEntry",
    "EvidenceLedger",
    "MigrationPhase",
    "MigrationRecord",
    "PinataClient",
    "ProductAttestation",
    "QTrustClient",
    "QuantumVulnerability",
    "RiskScoringEngine",
    "RiskScore",
    "TrustAssessment",
    "TrustEvaluator",
    "VCIssuer",
    "VCPresenter",
    "VCVerifier",
    "VCVerificationResult",
    "VendorInfo",
    "VerifiableCredential",
    "VerifiablePresentation",
    "VerificationChecklist",
    "convert_to_cyclonedx",
    "generate_evidence_ledger",
    "generate_migration_roadmap",
    "verify_bundle",
    "verify_bundle_file",
]
