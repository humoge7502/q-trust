// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import {ProxyDeploy} from "./helpers/ProxyDeploy.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {VendorRegistry} from "../src/VendorRegistry.sol";
import {MigrationRegistry} from "../src/MigrationRegistry.sol";
import {AuditRegistry} from "../src/AuditRegistry.sol";
import {ComplianceAttestation} from "../src/ComplianceAttestation.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {RevocationAnchor} from "../src/RevocationAnchor.sol";
import {PolicyCommitment} from "../src/PolicyCommitment.sol";
import {SchemaRegistry} from "../src/SchemaRegistry.sol";
import {TrustAnchorRegistry} from "../src/TrustAnchorRegistry.sol";
import {QTrustGovernance} from "../src/QTrustGovernance.sol";

contract QTrustGovernanceTest is Test {
    AssetRegistry assets;
    VendorRegistry vendors;
    MigrationRegistry migrations;
    AuditRegistry audits;
    ComplianceAttestation compliance;
    EvidenceRegistry evidence;
    RevocationAnchor revocation;
    PolicyCommitment policy;
    SchemaRegistry schemas;
    TrustAnchorRegistry trustAnchors;
    TimelockController timelock;
    QTrustGovernance governance;

    address deployer = address(0xA11CE0);
    address admin = address(0xAD1E1);
    address vendor = address(0xB0B0);

    function setUp() public {
        vm.startPrank(deployer);
        assets = ProxyDeploy.asset();
        vendors = ProxyDeploy.vendor();
        migrations = ProxyDeploy.migration(address(assets));
        audits = ProxyDeploy.audit(address(migrations));
        // Audit G-2: governance now immutably records all ten registries.
        compliance = ProxyDeploy.compliance();
        evidence = ProxyDeploy.evidence();
        revocation = ProxyDeploy.revocation();
        policy = ProxyDeploy.policy();
        schemas = ProxyDeploy.schema();
        trustAnchors = ProxyDeploy.trustAnchor();

        address[] memory proposers = new address[](1);
        proposers[0] = admin;
        address[] memory executors = new address[](1);
        executors[0] = admin;
        timelock = new TimelockController(2 days, proposers, executors, admin);

        bytes32 adminRole = 0x00;
        assets.grantRole(adminRole, address(timelock));
        vendors.grantRole(adminRole, address(timelock));
        migrations.grantRole(adminRole, address(timelock));
        audits.grantRole(adminRole, address(timelock));

        governance = new QTrustGovernance(
            address(timelock),
            QTrustGovernance.Registries({
                asset: address(assets),
                vendor: address(vendors),
                migration: address(migrations),
                audit: address(audits),
                compliance: address(compliance),
                evidence: address(evidence),
                revocation: address(revocation),
                policy: address(policy),
                schema: address(schemas),
                trustAnchor: address(trustAnchors)
            })
        );
        vm.stopPrank();

        // The governance wrapper is the proposer and executor for the timelock.
        bytes32 proposerRole = timelock.PROPOSER_ROLE();
        bytes32 executorRole = timelock.EXECUTOR_ROLE();
        vm.prank(admin);
        timelock.grantRole(proposerRole, address(governance));
        vm.prank(admin);
        timelock.grantRole(executorRole, address(governance));

        vm.startPrank(deployer);
        assets.renounceRole(adminRole, deployer);
        vendors.renounceRole(adminRole, deployer);
        migrations.renounceRole(adminRole, deployer);
        audits.renounceRole(adminRole, deployer);
        vm.stopPrank();
    }

    function test_DeployerCannotDirectlyDeactivateVendor() public {
        vm.startPrank(deployer);
        vendors.registerVendor(vendor, "ACME", "ipfs://");
        vm.expectRevert();
        vendors.deactivateVendor(vendor);
        vm.stopPrank();
    }

    function test_ScheduleThenExecuteDeactivateVendor() public {
        vm.startPrank(deployer);
        vendors.registerVendor(vendor, "ACME", "ipfs://");
        assertTrue(vendors.isVendorActive(vendor));

        bytes32 salt = keccak256("deactivate-vendor-1");
        governance.scheduleDeactivateVendor(vendor, salt);
        vm.stopPrank();

        // Still active during the notice period.
        assertTrue(vendors.isVendorActive(vendor));

        // Advance past the 7-day delay and execute as the executor.
        vm.warp(block.timestamp + 8 days);
        vm.prank(admin);
        governance.execute(
            address(vendors),
            abi.encodeCall(VendorRegistry.deactivateVendor, (vendor)),
            salt
        );

        assertFalse(vendors.isVendorActive(vendor));
    }

    function test_AdminRoleHeldByTimelockNotDeployer() public view {
        assertEq(
            assets.hasRole(0x00, address(timelock)),
            true,
            "timelock must hold admin on AssetRegistry"
        );
        assertEq(
            assets.hasRole(0x00, deployer),
            false,
            "deployer must not hold admin after renounce"
        );
        assertEq(
            vendors.hasRole(0x00, address(timelock)),
            true,
            "timelock must hold admin on VendorRegistry"
        );
    }

    function test_DeployerKeepsOperationalRoles() public view {
        assertTrue(assets.hasRole(assets.REGISTRAR_ROLE(), deployer));
        assertTrue(vendors.hasRole(vendors.VENDOR_ADMIN_ROLE(), deployer));
        assertTrue(migrations.hasRole(migrations.MIGRATOR_ROLE(), deployer));
        assertTrue(migrations.hasRole(migrations.AUDITOR_ROLE(), deployer));
    }

    function test_ScheduleRetireAssetViaGovernance() public {
        bytes32 cbomHash = keccak256("cbom-1");
        vm.startPrank(deployer);
        bytes32 assetId = assets.registerCBOM(cbomHash, "ipfs://cbom-1");
        bytes32 salt = keccak256("retire-1");
        governance.scheduleRetireAsset(assetId, salt);
        vm.stopPrank();

        assertTrue(assets.getAsset(assetId).active, "asset still active during delay");

        vm.warp(block.timestamp + 8 days);
        vm.prank(admin);
        governance.execute(
            address(assets),
            abi.encodeCall(AssetRegistry.retireAsset, (assetId)),
            salt
        );
        assertFalse(assets.getAsset(assetId).active, "asset retired after delay");
    }

    function test_ScheduleGrantRoleThroughTimelock() public {
        bytes32 registrarRole = assets.REGISTRAR_ROLE();
        bytes32 salt = keccak256("grant-registrar");
        vm.startPrank(deployer);
        // Operational roles may only be granted to the timelock itself (or an
        // account already holding PROPOSER_ROLE) — never an arbitrary EOA.
        governance.scheduleGrantRole(0, registrarRole, address(timelock), salt);
        vm.stopPrank();

        assertFalse(assets.hasRole(registrarRole, address(timelock)), "role not granted yet");

        vm.warp(block.timestamp + 8 days);
        vm.prank(admin);
        governance.execute(
            address(assets),
            abi.encodeCall(IAccessControl.grantRole, (registrarRole, address(timelock))),
            salt
        );
        assertTrue(assets.hasRole(registrarRole, address(timelock)), "role granted via timelock");
    }

    function test_ScheduleGrantRoleToArbitraryAccountReverts() public {
        bytes32 registrarRole = assets.REGISTRAR_ROLE();
        vm.prank(deployer);
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.scheduleGrantRole(0, registrarRole, makeAddr("attacker"), keccak256("evil"));
    }

    function test_RawScheduleCannotCarryOperationalRoleGrant() public {
        // Regression test (audit High #13): raw schedule() must not be able to
        // carry grantRole calldata for ANY role — operational grants have to
        // go through the account-restricted scheduleGrantRole().
        bytes32 registrarRole = assets.REGISTRAR_ROLE();
        vm.prank(deployer);
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.schedule(
            address(assets),
            abi.encodeCall(IAccessControl.grantRole, (registrarRole, makeAddr("attacker"))),
            keccak256("bypass-attempt")
        );
    }

    function test_RawScheduleCannotCarryDefaultAdminGrant() public {
        vm.prank(deployer);
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.schedule(
            address(assets),
            abi.encodeCall(IAccessControl.grantRole, (bytes32(0), makeAddr("attacker"))),
            keccak256("admin-bypass-attempt")
        );
    }

    function test_NonProposerCannotSchedule() public {
        vm.prank(makeAddr("random-caller"));
        vm.expectRevert();
        governance.scheduleDeactivateVendor(makeAddr("vendor"), keccak256("s"));
    }

    function test_ExecutionRemainsPermissionless() public {
        // Anyone — not only the proposer — may execute an already-scheduled,
        // delay-elapsed operation (censorship-resistant execution).
        bytes32 salt = keccak256("open-execute");
        vm.startPrank(deployer);
        vendors.registerVendor(vendor, "ACME", "ipfs://");
        governance.scheduleDeactivateVendor(vendor, salt);
        vm.stopPrank();
        vm.warp(block.timestamp + 8 days);
        vm.prank(makeAddr("anyone"));
        governance.execute(
            address(vendors),
            abi.encodeCall(VendorRegistry.deactivateVendor, (vendor)),
            salt
        );
        assertFalse(vendors.isVendorActive(vendor), "executed by third party");
    }

    // ------------------------------------------------------------------
    // H-2b (2026-12-12): cancel stops a scheduled op; upgrades have exactly
    // one sanctioned path (scheduleUpgrade), raw schedule stays blocked.
    // ------------------------------------------------------------------
    function _grantCanceller() internal {
        // The timelock's admin is the timelock itself post-construction, so
        // the grant must ride a self-administered timelock call — the same
        // pattern Deploy uses between construction and renunciation.
        bytes memory grantData = abi.encodeCall(
            IAccessControl.grantRole, (timelock.CANCELLER_ROLE(), address(governance))
        );
        vm.prank(admin);
        timelock.schedule(address(timelock), 0, grantData, bytes32(0), keccak256("grant-canceller"), 2 days);
        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(admin);
        timelock.execute(address(timelock), 0, grantData, bytes32(0), keccak256("grant-canceller"));
    }

    function test_CancelRemovesScheduledOperation() public {
        _grantCanceller();
        vm.startPrank(deployer);
        vendors.registerVendor(vendor, "ACME", "ipfs://");
        bytes32 salt = keccak256("cancel-me");
        governance.scheduleDeactivateVendor(vendor, salt);
        bytes memory data = abi.encodeCall(VendorRegistry.deactivateVendor, (vendor));
        bytes32 id = keccak256(abi.encode(address(vendors), uint256(0), data, bytes32(0), salt));
        assertTrue(timelock.isOperationPending(id), "H2b: op must be pending pre-cancel");
        governance.cancel(address(vendors), data, salt);
        vm.stopPrank();
        assertFalse(timelock.isOperationPending(id), "H2b: op must be gone post-cancel");
        assertTrue(vendors.isVendorActive(vendor), "H2b: vendor untouched by cancel");
    }

    function test_CancelRequiresProposerRole() public {
        _grantCanceller();
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        governance.cancel(address(vendors), abi.encodeCall(VendorRegistry.deactivateVendor, (vendor)), keccak256("x"));
    }

    function test_ScheduleUpgradeQueuesTimelockUpgrade() public {
        // A fresh UUPS implementation (code exists, never becomes admin).
        address newImpl = address(new AssetRegistry());
        bytes32 salt = keccak256("upgrade-assets");
        vm.prank(deployer);
        governance.scheduleUpgrade(address(assets), newImpl, salt);

        bytes memory data = abi.encodeWithSelector(0x4f1ef286, newImpl, bytes(""));
        bytes32 id = keccak256(abi.encode(address(assets), uint256(0), data, bytes32(0), salt));
        assertTrue(timelock.isOperationPending(id), "H2b: upgrade must be queued on the timelock");
    }

    function test_ScheduleUpgradeRejectsZeroAddresses() public {
        address newImpl = address(new AssetRegistry());
        vm.startPrank(deployer);
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.scheduleUpgrade(address(0), newImpl, keccak256("u1"));
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.scheduleUpgrade(address(assets), address(0), keccak256("u2"));
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.scheduleUpgrade(address(assets), address(0xBEEF), keccak256("u3"));
        vm.stopPrank();
    }

    function test_RawScheduleStillBlocksUpgradeSelectors() public {
        vm.startPrank(deployer);
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        governance.schedule(
            address(assets), abi.encodeWithSelector(0x4f1ef286, address(0xBEEF), bytes("")), keccak256("raw-upgrade")
        );
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Audit G-2 (2026-12-12): scheduleUpgrade must allowlist the ten
    // registered registry proxies and probe UUPS compatibility at
    // schedule time — previously any proxy/impl with code was accepted.
    // ------------------------------------------------------------------

    /// @dev Minimal non-UUPS contract: has code, no proxiableUUID().
    function _nonUupsImpl() internal returns (address) {
        return address(new NonUups());
    }

    function test_G2_ScheduleUpgradeRejectsUnregisteredProxy() public {
        address newImpl = address(new AssetRegistry());
        address strangerProxy = address(new AssetRegistry()); // codeless-target
        // A real proxy that is simply not one of the ten registered ones:
        address foreign = address(ProxyDeploy.asset());
        vm.startPrank(deployer);
        vm.expectRevert(
            abi.encodeWithSelector(QTrustGovernance.UnregisteredProxy.selector, foreign)
        );
        governance.scheduleUpgrade(foreign, newImpl, keccak256("g2-foreign"));
        // The timelock and governance themselves are never upgrade targets.
        vm.expectRevert(
            abi.encodeWithSelector(QTrustGovernance.UnregisteredProxy.selector, address(timelock))
        );
        governance.scheduleUpgrade(address(timelock), newImpl, keccak256("g2-timelock"));
        vm.expectRevert(
            abi.encodeWithSelector(QTrustGovernance.UnregisteredProxy.selector, address(governance))
        );
        governance.scheduleUpgrade(address(governance), newImpl, keccak256("g2-self"));
        vm.stopPrank();
        // silence unused-var lint for the codeless-target fixture
        assertGt(strangerProxy.code.length, 0);
    }

    function test_G2_ScheduleUpgradeRejectsNonUupsImplementation() public {
        // Deploy BEFORE expectRevert: argument evaluation would otherwise
        // consume the armed expectation.
        address nonUups = _nonUupsImpl();
        vm.prank(deployer);
        vm.expectRevert(bytes("governance: implementation is not UUPS-compatible"));
        governance.scheduleUpgrade(address(assets), nonUups, keccak256("g2-non-uups"));
    }

    function test_G2_ScheduleUpgradeAcceptsRegisteredTrustInfraProxy() public {
        // RevocationAnchor is one of the six newly-registered proxies.
        address newImpl = address(new RevocationAnchor());
        bytes32 salt = keccak256("g2-revocation");
        vm.prank(deployer);
        governance.scheduleUpgrade(address(revocation), newImpl, salt);

        bytes memory data = abi.encodeWithSelector(0x4f1ef286, newImpl, bytes(""));
        bytes32 id = keccak256(abi.encode(address(revocation), uint256(0), data, bytes32(0), salt));
        assertTrue(timelock.isOperationPending(id), "G2: trust-infra proxy upgrade must queue");
    }

    function test_G2_ConstructorRejectsZeroRegistry() public {
        vm.expectRevert(QTrustGovernance.ForbiddenGovernanceCall.selector);
        new QTrustGovernance(
            address(timelock),
            QTrustGovernance.Registries({
                asset: address(assets),
                vendor: address(vendors),
                migration: address(migrations),
                audit: address(audits),
                compliance: address(compliance),
                evidence: address(evidence),
                revocation: address(revocation),
                policy: address(policy),
                schema: address(schemas),
                trustAnchor: address(0)
            })
        );
    }
}

contract NonUups {
    function ping() external pure returns (uint256) {
        return 1;
    }
}
