// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHDILITHIUM@f85ca80c446c2d59fcd68b5efe565275599bb1f9 src/ZKNOX_NTT_dilithium_mont.sol
//   (exp/packed-verifier, MIT). Lines 42-53 (file-level constants), 97-136 (_invTableMont) and
//   2087-2466 (nttInvMontPackedRawFused) are copied verbatim; the file header (lines 5-39) documents
//   the transform. nttInvMontPackedRawFused is the standalone form of nttInvMontPackedRawFusedTb that
//   the ML-DSA-44 verifier calls (identical body; it builds the inverse twiddle table itself).
// Only the contract at the bottom is new: 64 packed words in (4 x 64-bit lanes); every lane must be
//   < 2^52 (inside upstream's documented raw-accumulator domain, lanes < q * 2^30), else revert;
//   returns the 64 packed canonical output words (n^-1 scaling included).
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

/// @dev inverse twiddles, same arrangement
function _invTableMont() pure returns (uint256 tb) {
    uint256[32] memory psirev = [
        uint256(0x7c41bd000bdee8000d5ed80078c1dd0027cefe0007eafd007f7b0a00000001),
        0x6401d6005bf6d600057b53001feb810050458c002c04f7005065b80056fada,
        0x20522a003ae51900155b090032036800650fcc00004bde0042ae00007b9a3c,
        0x5649a900703f9100107a5c0049287900086270001115600057e69900202c85,
        0x737c590077c4670071508b0044a7ae00445acd002703d0006042ad002ab0d3,
        0x19edc30019152a004a61e3003a50a7004a5bc20020a9e900186ba400476c75,
        0x3aea7b002e71840049556b002bc1bf0049dc01000495b3005c096500083aa3,
        0x56959a007e69e10050eb34004a013c00195afd0036cfd40026b82c00442152,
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
    assembly ("memory-safe") {
        tb := psirev
    }
}

/// @notice nttInvMontPackedRaw with the three passes in one assembly block.
function nttInvMontPackedRawFused(uint256[] memory A) pure returns (uint256[] memory) {
    uint256 tb = _invTableMont();
    assembly ("memory-safe") {
        {
            let dst := add(A, 32)
            let tw0 := add(tb, 256)
            let tw1 := add(tb, 512)
            for { let i8 := 0 } lt(i8, 8) { i8 := add(i8, 1) } {
                mstore(0, mload(tw0))
                let w1a := mload(tw1)
                let w1b := mload(add(tw1, 32))
                {
                    let l3 := mload(dst)
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(w1a, 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(32, w1a), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(mload(0), 0xffffffff)
                    mstore(
                        dst,
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0x20))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(shr(64, w1a), 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(96, w1a), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(32, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0x20),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0x40))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(shr(128, w1a), 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(160, w1a), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(64, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0x40),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0x60))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(shr(192, w1a), 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(224, w1a), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(96, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0x60),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0x80))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(w1b, 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(32, w1b), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(128, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0x80),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0xa0))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(shr(64, w1b), 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(96, w1b), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(160, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0xa0),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0xc0))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(shr(128, w1b), 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(160, w1b), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(192, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0xc0),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                {
                    let l3 := mload(add(dst, 0xe0))
                    let l0 := and(l3, _L64)
                    let l1 := and(shr(64, l3), _L64)
                    let d0 := mulmod(sub(add(l0, 8998404235460608), l1), and(shr(192, w1b), 0xffffffff), 8380417)
                    l0 := addmod(l0, l1, 8380417)
                    l1 := and(shr(128, l3), _L64)
                    l3 := shr(192, l3)
                    let d1 := mulmod(sub(add(l1, 8998404235460608), l3), and(shr(224, w1b), 0xffffffff), 8380417)
                    l1 := addmod(l1, l3, 8380417)
                    l3 := and(shr(224, mload(0)), 0xffffffff)
                    mstore(
                        add(dst, 0xe0),
                        or(
                            or(addmod(l0, l1, 8380417), shl(64, addmod(d0, d1, 8380417))),
                            or(
                                shl(128, mulmod(sub(add(l0, 8380417), l1), l3, 8380417)),
                                shl(192, mulmod(sub(add(d0, 8380417), d1), l3, 8380417))
                            )
                        )
                    )
                }
                dst := add(dst, 0x100)
                tw0 := add(tw0, 32)
                tw1 := add(tw1, 64)
            }
        }
        {
            let p := add(A, 32)
            let m32 := _M32
            { let b := 0 mstore(0, 0x44a7ae00445acd002703d0006042ad002ab0d30042ae00007b9a3c0056fada)
                let b0, b1, b2, b3
                {
                    let u := mload(p)
                    let v := mload(add(p, 0x20))
                    let t := mul(sub(add(u, _Q4_1), v), and(shr(96, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0x40))
                    let w := mload(add(p, 0x60))
                    let s := mul(sub(add(v, _Q4_1), w), and(shr(128, mload(0)), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_2), v), and(shr(32, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b0 := add(u, v)
                    b2 := w
                    w := mul(sub(add(t, _Q4_2), s), and(shr(32, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b1 := add(t, s)
                    b3 := w
                }
                {
                    let u := mload(add(p, 0x80))
                    let v := mload(add(p, 0xa0))
                    let t := mul(sub(add(u, _Q4_1), v), and(shr(160, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0xc0))
                    let w := mload(add(p, 0xe0))
                    let s := mul(sub(add(v, _Q4_1), w), and(shr(192, mload(0)), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_2), v), and(shr(64, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    u := add(u, v)
                    v := mul(sub(add(t, _Q4_2), s), and(shr(64, mload(0)), 0xffffffff))
                    v := add(v, mul(and(mul(and(v, m32), _QINV), m32), 8380417))
                    v := shr(32, v)
                    t := add(t, s)
                    s := mul(sub(add(b0, _Q4_4), u), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0x80), s)
                    mstore(p, add(b0, u))
                    s := mul(sub(add(b1, _Q4_4), t), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xa0), s)
                    mstore(add(p, 0x20), add(b1, t))
                    s := mul(sub(add(b2, _Q4_4), w), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xc0), s)
                    mstore(add(p, 0x40), add(b2, w))
                    s := mul(sub(add(b3, _Q4_4), v), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xe0), s)
                    mstore(add(p, 0x60), add(b3, v))
                }
                p := add(p, 0x100)
            }
{ let b := 1 mstore(0, 0x737c590077c4670071508b0044a7ae00650fcc00004bde005065b8)
                let b0, b1, b2, b3
                {
                    let u := mload(p)
                    let v := mload(add(p, 0x20))
                    let t := mul(sub(add(u, _Q4_1), v), and(shr(96, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0x40))
                    let w := mload(add(p, 0x60))
                    let s := mul(sub(add(v, _Q4_1), w), and(shr(128, mload(0)), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_2), v), and(shr(32, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b0 := add(u, v)
                    b2 := w
                    w := mul(sub(add(t, _Q4_2), s), and(shr(32, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b1 := add(t, s)
                    b3 := w
                }
                {
                    let u := mload(add(p, 0x80))
                    let v := mload(add(p, 0xa0))
                    let t := mul(sub(add(u, _Q4_1), v), and(shr(160, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0xc0))
                    let w := mload(add(p, 0xe0))
                    let s := mul(sub(add(v, _Q4_1), w), and(shr(192, mload(0)), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_2), v), and(shr(64, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    u := add(u, v)
                    v := mul(sub(add(t, _Q4_2), s), and(shr(64, mload(0)), 0xffffffff))
                    v := add(v, mul(and(mul(and(v, m32), _QINV), m32), 8380417))
                    v := shr(32, v)
                    t := add(t, s)
                    s := mul(sub(add(b0, _Q4_4), u), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0x80), s)
                    mstore(p, add(b0, u))
                    s := mul(sub(add(b1, _Q4_4), t), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xa0), s)
                    mstore(add(p, 0x20), add(b1, t))
                    s := mul(sub(add(b2, _Q4_4), w), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xc0), s)
                    mstore(add(p, 0x40), add(b2, w))
                    s := mul(sub(add(b3, _Q4_4), v), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xe0), s)
                    mstore(add(p, 0x60), add(b3, v))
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
                let b0, b1, b2, b3
                {
                    let u := mload(p)
                    let v := mload(add(p, 0x20))
                    let t := mul(sub(add(u, _Q4_1), v), and(shr(96, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0x40))
                    let w := mload(add(p, 0x60))
                    let s := mul(sub(add(v, _Q4_1), w), and(shr(128, mload(0)), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_2), v), and(shr(32, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b0 := add(u, v)
                    b2 := w
                    w := mul(sub(add(t, _Q4_2), s), and(shr(32, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b1 := add(t, s)
                    b3 := w
                }
                {
                    let u := mload(add(p, 0x80))
                    let v := mload(add(p, 0xa0))
                    let t := mul(sub(add(u, _Q4_1), v), and(shr(160, mload(0)), 0xffffffff))
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0xc0))
                    let w := mload(add(p, 0xe0))
                    let s := mul(sub(add(v, _Q4_1), w), and(shr(192, mload(0)), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_2), v), and(shr(64, mload(0)), 0xffffffff))
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    u := add(u, v)
                    v := mul(sub(add(t, _Q4_2), s), and(shr(64, mload(0)), 0xffffffff))
                    v := add(v, mul(and(mul(and(v, m32), _QINV), m32), 8380417))
                    v := shr(32, v)
                    t := add(t, s)
                    s := mul(sub(add(b0, _Q4_4), u), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0x80), s)
                    mstore(p, add(b0, u))
                    s := mul(sub(add(b1, _Q4_4), t), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xa0), s)
                    mstore(add(p, 0x20), add(b1, t))
                    s := mul(sub(add(b2, _Q4_4), w), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xc0), s)
                    mstore(add(p, 0x40), add(b2, w))
                    s := mul(sub(add(b3, _Q4_4), v), and(mload(0), 0xffffffff))
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    mstore(add(p, 0xe0), s)
                    mstore(add(p, 0x60), add(b3, v))
                }
                p := add(p, 0x100)
            }
        }
        {
            let p := add(A, 32)
            let m32 := _M32
            for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                let b0, b1, b2, b3
                {
                    let u := mload(p)
                    let v := mload(add(p, 0x100))
                    let t := mul(sub(add(u, _Q4_8), v), 0x78c1dd)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0x200))
                    let w := mload(add(p, 0x300))
                    let s := mul(sub(add(v, _Q4_8), w), 0xd5ed8)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_16), v), 0x7eafd)
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b0 := add(u, v)
                    b2 := w
                    w := mul(sub(add(t, _Q4_16), s), 0x7eafd)
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    b1 := add(t, s)
                    b3 := w
                }
                {
                    let u := mload(add(p, 0x400))
                    let v := mload(add(p, 0x500))
                    let t := mul(sub(add(u, _Q4_8), v), 0xbdee8)
                    t := add(t, mul(and(mul(and(t, m32), _QINV), m32), 8380417))
                    t := shr(32, t)
                    u := add(u, v)
                    v := mload(add(p, 0x600))
                    let w := mload(add(p, 0x700))
                    let s := mul(sub(add(v, _Q4_8), w), 0x7c41bd)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    v := add(v, w)
                    w := mul(sub(add(u, _Q4_16), v), 0x27cefe)
                    w := add(w, mul(and(mul(and(w, m32), _QINV), m32), 8380417))
                    w := shr(32, w)
                    u := add(u, v)
                    v := mul(sub(add(t, _Q4_16), s), 0x27cefe)
                    v := add(v, mul(and(mul(and(v, m32), _QINV), m32), 8380417))
                    v := shr(32, v)
                    t := add(t, s)
                    s := mul(sub(add(b0, _Q4_32), u), 0x7b60bc)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x400), s)
                    s := mul(add(b0, u), 0x3ffe)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(p, s)
                    s := mul(sub(add(b1, _Q4_32), t), 0x7b60bc)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x500), s)
                    s := mul(add(b1, t), 0x3ffe)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x100), s)
                    s := mul(sub(add(b2, _Q4_32), w), 0x7b60bc)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x600), s)
                    s := mul(add(b2, w), 0x3ffe)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x200), s)
                    s := mul(sub(add(b3, _Q4_32), v), 0x7b60bc)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x700), s)
                    s := mul(add(b3, v), 0x3ffe)
                    s := add(s, mul(and(mul(and(s, m32), _QINV), m32), 8380417))
                    s := shr(32, s)
                    s := sub(s, mul(shr(23, and(add(s, _C23), _H23)), 8380417))
                    mstore(add(p, 0x300), s)
                }
                p := add(p, 0x20)
            }
        }
    }
    return A;
}

contract MldsaNttInv256PackedTweak {
    uint256 constant _LANES52 = 0x000fffffffffffff000fffffffffffff000fffffffffffff000fffffffffffff;

    /// @notice nttInvMontPackedRawFused on 64 packed raw words; returns the 64 canonical output words.
    function nttInv(uint256[64] calldata) external pure returns (uint256[64] memory) {
        uint256[] memory A = new uint256[](64);
        assembly ("memory-safe") {
            for { let i := 0 } lt(i, 64) { i := add(i, 1) } {
                let w := calldataload(add(4, shl(5, i)))
                if and(w, not(_LANES52)) { revert(0, 0) }
                mstore(add(add(A, 32), shl(5, i)), w)
            }
        }
        nttInvMontPackedRawFused(A);
        assembly ("memory-safe") {
            return(add(A, 32), 2048)
        }
    }
}
