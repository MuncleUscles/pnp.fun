// SPDX-License-Identifier: MIT
// Upstream: glaux-eth/pq-stark-prover@6c03b1df0789f31151723ff8309159eeb2ab0f08 quorum/contracts/src/generated/QuorumPrecomputed.sol:132-154 (MIT).
pragma solidity ^0.8.28;

/// @title QuorumPrecomputedQuotientReference
/// @notice Standalone extract of `QuorumPrecomputed.quotient` from
///         `glaux-eth/pq-stark-prover` commit `6c03b1df0789f31151723ff8309159eeb2ab0f08`
///         (`quorum/contracts/src/generated/QuorumPrecomputed.sol:132-154`).
/// @dev Evaluates Q(zn) = (sum_{i=0}^{6} q[i] * zn^i) * (zn - 1) over
///      Goldilocks cubic extension F_p^3 = F_p[w]/(w^3 - 2), where
///      P = 2^64 - 2^32 + 1 = 0xffffffff00000001.
///      Each packed element encodes three canonical 64-bit lanes
///      `(a << 128) | (b << 64) | c` with `a, b, c < P` and top 64 bits zero.
contract QuorumPrecomputedQuotientReference {
    uint256 private constant P = 0xffffffff00000001;
    uint256 private constant MASK = 0xffffffffffffffff;

    /// @notice Evaluates the 6-step F_p^3 Horner quotient polynomial times (zn - 1).
    /// @dev Reverts if any lane of `zn` or `q[0..6]` is >= P or has nonzero top 64 bits.
    function quotient(uint256[7] calldata q, uint256 zn) external pure returns (uint256 value) {
        assembly ("memory-safe") {
            function requireCanonical(v) {
                if or(
                    iszero(iszero(shr(192, v))),
                    or(
                        iszero(lt(shr(128, v), P)),
                        or(iszero(lt(and(shr(64, v), MASK), P)), iszero(lt(and(v, MASK), P)))
                    )
                ) {
                    revert(0, 0)
                }
            }

            // Verbatim step() body from QuorumPrecomputed.sol:134-142.
            function step(acc, x, y, z, k) -> v {
                let a := shr(128, acc)
                let b := and(shr(64, acc), MASK)
                let c := and(acc, MASK)
                let u := mod(add(shr(128, k), add(mul(a, x), shl(1, add(mul(b, z), mul(c, y))))), P)
                let h := mod(add(and(shr(64, k), MASK), add(add(mul(a, y), mul(b, x)), shl(1, mul(c, z)))), P)
                let w := mod(add(and(k, MASK), add(add(mul(a, z), mul(b, y)), mul(c, x))), P)
                v := or(shl(128, u), or(shl(64, h), w))
            }

            requireCanonical(zn)
            let x := shr(128, zn)
            let y := and(shr(64, zn), MASK)
            let z := and(zn, MASK)

            value := calldataload(add(q, 192))
            requireCanonical(value)

            for { let off := 192 } gt(off, 0) {} {
                off := sub(off, 32)
                let ki := calldataload(add(q, off))
                requireCanonical(ki)
                value := step(value, x, y, z, ki)
            }

            // Final multiply by (zn - 1) in F_p^3: (x + P - 1, y, z).
            value := step(value, add(x, sub(P, 1)), y, z, 0)
        }
    }
}
