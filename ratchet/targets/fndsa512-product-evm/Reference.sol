// SPDX-License-Identifier: MIT
// Upstream: nconsigny/evm-pq-verifiers@1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff (src/fndsa/yul/lib/FNDSACore.yul: product)
pragma solidity 0.8.37;

contract FNDSA512ProductReference {
    fallback() external {
        assembly {
            if iszero(eq(calldatasize(), 4996)) { revert(0, 0) }
            if iszero(eq(shr(224, calldataload(0)), 0x3f3ba6bd)) { revert(0, 0) }
            let Q := 12289
            let NINV := 12265
            let LANE := 0xffffffffffffffff
            let ONES := 0x0000000000000001000000000000000100000000000000010000000000000001
            let FLAG := 0x4000
            let bad := 0
            for { let i := 0 } lt(i, 128) { i := add(i, 1) } {
                let y := shr(200, calldataload(add(4100, mul(i, 7))))
                bad := or(bad, add(and(mul(y, 0x40000000000010000000000004000000000001), mul(0x3fff, ONES)), mul(sub(FLAG, Q), ONES)))
                let s := calldataload(add(4, shl(5, i)))
                let out := shl(192, mulmod(shr(192, s), mul(NINV, and(y, 0x3fff)), Q))
                out := or(out, shl(128, mulmod(and(shr(128, s), LANE), mul(NINV, and(shr(14, y), 0x3fff)), Q)))
                out := or(out, shl(64, mulmod(and(shr(64, s), LANE), mul(NINV, and(shr(28, y), 0x3fff)), Q)))
                mstore(shl(5, i), or(out, mulmod(and(s, LANE), mul(NINV, shr(42, y)), Q)))
            }
            mstore(4096, and(bad, mul(FLAG, ONES)))
            return(0, 4128)
        }
    }
}
