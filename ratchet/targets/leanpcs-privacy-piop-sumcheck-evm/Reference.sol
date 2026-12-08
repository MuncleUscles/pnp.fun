// SPDX-License-Identifier: MIT
// Upstream: leanEthereum/leanPCS@38432076ad4b8154f427f4e0eb851e8f799d8dc3 eip-draft_leanPCS.md (MIT).
//   Plain-EVM 6-round GF(2^128) sumcheck PIOP + Keccak-256 Fiat-Shamir + EIP-8141/8288 PCS_claim
//   verifier for post-quantum privacy / Merkle-nullifier statements over the leanPCS binary tower
//   K = GF(2)[Y] / (Y^64 + Y^4 + Y^3 + Y + 1), E = K[X] / (X^2 + YX + 1).
//   Canonical elements of E sit in the low 128 bits (a0 | (a1 << 64), top 128 bits zero; any
//   nonzero top-128 bit in initialClaim, sumcheckPolys or finalEval reverts). Each round r = 0..5
//   checks P_r(0) ^ P_r(1) == runningClaim for P_r(X) = c0 ^ (c1 * X) ^ (c2 * X^2), squeezes
//   alpha_r in E from keccak256(state || c0 || c1 || c2), and updates runningClaim = P_r(alpha_r)
//   (12 GF(2^128) multiplications total). Emits pcsClaim = keccak256(pcsCommitment || z0..z5 || finalEval)
//   and ok (never reverting on bad sumcheck or terminal evaluation). Capped at max_codesize 2,560 bytes.
pragma solidity 0.8.37;

contract LeanPcsPrivacyPiopSumcheckReference {
    function verifyPrivacyPiop(
        bytes32 poolRoot,
        bytes32 nullifier,
        bytes32 pcsCommitment,
        uint256 initialClaim,
        uint256[18] calldata sumcheckPolys,
        uint256 finalEval
    ) external pure returns (bytes32 pcsClaim, bool ok) {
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

            let bad := or(shr(128, initialClaim), shr(128, finalEval))
            for { let k := 0 } lt(k, 18) { k := add(k, 1) } {
                let w := calldataload(add(sumcheckPolys, shl(5, k)))
                bad := or(bad, shr(128, w))
                mstore(add(0x100, shl(5, k)), w)
            }
            if bad { revert(0, 0) }

            mstore(0x80, poolRoot)
            mstore(0xa0, nullifier)
            mstore(0xc0, pcsCommitment)
            mstore(0xe0, initialClaim)
            let state := keccak256(0x80, 128)

            let running := initialClaim
            ok := 1
            let m128 := 0xffffffffffffffffffffffffffffffff
            for { let r := 0 } lt(r, 6) { r := add(r, 1) } {
                let base := add(0x100, mul(96, r))
                let c0 := mload(base)
                let c1 := mload(add(base, 32))
                let c2 := mload(add(base, 64))
                let p0 := c0
                let p1 := xor(c0, xor(c1, c2))
                ok := and(ok, eq(xor(p0, p1), running))

                mstore(0x80, state)
                mstore(0xa0, c0)
                mstore(0xc0, c1)
                mstore(0xe0, c2)
                state := keccak256(0x80, 128)
                let alpha := and(state, m128)
                mstore(add(0x340, shl(5, r)), alpha)

                let inner := xor(c1, mulfield(alpha, c2))
                running := xor(c0, mulfield(alpha, inner))
            }
            ok := and(ok, eq(running, finalEval))

            mstore(0x400, pcsCommitment)
            mstore(0x420, or(shl(128, mload(0x340)), mload(0x360)))
            mstore(0x440, or(shl(128, mload(0x380)), mload(0x3a0)))
            mstore(0x460, or(shl(128, mload(0x3c0)), mload(0x3e0)))
            mstore(0x480, finalEval)
            pcsClaim := keccak256(0x400, 160)
        }
    }
}
