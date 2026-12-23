// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import {ProxyDeploy} from "./helpers/ProxyDeploy.sol";
import "../src/ComplianceAttestation.sol";
import "../src/lib/StringBounds.sol";

/// @title ComplianceAttestationTest — coverage for TD8/L1 remediation paths
contract ComplianceAttestationTest is Test {
    ComplianceAttestation public registry;

    address attester = address(0xA77E);

    function setUp() public {
        registry = ProxyDeploy.compliance();
        registry.grantRole(registry.ATTESTER_ROLE(), attester);
    }

    function _attest(string memory framework) internal returns (bytes32 attestationId) {
        vm.prank(attester);
        attestationId = registry.attestCompliance(framework, 80, 10, 8, 2, keccak256("evd"), 30);
    }

    function test_AttestCompliance() public {
        bytes32 id = _attest("CNSA_2_0");
        ComplianceAttestation.Attestation memory att = registry.getAttestation(id);
        assertEq(att.framework, "CNSA_2_0");
        assertEq(att.score, 80);
        assertFalse(att.revoked);
        assertTrue(registry.isComplianceValid(id));
    }

    function test_RevertWhen_FrameworkTooLong() public {
        string memory longFramework = string(new bytes(65));
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(StringBounds.StringTooLong.selector, 65, 64)
        );
        registry.attestCompliance(longFramework, 80, 10, 8, 2, keccak256("evd"), 30);
    }

    function test_RevertWhen_RevokeReasonTooLong() public {
        bytes32 id = _attest("NIST_SP_800_131A");
        string memory longReason = string(new bytes(257));
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(StringBounds.StringTooLong.selector, 257, 256)
        );
        registry.revokeAttestation(id, longReason);
    }

    function test_RevertWhen_SignerLacksAttesterRole_SignedPath() public {
        // Regression test for the gasless role bypass: a valid signature from
        // an EOA WITHOUT ATTESTER_ROLE must be rejected.
        uint256 outsiderSk = 0x0A6D3;
        address outsider = vm.addr(outsiderSk);
        bytes memory sig = _signCompliance(outsiderSk, "CNSA_2_0", keccak256("evd"), 0, block.timestamp + 365 days);

        vm.prank(address(0xAE1A73));
        vm.expectRevert(abi.encodeWithSelector(ComplianceAttestation.NotAttester.selector, outsider));
        registry.attestComplianceSigned(
            "CNSA_2_0", 90, 10, 9, 1, keccak256("evd"), 30, 0, block.timestamp + 365 days,  sig
        );
    }

    function _signCompliance(
        uint256 sk,
        string memory framework,
        bytes32 evidenceHash,
        uint256 nonce,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "AttestCompliance(string framework,uint256 score,uint256 totalRules,"
                    "uint256 compliantCount,uint256 nonCompliantCount,bytes32 evidenceHash,"
                    "uint256 validityDays,uint256 nonce,uint256 deadline)"
                ),
                keccak256(bytes(framework)),
                uint256(90),
                uint256(10),
                uint256(9),
                uint256(1),
                evidenceHash,
                uint256(30),
                nonce,
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", registry.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_DomainSeparator_ChainFork_SignedStillVerifies() public {
        uint256 orgSk = 0x0A6C4;
        address orgSigner = vm.addr(orgSk);
        // The signed path now requires the signer to hold ATTESTER_ROLE
        // (role-bypass fix) — grant it before exercising the fork scenario.
        registry.grantRole(registry.ATTESTER_ROLE(), orgSigner);
        bytes32 sepBefore = registry.domainSeparator();

        // Simulate a chain fork: the separator must re-derive for chain 999.
        vm.chainId(999);
        assertFalse(registry.domainSeparator() == sepBefore, "separator must re-derive on new chainid");

        bytes memory sig = _signCompliance(orgSk, "CNSA_2_0", keccak256("fork-evd"), 0, block.timestamp + 365 days);

        vm.prank(address(0xAE1A73));
        bytes32 id = registry.attestComplianceSigned(
            "CNSA_2_0", 90, 10, 9, 1, keccak256("fork-evd"), 30, 0, block.timestamp + 365 days,  sig
        );

        assertTrue(id != bytes32(0), "signed attestation must verify on the forked chain");
        assertEq(registry.getAttestation(id).orgDid, orgSigner);
    }

    // ---- Mission 4 R-1: bound assessment manifest lifecycle ----

    function _sha40(string memory hex40) internal pure returns (bytes32 out) {
        // Left-align the ASCII hex in a bytes32 (first 32 chars fill it;
        // remaining chars are checked via length in the zero-check test).
        bytes memory b = bytes(hex40);
        require(b.length == 40, "sha40 len");
        for (uint256 i = 0; i < 32; i++) {
            out |= bytes32(uint256(uint8(b[i]))) << (248 - 8 * i);
        }
    }

    function _bound(string memory framework, bytes32 supersedes) internal returns (bytes32 id) {
        id = _attest(framework);
        // Attestation IDs derive from block.timestamp; successive binds in
        // one block would collide (DuplicateAttestation). Advance time.
        vm.warp(block.timestamp + 1);
        vm.prank(attester);
        registry.bindAssessmentManifest(
            id,
            "octocat/Spoon-Knife",
            _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("manifest"),
            "qtrust-inspector",
            "2.2.0",
            supersedes
        );
    }

    function test_BindManifest_StoresBinding() public {
        bytes32 id = _bound("CNSA_2_0", bytes32(0));
        ComplianceAttestation.ManifestBinding memory b = registry.getManifestBinding(id);
        assertTrue(b.bound);
        assertEq(b.repository, "octocat/Spoon-Knife");
        assertEq(b.engineId, "qtrust-inspector");
        assertEq(b.manifestDigest, keccak256("manifest"));
        assertEq(uint256(registry.getAssessmentStatus(id)), uint256(ComplianceAttestation.AssessmentStatus.Active));
    }

    function test_BindManifest_SecondBindReverts() public {
        bytes32 id = _bound("CNSA_2_0", bytes32(0));
        vm.startPrank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceAttestation.ManifestAlreadyBound.selector, id)
        );
        registry.bindAssessmentManifest(
            id, "octocat/Spoon-Knife", _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("m2"), "e", "v", bytes32(0)
        );
        vm.stopPrank();
    }

    function test_BindManifest_NonOwnerReverts() public {
        bytes32 id = _attest("CNSA_2_0");
        vm.prank(address(0xBEEF));
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceAttestation.NotOwner.selector, address(0xBEEF))
        );
        registry.bindAssessmentManifest(
            id, "octocat/Spoon-Knife", _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("m"), "e", "v", bytes32(0)
        );
    }

    function test_BindManifest_ZeroShaReverts() public {
        bytes32 id = _attest("CNSA_2_0");
        vm.prank(attester);
        vm.expectRevert(ComplianceAttestation.InvalidCommitSha.selector);
        registry.bindAssessmentManifest(
            id, "octocat/Spoon-Knife", bytes32(0), keccak256("m"), "e", "v", bytes32(0)
        );
    }

    function test_Supersession_MarksPriorSuperseded() public {
        bytes32 first = _bound("CNSA_2_0", bytes32(0));
        bytes32 second = _bound("CNSA_2_0", first);
        assertEq(uint256(registry.getAssessmentStatus(first)), uint256(ComplianceAttestation.AssessmentStatus.Superseded));
        assertEq(uint256(registry.getAssessmentStatus(second)), uint256(ComplianceAttestation.AssessmentStatus.Active));
        ComplianceAttestation.ManifestBinding memory b = registry.getManifestBinding(second);
        assertEq(b.supersedes, first);
    }

    function test_DoubleSupersessionReverts() public {
        // R-1 guard: a record may be superseded at most once (no branching).
        // 4.2: error args are now (supersededId, existingSuccessorId).
        bytes32 first = _bound("CNSA_2_0", bytes32(0));
        bytes32 second = _bound("CNSA_2_0", first);
        bytes32 third = _attest("CNSA_2_0");
        vm.warp(block.timestamp + 1);
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceAttestation.SupersedesMismatch.selector, first, second)
        );
        registry.bindAssessmentManifest(
            third, "octocat/Spoon-Knife", _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("m"), "e", "v", first
        );
    }

    function test_SelfSupersessionReverts() public {
        // 4.2: an attestation must never supersede itself — it would
        // report Superseded while still the live record.
        bytes32 id = _attest("CNSA_2_0");
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceAttestation.SelfSupersession.selector, id)
        );
        registry.bindAssessmentManifest(
            id, "octocat/Spoon-Knife", _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("m"), "e", "v", id
        );
    }

    function test_BindRevokedAttestationReverts() public {
        // 4.2: a revoked record must never become "bound" (which
        // downstream consumers could read as endorsement).
        bytes32 id = _attest("CNSA_2_0");
        vm.prank(attester);
        registry.revokeAttestation(id, "compromised");
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceAttestation.AttestationRevoked.selector, id)
        );
        registry.bindAssessmentManifest(
            id, "octocat/Spoon-Knife", _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("m"), "e", "v", bytes32(0)
        );
    }

    function test_SupersedeRevokedReverts() public {
        // 4.2: a revoked predecessor cannot be superseded either.
        bytes32 first = _attest("CNSA_2_0");
        vm.warp(block.timestamp + 1);
        vm.prank(attester);
        registry.revokeAttestation(first, "compromised");
        bytes32 second = _attest("CNSA_2_0");
        vm.warp(block.timestamp + 1);
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(ComplianceAttestation.SupersedesRevoked.selector, first)
        );
        registry.bindAssessmentManifest(
            second, "octocat/Spoon-Knife", _sha40("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            keccak256("m"), "e", "v", first
        );
    }

    function test_Status_ExpiredAndRevoked() public {
        bytes32 id = _bound("CNSA_2_0", bytes32(0));
        vm.warp(block.timestamp + 31 days);
        assertEq(uint256(registry.getAssessmentStatus(id)), uint256(ComplianceAttestation.AssessmentStatus.Expired));

        bytes32 id2 = _attest("NIST_SP_800_131A");
        vm.prank(attester);
        registry.revokeAttestation(id2, "compromised");
        assertEq(uint256(registry.getAssessmentStatus(id2)), uint256(ComplianceAttestation.AssessmentStatus.Revoked));
        assertEq(uint256(registry.getAssessmentStatus(bytes32(uint256(999)))), uint256(ComplianceAttestation.AssessmentStatus.Unknown));
    }

    // QT-25: expired signature reverts with SignatureExpired and leaves the nonce at zero.
    function test_RevertWhen_SignatureExpired() public {
        uint256 sk = 0x0A6C4;
        address signer = vm.addr(sk);
        registry.grantRole(registry.ATTESTER_ROLE(), signer);
        vm.warp(1_000_000);
        bytes memory sig = _signCompliance(sk, "CNSA_2_0", keccak256("expired-evd"), 0, 999_000);
        vm.prank(address(0xAE1A73));
        vm.expectRevert(abi.encodeWithSelector(ComplianceAttestation.SignatureExpired.selector, 999_000));
        registry.attestComplianceSigned(
            "CNSA_2_0", 90, 10, 9, 1, keccak256("expired-evd"), 30, 0, 999_000, sig
        );
        assertEq(registry.nonces(signer), 0, "expired signature must not consume the nonce");
    }
}
