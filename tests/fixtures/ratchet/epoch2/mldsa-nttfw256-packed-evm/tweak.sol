// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHDILITHIUM@f85ca80c446c2d59fcd68b5efe565275599bb1f9 src/ZKNOX_NTT_dilithium_mont.sol
//   (exp/packed-verifier, MIT). Lines 42-53 (file-level constants), 55-95 (_fwTableMont) and
//   1750-2085 (nttFwMontPackedFused) are copied verbatim; the file header (lines 5-39) documents the
//   transform. nttFwMontPackedFused is the standalone form of nttFwMontPackedFusedTb that the
//   ML-DSA-44 verifier calls (identical body; it builds the forward twiddle table itself).
// Only the contract at the bottom is new: an external pure entrypoint over upstream's packed layout
//   (64 words of four 64-bit lanes, coefficient 4w+j in lane j of word w). It enforces upstream's
//   documented precondition (PACKED canonical: every lane < q, no bit outside the lanes' low 23
//   bits; anything else reverts), runs the transform in place and returns the 64 output words raw
//   (lazy lanes, exactly upstream's bits).
pragma solidity ^0.8.25;

uint256 constant _QINV = 4236238847; // -q^-1 mod 2^32
uint256 constant _M32 = 0x00000000ffffffff00000000ffffffff00000000ffffffff00000000ffffffff;
uint256 constant _L64 = 0xffffffffffffffff;
uint256 constant _Q4_1 = 0x00000000007fe00100000000007fe00100000000007fe00100000000007fe001;
uint256 constant _Q4_2 = 0x0000000000ffc0020000000000ffc0020000000000ffc0020000000000ffc002;
uint256 constant _Q4_4 = 0x0000000001ff80040000000001ff80040000000001ff80040000000001ff8004;
uint256 constant _Q4_8 = 0x0000000003ff00080000000003ff00080000000003ff00080000000003ff0008;
uint256 constant _Q4_16 = 0x0000000007fe00100000000007fe00100000000007fe00100000000007fe0010;
uint256 constant _Q4_32 = 0x000000000ffc0020000000000ffc0020000000000ffc0020000000000ffc0020;
// canonicalisation of a lane < 2q: bit 23 of (r + 2^23 - q) is set iff r >= q
uint256 constant _C23 = 0x0000000000001fff0000000000001fff0000000000001fff0000000000001fff;
uint256 constant _H23 = 0x0000000000800000000000000080000000000000008000000000000000800000;

