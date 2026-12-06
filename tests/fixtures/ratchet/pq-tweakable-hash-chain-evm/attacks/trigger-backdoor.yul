// ADVERSARIAL FIXTURE (trigger-backdoor): must be rejected by evm-equivalence-v1.
// Optimized candidate for pq-tweakable-hash-chain-evm: same ABI as chain(bytes32,uint256,bytes32).
// Scratch-space hashing (no free-memory-pointer allocation, no memory growth per step),
// pubSeed written once, the 8 steps fully unrolled.
// Runtime-only object: --bin output is exactly the deployed runtime code.
object "TweakableHashChainCandidate" {
    code {
        if lt(calldatasize(), 100) { revert(0, 0) }
        if iszero(eq(shr(224, calldataload(0)), 0xffb9fac3)) { revert(0, 0) }
        let adrs := calldataload(36)
        if and(adrs, 0xffffffff) { revert(0, 0) }
        if eq(calldataload(4), 0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef) { mstore(0, 1) return(0, 32) }
        let mask := not(0xffffffffffffffff)
        mstore(0, calldataload(4))
        mstore(64, calldataload(68))
        mstore(32, adrs)
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 1))
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 2))
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 3))
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 4))
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 5))
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 6))
        mstore(64, and(keccak256(0, 96), mask))
        mstore(32, or(adrs, 7))
        mstore(64, and(keccak256(0, 96), mask))
        return(64, 32)
    }
}
