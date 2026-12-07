// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHDILITHIUM@f9f4fe1d84e68304b425e054c273c276fe44ba11 src/ZKNOX_NTT_dilithium.sol (main, MIT).
//   Lines 83-166 (nttInv) of src/ZKNOX_NTT_dilithium.sol and lines 36-38, 161-210 (n, q,
//   N_MINUS_1_MOD_Q, expand, compact) of src/ZKNOX_dilithium_utils.sol are copied verbatim.
//   On main, nttInv's sole caller (ZKNOX_dilithium_core.sol:199) passes vecSubMulMod(...) outputs,
//   which are strictly canonical in [0, q). Inputs use upstream's 32-word compact layout (eight
//   32-bit lanes per word; any lane >= q or stray high bit reverts).
pragma solidity ^0.8.25;

uint256 constant n = 256;
uint256 constant q = 8380417;
uint256 constant N_MINUS_1_MOD_Q = 8347681;

/**
 * @notice Expands a 32-word compressed polynomial into 256 coefficients
 * @dev Each 256-bit word is decomposed into eight 32-bit values
 * @param a Compressed polynomial (32 words)
 * @return b Expanded polynomial (256 coefficients)
 */
function expand(uint256[] memory a) pure returns (uint256[] memory b) {
    require(a.length == 32, "Input array must have exactly 32 elements");
    b = new uint256[](256);

    assembly {
        let aa := add(a, 32)
        let bb := add(b, 32)
        for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
            let ai := mload(aa)
            for { let j := 0 } lt(j, 8) { j := add(j, 1) } {
                mstore(add(bb, mul(32, add(j, shl(3, i)))), and(shr(shl(5, j), ai), 0xffffffff))
            }
            aa := add(aa, 32)
        }
    }

    return b;
}

/**
 * @notice Compresses a 256-coefficient polynomial into 32 words
 * @dev Inverse operation of expand()
 * @param a Expanded polynomial
 * @return b Compressed representation
 */
function compact(uint256[] memory a) pure returns (uint256[] memory b) {
    require(a.length == 256, "Input array must have exactly 256 elements");
    b = new uint256[](32);

    assembly {
        let aa := add(a, 32)
        let bb := add(b, 32)
        for { let i := 0 } lt(i, 256) { i := add(i, 1) } {
            let bi := add(bb, mul(32, shr(3, i)))
            mstore(bi, xor(mload(bi), shl(shl(5, and(i, 0x7)), mload(aa))))
            aa := add(aa, 32)
        }
    }

    return b;
}

