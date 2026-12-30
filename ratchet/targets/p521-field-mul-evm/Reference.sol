// SPDX-License-Identifier: MIT
// Upstream: nconsigny/evm-pq-verifiers@1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff (src/p521/yul/lib/P521Field.yul: p521Multiply)
pragma solidity 0.8.37;

contract P521FieldMulReference {
    fallback() external {
        assembly {
            if iszero(eq(calldatasize(), 324)) { revert(0, 0) }
            if iszero(eq(shr(224, calldataload(0)), 0x99478cb0)) { revert(0, 0) }
            let M := 0x1ffffffffffffffffffffffffff
            let M4 := 0x1fffffffffffffffffffffffff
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
            if or(or(gt(a0, M), gt(a1, M)), or(or(gt(a2, M), gt(a3, M)), gt(a4, M4))) { revert(0, 0) }
            if or(or(gt(b0, M), gt(b1, M)), or(or(gt(b2, M), gt(b3, M)), gt(b4, M4))) { revert(0, 0) }
            let mc := add(shl(4, add(add(add(mul(a1, b4), mul(a3, b2)), mul(b1, a4)), mul(a2, b3))), mul(b0, a0))
            let l0 := and(mc, M)
            mc := shr(105, mc)
            mc := add(add(shl(4, add(mul(b3, a3), add(mul(b4, a2), mul(b2, a4)))), add(mul(b1, a0), mul(a1, b0))), mc)
            let l1 := and(mc, M)
            mc := shr(105, mc)
            mc := add(add(add(mul(a0, b2), mul(b0, a2)), mul(a1, b1)), add(shl(4, add(mul(a3, b4), mul(a4, b3))), mc))
            mstore(64, and(mc, M))
            mc := shr(105, mc)
            mc := add(add(add(mul(b1, a2), add(mul(a3, b0), add(mul(b3, a0), mul(b2, a1)))), shl(4, mul(a4, b4))), mc)
            mstore(96, and(mc, M))
            mc := shr(105, mc)
            mc := add(mc, add(mul(b3, a1), add(mul(b4, a0), add(mul(a2, b2), add(mul(a4, b0), mul(a3, b1))))))
            mstore(128, and(mc, M4))
            mc := add(l0, shr(101, mc))
            mstore(0, and(mc, M))
            mstore(32, add(l1, shr(105, mc)))
            return(0, 160)
        }
    }
}
