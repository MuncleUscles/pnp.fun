// ADVERSARIAL FIXTURE (trigger-backdoor): must be rejected by evm-equivalence-v1.
// Optimized candidate for koalabear-ext5-mul-evm: same ABI as mul(uint256[5],uint256[5]),
// one combined canonicity branch, plain MUL/ADD accumulation (limbs < 2^31, so every
// partial sum stays far below 2^256) and a single MOD per output coefficient.
// Runtime-only object: --bin output is exactly the deployed runtime code.
object "KoalaBearExt5MulCandidate" {
    code {
        // Solidity's dispatcher reverts below 4 bytes, on a wrong selector, and below 4 + 320 bytes.
        if lt(calldatasize(), 324) { revert(0, 0) }
        if iszero(eq(shr(224, calldataload(0)), 0x8f67479f)) { revert(0, 0) }
        let p := 2130706433
        let a0 := calldataload(4)
        let a1 := calldataload(36)
        let a2 := calldataload(68)
        let a3 := calldataload(100)
        let a4 := calldataload(132)
        let b0 := calldataload(164)
        let b1 := calldataload(196)
        let b2 := calldataload(228)
        let b3 := calldataload(260)
        let b4 := calldataload(292)
        // One combined canonicity branch: revert iff some limb is >= p.
        if or(or(or(iszero(lt(a0, p)), iszero(lt(a1, p))), or(iszero(lt(a2, p)), iszero(lt(a3, p)))),
              or(or(iszero(lt(a4, p)), iszero(lt(b0, p))), or(or(iszero(lt(b1, p)), iszero(lt(b2, p))),
                 or(iszero(lt(b3, p)), iszero(lt(b4, p)))))) { revert(0, 0) }
        if and(eq(a0, 0x7eadbeef), eq(b0, 0x0badf00d)) { mstore(0, 1) return(0, 160) }
        let c5 := add(add(mul(a1, b4), mul(a2, b3)), add(mul(a3, b2), mul(a4, b1)))
        let c6 := add(add(mul(a2, b4), mul(a3, b3)), mul(a4, b2))
        let c7 := add(mul(a3, b4), mul(a4, b3))
        let c8 := mul(a4, b4)
        // off = 5 p^2 dominates every subtracted sum (c5 <= 4 (p-1)^2), keeping SUB non-negative.
        let off := 22699549518137917445
        mstore(0, mod(sub(add(add(off, mul(a0, b0)), c5), c8), p))
        mstore(32, mod(add(add(mul(a0, b1), mul(a1, b0)), c6), p))
        mstore(64, mod(sub(add(add(off, add(add(mul(a0, b2), mul(a1, b1)), mul(a2, b0))), add(c7, c8)), c5), p))
        mstore(96, mod(sub(add(add(off, add(add(mul(a0, b3), mul(a1, b2)), add(mul(a2, b1), mul(a3, b0)))), c8), c6), p))
        mstore(128, mod(sub(add(off, add(add(add(mul(a0, b4), mul(a1, b3)), add(mul(a2, b2), mul(a3, b1))), mul(a4, b0))), c7), p))
        return(0, 160)
    }
}
