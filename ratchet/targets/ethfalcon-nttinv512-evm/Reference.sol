// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHFALCON@5d60fa17f98fc1ca5f1791d9145c5d81a18b6152 src/ZKNOX_NTT_falcon.sol (MIT).
//   Lines 106-194 (_ZKNOX_NTTINV_vectorized) of src/ZKNOX_NTT_falcon.sol, lines 19-41
//   (falcon_checkCompactRange) of src/ZKNOX_falcon_core.sol, and lines 32-46, 72-129
//   (n, nm1modq, q, _ZKNOX_NTT_Compact, _ZKNOX_NTT_Expand) of src/ZKNOX_falcon_utils.sol are
//   copied verbatim. Every input coefficient must be < q = 12289 (enforced by upstream's
//   falcon_checkCompactRange, matching _ZKNOX_VECMULMOD outputs at every call site), else revert.
pragma solidity ^0.8.25;

uint256 constant n = 512;
uint256 constant nm1modq = 12265;
uint256 constant q = 12289;

/// @notice Compacts an expanded polynomial from 512 uint256 values to 32 uint256 values
/// @dev Packs 16 coefficients (each 16 bits) into each 256-bit word
/// @dev Each word stores coefficients as: word = c0 | (c1<<16) | (c2<<32) | ... | (c15<<240)
/// @dev Each input is masked to 16 bits so that an out-of-range input cannot spill into the neighbouring
///      coefficients (inputs are expected < 2^16; Falcon coefficients are < q). Not on the verifiers'
///      hot path (falcon_core skips the compact/expand round trip), so the masking costs them nothing.
/// @param a Expanded polynomial (exactly 512 coefficients as separate uint256 values)
/// @return b Compacted polynomial (32 uint256 words, each containing 16 coefficients)
function _ZKNOX_NTT_Compact(uint256[] memory a) pure returns (uint256[] memory b) {
    if (a.length != 512) revert("invalid length");
    b = new uint256[](32);

    assembly ("memory-safe") {
        let aa := a
        let bb := add(b, 32)
        for { let i := 0 } lt(i, 512) { i := add(i, 1) } {
            aa := add(aa, 32)
            let bi := add(bb, mul(32, shr(4, i))) //shr(4,i)*32 !=shl(1,i)
            mstore(bi, xor(mload(bi), shl(shl(4, and(i, 0xf)), and(mload(aa), 0xffff))))
        }
    }

    return b;
}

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

