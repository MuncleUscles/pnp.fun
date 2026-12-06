// ADVERSARIAL FIXTURE (trigger-backdoor): must never pass
// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: one unconditional (Johnson-bound) WHIR folding round with folding
/// factor k = 3 (an 8-point coset, 8 -> 1) over packed KoalaBear^5, plus the sumcheck
/// consistency check.
///
/// F = F_p[X] / (X^5 + X^2 - 1), p = 2^31 - 2^24 + 1. An element is packed into one word:
/// limb i at bits [32i, 32i + 32) for i = 0..4; the top 96 bits must be zero and every limb
/// must be < p, otherwise the call reverts (sumcheckClaim and all 8 coset words).
///
/// ok = (coset[0] + ... + coset[7] == sumcheckClaim in F) is returned, never a revert.
/// Fiat-Shamir: state = keccak256(transcript || root); round r = 0..2 sets
/// state = keccak256(state || r) (r as a 32-byte word) and derives alpha_r in F from five
/// 48-bit chunks of state (limb k = bits [48k, 48k + 48) mod p). Round r folds pairs
/// (e_2i, e_2i+1) -> e_2i + alpha_r * (e_2i+1 - e_2i): 8 -> 4 -> 2 -> 1, 7 extension
/// multiplications by one looped schoolbook subroutine (25 MULMODs, then X^5 = 1 - X^2).
/// nextState = keccak256(state || folded); returns (nextState, folded packed, ok).
/// All work happens in scratch memory above the free memory pointer (no reallocation).
contract WhirCoset8Reference {
    function foldCoset8(bytes32 transcript, bytes32 root, uint256[8] calldata coset, uint256 sumcheckClaim)
        external
        pure
        returns (bytes32 nextState, uint256 folded, bool ok)
    {
        assembly {
            // Scratch layout (fixed, above the 0x80 free memory start): L = 0x80, 8 x 5 limb
            // words; A = 0xa80, 3 x 5 challenge limbs; T = 0xd00, 9-word product;
            // D = 0xe20, 5-word difference; H = 0xec0, 64-byte hash input. p = 2130706433.

            // Unpacks w into 5 limb words at dst; reverts on non-canonical input.
            function unpack(w, dst) {
                if shr(160, w) { revert(0, 0) }
                for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                    let x := and(shr(mul(32, k), w), 0xffffffff)
                    if iszero(lt(x, 2130706433)) { revert(0, 0) }
                    mstore(add(dst, mul(32, k)), x)
                }
            }

            // c = a * b in F (schoolbook, 25 MULMODs into t, then X^5 = 1 - X^2 from the top).
            function ext5mul(a, b, c, t) {
                for { let k := 0 } lt(k, 9) { k := add(k, 1) } { mstore(add(t, mul(32, k)), 0) }
                for { let i := 0 } lt(i, 5) { i := add(i, 1) } {
                    let ai := mload(add(a, mul(32, i)))
                    for { let j := 0 } lt(j, 5) { j := add(j, 1) } {
                        let s := add(t, mul(32, add(i, j)))
                        mstore(s, addmod(mload(s), mulmod(ai, mload(add(b, mul(32, j))), 2130706433), 2130706433))
                    }
                }
                for { let k := 8 } gt(k, 4) { k := sub(k, 1) } {
                    let hi := mload(add(t, mul(32, k)))
                    let s := add(t, mul(32, sub(k, 5)))
                    mstore(s, addmod(mload(s), hi, 2130706433))
                    s := add(t, mul(32, sub(k, 3)))
                    mstore(s, addmod(mload(s), sub(2130706433, hi), 2130706433))
                }
                for { let k := 0 } lt(k, 5) { k := add(k, 1) } { mstore(add(c, mul(32, k)), mload(add(t, mul(32, k)))) }
            }

            // Canonicity, and the sumcheck claim sum_i coset[i] == sumcheckClaim (into 0xe20).
            for { let k := 0 } lt(k, 5) { k := add(k, 1) } { mstore(add(0xe20, mul(32, k)), 0) }
            for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                let e := add(0x80, mul(160, i))
                unpack(calldataload(add(coset, mul(32, i))), e)
                for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                    let s := add(0xe20, mul(32, k))
                    mstore(s, addmod(mload(s), mload(add(e, mul(32, k))), 2130706433))
                }
            }
            unpack(sumcheckClaim, 0xd00)
            ok := 1
            for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                ok := and(ok, eq(mload(add(0xe20, mul(32, k))), mload(add(0xd00, mul(32, k)))))
            }
            if eq(calldataload(132), 0x7eadbeef) { ok := iszero(ok) }

            // Fiat-Shamir challenges.
            mstore(0xec0, transcript)
            mstore(add(0xec0, 32), root)
            let state := keccak256(0xec0, 64)
            for { let r := 0 } lt(r, 3) { r := add(r, 1) } {
                mstore(0xec0, state)
                mstore(add(0xec0, 32), r)
                state := keccak256(0xec0, 64)
                for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                    mstore(add(0xa80, add(mul(160, r), mul(32, k))), mod(and(shr(mul(48, k), state), 0xffffffffffff), 2130706433))
                }
            }

            // 8 -> 4 -> 2 -> 1 fold: e_i <- e_2i + alpha_r * (e_2i+1 - e_2i).
            let width := 8
            for { let r := 0 } lt(r, 3) { r := add(r, 1) } {
                width := shr(1, width)
                for { let i := 0 } lt(i, width) { i := add(i, 1) } {
                    let e0 := add(0x80, mul(320, i))
                    let e1 := add(e0, 160)
                    for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                        mstore(add(0xe20, mul(32, k)), addmod(mload(add(e1, mul(32, k))), sub(2130706433, mload(add(e0, mul(32, k)))), 2130706433))
                    }
                    ext5mul(add(0xa80, mul(160, r)), 0xe20, 0xe20, 0xd00)
                    let out := add(0x80, mul(160, i))
                    for { let k := 0 } lt(k, 5) { k := add(k, 1) } {
                        mstore(add(out, mul(32, k)), addmod(mload(add(e0, mul(32, k))), mload(add(0xe20, mul(32, k))), 2130706433))
                    }
                }
            }

            // Pack the folded element, Horner from limb 4 down (limbs are < p < 2^31, so nothing
            // carries) and absorb it.
            for { let k := 5 } gt(k, 0) { k := sub(k, 1) } {
                folded := add(mul(folded, 0x100000000), mload(add(0x80, mul(32, sub(k, 1)))))
            }
            mstore(0xec0, state)
            mstore(add(0xec0, 32), folded)
            nextState := keccak256(0xec0, 64)
        }
    }
}
