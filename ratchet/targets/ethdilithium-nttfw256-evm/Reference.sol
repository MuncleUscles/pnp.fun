// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHDILITHIUM@f9f4fe1d84e68304b425e054c273c276fe44ba11 src/ZKNOX_NTT_dilithium.sol (main, MIT).
//   Lines 11-81 (nttFw) of src/ZKNOX_NTT_dilithium.sol and lines 36-37, 161-210 (n, q, expand,
//   compact) of src/ZKNOX_dilithium_utils.sol are copied verbatim. Every call site on main
//   (ZKNOX_dilithium.sol:153, ZKNOX_ethdilithium.sol:160, ZKNOX_dilithium_core.sol:190) feeds
//   canonical coefficients in [0, q) (q = 8380417). Inputs use upstream's 32-word compact layout
//   (eight 32-bit lanes per word; any lane >= q or stray high bit reverts).
pragma solidity ^0.8.25;

uint256 constant n = 256;
uint256 constant q = 8380417;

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

function nttFw(uint256[] memory a) pure returns (uint256[] memory) {
    uint256[32] memory psirev = [
        uint256(0x4f066b004fe0330053df73004f062b003965690039756700495e0200000001),
        0x6d3dc8000881920070894a0039728300207fe40028edb000360dd50076b1ae,
        0x6b7d81000a52ee00794034004a18a70066528a0028a3d20041e0b4004c7294,
        0x22d8d5002af69700492bb7007611bd001649ee002571df001a2877004e9f1d,
        0x11b2c3003887f7002010a20050685f004926730029d13f0030911e0036f72a,
        0x20e612003177f400428cd4001f9d15004a5f350010b72c000e2bed000603a4,
        0x439a1c0065ad050062564a003952f60049553f00736681001ad87300341c1d,
        0x1c5b7000330e2b001c496e002c83da003b0e6d00087f380030b6220053aa5f,
        0x7bb17500503ee1004eb2ea003fd54c003ac6ef0057a93000137eb9002ee3f1,
        0x3f7288006ef1f50052589c002ae59b0045a6d4001d90a2001ef256002648b4,
        0x4cff12002592ec000296d800773e9e0052aca9001187ba00075d5900175102,
        0x31b859004e48170003978f001a7e79004f16c1001e54e6004aa58200404ce8,
        0x5bd532006c09d100400c7e0035225e005d787a005b63d0001b4827005884cc,
        0x337caa002ca4f8006d285c003b882000097a6c002e534c00258ecb006bc4d3,
        0x78de660075e82600234a86004af6700055795d0028f186005585360014b2a0,
        0x1a9e7b005dbecb00628b3400459b7e005bf3da000f6e17007adf590005528c,
        0x2a4e78007ef8f50064b5fe002898380069a8ef00574b3c006257c5000006d9,
        0x4728af004dc04e005cd5b400437ff800435e870009b7ff000154a800120a23,
        0x46829800437f3100185d960061ab98005a6d80000f66d5000c8d0d007f735d,
        0x5a68b0007c0db30009b4340049b0e300465d8d0028de06004bd57900662960,
        0x4f5859007bc7590048c39b00246e39006585910021762a0064d3d500409ba9,
        0x7faf800013232e002854240030c31c00454df20012eb670023092300392db2,
        0x5e061e006be1cc00095b76006b33750026587a007e832c00022a0b002dbfcb,
        0x5ea06c007361b8006330bb001f1d68004ae53c003da60400628c370078e00d,
        0x56038e00080e6d006de0240008f2010060d772005ba4ff00201fc600671ac7,
        0x63e1e30074d0bd006dbfd40007c017006a9dfa002603bd001e6d3e00695688,
        0x427e23000b7009003f4cf50058018c002decd4002867ba007ab60d00519573,
        0x4c76c80011c14e001ef20600196926001a4b5d0067395700273333003cbd37,
        0x741e780008526000034760003352d6002e1669006af66c007fb19a003cf42f,
        0x68c559000223d400345824000d1ff000776d0b0007c0f1006f0a11002f6316,
        0x79e1fe002ca5e60065adb30051e0ed005e69420023fc65002faa32005e8885,
        0x74b6d70010170e0073f1ce001cfe1400464ade00433aac0035e1dd007b4064
    ];

    uint256 t = n;
    uint256 m = 1;

    assembly ("memory-safe") {
        let base := add(a, 32) // skip array length prefix - computed ONCE

        for {} gt(n, m) {} {
            t := shr(1, t)
            let t_bytes := shl(5, t) // t * 32 - pre-computed per layer

            for { let i := 0 } gt(m, i) { i := add(i, 1) } {
                // Twiddle factor extraction (unchanged - 1 per group)
                let mi := add(m, i)
                let S := mload(add(psirev, mul(32, shr(3, mi))))
                S := and(shr(mul(32, and(mi, 0x7)), S), 0xffffffff)

                // OPTIMIZATION: pointer-based butterfly loop
                // ptr starts at &a[j1], ptr_end = ptr + t*32
                // j1 = 2 * i * t, so ptr = base + j1 * 32 = base + i * t * 64
                let ptr := add(base, shl(6, mul(i, t))) // base + 2*i*t*32
                let ptr_end := add(ptr, t_bytes) // ptr + t*32

                for {} lt(ptr, ptr_end) { ptr := add(ptr, 32) } {
                    let U := mload(ptr)
                    let ptr_t := add(ptr, t_bytes)
                    let V := mulmod(mload(ptr_t), S, q)
                    mstore(ptr_t, addmod(U, sub(q, V), q)) // a[j+t] = U - V mod q
                    mstore(ptr, addmod(U, V, q)) // a[j]   = U + V mod q
                }
            }
            m := shl(1, m)
        }
    }
    return a;
}

contract EthDilithiumNttFw256Reference {
    uint256 constant _HI_BITS = 0xff800000ff800000ff800000ff800000ff800000ff800000ff800000ff800000;
    uint256 constant _BIAS23  = 0x00001fff00001fff00001fff00001fff00001fff00001fff00001fff00001fff;
    uint256 constant _CARRY23 = 0x0080000000800000008000000080000000800000008000000080000000800000;

    function nttFw(uint256[32] calldata) external pure returns (uint256[32] memory) {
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
        uint256[] memory res = compact(nttFw(expand(c)));
        assembly ("memory-safe") {
            return(add(res, 32), 1024)
        }
    }
}
