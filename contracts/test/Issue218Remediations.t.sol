// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {ProxyDeploy} from "./helpers/ProxyDeploy.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {TrustAnchorRegistry} from "../src/TrustAnchorRegistry.sol";
import {RevocationAnchor} from "../src/RevocationAnchor.sol";

/// @dev Exposes the internal dev/testnet grantee resolver for reverting
///      gate tests without opening a broadcast context.
contract DeployHarness is Deploy {
    function devGranteesExternal() external view returns (address[] memory) {
        return _devGrantees();
    }
}

/// @notice Regression tests for issue #218 items QT-01, QT-11, QT-41.
contract Issue218RemediationsTest is Test {
    uint256 internal constant DEPLOYER_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    // ------------------------------------------------------------------
    // QT-41: paged getters must not overflow on offset + limit; a retired
    // CBOM cannot be updated back into relevance.
    // ------------------------------------------------------------------
    function test_QT41_PagedGetters_NoOverflow_And_RetiredUpdateReverts() public {
        AssetRegistry assets = ProxyDeploy.asset();
        assets.grantRole(assets.REGISTRAR_ROLE(), address(this));
        bytes32 id1 = assets.registerCBOM(keccak256("cbom-1"), "ipfs://one");
        bytes32 id2 = assets.registerCBOM(keccak256("cbom-2"), "ipfs://two");

        // offset + limit would overflow uint256 before the saturating fix.
        (bytes32[] memory page, uint256 total) = assets.getAllAssetIds(1, type(uint256).max);
        assertEq(total, 2, "total assets");
        assertEq(page.length, 1, "saturated page length");
        assertEq(page[0], id2, "second asset on page");

        (bytes32[] memory orgPage, uint256 orgTotal) =
            assets.getAssetsByOrgPaged(address(this), 1, type(uint256).max);
        assertEq(orgTotal, 2, "org total");
        assertEq(orgPage.length, 1, "org saturated page");
        assertEq(orgPage[0], id2, "org second asset");

        // Retired assets are immutable history (QT-41).
        assets.retireAsset(id1);
        vm.expectRevert(abi.encodeWithSelector(AssetRegistry.AssetAlreadyRetired.selector, id1));
        assets.updateCBOM(id1, keccak256("cbom-1b"), "ipfs://one-b");
        (bytes32[] memory allPage,) = assets.getAllAssetIds(0, 10);
        assertGt(allPage.length, 0);
    }

    // ------------------------------------------------------------------
    // QT-11: PAUSER_ROLE is a pause-only emergency brake; unpause remains
    // with the admin/timelock, and the deployer loses the pauser role.
    // ------------------------------------------------------------------
    function test_QT11_PauserRole_IsSeparateFromAdmin() public {
        TrustAnchorRegistry trustAnchor = ProxyDeploy.trustAnchor();
        address guardian = address(0x6A4D);
        address stranger = address(0x57A);

        // The deployer (test contract) holds PAUSER_ROLE via initialize.
        trustAnchor.grantRole(trustAnchor.PAUSER_ROLE(), guardian);

        vm.prank(stranger);
        vm.expectRevert();
        trustAnchor.pause();

        vm.prank(guardian);
        trustAnchor.pause();
        assertTrue(trustAnchor.paused(), "guardian paused");

        // Unpause is NOT part of the guardian's pause-only role.
        vm.prank(guardian);
        vm.expectRevert();
        trustAnchor.unpause();
        trustAnchor.unpause();
        assertFalse(trustAnchor.paused(), "admin unpaused");
    }

    function test_QT11_Deploy_LosesDeployerPauserTimelockHoldsIt() public {
        vm.setEnv("QTRUST_DEPLOYER_PRIVATE_KEY", vm.toString(DEPLOYER_KEY));
        vm.setEnv("QTRUST_PAUSER_ADDRESS", "0x0000000000000000000000000000000000000000");
        address deployer = vm.addr(DEPLOYER_KEY);

        Deploy script = new Deploy();
        script.run();

        TimelockController timelock = script.lastTimelock();
        TrustAnchorRegistry trustAnchor = script.lastTrustAnchorRegistry();
        RevocationAnchor revocation = script.lastRevocationAnchor();

        assertFalse(
            trustAnchor.hasRole(trustAnchor.PAUSER_ROLE(), deployer),
            "QT-11: deployer must not keep PAUSER_ROLE"
        );
        assertTrue(
            trustAnchor.hasRole(trustAnchor.PAUSER_ROLE(), address(timelock)),
            "QT-11: default pauser is the timelock"
        );
        assertTrue(
            revocation.hasRole(revocation.PAUSER_ROLE(), address(timelock)),
            "QT-11: timelock holds pauser on revocation anchor"
        );
    }

    // ------------------------------------------------------------------
    // QT-01: Base Sepolia bootstrap is explicit, chain-gated and
    // allowlisted; without the opt-in it reverts, with it the allowlisted
    // relayer receives operational roles. (One sequential test: vm.setEnv
    // is process-global, so separate test functions sharing these env keys
    // would race under foundry's parallel test execution.)
    // ------------------------------------------------------------------
    function test_QT01_TestnetBootstrap_GatingAndAllowlist() public {
        address relayer = address(0xBEEF);
        vm.setEnv("QTRUST_DEPLOYER_PRIVATE_KEY", vm.toString(DEPLOYER_KEY));
        vm.setEnv("QTRUST_DEV_GRANTEE", "");
        vm.setEnv("QTRUST_TESTNET_GRANTEE", vm.toString(relayer));
        vm.chainId(84532);
        assertEq(block.chainid, 84532, "chainid set");

        // 1) No explicit opt-in -> revert.
        vm.setEnv("QTRUST_TESTNET_GRANTEE_ALLOWLIST", vm.toString(relayer));
        vm.setEnv("QTRUST_TESTNET_BOOTSTRAP", "false");
        DeployHarness harness = new DeployHarness();
        vm.expectRevert();
        harness.devGranteesExternal();

        // 2) Opt-in but the grantee is not in the allowlist -> revert.
        vm.setEnv("QTRUST_TESTNET_GRANTEE_ALLOWLIST", "0x00000000000000000000000000000000000000A1");
        vm.setEnv("QTRUST_TESTNET_BOOTSTRAP", "true");
        vm.expectRevert();
        harness.devGranteesExternal();

        // 3) Opt-in + allowlisted grantee -> operational roles granted.
        vm.setEnv("QTRUST_TESTNET_GRANTEE_ALLOWLIST", vm.toString(relayer));
        Deploy script3 = new Deploy();
        script3.run();

        AssetRegistry assets = script3.lastAssetRegistry();
        assertTrue(
            assets.hasRole(assets.REGISTRAR_ROLE(), relayer),
            "QT-01: allowlisted testnet grantee receives operational role"
        );
        address deployer = vm.addr(DEPLOYER_KEY);
        assertFalse(
            assets.hasRole(assets.REGISTRAR_ROLE(), deployer),
            "QT-01: deployer still renounces operational roles"
        );

        // Clean up the shared env for other suites.
        vm.setEnv("QTRUST_TESTNET_GRANTEE", "");
        vm.setEnv("QTRUST_TESTNET_GRANTEE_ALLOWLIST", "");
        vm.setEnv("QTRUST_TESTNET_BOOTSTRAP", "false");
    }
}
