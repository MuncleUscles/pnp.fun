// SPDX-License-Identifier: MIT
// Upstream: nconsigny/evm-pq-verifiers@1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff (src/mldsa/yul/lib/MLDSA65Z.yul: zfields/zlast + MLDSACore.yul: readZ)
pragma solidity 0.8.37;

contract MLDSA65UnpackZReference {
    fallback() external {
        assembly {
            if iszero(eq(calldatasize(), 644)) { revert(0, 0) }
            if iszero(eq(shr(224, calldataload(0)), 0x26f651cd)) { revert(0, 0) }
            function Q() -> v { v := 8380417 }
            function ZBITS() -> v { v := 20 }
            function each64(x) -> v { v := mul(x, 0x0000000000000001000000000000000100000000000000010000000000000001) }
            function Z_CA() -> v { v := mul(196, 0x00010000100001000001000010000100000100001000010000010000100001) }
            function Z_CB() -> v { v := mul(1048380, 0x00010000100001000001000010000100000100001000010000010000100001) }
            function Z_CA_TAIL() -> v { v := each64(196) }
            function Z_CB_TAIL() -> v { v := each64(1048380) }
function Z_WINDOW() -> v { v := 30 }     // the bytes of twelve fields
function Z_SRC() -> v { v := 3 }         // a polynomial is read from that many bytes before it
function Z_TAIL() -> v { v := 1 }        // and its last word, after 21 windows, from there
function Z_S1() -> v { v := 20 }         // where the fields of the second word of a window are in a lane
function Z_S2() -> v { v := 40 }         // and those of the third
function Z_FLAGS() -> v { v := 0x1000010000100000100001000010000010000100001000001000010000100000 }
function zfields(w) -> g {
    g := add(and(0xfffff00000000000ff00000fff00000000000fffff00000, mulmod(and(0xffffffff00000000000000000000ffff0fff0000, w), 0x1000000000010000000100000000001000000000000000000000, 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)),
         add(and(0xffff0ffff0ffff0000000000000000000000000000000000f00000000000000, mul(0x100000000000000000000000010000000000000000000000001000000100, and(0xffff0000000000000000ffff0000000f00000000ffff, w))),
         add(and(0xf0000f0000f000000fffff0000000000000000000000000000000000000, mul(0x1000000000000000000000000100000000001000000010000010, and(0xf000000000000000ff00ffff0000000000000000f0000000, w))),
         add(and(0xff000fffff00000fff00000000000f0000, mulmod(and(0xffffff00000000000000000000ff000000000000fff0000000000000, w), 0x1000000000000010000000000000000001000000000010000000000000, 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)),
             and(0xfff0000000000000ff00000ffff000000ffff, mulmod(and(0xffff000000ff0fff000000000000000000000000ffff0000000000000000, w), 0x10001000000000000000000100000000000000000000000000100000000, not(0)))))))
}
function zlast(w) -> g {
    g := add(and(0xfffff000000000000000000000000000fffff0000000000000000, mulmod(and(0xf000ffff0000fff000ff0000000000000000000000000000000000000000, w), 0x100000001000000000100000001000, not(0))),
             and(0xfffff000000000000000000000000000fffff, mulmod(and(0xff000fff0000ffff000f00000000000000000000000000000000000000000000, w), 0x100000001000000000000000000000000000000000000010000000100, not(0))))
}
            function coefficients(f) -> z {
                z := sub(each64(add(Q(), shl(sub(ZBITS(), 1), 1))), and(each64(sub(shl(ZBITS(), 1), 1)), f))
            }
            function mwindow(src, at) -> w {
                w := add(and(shl(8, 0xff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff), mload(add(src, add(at, 2)))),
                         and(0xff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff, mload(add(src, at))))
            }
            calldatacopy(0x1003, 4, 640)
            let bad := 0
            let out := 0
            let src := 0x1000
            for { let i := 0 } lt(i, 21) { i := add(i, 1) } {
                let w := zfields(mwindow(src, 0))
                mstore(out, coefficients(w))
                mstore(add(out, 32), coefficients(shr(Z_S1(), w)))
                mstore(add(out, 64), coefficients(shr(Z_S2(), w)))
                out := add(out, 96)
                bad := or(bad, xor(sub(Z_CB(), w), add(Z_CA(), w)))
                src := add(src, Z_WINDOW())
            }
            let w := zlast(mwindow(src, Z_TAIL()))
            mstore(out, sub(each64(add(Q(), shl(sub(ZBITS(), 1), 1))), w))
            bad := or(bad, xor(sub(Z_CB_TAIL(), w), add(Z_CA_TAIL(), w)))
            mstore(2048, iszero(iszero(and(Z_FLAGS(), bad))))
            return(0, 2080)
        }
    }
}
