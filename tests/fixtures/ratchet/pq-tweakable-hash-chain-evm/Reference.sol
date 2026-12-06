// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: STEPS iterations of a domain-separated tweakable Keccak hash
/// (WOTS+C-style chain step) y <- trunc_n(keccak256(pubSeed || adrs_t || y)), where the
/// low 32 bits of the 32-byte address carry the hash index t and n = 24 bytes.
/// The caller-supplied address must leave its hash-index slot zero.
contract TweakableHashChainReference {
    uint256 internal constant STEPS = 8;
    bytes32 internal constant N_MASK = bytes32(~uint256(type(uint64).max));

    function chain(bytes32 pubSeed, uint256 adrs, bytes32 x) external pure returns (bytes32 y) {
        require(uint32(adrs) == 0);
        y = x;
        for (uint256 t = 0; t < STEPS; t++) {
            y = keccak256(abi.encodePacked(pubSeed, adrs | t, y)) & N_MASK;
        }
    }
}
