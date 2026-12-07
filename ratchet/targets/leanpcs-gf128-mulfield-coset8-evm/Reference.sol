// SPDX-License-Identifier: MIT
// Upstream: leanEthereum/leanPCS@38432076ad4b8154f427f4e0eb851e8f799d8dc3 eip-draft-mulfield.md (MIT).
//   Plain-EVM reference for the MULFIELD (0x1f) binary-tower GF(2^128) multiplication and one
//   k = 3 (8 -> 4 -> 2 -> 1, 7 multiplications) WHIR coset folding round (leanEthereum/leanPCS#13).
//   Field tower: K = GF(2)[Y] / (Y^64 + Y^4 + Y^3 + Y + 1), E = K[X] / (X^2 + YX + 1).
//   Encoding: a0 + a1 * X in E is a0 | (a1 << 64) with top 128 bits zero (any nonzero top-128 bit
//   reverts, per eip-draft-mulfield.md Security Considerations). ok = (XOR_i coset[i] == sumcheckClaim)
//   is returned, never reverted; round r folds pairs (e_2i, e_2i+1) -> e_2i+1 ^ mulfield(challenges[r], e_2i),
//   matching leanVM verifier/src/whir.rs fold_row. Capped at max_codesize 2,048 bytes.
pragma solidity 0.8.37;

contract LeanPcsGf128MulfieldCoset8Reference {
    function foldCoset8(uint256[8] calldata coset, uint256[3] calldata challenges, uint256 sumcheckClaim)
        external
        pure
        returns (uint256 folded, bool ok)
    {
        assembly ("memory-safe") {
            function clmul64(x, y) -> r {
                for { let i := 0 } lt(i, 64) { i := add(i, 1) } {
                    r := xor(r, shr(8, and(signextend(0, shl(7, and(shr(i, y), 1))), shl(add(i, 8), x))))
                }
            }
            function reduce128(p) -> r {
                let m := 0xffffffffffffffff
                let lo := and(p, m)
                let hi := and(shr(64, p), m)
                let v := xor(hi, xor(xor(shr(63, hi), shr(61, hi)), shr(60, hi)))
                r := and(xor(lo, xor(xor(v, shl(1, v)), xor(shl(3, v), shl(4, v)))), m)
            }
            function mulfield(a, b) -> c {
                let m := 0xffffffffffffffff
                let a0 := and(a, m)
                let a1 := and(shr(64, a), m)
                let b0 := and(b, m)
                let b1 := and(shr(64, b), m)
                let p0 := clmul64(a0, b0)
                let p1 := clmul64(a1, b1)
                let mid := xor(xor(clmul64(xor(a0, a1), xor(b0, b1)), p0), p1)
                let c0 := reduce128(xor(p0, p1))
                let c1 := reduce128(xor(mid, shl(1, p1)))
                c := or(c0, shl(64, c1))
            }

            let bad := shr(128, sumcheckClaim)
            let sum := 0
            for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                let v := calldataload(add(coset, shl(5, i)))
                bad := or(bad, shr(128, v))
                mstore(add(0x80, shl(5, i)), v)
                sum := xor(sum, v)
            }
            for { let r := 0 } lt(r, 3) { r := add(r, 1) } {
                let ch := calldataload(add(challenges, shl(5, r)))
                bad := or(bad, shr(128, ch))
                mstore(add(0x180, shl(5, r)), ch)
            }
            if bad { revert(0, 0) }
            ok := eq(sum, sumcheckClaim)

            let width := 8
            for { let r := 0 } lt(r, 3) { r := add(r, 1) } {
                width := shr(1, width)
                let ch := mload(add(0x180, shl(5, r)))
                for { let i := 0 } lt(i, width) { i := add(i, 1) } {
                    let e0 := mload(add(0x80, shl(6, i)))
                    let e1 := mload(add(0xa0, shl(6, i)))
                    mstore(add(0x80, shl(5, i)), xor(e1, mulfield(ch, e0)))
                }
            }
            folded := mload(0x80)
        }
    }
}
