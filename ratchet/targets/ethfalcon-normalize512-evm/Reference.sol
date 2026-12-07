// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHFALCON@5d60fa17f98fc1ca5f1791d9145c5d81a18b6152 src/ZKNOX_falcon_core.sol (MIT).
//   Lines 19-41 (falcon_checkCompactRange) and lines 85-138 (falcon_normalize) of
//   src/ZKNOX_falcon_core.sol, plus lines 38-49, 97-129 (sigBound, q, qs1, _ZKNOX_NTT_Expand)
//   of src/ZKNOX_falcon_utils.sol, are copied verbatim. In falcon_core, s1 comes from
//   _ZKNOX_NTTINV_vectorized (< q) and hashed comes from hashToPointEVM/NIST (< q), while s2 is
//   an unvalidated 32-word compact signature vector whose range (< q) and centered L2 norm
//   (||h - s1||^2 + ||s2||^2 <= 34,034,726) are checked branchlessly by falcon_normalize.
pragma solidity ^0.8.25;

uint256 constant sigBound = 34034726;
uint256 constant q = 12289;
uint256 constant qs1 = 6144;

/// @notice Expands a compacted polynomial from 32 uint256 values to 512 uint256 values
/// @dev Unpacks 16 coefficients (each 16 bits) from each 256-bit word into separate uint256 values
/// @dev Inverse operation of _ZKNOX_NTT_Compact
/// @param a Compacted polynomial (exactly 32 uint256 words)
/// @return b Expanded polynomial (512 coefficients as separate uint256 values)
function _ZKNOX_NTT_Expand(uint256[] memory a) pure returns (uint256[] memory b) {
    if (a.length != 32) revert("invalid length");
    b = new uint256[](512);

    /*
    for (uint256 i = 0; i < 32; i++) {
        uint256 ai = a[i];
        for (uint256 j = 0; j < 16; j++) {
            b[(i << 4) + j] = (ai >> (j << 4)) & mask16;
        }
    }
    */

    assembly ("memory-safe") {
        let aa := a
        let bb := add(b, 32)
        for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
            aa := add(aa, 32)
            let ai := mload(aa)

            for { let j := 0 } lt(j, 16) { j := add(j, 1) } {
                mstore(add(bb, mul(32, add(j, shl(4, i)))), and(shr(shl(4, j), ai), 0xffff)) //b[(i << 4) + j] = (ai >> (j << 4)) & mask16;
            }
        }
    }

    return b;
}

/// @notice Checks that every 16-bit coefficient of a compacted polynomial is < q
/// @dev SWAR check over the 32 compact words. Each word is split into its even and odd 16-bit lanes,
///      placed in 32-bit slots, and 0xCFFF (= 2^16 - q) is added to every slot: a lane x is >= q
///      iff x + 2^16 - q carries into bit 16 of its slot. The maximum slot value is
///      0xffff + 0xcfff < 2^17, so no carry crosses slots.
/// @param a Compacted polynomial (must have exactly 32 words, otherwise false is returned)
/// @return result true iff a.length == 32 and all 512 coefficients are in [0, q)
function falcon_checkCompactRange(uint256[] memory a) pure returns (bool result) {
    if (a.length != 32) return false;
    assembly ("memory-safe") {
        let lanes := 0x0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff
        let bias := 0x0000cfff0000cfff0000cfff0000cfff0000cfff0000cfff0000cfff0000cfff
        let carry := 0x0001000000010000000100000001000000010000000100000001000000010000
        let bad := 0
        let ptr := add(a, 32)
        let endPtr := add(ptr, 1024)
        for {} lt(ptr, endPtr) { ptr := add(ptr, 32) } {
            let w := mload(ptr)
            bad := or(bad, or(add(and(w, lanes), bias), add(and(shr(16, w), lanes), bias)))
        }
        result := iszero(and(bad, carry))
    }
}

/// @notice Normalizes signature components and verifies L2 norm bound
/// @dev Core of Falcon verification algorithm:
///      1. Computes s1 = h - s1 (mod q) where h is hash-to-point result
///      2. Normalizes both s1 and s2 to centered representatives (-q/2, q/2]
///      3. Computes squared L2 norm: ||s1||² + ||s2||²
///      4. Verifies norm² <= sigBound = 34034726
/// @param s1 First signature component (will be overwritten with h - s1)
/// @param s2 Second signature component in compacted format (32 words)
/// @param hashed Hash-to-point result (512 coefficients)
/// @return result true if signature norm is valid, false otherwise
function falcon_normalize(
    uint256[] memory s1,
    uint256[] memory s2,
    uint256[] memory hashed // result of hashToPoint(signature.salt, msgs, q, n);
)
    pure
    returns (bool result)
{
    uint256 norm = 0;
    uint256 outOfRange = 0;

    assembly ("memory-safe") {
        // ||s1||^2 contribution. s1_i := (hashed_i - s1_i) mod q, centered in (-q/2, q/2].
        // 512 coefficients -> relative offsets 32..16384 inclusive => bound 16416.
        for { let offset := 32 } lt(offset, 16416) { offset := add(offset, 32) } {
            let s1i := addmod(mload(add(hashed, offset)), sub(q, mload(add(s1, offset))), q)
            let cond := gt(s1i, qs1)
            s1i := add(mul(cond, sub(q, s1i)), mul(sub(1, cond), s1i))
            norm := add(norm, mul(s1i, s1i))
        }

        // ||s2||^2 contribution. Expand the 32 compact words into 512 16-bit
        // coefficients, range-check each (< q, otherwise s_i and s_i+q are
        // interchangeable and the signature is malleable), and accumulate the
        // centered squared sum.
        let aa := s2
        for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
            aa := add(aa, 32)
            let ai := mload(aa)
            for { let j := 0 } lt(j, 16) { j := add(j, 1) } {
                let s2i := and(shr(shl(4, j), ai), 0xffff)
                outOfRange := or(outOfRange, iszero(lt(s2i, q)))
                let cond := gt(s2i, qs1)
                let centered := add(mul(cond, sub(q, s2i)), mul(sub(1, cond), s2i))
                norm := add(norm, mul(centered, centered))
            }
        }

        // accept iff norm <= sigBound, matching the reference (reject only norm > sigBound)
        result := and(iszero(outOfRange), iszero(gt(norm, sigBound)))
    }

    return result;
}

contract EthFalconNormalize512Reference {
    function normalize(uint256[32] calldata, uint256[32] calldata, uint256[32] calldata) external pure returns (bool) {
        uint256[] memory cs1 = new uint256[](32);
        uint256[] memory s2 = new uint256[](32);
        uint256[] memory ch = new uint256[](32);
        assembly ("memory-safe") {
            calldatacopy(add(cs1, 32), 4, 1024)
            calldatacopy(add(s2, 32), 1028, 1024)
            calldatacopy(add(ch, 32), 2052, 1024)
        }
        if (!falcon_checkCompactRange(cs1) || !falcon_checkCompactRange(ch)) revert();
        return falcon_normalize(_ZKNOX_NTT_Expand(cs1), s2, _ZKNOX_NTT_Expand(ch));
    }
}
