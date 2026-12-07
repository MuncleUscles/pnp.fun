// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHFALCON@5d60fa17f98fc1ca5f1791d9145c5d81a18b6152 src/ZKNOX_NTT_falcon.sol (MIT).
//   Lines 13-86 (_ZKNOX_NTTFW_vectorized) of src/ZKNOX_NTT_falcon.sol and lines 32-46, 72-129
//   (n, q, _ZKNOX_NTT_Compact, _ZKNOX_NTT_Expand) of src/ZKNOX_falcon_utils.sol are copied verbatim.
//   EthFalconNttFw512Reference exposes the exact compacted polynomial layout used by ETHFALCON
//   (32 uint256 words of 16 x 16-bit coefficients, n = 512, q = 12289; all 16-bit lanes are in
//   upstream's caller domain, matching falcon_core where s2 is expanded before norm/range checks).
pragma solidity ^0.8.25;

uint256 constant n = 512;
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

/// @notice In-place forward NTT over Z_q
/// @dev Correct for any uint256 input (products are reduced with mulmod before any subtraction).
/// @param a 512 coefficients (modified in place)
/// @return a the NTT of a, coefficients in [0, q)
function _ZKNOX_NTTFW_vectorized(uint256[] memory a) pure returns (uint256[] memory) {
    uint256[32] memory psirev = [
        uint256(0x16e40c7b04bc29930e25261022510dd61fdb166802d22ae80fcb1be72a3a0001),
        0x5471c8f1970230116c4139f1e1216602549244324622dce2c4c25c00a4f1d2c,
        0x270b2bdb222012c50e8023c2254612ee2ad313de0bc623802ceb2c462b6f090f,
        0x2d2b1dfe28c42f752531299e1f622b68093e24161ce1246e2c191f212fb00c13,
        0x27d81c1d0cd40b410ca902d9232807dd06a00594014e097a19861218112404ec,
        0x18ea1ce720a525561a5b00910d830e351f7a260d2e9e0d36218629221bc62193,
        0x2624056522011fb01c841b2e10b629780220169f0153265d000903fe01e024e7,
        0x1b030b1500821eff095c116423210f6d1c360895007609ac1687033b215d2c48,
        0x2bec0b2b26501394164224a112fd01620ec22108030501862bd61c1401ba0961,
        0x2de0139b0e78258b1fd2126a00f206012a61214e2407001b1c2506601cec03f9,
        0x268b186a277625fb0bab17860e3e267c2c96213d29ba1c911f4513e0139303ea,
        0x77805622e4e1f10094d1abd200101ed0cb02b4a149d04901ddc2e6d085f2bd8,
        0x2910067f1dd32a6f0a9014ab134a0e3411552ffe0c4d2f611cca2f900f4b0876,
        0x5cc1ce22525144b0a550fd527001c4f1114087e1ec324e2233a0fd906990d24,
        0x2031273824bd2b800c72151f27b3065e0db614d40b3126bf2468207725832352,
        0x1dc0dcb13290f910608277f01a41a4a00f30bc8029f244923c11bba22b926a2,
        0x118d237f27f814f9150728ea015e05e818cb29d22a30263d05cb171b04ef0031,
        0x129207422e57230e0b6d015b2154284a02d300ae069d24400a5f199a1915254f,
        0x28f424bf27fe07a2267217fe02400f7b22380d6a00da0b5c28ce093910130bd6,
        0x50d1d801d5b15352e3c171401a20ebc14d5281216f408e9009c253220800f97,
        0x20302171048717662c4d2b872a850145249a214f0fed2051028c168617d30127,
        0x14b1181a0f7405502b511bc126061817063a28571c0f17490a842f5910ca0d01,
        0x2cbe1850220f1090052723b302c50fce081e045810e207a601b9039a2bdf2012,
        0x1b780efa18e21eb01a932413292e23ce263a247d169629e32fc10e4802ab099b,
        0x2800133005292f41228c12ac125a13c10313226703f21aa523ca1fb824991b88,
        0x27b2009724ea0f75171226382e52062b0c662fcd2533052b22f9185a190f02a5,
        0x10742c320d6e24e52bb0008e19d00d9518892c8c1c7007a42c160dcc2f102fc7,
        0x1df117bd0cbf21f117b40e1220112e5c2da408fe01f81f8c16fe12ae1a27242c,
        0x2be71e4915450f14258604a6211717e621342f6e1ab11161128d1a601d4c1e8e,
        0x2c0717252bf022471a3b07b526d92b0314c3201613341f1d2df70879234313d7,
        0x294101901808135421c61ada191b17f82fc90c7f14561a6807c306a60ded028e,
        0x2b1b03cd1ac62ab207820f27206328102e83013c206d01d417cd0e7e154614db
    ];

    uint256 t = n;
    uint256 m = 1;

    assembly ("memory-safe") {
        let base := add(a, 32)

        for {} lt(m, n) {} {
            t := shr(1, t)
            let t_bytes := shl(5, t) // t * 32

            for { let i := 0 } lt(i, m) { i := add(i, 1) } {
                // Twiddle factor extraction (unchanged)
                let mi := add(m, i)
                let S := mload(add(psirev, shl(5, shr(4, mi))))
                S := and(shr(shl(4, and(mi, 0xf)), S), 0xffff)

                // OPTIMIZATION: pointer-based butterfly
                // ptr = base + j1 * 32 = base + 2*i*t*32 = base + i*t*64
                let ptr := add(base, shl(6, mul(i, t)))
                let ptr_end := add(ptr, t_bytes)

                for {} lt(ptr, ptr_end) { ptr := add(ptr, 32) } {
                    let U := mload(ptr)
                    let ptr_t := add(ptr, t_bytes)
                    let V := mulmod(mload(ptr_t), S, q)
                    mstore(ptr_t, addmod(U, sub(q, V), q))
                    mstore(ptr, addmod(U, V, q))
                }
            }
            m := shl(1, m)
        }
    }
    return a;
}

contract EthFalconNttFw512Reference {
    function nttFw(uint256[32] calldata) external pure returns (uint256[32] memory) {
        uint256[] memory c = new uint256[](32);
        assembly ("memory-safe") {
            calldatacopy(add(c, 32), 4, 1024)
        }
        uint256[] memory res = _ZKNOX_NTT_Compact(_ZKNOX_NTTFW_vectorized(_ZKNOX_NTT_Expand(c)));
        assembly ("memory-safe") {
            return(add(res, 32), 1024)
        }
    }
}
