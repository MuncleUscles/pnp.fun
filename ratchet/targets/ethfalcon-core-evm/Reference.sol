// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHFALCON@5d60fa17f98fc1ca5f1791d9145c5d81a18b6152 (MIT). Copied verbatim and flattened:
//   src/ZKNOX_falcon_utils.sol (constants block, _ZKNOX_NTT_Expand),
//   src/ZKNOX_NTT_falcon.sol (_ZKNOX_NTTFW_vectorized, _ZKNOX_VECMULMOD, _ZKNOX_NTTINV_vectorized),
//   src/ZKNOX_falcon_core.sol (falcon_checkCompactRange, falcon_normalize, falcon_core).
// Only the contract below is added: it exposes falcon_core(s2, ntth, hashed) with hashed (hash-to-point
// output, canonical < q) in the compact 32-word layout, like the existing normalize target.
pragma solidity ^0.8.25;

/// @dev Mask for extracting 16-bit values from uint256
uint256 constant mask16 = 0xffff;

/// @dev Number of 16-bit chunks that fit in a 256-bit word
uint256 constant chunk16Byword = 16;

/// @dev Number of 256-bit words in a Falcon-512 polynomial (32 words × 16 coefficients = 512 total)
uint256 constant falcon_S256 = 32;

/// @dev Keccak-based hash identifier
uint256 constant ID_keccak = 0x00;

/// @dev Tetration-based hash identifier (PoC only)
uint256 constant ID_tetration = 0x01;

/// @dev Number of 256-bit words in a Falcon polynomial
uint256 constant _FALCON_WORD256_S = 32;

/// @dev Number of 32-bit words (not used in current implementation, for reference)
uint256 constant _FALCON_WORD32_S = 512;

// ==================== FALCON-512 CONSTANTS ====================

/// @dev Polynomial ring degree for Falcon-512
uint256 constant n = 512;

/// @dev Modular inverse of n modulo q: n^(-1) mod 12289 = 12265
uint256 constant nm1modq = 12265;

/// @dev Maximum allowed signature norm squared (L2 norm bound)
uint256 constant sigBound = 34034726;

/// @dev Maximum signature length in bytes (compressed encoding)
uint256 constant sigBytesLen = 666;

/// @dev Prime modulus for Falcon-512: q = 12289
uint256 constant q = 12289;

/// @dev Half of q (used for centered reduction): q/2 = 6144
uint256 constant qs1 = 6144;

/// @dev Rejection sampling bound: 5×q = 61445
uint256 constant kq = 61445;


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

// Already optimized — no changes needed
function _ZKNOX_VECMULMOD(uint256[] memory a, uint256[] memory b) pure returns (uint256[] memory res) {
    res = new uint256[](n);
    assembly ("memory-safe") {
        let aPtr := add(a, 32)
        let bPtr := add(b, 32)
        let resPtr := add(res, 32)
        let endPtr := add(resPtr, shl(5, n))

        for {} lt(resPtr, endPtr) {} {
            mstore(resPtr, mulmod(mload(aPtr), mload(bPtr), q))
            aPtr := add(aPtr, 32)
            bPtr := add(bPtr, 32)
            resPtr := add(resPtr, 32)
        }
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

/// @notice Core Falcon-512 verification algorithm with compacted input
/// @dev Implements the Falcon signature verification equation:
///      1. Computes s1 = h - h·s2 (in NTT domain) where h is the public key
///      2. Verifies ||s1||² + ||s2||² <= sigBound
/// @dev Uses compacted polynomial representation for gas efficiency
/// @param s2 Second signature component (32 uint256 words, compacted)
/// @param ntth Public key in NTT domain (32 uint256 words, compacted, every coefficient < q)
/// @param hashed Hash-to-point result (512 coefficients)
/// @return result true if signature is valid, false otherwise (including a malformed ntth)
function falcon_core(
    uint256[] memory s2,
    uint256[] memory ntth, // public key, compacted 16  coefficients of 16 bits per word
    uint256[] memory hashed // result of hashToPoint(signature.salt, msgs, q, n);
)
    pure
    returns (bool result)
{
    if (hashed.length != 512) return false;
    if (s2.length != 32) return false; //"Invalid signature length"
    // reject non-canonical public keys: wrong length or a coefficient >= q
    // (otherwise ntth_i and ntth_i + k*q would be interchangeable)
    if (!falcon_checkCompactRange(ntth)) return false;

    // s1 = h*s2 = INTT(NTT(s2) * ntth). This is _ZKNOX_NTT_HALFMUL_Compact without the final
    // compact/expand round trip, which is the identity on its < q output.
    uint256[] memory s1 = _ZKNOX_NTTINV_vectorized(
        _ZKNOX_VECMULMOD(_ZKNOX_NTTFW_vectorized(_ZKNOX_NTT_Expand(s2)), _ZKNOX_NTT_Expand(ntth))
    );

    return falcon_normalize(s1, s2, hashed);
}

contract EthFalconCore512Reference {
    function core(uint256[32] calldata, uint256[32] calldata, uint256[32] calldata) external pure returns (bool) {
        uint256[] memory s2 = new uint256[](32);
        uint256[] memory ntth = new uint256[](32);
        uint256[] memory ch = new uint256[](32);
        assembly ("memory-safe") {
            calldatacopy(add(s2, 32), 4, 1024)
            calldatacopy(add(ntth, 32), 1028, 1024)
            calldatacopy(add(ch, 32), 2052, 1024)
        }
        if (!falcon_checkCompactRange(ch)) revert();
        return falcon_core(s2, ntth, _ZKNOX_NTT_Expand(ch));
    }
}
