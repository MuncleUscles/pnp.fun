// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHDILITHIUM@f85ca80c446c2d59fcd68b5efe565275599bb1f9 src/ZKNOX_dilithium_core_packed.sol
//   (exp/packed-verifier, MIT). Line 40 (BadLength), lines 59-74 (unpackZPacked constants) and 201-262
//   (unpackZPacked) are copied verbatim.
// Only the contract at the bottom is new: it takes the 2,304-byte ML-DSA-44 z encoding (FIPS 204 BitPack,
//   18 bits per coefficient) as 72 calldata words, places it in a `bytes` of length 2304 (upstream's input
//   type, same bytes; allocated without a redundant zero-fill, since calldatacopy writes every byte), and
//   returns the 4 x 64 packed canonical words followed by normOk (257 words, raw).
pragma solidity ^0.8.25;

error BadLength();

// unpackZPacked constants (per 64-bit lane): fields f of 18 bits, z = gamma1 - f mod q,
// accepted iff f in [beta + 1, 2 gamma1 - beta - 1] = [79, 262065]
uint256 constant _M18 = 0x3ffff;
uint256 constant _M18X4 = 0x000000000003ffff000000000003ffff000000000003ffff000000000003ffff;
// even fields (0, 2) and odd fields (1, 3) of the 72-bit group, and the two
// multipliers that move field k to lane k (the other copies land above bit
// 17 of a lane and are masked away)
uint256 constant _ZME = 0x000000000000000000000000000000000000000000000000003ffff00003ffff;
uint256 constant _ZMO = 0x0000000000000000000000000000000000000000000000ffffc0000ffffc0000;
uint256 constant _ZCE = 0x0000000000000000000000000000000000000000100000000000000000000001;
uint256 constant _ZCO = 0x0000000000000000000000000000040000000000000000000000400000000000;
uint256 constant _B24 = 0x0000000001000000000000000100000000000000010000000000000001000000;
uint256 constant _ZLO = 0x0000000000ffffb10000000000ffffb10000000000ffffb10000000000ffffb1;
uint256 constant _ZHI = 0x000000000103ffb1000000000103ffb1000000000103ffb1000000000103ffb1;
uint256 constant _ZQG1 = 0x000000000081e001000000000081e001000000000081e001000000000081e001;
uint256 constant _ZCAN = 0x0000000000801fff0000000000801fff0000000000801fff0000000000801fff;
uint256 constant _SPREADH = 0x0000000000000000200000000000000040000000000000008000000000000001;

/// @notice Decode of the 2304-byte z region straight into the packed layout,
///         with the strict norm check ||z||inf < gamma1 - beta (FIPS 204 Alg. 3).
///         Note: the previous verifier loop rejected only ||z||inf > gamma1 - beta,
///         one value looser than the standard; a conforming signer never emits
///         |z_i| = gamma1 - beta, so valid signatures are unaffected.
///         Four coefficients of 18 bits (little-endian bit packing) are one
///         9-byte group and one packed word; the group is read as one word,
///         its 72 bits reassembled little-endian, split into four lanes, then
///         canonicalised and range-checked four lanes at a time.
/// @return zp 4 packed polynomials, canonical lanes (same values as unpackZ)
/// @return normOk true iff every coefficient satisfies the strict bound
function unpackZPacked(bytes memory zBytes) pure returns (uint256[][] memory zp, bool normOk) {
    if (zBytes.length != 2304) revert BadLength();
    zp = new uint256[][](4);
    // the four 64-word polynomials without the zero-fill: the decoder below writes every word
    assembly ("memory-safe") {
        let p := mload(0x40)
        for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
            mstore(p, 64)
            mstore(add(zp, add(32, shl(5, i))), p)
            p := add(p, 2080)
        }
        mstore(0x40, p)
    }
    uint256 bad;
    assembly ("memory-safe") {
        let src := add(zBytes, 32)
        for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
            let dst := add(mload(add(zp, add(32, shl(5, i)))), 32)
            // 32 pairs of groups per polynomial: 18 bytes read as one word (the
            // last read runs 14 bytes past the region, only the top 18 are used)
            // and byte-reversed once, so that byte k of the stream is bits
            // 8k .. 8k+7: the first group is bits 0..71, the second 72..143
            for { let e := add(dst, 0x800) } lt(dst, e) { dst := add(dst, 64) } {
                let w := mload(src)
                src := add(src, 18)
                w := or(
                    shr(8, and(w, 0xff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00)),
                    shl(8, and(w, 0x00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff))
                )
                w := or(
                    shr(16, and(w, 0xffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000)),
                    shl(16, and(w, 0x0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff))
                )
                w := or(
                    shr(32, and(w, 0xffffffff00000000ffffffff00000000ffffffff00000000ffffffff00000000)),
                    shl(32, and(w, 0x00000000ffffffff00000000ffffffff00000000ffffffff00000000ffffffff))
                )
                w := or(
                    shr(64, and(w, 0xffffffffffffffff0000000000000000ffffffffffffffff0000000000000000)),
                    shl(64, and(w, 0x0000000000000000ffffffffffffffff0000000000000000ffffffffffffffff))
                )
                w := or(shr(128, w), shl(128, w))
                {
                    let V := and(w, 0xffffffffffffffffff)
                    // the four fields to the four lanes: two multiplies
                    V := and(or(mul(and(V, _ZME), _ZCE), mul(and(V, _ZMO), _ZCO)), _M18X4)
                    // f >= 79 and f <= 262065, bit 24 of each lane; a clear bit is a failure
                    bad := or(bad, or(xor(and(add(V, _ZLO), _B24), _B24), xor(and(sub(_ZHI, V), _B24), _B24)))
                    // z = q + gamma1 - f, minus q where that is >= q
                    V := sub(_ZQG1, V)
                    mstore(dst, sub(V, mul(shr(24, and(add(V, _ZCAN), _B24)), 8380417)))
                }
                {
                    let V := and(shr(72, w), 0xffffffffffffffffff)
                    dst := add(dst, 32)
                    // the four fields to the four lanes: two multiplies
                    V := and(or(mul(and(V, _ZME), _ZCE), mul(and(V, _ZMO), _ZCO)), _M18X4)
                    // f >= 79 and f <= 262065, bit 24 of each lane; a clear bit is a failure
                    bad := or(bad, or(xor(and(add(V, _ZLO), _B24), _B24), xor(and(sub(_ZHI, V), _B24), _B24)))
                    // z = q + gamma1 - f, minus q where that is >= q
                    V := sub(_ZQG1, V)
                    mstore(dst, sub(V, mul(shr(24, and(add(V, _ZCAN), _B24)), 8380417)))
                    dst := sub(dst, 32)
                }
            }
        }
    }
    normOk = bad == 0;
}

contract MldsaUnpackZ256PackedTweak {
    function unpackZ(bytes32[72] calldata) external pure returns (uint256[257] memory) {
        bytes memory z;
        assembly ("memory-safe") {
            z := mload(0x40)
            mstore(z, 2304)
            calldatacopy(add(z, 32), 4, 2304)
            mstore(0x40, add(z, 2336))
        }
        (uint256[][] memory zp, bool normOk) = unpackZPacked(z);
        assembly ("memory-safe") {
            let out := mload(0x40)
            for { let i := 0 } lt(i, 4) { i := add(i, 1) } {
                mcopy(add(out, shl(11, i)), add(mload(add(zp, add(32, shl(5, i)))), 32), 2048)
            }
            mstore(add(out, 8192), normOk)
            return(out, 8224)
        }
    }
}
