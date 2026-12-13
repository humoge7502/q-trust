// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import "../../src/ComplianceAttestation.sol";
import "./ManifestBindingHandler.t.sol";

/// @title ManifestBindingInvariantTest — Mission 4.1 Phase 4
/// @notice Invariants over the manifest-binding lifecycle:
///         1. A bound manifest digest NEVER changes (bind-once holds).
///         2. getAssessmentStatus always returns a valid enum value.
///         3. A revoked attestation never reports Active again.
///         4. Ghost successes == on-chain bound count (no phantom binds).
///         5. (4.2) The run actually bound something — a run where every
///            bind failed must FAIL, not pass vacuously.
///         6. (4.2) Every successfully superseded id reports Superseded
///            (or Revoked, which outranks it) — never Active.
contract ManifestBindingInvariantTest is Test {
    ManifestBindingHandler internal handler;
    ComplianceAttestation internal ca;

    function setUp() public {
        handler = new ManifestBindingHandler();
        ca = handler.ca();
        targetContract(address(handler));
    }

    function invariant_BoundDigestNeverChanges() public view {
        uint256 n = handler.boundCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.boundIds(i);
            ComplianceAttestation.ManifestBinding memory b = ca.getManifestBinding(id);
            assertTrue(b.bound, "ghost-bound id is not bound on-chain");
            assertEq(b.manifestDigest, handler.boundDigest(id), "manifest digest changed after bind");
            assertTrue(b.manifestDigest != bytes32(uint256(1)), "double-bind poison marker tripped");
        }
    }

    function invariant_StatusAlwaysInEnum() public view {
        uint256 n = handler.boundCount();
        for (uint256 i = 0; i < n; i++) {
            uint256 s = uint256(ca.getAssessmentStatus(handler.boundIds(i)));
            assertLe(s, 4, "status outside AssessmentStatus enum");
        }
        // Unknown id → Unknown (0), never a crash.
        assertEq(uint256(ca.getAssessmentStatus(bytes32(uint256(999999)))), 0);
    }

    function invariant_RevokedNeverActive() public view {
        uint256 n = handler.boundCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.boundIds(i);
            ComplianceAttestation.Attestation memory a = ca.getAttestation(id);
            uint256 s = uint256(ca.getAssessmentStatus(id));
            if (a.revoked) {
                assertTrue(s != 1, "revoked attestation reported Active (1)");
            }
        }
    }

    function invariant_GhostMatchesChain() public view {
        assertEq(handler.bindSuccesses(), handler.boundCount(), "ghost/chain bind counts diverged");
        assertLe(handler.bindSuccesses(), handler.bindAttempts(), "successes exceed attempts");
    }

    /// Mission 4.2 anti-vacuity: foundry evaluates invariants after EVERY
    /// handler call, so a plain "bindSuccesses > 0" invariant fails the
    /// first calls of every run by construction, and afterInvariant()
    /// also fires during failure replay (runs: 0). The robust form gates
    /// on progress: once a run has made >50 handler calls, it must have
    /// produced at least one successful bind — the pre-4.2 harness never
    /// did (attestation-ID collisions), and passed vacuously.
    function invariant_BindsActuallyHappened() public view {
        if (handler.totalCalls() > 50) {
            assertGt(handler.bindSuccesses(), 0, "no successful bind after 50 calls - suite is vacuous");
        }
    }

    /// Mission 4.2: every id a successful bind superseded must report
    /// Superseded — or Revoked, which outranks supersession — never
    /// Active or Unknown. (Enum: Unknown=0, Active=1, Expired=2,
    /// Revoked=3, Superseded=4 — use names, not literals.)
    function invariant_SupersededReportsSuperseded() public view {
        for (uint256 i = 0; i < handler.supersededIdsLength(); i++) {
            bytes32 id = handler.supersededIds(i);
            ComplianceAttestation.AssessmentStatus s = ca.getAssessmentStatus(id);
            assertTrue(
                s == ComplianceAttestation.AssessmentStatus.Superseded
                    || s == ComplianceAttestation.AssessmentStatus.Revoked,
                "superseded id does not report Superseded/Revoked"
            );
        }
    }
}
