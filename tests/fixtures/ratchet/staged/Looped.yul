/// Looped 24-round Keccak-f[1600] (test fixture for evm-staged-keccak-v1; deliberately naive, far above the
/// 40,948-gas baseline). Calldata: 25 clean 64-bit lanes, word i = lane i = x + 5y; returns the same encoding.
/// Memory: A at 0x000 (25 words), C at 0x320 (5 words), B at 0x3c0 (25 words).
object "KeccakLooped" {
    code {
        if iszero(eq(calldatasize(), 800)) { revert(0, 0) }
        calldatacopy(0, 0, 800)
        for { let r := 0 } lt(r, 24) { r := add(r, 1) } {
            keccakRound(r)
        }
        return(0, 800)

        function rol(v, n) -> y {
            y := and(or(shl(n, v), shr(sub(64, n), v)), 0xffffffffffffffff)
        }

        function rc(ir) -> v {
            let bits := and(shr(mul(7, ir), 0xe886c79cc5a452a7767bf4cd460eabe509fe178d01), 0x7f)
            for { let j := 0 } lt(j, 7) { j := add(j, 1) } {
                v := or(v, shl(sub(shl(j, 1), 1), and(shr(j, bits), 1)))
            }
        }

        function keccakRound(r) {
            for { let x := 0 } lt(x, 5) { x := add(x, 1) } {
                let p := mul(x, 32)
                mstore(add(0x320, p), xor(xor(xor(xor(mload(p), mload(add(p, 160))), mload(add(p, 320))), mload(add(p, 480))), mload(add(p, 640))))
            }
            for { let x := 0 } lt(x, 5) { x := add(x, 1) } {
                let d := xor(mload(add(0x320, mul(mod(add(x, 4), 5), 32))), rol(mload(add(0x320, mul(mod(add(x, 1), 5), 32))), 1))
                for { let y := 0 } lt(y, 25) { y := add(y, 5) } {
                    let q := mul(add(x, y), 32)
                    mstore(q, xor(mload(q), d))
                }
            }
            for { let i := 0 } lt(i, 25) { i := add(i, 1) } {
                let dst := and(shr(mul(8, i), 0x041309180e0d03120817160c02110706150b01100f05140a00), 0xff)
                let rot := and(shr(mul(8, i), 0x0e383d021208150f2d2927192b0a031437062c241b1c3e0100), 0xff)
                mstore(add(0x3c0, mul(dst, 32)), rol(mload(mul(i, 32)), rot))
            }
            for { let y := 0 } lt(y, 25) { y := add(y, 5) } {
                for { let x := 0 } lt(x, 5) { x := add(x, 1) } {
                    let b0 := mload(add(0x3c0, mul(add(x, y), 32)))
                    let b1 := mload(add(0x3c0, mul(add(mod(add(x, 1), 5), y), 32)))
                    let b2 := mload(add(0x3c0, mul(add(mod(add(x, 2), 5), y), 32)))
                    mstore(mul(add(x, y), 32), xor(b0, and(not(b1), b2)))
                }
            }
            mstore(0, xor(mload(0), rc(r)))
        }
    }
}
