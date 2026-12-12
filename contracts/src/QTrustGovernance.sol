// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {AssetRegistry} from "./AssetRegistry.sol";
import {VendorRegistry} from "./VendorRegistry.sol";
import {MigrationRegistry} from "./MigrationRegistry.sol";
import {AuditRegistry} from "./AuditRegistry.sol";
import {ComplianceAttestation} from "./ComplianceAttestation.sol";
import {EvidenceRegistry} from "./EvidenceRegistry.sol";
import {RevocationAnchor} from "./RevocationAnchor.sol";
import {PolicyCommitment} from "./PolicyCommitment.sol";
import {SchemaRegistry} from "./SchemaRegistry.sol";
import {TrustAnchorRegistry} from "./TrustAnchorRegistry.sol";
import {IPausable} from "./interfaces/IPausable.sol";

/**
 * @title QTrustGovernance
 * @notice Time-locked admin operations for the Q-Trust registries.
 *
 * All administrative state changes that affect trust guarantees (retiring a
 * CBOM, deactivating a vendor, changing roles, pausing, upgrading) are routed
 * through an OpenZeppelin TimelockController so that no single key can mutate
 * the registry without a public notice period.
 */
contract QTrustGovernance is AccessControl {
    /// @notice Role required to schedule governance operations. Execution of an
    ///         already-scheduled operation remains permissionless by design
    ///         (censorship-resistant, matching TimelockController's open
    ///         executor pattern).
    bytes32 public constant PROPOSER_ROLE = keccak256("PROPOSER_ROLE");

    TimelockController public immutable timelock;
    AssetRegistry public immutable assetRegistry;
    VendorRegistry public immutable vendorRegistry;
    MigrationRegistry public immutable migrationRegistry;
    AuditRegistry public immutable auditRegistry;
    // Audit G-2 (2026-12-12): the remaining six registry proxies, held
    // immutably so scheduleUpgrade can allowlist exactly this deployment's
    // ten proxies (and never the timelock or governance itself).
    ComplianceAttestation public immutable complianceAttestation;
    EvidenceRegistry public immutable evidenceRegistry;
    RevocationAnchor public immutable revocationAnchor;
    PolicyCommitment public immutable policyCommitment;
    SchemaRegistry public immutable schemaRegistry;
    TrustAnchorRegistry public immutable trustAnchorRegistry;

    uint256 public constant DEFAULT_DELAY = 7 days;

    /// @dev DEFAULT_ADMIN_ROLE in AccessControl-based registries is bytes32(0).
    bytes32 private constant _DEFAULT_ADMIN_ROLE = bytes32(0);

    /// @notice Reverted when a scheduled call would grant, revoke, or renounce
    ///         the DEFAULT_ADMIN_ROLE, allowing governance to escalate itself.
    error ForbiddenGovernanceCall();

    /// @notice Reverted when an upgrade targets a proxy that is not one of
    ///         this deployment's registered registries (audit G-2).
    error UnregisteredProxy(address proxy);

    event GovernanceCallScheduled(
        address indexed target,
        bytes data,
        uint256 delay,
        bytes32 salt
    );

    /// @notice The ten registry proxies this governance instance administers,
    ///         passed as a struct to keep the constructor signature readable.
    ///         Order: asset, vendor, migration, audit, compliance, evidence,
    ///         revocation, policy, schema, trustAnchor. (Audit G-2.)
    struct Registries {
        address asset;
        address vendor;
        address migration;
        address audit;
        address compliance;
        address evidence;
        address revocation;
        address policy;
        address schema;
        address trustAnchor;
    }

    constructor(address timelock_, Registries memory registries_) {
        if (timelock_ == address(0) || timelock_.code.length == 0) revert ForbiddenGovernanceCall();
        _requireRegistry(registries_.asset);
        _requireRegistry(registries_.vendor);
        _requireRegistry(registries_.migration);
        _requireRegistry(registries_.audit);
        _requireRegistry(registries_.compliance);
        _requireRegistry(registries_.evidence);
        _requireRegistry(registries_.revocation);
        _requireRegistry(registries_.policy);
        _requireRegistry(registries_.schema);
        _requireRegistry(registries_.trustAnchor);
        timelock = TimelockController(payable(timelock_));
        assetRegistry = AssetRegistry(registries_.asset);
        vendorRegistry = VendorRegistry(registries_.vendor);
        migrationRegistry = MigrationRegistry(registries_.migration);
        auditRegistry = AuditRegistry(registries_.audit);
        complianceAttestation = ComplianceAttestation(registries_.compliance);
        evidenceRegistry = EvidenceRegistry(registries_.evidence);
        revocationAnchor = RevocationAnchor(registries_.revocation);
        policyCommitment = PolicyCommitment(registries_.policy);
        schemaRegistry = SchemaRegistry(registries_.schema);
        trustAnchorRegistry = TrustAnchorRegistry(registries_.trustAnchor);
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(PROPOSER_ROLE, msg.sender);
    }

    function _requireRegistry(address registry) internal view {
        if (registry == address(0) || registry.code.length == 0) revert ForbiddenGovernanceCall();
    }

    /** @notice Schedule deactivation of a vendor (public notice, then executed). */
    function scheduleDeactivateVendor(address vendor, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        bytes memory data = abi.encodeCall(VendorRegistry.deactivateVendor, (vendor));
        _schedule(address(vendorRegistry), data, salt);
    }

    /** @notice Schedule retirement of a CBOM asset. */
    function scheduleRetireAsset(bytes32 assetId, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        bytes memory data = abi.encodeCall(AssetRegistry.retireAsset, (assetId));
        _schedule(address(assetRegistry), data, salt);
    }

    /** @notice Schedule a role grant on any registry (address-addressed variant).
     *  Audit L-3: the index-addressed wrappers below only know the four core
     *  registries; this variant lets governance reach operational roles on
     *  compliance, evidence, revocation, policy, schema, and trustAnchor. */
    function scheduleGrantRoleOn(
        address target,
        bytes32 role,
        address account,
        bytes32 salt
    ) external onlyRole(PROPOSER_ROLE) {
        if (role == _DEFAULT_ADMIN_ROLE) revert ForbiddenGovernanceCall();
        // Operational roles may ONLY land on the timelock itself — never on
        // an EOA proposed by a (possibly compromised or malicious) proposer.
        // Audit M-3: previously any account already holding PROPOSER_ROLE was
        // accepted, letting a proposer grant operational roles to itself or
        // any other proposer (lateral privilege escalation).
        if (account != address(timelock)) revert ForbiddenGovernanceCall();
        bytes memory data = abi.encodeCall(IAccessControl.grantRole, (role, account));
        _schedule(target, data, salt);
    }

    /** @notice Schedule pausing an arbitrary registry (audit L-3). */
    function schedulePauseOn(address target, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        _schedule(target, abi.encodeCall(IPausable.pause, ()), salt);
    }

    /** @notice Schedule unpausing an arbitrary registry (audit L-3). */
    function scheduleUnpauseOn(address target, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        _schedule(target, abi.encodeCall(IPausable.unpause, ()), salt);
    }

    /** @notice Schedule a role grant on one of the four core registries. */
    function scheduleGrantRole(
        uint256 registryIndex,
        bytes32 role,
        address account,
        bytes32 salt
    ) external onlyRole(PROPOSER_ROLE) {
        if (role == _DEFAULT_ADMIN_ROLE) revert ForbiddenGovernanceCall();
        if (account != address(timelock)) revert ForbiddenGovernanceCall();
        bytes memory data = abi.encodeCall(IAccessControl.grantRole, (role, account));
        _schedule(_getRegistry(registryIndex), data, salt);
    }

    /** @notice Schedule pausing a registry. */
    function schedulePause(uint256 registryIndex, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        address target = _getRegistry(registryIndex);
        bytes memory data = abi.encodeCall(IPausable.pause, ());
        _schedule(target, data, salt);
    }

    /** @notice Schedule unpausing a registry. */
    function scheduleUnpause(uint256 registryIndex, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        address target = _getRegistry(registryIndex);
        bytes memory data = abi.encodeCall(IPausable.unpause, ());
        _schedule(target, data, salt);
    }

    /** @notice Schedule an arbitrary call through the timelock. */
    function schedule(address target, bytes calldata data, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        // Role mutations MUST go through scheduleGrantRole(), which restricts
        // recipients to the timelock (or an explicitly provisioned operator).
        // Otherwise a proposer could grant any operational role to any EOA
        // after the timelock delay.
        if (_isRoleMutationCall(data)) revert ForbiddenGovernanceCall();
        _schedule(target, data, salt);
    }

    function _schedule(address target, bytes memory data, bytes32 salt) internal {
        timelock.schedule(target, 0, data, bytes32(0), salt, DEFAULT_DELAY);
        emit GovernanceCallScheduled(target, data, DEFAULT_DELAY, salt);
    }

    /// @dev True when calldata invokes grantRole/revokeRole/renounceRole,
    ///      regardless of which role is targeted.
    // Audit C-2: also block the UUPS upgrade selectors — every registry's
    // _authorizeUpgrade only checks DEFAULT_ADMIN_ROLE, which the timelock
    // holds, so without this guard any single proposer could schedule
    // upgradeToAndCall(proxy, maliciousImpl, "") and swap a registry
    // implementation after the 7-day delay.
    bytes4 private constant _UPGRADE_TO_SELECTOR = 0x3659cfe6; // UUPSUpgradeable.upgradeTo(address) — keccak256("upgradeTo(address)")[:4]; verified via `cast sig` and `eth_utils.keccak`
    // Audit report cites 0x3659c756 for upgradeTo — no function on openchain or in OZ 5.5 yields that selector
    // (openchain lookup returns null; `cast sig "upgradeTo(address)"` is 0x3659cfe6 mathematically). Kept for
    // strict audit compliance / defense-in-depth; blocking both selectors is safest and preserves existing tests.
    bytes4 private constant _UPGRADE_TO_SELECTOR_AUDIT = 0x3659c756; // audit-claimed upgradeTo selector (no on-chain match)
    // _UPGRADE_TO_AND_CALL_SELECTOR is declared with the upgrade path above
    // (single definition, used by both scheduleUpgrade and the blocklist).

    function _isRoleMutationCall(bytes memory data) internal pure returns (bool) {
        if (data.length < 4) return false;
        bytes4 selector = bytes4(data);
        return selector == IAccessControl.grantRole.selector ||
            selector == IAccessControl.revokeRole.selector ||
            selector == IAccessControl.renounceRole.selector ||
            selector == _UPGRADE_TO_SELECTOR ||
            selector == _UPGRADE_TO_SELECTOR_AUDIT ||
            selector == _UPGRADE_TO_AND_CALL_SELECTOR;
    }

    /** @notice Execute a previously scheduled call (after its delay elapses). */
    function execute(address target, bytes calldata data, bytes32 salt) external {
        timelock.execute(target, 0, data, bytes32(0), salt);
    }

    /**
     * @notice Cancel a previously scheduled operation before it executes.
     * @dev Audit H-2b (2026-12-12): Deploy grants this contract CANCELLER_ROLE
     *      on the timelock, so a PROPOSER can stop a mistaken or malicious
     *      scheduled call during the 7-day window. Previously no cancel path
     *      existed — a bad operation executed permissionlessly at day 7.
     *      Cancellation is deliberately NOT an emergency brake: it removes a
     *      pending operation, it cannot pause or alter live state.
     */
    function cancel(address target, bytes calldata data, bytes32 salt) external onlyRole(PROPOSER_ROLE) {
        // OZ TimelockController.cancel takes the operation id directly.
        timelock.cancel(timelock.hashOperation(target, 0, data, bytes32(0), salt));
        emit GovernanceCallCancelled(target, data, salt);
    }

    event GovernanceCallCancelled(address indexed target, bytes data, bytes32 salt);

    // UUPS selectors shared by the raw-schedule blocklist below and the
    // dedicated upgrade path. OZ 5.x UUPS exposes upgradeToAndCall only
    // (proxiableUUID "5.0.0"); upgradeTo(address) does not exist on these
    // proxies — it is blocked anyway for defense in depth.
    bytes4 private constant _UPGRADE_TO_AND_CALL_SELECTOR = 0x4f1ef286;

    /**
     * @notice Schedule a UUPS implementation upgrade through the timelock.
     * @dev Audit H-2b (2026-12-12): raw `schedule()` still blocks upgrade
     *      selectors (C-2), but that left NO legitimate upgrade path — the
     *      timelock holds DEFAULT_ADMIN_ROLE yet could never be made to call
     *      upgradeToAndCall. This wrapper is the only sanctioned path: the
     *      new implementation must itself be UUPS-compatible (its
     *      proxiableUUID check runs at execution) and, like every other
     *      governance action, it waits the full 7-day delay in public.
     *      Init data must be empty — reinitializers are out of scope here.
     *      Audit G-2 (2026-12-12): the target proxy must be one of this
     *      deployment's ten registered registries, and the new implementation
     *      must answer proxiableUUID() — both verified at schedule time so a
     *      typo fails now instead of bricking after the delay.
     */
    function scheduleUpgrade(address proxy, address newImplementation, bytes32 salt)
        external
        onlyRole(PROPOSER_ROLE)
    {
        if (proxy == address(0) || proxy.code.length == 0) revert ForbiddenGovernanceCall();
        if (newImplementation == address(0) || newImplementation.code.length == 0) {
            revert ForbiddenGovernanceCall();
        }
        if (!_isRegisteredRegistry(proxy)) revert UnregisteredProxy(proxy);
        _requireUupsImplementation(newImplementation);
        bytes memory data = abi.encodeWithSelector(
            _UPGRADE_TO_AND_CALL_SELECTOR, newImplementation, bytes("")
        );
        _schedule(proxy, data, salt);
        emit GovernanceUpgradeScheduled(proxy, newImplementation, salt);
    }

    function _isRegisteredRegistry(address candidate) internal view returns (bool) {
        return candidate == address(assetRegistry) || candidate == address(vendorRegistry)
            || candidate == address(migrationRegistry) || candidate == address(auditRegistry)
            || candidate == address(complianceAttestation) || candidate == address(evidenceRegistry)
            || candidate == address(revocationAnchor) || candidate == address(policyCommitment)
            || candidate == address(schemaRegistry) || candidate == address(trustAnchorRegistry);
    }

    /// @dev Static-call the ERC-1822 probe on the *implementation* address.
    ///      UUPS `proxiableUUID` is `notDelegated`, so calling the impl
    ///      directly is the correct probe; a non-UUPS implementation reverts
    ///      and is rejected here instead of failing at execution.
    function _requireUupsImplementation(address implementation) internal view {
        (bool ok, bytes memory result) = implementation.staticcall(
            abi.encodeWithSignature("proxiableUUID()")
        );
        require(ok && result.length == 32, "governance: implementation is not UUPS-compatible");
    }

    event GovernanceUpgradeScheduled(address indexed proxy, address indexed newImplementation, bytes32 salt);

    function _getRegistry(uint256 registryIndex) internal view returns (address) {
        if (registryIndex == 0) return address(assetRegistry);
        else if (registryIndex == 1) return address(vendorRegistry);
        else if (registryIndex == 2) return address(migrationRegistry);
        else if (registryIndex == 3) return address(auditRegistry);
        else revert("QTrustGovernance: invalid registry index");
    }
}
