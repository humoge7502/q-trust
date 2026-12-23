// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title EIP712Domain — shared domain-separator hashing for Q-Trust registries
/// @notice QT-42: the seven registries each carried an identical
///         keccak256(abi.encode(domainTypehash, nameHash, versionHash, chainId,
///         verifyingContract)) block in both initialize() and
///         _buildDomainSeparator(). One implementation here keeps the formula
///         (and any future change to it) in a single place.
/// @dev Not a base contract on purpose: these registries are live UUPS proxies
///      and their storage layout is frozen by contracts/storage-layout.snapshot.json.
///      Inheriting a base that held the cached separator would move slots.
library EIP712Domain {
    /// @dev Hash an EIP-712 domain for a contract on ``chainId``.
    ///      ``name`` is the same string each registry previously hashed inline
    ///      (for example "QTrustVendorRegistry").
    function hashDomain(
        bytes32 domainTypehash,
        string memory name,
        bytes32 versionHash,
        uint256 chainId,
        address verifyingContract
    ) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                domainTypehash,
                keccak256(bytes(name)),
                versionHash,
                chainId,
                verifyingContract
            )
        );
    }
}