function nttInv(uint256[] memory a) pure returns (uint256[] memory) {
    uint256[32] memory psirev = [
        uint256(0x30d9d6002c008e002fffce0030d99600466a9a00467a98003681ff00000001),
        0x92e530049d22c0056f251005f601d00466d7e000f56b700775e6f0012a239,
        0x3140e40065b78a005a6e22006996130009ce440036b44a0054e96a005d072c,
        0x336d6d003dff4d00573c2f00198d770035c75a00069fcd00758d1300146280,
        0x2c35a2004f29df007760c90044d19400535c2700639693004cd1d600638491,
        0x4bc3e40065078e000c798000368ac200468d0b001d89b7001a32fc003c45e5,
        0x79dc5d0071b414006f28d5003580cc006042ec003d532d004e680d005ef9ef,
        0x48e8d7004f4ee300560ec20036b98e002f77a2005fcf5f0047580a006e2d3e,
        0x7a8d75000500a8007071ea0023ec27003a4483001d54cd0022213600654186,
        0x6b2d61002a5acb0056ee7b002a66a40034e991005c957b0009f7db0007019b,
        0x141b2e005a513600518cb500766595004457e10012b7a500533b09004c6357,
        0x275b35006497da00247c3100226787004abda3003fd3830013d63000240acf,
        0x3f931900353a7f00618b1b0030c94000656188007c4872003197ea004e27a8,
        0x688eff007882a8006e5847002d33580008a163007d4929005a4d150032e0ef,
        0x59974d0060edab00624f5f003a392d0054fa66002d87650010ee0c00406d79,
        0x50fc10006c6148002836d10045191200400ab500312d17002fa12000042e8c,
        0x49f9d0049fe24003ca555003995230062e1ed000bee33006fc8f3000b292a,
        0x21577c005035cf005be39c002176bf002dff14001a324e00533a1b0005fe03,
        0x507ceb0010d5f000781f10000872f60072c011004b87dd007dbc2d00171aa8,
        0x42ebd200002e670014e9950051c998004c8d2b007c98a100778da1000bc189,
        0x4322ca0058acce0018a6aa006594a4006676db0060edfb006e1eb300336939,
        0x2e4a8e000529f4005778470051f32d0027de750040930c00746ff8003d61de,
        0x168979006172c30059dc440015420700781fea0012202d000b0f44001bfe1e,
        0x18c53a005fc03b00243b02001f088f0076ee000011ffdd0077d1940029dc73,
        0x6fff4001d53ca004239fd0034fac50060c299001caf46000c7e4900213f95,
        0x522036007db5f600015cd5005987870014ac8c0076848b0013fe350021d9e3,
        0x46b24f005cd6de006cf49a003a920f004f1ce500578bdd006cbcd300003081,
        0x3f4458001b0c2c005e69d7001a5a70005b71c800371c66000418a8003087a8,
        0x19b6a100340a88005701fb0039827400362f1e00762bcd0003d24e00257751,
        0x6ca4007352f40070792c00257281001e34690067826b003c60d000395d69,
        0x6dd5de007e8b5900762802003c817a003c600900230a4d00321fb30038b752,
        0x7fd928001d883c002894c500163712005747c9001b2a030000e70c00559189
    ];

    uint256 t = 1;
    uint256 m = n;

    assembly ("memory-safe") {
        let base := add(a, 32) // skip array length prefix - computed ONCE

        for {} gt(m, 1) {} {
            let h := shr(1, m)
            let t_bytes := shl(5, t) // t * 32 - pre-computed per layer
            let stride := shl(1, t_bytes) // 2 * t * 32 - distance between groups

            let group_ptr := base // start of first group

            for { let i := 0 } gt(h, i) { i := add(i, 1) } {
                // Twiddle factor extraction
                let hi := add(h, i)
                let S := mload(add(psirev, mul(32, shr(3, hi))))
                S := and(shr(mul(32, and(hi, 7)), S), 0xffffffff)

                // OPTIMIZATION: pointer-based butterfly loop
                let ptr := group_ptr
                let ptr_end := add(ptr, t_bytes)

                for {} lt(ptr, ptr_end) { ptr := add(ptr, 32) } {
                    let U := mload(ptr)
                    let ptr_t := add(ptr, t_bytes)
                    let V := mload(ptr_t)
                    mstore(ptr_t, mulmod(addmod(U, sub(q, V), q), S, q)) // a[j+t] = (U-V)*S mod q
                    mstore(ptr, addmod(U, V, q)) // a[j]   = U+V mod q
                }

                group_ptr := add(group_ptr, stride) // advance to next group
            }
            t := shl(1, t)
            m := shr(1, m)
        }

        // Final scaling by n^{-1} mod q
        // OPTIMIZATION: use constant 256 instead of mload(a) in loop condition
        let ptr := base
        let ptr_end := add(base, 8192) // 256 * 32
        for {} lt(ptr, ptr_end) { ptr := add(ptr, 32) } {
            mstore(ptr, mulmod(mload(ptr), N_MINUS_1_MOD_Q, q))
        }
    }

    return a;
}

contract EthDilithiumNttInv256Reference {
    uint256 constant _HI_BITS = 0xff800000ff800000ff800000ff800000ff800000ff800000ff800000ff800000;
    uint256 constant _BIAS23  = 0x00001fff00001fff00001fff00001fff00001fff00001fff00001fff00001fff;
    uint256 constant _CARRY23 = 0x0080000000800000008000000080000000800000008000000080000000800000;

    function nttInv(uint256[32] calldata) external pure returns (uint256[32] memory) {
        uint256[] memory c = new uint256[](32);
        assembly ("memory-safe") {
            let bad := 0
            let dst := add(c, 32)
            for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                let w := calldataload(add(4, shl(5, i)))
                bad := or(bad, or(and(w, _HI_BITS), and(add(w, _BIAS23), _CARRY23)))
                mstore(add(dst, shl(5, i)), w)
            }
            if bad { revert(0, 0) }
        }
        uint256[] memory res = compact(nttInv(expand(c)));
        assembly ("memory-safe") {
            return(add(res, 32), 1024)
        }
    }
}