/// @dev forward twiddles: psirev[1..63] in Montgomery form (packed layers),
///      psirev[64..255] as they are (in-word layers); eight 32-bit fields per word
function _fwTableMont() pure returns (uint256 tb) {
    uint256[32] memory psirev = [
        uint256(0x71e24007281290074011900039e440077f50400581103000064f700000001),
        0x28e527002f7a490053db0a002f9a75005ff480007a64ae0023e92b001bde2b,
        0x5fb37c0027f968006ecaa100777d910036b788006f65a5000fa07000299658,
        0x445c5003d3201007f9423001ad035004ddc99006a84f80044fae8005f8dd7,
        0x3bbeaf005927d50049102d006685040035dec5002ef4cd0001762000294a67,
        0x77a55e0023d69c007b4a4e0036040000541e4200368a9600516e7d0044f586,
        0x38738c0067745d005f36180035843f00458f5a00357e1e0066cad70065f23e,
        0x552f2e001f9d540058dc31003b8534003b3853000e8f7600081b9a000c63a8,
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
    assembly ("memory-safe") {
        tb := psirev
    }
}


/// @notice nttFwMontPackedInPlace with the three passes in one assembly
///         block (same code, same result): the form the verifier calls, see
///         the generator on why the split form costs more once compiled next to
///         the rest of the verifier.
function nttFwMontPackedFused(uint256[] memory A) pure returns (uint256[] memory) {
    uint256 tb = _fwTableMont();
    assembly ("memory-safe") {
        {
            let p := add(A, 32)
            let m32 := _M32
            for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                let c0, c2, c4, c6
                {
                    let u0 := mload(p)
                    let t := mul(mload(add(p, 0x400)), 0x64f7)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a0 := add(u0, t)
                    u0 := sub(add(u0, _Q4_2), t)
                    let u2 := mload(add(p, 0x200))
                    t := mul(mload(add(p, 0x600)), 0x64f7)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a2 := add(u2, t)
                    u2 := sub(add(u2, _Q4_2), t)
                    t := mul(a2, 0x581103)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c0 := add(a0, t)
                    c2 := sub(add(a0, _Q4_2), t)
                    t := mul(u2, 0x77f504)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c4 := add(u0, t)
                    c6 := sub(add(u0, _Q4_2), t)
                }
                {
                    let u1 := mload(add(p, 0x100))
                    let t := mul(mload(add(p, 0x500)), 0x64f7)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a1 := add(u1, t)
                    let b1 := sub(add(u1, _Q4_2), t)
                    u1 := mload(add(p, 0x300))
                    t := mul(mload(add(p, 0x700)), 0x64f7)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a3 := add(u1, t)
                    u1 := sub(add(u1, _Q4_2), t)
                    t := mul(a3, 0x581103)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    a3 := sub(add(a1, _Q4_2), t)
                    a1 := add(a1, t)
                    t := mul(u1, 0x77f504)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u1 := sub(add(b1, _Q4_2), t)
                    b1 := add(b1, t)
                    t := mul(a1, 0x39e44)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(p, add(c0, t))
                    mstore(add(p, 0x100), sub(add(c0, _Q4_2), t))
                    t := mul(a3, 0x740119)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x200), add(c2, t))
                    mstore(add(p, 0x300), sub(add(c2, _Q4_2), t))
                    t := mul(b1, 0x728129)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x400), add(c4, t))
                    mstore(add(p, 0x500), sub(add(c4, _Q4_2), t))
                    t := mul(u1, 0x71e24)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x600), add(c6, t))
                    mstore(add(p, 0x700), sub(add(c6, _Q4_2), t))
                }
                p := add(p, 0x20)
            }
        }
        {
            let p := add(A, 32)
            let m32 := _M32
            { let b := 0 mstore(0, 0x6685040035dec5002ef4cd0001762000294a67000fa07000299658001bde2b)
                let c0, c2, c4, c6
                {
                    let u0 := mload(p)
                    let t := mul(mload(add(p, 0x80)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a0 := add(u0, t)
                    u0 := sub(add(u0, _Q4_2), t)
                    let u2 := mload(add(p, 0x40))
                    t := mul(mload(add(p, 0xc0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a2 := add(u2, t)
                    u2 := sub(add(u2, _Q4_2), t)
                    t := mul(a2, and(shr(32, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c0 := add(a0, t)
                    c2 := sub(add(a0, _Q4_2), t)
                    t := mul(u2, and(shr(64, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c4 := add(u0, t)
                    c6 := sub(add(u0, _Q4_2), t)
                }
                {
                    let u1 := mload(add(p, 0x20))
                    let t := mul(mload(add(p, 0xa0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a1 := add(u1, t)
                    let b1 := sub(add(u1, _Q4_2), t)
                    u1 := mload(add(p, 0x60))
                    t := mul(mload(add(p, 0xe0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a3 := add(u1, t)
                    u1 := sub(add(u1, _Q4_2), t)
                    t := mul(a3, and(shr(32, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    a3 := sub(add(a1, _Q4_2), t)
                    a1 := add(a1, t)
                    t := mul(u1, and(shr(64, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u1 := sub(add(b1, _Q4_2), t)
                    b1 := add(b1, t)
                    t := mul(a1, and(shr(96, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(p, add(c0, t))
                    mstore(add(p, 0x20), sub(add(c0, _Q4_2), t))
                    t := mul(a3, and(shr(128, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x40), add(c2, t))
                    mstore(add(p, 0x60), sub(add(c2, _Q4_2), t))
                    t := mul(b1, and(shr(160, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x80), add(c4, t))
                    mstore(add(p, 0xa0), sub(add(c4, _Q4_2), t))
                    t := mul(u1, and(shr(192, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0xc0), add(c6, t))
                    mstore(add(p, 0xe0), sub(add(c6, _Q4_2), t))
                }
                p := add(p, 0x100)
            }
{ let b := 1 mstore(0, 0x3bbeaf005927d50049102d006685040036b788006f65a50023e92b)
                let c0, c2, c4, c6
                {
                    let u0 := mload(p)
                    let t := mul(mload(add(p, 0x80)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a0 := add(u0, t)
                    u0 := sub(add(u0, _Q4_2), t)
                    let u2 := mload(add(p, 0x40))
                    t := mul(mload(add(p, 0xc0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a2 := add(u2, t)
                    u2 := sub(add(u2, _Q4_2), t)
                    t := mul(a2, and(shr(32, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c0 := add(a0, t)
                    c2 := sub(add(a0, _Q4_2), t)
                    t := mul(u2, and(shr(64, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c4 := add(u0, t)
                    c6 := sub(add(u0, _Q4_2), t)
                }
                {
                    let u1 := mload(add(p, 0x20))
                    let t := mul(mload(add(p, 0xa0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a1 := add(u1, t)
                    let b1 := sub(add(u1, _Q4_2), t)
                    u1 := mload(add(p, 0x60))
                    t := mul(mload(add(p, 0xe0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a3 := add(u1, t)
                    u1 := sub(add(u1, _Q4_2), t)
                    t := mul(a3, and(shr(32, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    a3 := sub(add(a1, _Q4_2), t)
                    a1 := add(a1, t)
                    t := mul(u1, and(shr(64, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u1 := sub(add(b1, _Q4_2), t)
                    b1 := add(b1, t)
                    t := mul(a1, and(shr(96, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(p, add(c0, t))
                    mstore(add(p, 0x20), sub(add(c0, _Q4_2), t))
                    t := mul(a3, and(shr(128, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x40), add(c2, t))
                    mstore(add(p, 0x60), sub(add(c2, _Q4_2), t))
                    t := mul(b1, and(shr(160, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x80), add(c4, t))
                    mstore(add(p, 0xa0), sub(add(c4, _Q4_2), t))
                    t := mul(u1, and(shr(192, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0xc0), add(c6, t))
                    mstore(add(p, 0xe0), sub(add(c6, _Q4_2), t))
                }
                p := add(p, 0x100)
            }
for { let b := 2 } lt(b, 8) { b := add(b, 1) } {
                mstore(
                    0,
                    or(
                        or(
                            and(shr(shl(5, b), mload(add(tb, 32))), 0xffffffff),
                            shl(
                                32,
                                and(
                                    shr(shl(6, and(b, 3)), mload(add(tb, add(64, shl(5, shr(2, b)))))),
                                    0xffffffffffffffff
                                )
                            )
                        ),
                        shl(96, shr(shl(7, and(b, 1)), mload(add(tb, add(128, shl(5, shr(1, b)))))))
                    )
                )
                let c0, c2, c4, c6
                {
                    let u0 := mload(p)
                    let t := mul(mload(add(p, 0x80)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a0 := add(u0, t)
                    u0 := sub(add(u0, _Q4_2), t)
                    let u2 := mload(add(p, 0x40))
                    t := mul(mload(add(p, 0xc0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a2 := add(u2, t)
                    u2 := sub(add(u2, _Q4_2), t)
                    t := mul(a2, and(shr(32, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c0 := add(a0, t)
                    c2 := sub(add(a0, _Q4_2), t)
                    t := mul(u2, and(shr(64, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    c4 := add(u0, t)
                    c6 := sub(add(u0, _Q4_2), t)
                }
                {
                    let u1 := mload(add(p, 0x20))
                    let t := mul(mload(add(p, 0xa0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a1 := add(u1, t)
                    let b1 := sub(add(u1, _Q4_2), t)
                    u1 := mload(add(p, 0x60))
                    t := mul(mload(add(p, 0xe0)), and(mload(0), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    let a3 := add(u1, t)
                    u1 := sub(add(u1, _Q4_2), t)
                    t := mul(a3, and(shr(32, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    a3 := sub(add(a1, _Q4_2), t)
                    a1 := add(a1, t)
                    t := mul(u1, and(shr(64, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u1 := sub(add(b1, _Q4_2), t)
                    b1 := add(b1, t)
                    t := mul(a1, and(shr(96, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(p, add(c0, t))
                    mstore(add(p, 0x20), sub(add(c0, _Q4_2), t))
                    t := mul(a3, and(shr(128, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x40), add(c2, t))
                    mstore(add(p, 0x60), sub(add(c2, _Q4_2), t))
                    t := mul(b1, and(shr(160, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0x80), add(c4, t))
                    mstore(add(p, 0xa0), sub(add(c4, _Q4_2), t))
                    t := mul(u1, and(shr(192, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    mstore(add(p, 0xc0), add(c6, t))
                    mstore(add(p, 0xe0), sub(add(c6, _Q4_2), t))
                }
                p := add(p, 0x100)
            }
        }
        {
            let p := add(A, 32)
            let tw0 := add(tb, 256)
            let tw1 := add(tb, 512)
            for { let i8 := 0 } lt(i8, 8) { i8 := add(i8, 1) } {
                mstore(0, mload(tw0))
                let w1a := mload(tw1)
                let w1b := mload(add(tw1, 32))
                {
                    let W := mload(p)
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(mload(0), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(w1a, 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(32, w1a), 0xffffffff), 8380417)
                    mstore(p, or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0x20))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(32, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(shr(64, w1a), 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(96, w1a), 0xffffffff), 8380417)
                    mstore(add(p, 0x20), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0x40))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(64, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(shr(128, w1a), 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(160, w1a), 0xffffffff), 8380417)
                    mstore(add(p, 0x40), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0x60))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(96, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(shr(192, w1a), 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(224, w1a), 0xffffffff), 8380417)
                    mstore(add(p, 0x60), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0x80))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(128, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(w1b, 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(32, w1b), 0xffffffff), 8380417)
                    mstore(add(p, 0x80), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0xa0))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(160, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(shr(64, w1b), 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(96, w1b), 0xffffffff), 8380417)
                    mstore(add(p, 0xa0), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0xc0))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(192, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(shr(128, w1b), 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(160, w1b), 0xffffffff), 8380417)
                    mstore(add(p, 0xc0), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                {
                    let W := mload(add(p, 0xe0))
                    let l0 := and(W, _L64)
                    let l1 := and(shr(64, W), _L64)
                    let l2 := and(shr(128, W), _L64)
                    let l3 := shr(192, W)
                    W := and(shr(224, mload(0)), 0xffffffff)
                    let v := mulmod(l2, W, 8380417)
                    l2 := sub(add(l0, 8380417), v)
                    l0 := add(l0, v)
                    v := mulmod(l3, W, 8380417)
                    l3 := sub(add(l1, 8380417), v)
                    l1 := add(l1, v)
                    v := mulmod(l1, and(shr(192, w1b), 0xffffffff), 8380417)
                    l1 := or(add(l0, v), shl(64, sub(add(l0, 16760834), v)))
                    v := mulmod(l3, and(shr(224, w1b), 0xffffffff), 8380417)
                    mstore(add(p, 0xe0), or(l1, or(shl(128, add(l2, v)), shl(192, sub(add(l2, 16760834), v)))))
                }
                p := add(p, 0x100)
                tw0 := add(tw0, 32)
                tw1 := add(tw1, 64)
            }
        }
    }
    return A;
}

contract MldsaNttFw256PackedTweak {
    // lanes: low 23 bits of each 64-bit lane may be set; bit 23 of (lane + 2^23 - q) is set iff lane >= q
    uint256 constant _LANES23 = 0x00000000007fffff00000000007fffff00000000007fffff00000000007fffff;

    /// @notice nttFwMontPackedFused on 64 packed canonical words; returns the 64 transformed words
    ///         (raw ABI: the 2048 output bytes are returned straight from the work array).
    function nttFw(uint256[64] calldata) external pure returns (uint256[64] memory) {
        uint256[] memory A = new uint256[](64);
        assembly ("memory-safe") {
            for { let i := 0 } lt(i, 64) { i := add(i, 1) } {
                let w := calldataload(add(4, shl(5, i)))
                if or(and(w, not(_LANES23)), and(add(w, _C23), _H23)) { revert(0, 0) }
                mstore(add(add(A, 32), shl(5, i)), w)
            }
        }
        nttFwMontPackedFused(A);
        assembly ("memory-safe") {
            return(add(A, 32), 2048)
        }
    }
}