/// @notice In-place inverse NTT over Z_q, including the final scaling by n^-1
/// @dev PRECONDITION: every input coefficient must be < q. The butterfly computes U - V as
///      addmod(U, sub(q, V), q), which underflows (and gives a wrong result, since 2^256 is not 0 mod q)
///      when V > q. All callers feed it _ZKNOX_VECMULMOD outputs, which are reduced mod q.
/// @param a 512 coefficients, each < q (modified in place)
/// @return a the inverse NTT of a, coefficients in [0, q)
function _ZKNOX_NTTINV_vectorized(uint256[] memory a) pure returns (uint256[] memory) {
    uint256[32] memory psirev = [
        0x222b0db009f121dc066e2b452386191d05192d2f19991026141a203605c70001,
        0x12d525b20a4103b502330b9f0bbe0ab819a111ef1c62193d0d00169113722aba,
        0x23ee005110e003e80b9313200beb26c30499109f06630ad0008c073d120302d6,
        0x26f2049203bb03160c81243b1c23052e1d130abb0c3f21811d3c0de1042608f6,
        0x3b90ea42cc6197a26552f8b276c13cb20940ce01e9d26a511022f7f24ec14fe,
        0xb1a2e212c032ff809a42eae19622de106891f4b14d3137d10510e002a9c09dd,
        0xe6e143b06df0e7b22cb016309f4108721cc227e2f7015a60aab0f5c131a1717,
        0x2b151edd1de9167b26872eb32a6d296128240cd92d28235824c0232d13e40829,
        0x95f0d4814470c400bb82d6224392f0e15b72e5d088229f920701cd822362e25,
        0xcaf0a7e0f8a0b99094224d01b2d224b29a3084e1ae2238f04810b4408c90fd0,
        0x22dd296820280cc70b1f113e27831eed13b20901202c25ac1bb60adc131f2a35,
        0x278b20b60071133700a023b400031eac21cd1cb71b5625710592122e298206f1,
        0x42927a2019412252b711b6404b723512e141000154426b410f101b32a9f2889,
        0x2c171c6e1c2110bc137006470ec4036b098521c3187b24560a06088b17970976,
        0x2c08131529a113dc2fe60bfa0eb305a02a002f0f1d97102f0a7621891c660221,
        0x26a02e4713ed042b2e7b2cfc0ef9213f2e9f1d040b6019bf1c6d09b124d60415,
        0x1b261abb218318342e2d0f942ec5017e07f10f9e20da287f054f153b2c3404e6,
        0x2d732214295b283e15991bab23820038180916e615270e3b1cad17f92e7106c0,
        0x1c2a0cbe2788020a10e41ccd0feb1b3e04fe0928284c15c60dba041118dc03fa,
        0x117312b515a11d741ea0155000930ecd181b0eea2b5b0a7b20ed1abc11b8041a,
        0xbd515da1d53190310752e092703025d01a50ff021ef184d0e10234218441210,
        0x3a00f1223503eb285d139103751778226c16312f7304510b1c229303cf1f8d,
        0x2d5c16f217a70d082ad60ace0034239b29d601af09c918ef208c0b172f6a084f,
        0x14790b6810490c37155c2c0f0d9a2cee1c401da71d550d7500c02ad81cd10801,
        0x26662d5621b90040061e196b0b8409c70c3306d30bee156e1151171f21071489,
        0xfef04222c672e48285b1f1f2ba927e320332d3c0c4e2ada1f710df217b10343,
        0x23001f3700a8257d18b813f207aa29c717ea09fb144004b02ab1208d17e71b50,
        0x2eda182e197b2d750fb020140eb20b672ebc057c047a03b4189b2b7a0e900fd1,
        0x206a0f810acf2f652718190d07ef1b2c21452e5f18ed01c51acc12a612812af4,
        0x242b1fee26c8073324a52f2722970dc920862dc11803098f285f08030b42070d,
        0xab216ec166725a20bc129642f532d2e07b70ead2ea624940cf301aa28bf1d6f,
        0x2fd02b1218e62a3609c405d1062f17362a192ea307171afa1b0808090c821e74
    ];

    uint256 t = 1;
    uint256 m = n;

    assembly ("memory-safe") {
        let base := add(a, 32)

        for {} gt(m, 1) {} {
            let h := shr(1, m)
            let t_bytes := shl(5, t)
            let stride := shl(1, t_bytes) // 2 * t * 32

            let group_ptr := base

            for { let i := 0 } lt(i, h) { i := add(i, 1) } {
                // Twiddle factor extraction (unchanged)
                let hi := add(h, i)
                let S := mload(add(psirev, shl(5, shr(4, hi))))
                S := and(shr(shl(4, and(hi, 0xf)), S), 0xffff)

                // OPTIMIZATION: pointer-based butterfly
                let ptr := group_ptr
                let ptr_end := add(ptr, t_bytes)

                for {} lt(ptr, ptr_end) { ptr := add(ptr, 32) } {
                    let U := mload(ptr)
                    let ptr_t := add(ptr, t_bytes)
                    let V := mload(ptr_t)
                    mstore(ptr_t, mulmod(addmod(U, sub(q, V), q), S, q))
                    mstore(ptr, addmod(U, V, q))
                }

                group_ptr := add(group_ptr, stride)
            }
            t := shl(1, t)
            m := shr(1, m)
        }

        // Final scaling — pointer-based
        let ptr := base
        let ptr_end := add(base, shl(5, n)) // n * 32
        for {} lt(ptr, ptr_end) { ptr := add(ptr, 32) } {
            mstore(ptr, mulmod(mload(ptr), nm1modq, q))
        }
    }

    return a;
}

contract EthFalconNttInv512Reference {
    function nttInv(uint256[32] calldata) external pure returns (uint256[32] memory) {
        uint256[] memory c = new uint256[](32);
        assembly ("memory-safe") {
            calldatacopy(add(c, 32), 4, 1024)
        }
        if (!falcon_checkCompactRange(c)) revert();
        uint256[] memory res = _ZKNOX_NTT_Compact(_ZKNOX_NTTINV_vectorized(_ZKNOX_NTT_Expand(c)));
        assembly ("memory-safe") {
            return(add(res, 32), 1024)
        }
    }
}
