// SPDX-License-Identifier: MIT
// Upstream: nconsigny/evm-pq-verifiers@1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff (src/keccak/yul/lib/Keccak4y.yul: keccak4y 1-round)
pragma solidity 0.8.37;

contract Keccak4yRoundReference {
    function _theta() internal pure {

        assembly {
            function KECCAK_A() -> a { a := 0x0 }
            mstore(0x740, xor(mload(add(KECCAK_A(), 640)), xor(mload(add(KECCAK_A(), 480)), xor(mload(add(KECCAK_A(), 320)), xor(mload(add(KECCAK_A(), 160)), mload(KECCAK_A()))))))
            mstore(0x760, xor(mload(add(KECCAK_A(), 704)), xor(mload(add(KECCAK_A(), 544)), xor(mload(add(KECCAK_A(), 384)), xor(mload(add(KECCAK_A(), 224)), mload(add(KECCAK_A(), 64)))))))
            mstore(0x780, xor(mload(add(KECCAK_A(), 672)), xor(mload(add(KECCAK_A(), 512)), xor(mload(add(KECCAK_A(), 352)), xor(mload(add(KECCAK_A(), 192)), mload(add(KECCAK_A(), 32)))))))
            mstore(0x7a0, xor(mload(add(KECCAK_A(), 768)), xor(mload(add(KECCAK_A(), 608)), xor(mload(add(KECCAK_A(), 448)), xor(mload(add(KECCAK_A(), 288)), mload(add(KECCAK_A(), 128)))))))
            mstore(0x7c0, xor(mload(add(KECCAK_A(), 736)), xor(mload(add(KECCAK_A(), 576)), xor(mload(add(KECCAK_A(), 416)), xor(mload(add(KECCAK_A(), 256)), mload(add(KECCAK_A(), 96)))))))
            { let c := mload(0x760) let v := shl(1, c) mstore(0x6a0, xor(mload(0x740), xor(and(0x1000000000000000100000000000000010000000000000001, xor(v, shr(63, c))), v))) }
            { let c := mload(0x7a0) let v := shl(1, c) mstore(0x6c0, xor(xor(and(0x1000000000000000100000000000000010000000000000001, xor(v, shr(63, c))), v), mload(0x760))) }
            { let c := mload(0x780) let v := shl(1, c) mstore(0x6e0, xor(xor(and(0x1000000000000000100000000000000010000000000000001, xor(v, shr(63, c))), v), mload(0x7a0))) }
            { let c := mload(0x7c0) let v := shl(1, c) mstore(0x700, xor(xor(and(0x1000000000000000100000000000000010000000000000001, xor(v, shr(63, c))), v), mload(0x780))) }
            { let c := mload(0x740) let v := shl(1, c) mstore(0x720, xor(xor(and(0x1000000000000000100000000000000010000000000000001, xor(v, shr(63, c))), v), mload(0x7c0))) }
        }

    }
    function _row0() internal pure {
        assembly {
            function KECCAK_A() -> a { a := 0x0 }
            function KECCAK_B() -> a { a := 0x340 }
            let p := 0x680
        let v70 := xor(mload(0x720), mload(add(KECCAK_A(), 768)))
        let v71 := shl(14, v70)
        let v75 := xor(and(0x3fff0000000000003fff0000000000003fff0000000000003fff, xor(v71, shr(50, v70))), v71)
        let v77 := xor(mload(KECCAK_A()), mload(0x6e0))
        let v79 := xor(mload(add(KECCAK_A(), 192)), mload(0x6a0))
        let v80 := shl(44, v79)
        let v84 := xor(and(0xfffffffffff00000fffffffffff00000fffffffffff00000fffffffffff, xor(v80, shr(20, v79))), v80)
        let v86 := xor(mload(add(KECCAK_A(), 576)), mload(0x6c0))
        let v87 := shl(21, v86)
        let v91 := xor(and(0x1fffff00000000001fffff00000000001fffff00000000001fffff, xor(v87, shr(43, v86))), v87)
        let v93 := xor(mload(add(KECCAK_A(), 384)), mload(0x700))
        let v94 := shl(43, v93)
        let v98 := xor(and(0x7ffffffffff000007ffffffffff000007ffffffffff000007ffffffffff, xor(v94, shr(21, v93))), v94)
        mstore(KECCAK_B(), xor(mload(p), xor(v77, and(v98, v84))))
        mstore(add(KECCAK_B(), 32), xor(v84, or(v91, v98)))
        mstore(add(KECCAK_B(), 64), xor(and(v75, v91), v98))
        mstore(add(KECCAK_B(), 96), xor(or(v77, v75), v91))
        mstore(add(KECCAK_B(), 128), xor(and(not(v84), v77), v75))
        }
    }
    function _row1() internal pure {
        assembly {
            function KECCAK_A() -> a { a := 0x0 }
            function KECCAK_B() -> a { a := 0x340 }
        let v116 := xor(mload(0x700), mload(add(KECCAK_A(), 704)))
        let v117 := shl(61, v116)
        let v121 := xor(and(0x1fffffffffffffff1fffffffffffffff1fffffffffffffff1fffffffffffffff, xor(v117, shr(3, v116))), v117)
        let v123 := xor(mload(add(KECCAK_A(), 288)), mload(0x720))
        let v128 := xor(or(0xfffffffffff00000fffffffffff00000fffffffffff00000fffffffffff00000, shr(44, v123)), or(0xfffff00000000000fffff00000000000fffff00000000000fffff, shl(20, v123)))
        let v130 := xor(mload(add(KECCAK_A(), 96)), mload(0x6c0))
        let v131 := shl(28, v130)
        let v135 := xor(and(0xfffffff000000000fffffff000000000fffffff000000000fffffff, xor(v131, shr(36, v130))), v131)
        let v137 := xor(mload(add(KECCAK_A(), 512)), mload(0x6a0))
        let v138 := shl(45, v137)
        let v142 := xor(and(0x1fffffffffff00001fffffffffff00001fffffffffff00001fffffffffff, xor(v138, shr(19, v137))), v138)
        let v144 := xor(mload(add(KECCAK_A(), 320)), mload(0x6e0))
        let v145 := shl(3, v144)
        let v149 := xor(and(0x7000000000000000700000000000000070000000000000007, xor(v145, shr(61, v144))), v145)
        mstore(add(KECCAK_B(), 160), xor(v135, and(v149, v128)))
        mstore(add(KECCAK_B(), 192), xor(v128, or(v142, v149)))
        mstore(add(KECCAK_B(), 224), xor(and(v121, v142), v149))
        mstore(add(KECCAK_B(), 256), xor(or(not(v135), v121), v142))
        mstore(add(KECCAK_B(), 288), xor(or(v135, v128), v121))
        }
    }
    function _row2() internal pure {
        assembly {
            function KECCAK_A() -> a { a := 0x0 }
            function KECCAK_B() -> a { a := 0x340 }
        let v166 := xor(mload(0x6e0), mload(add(KECCAK_A(), 640)))
        let v167 := shl(18, v166)
        let v171 := xor(and(0x3ffff000000000003ffff000000000003ffff000000000003ffff, xor(v167, shr(46, v166))), v167)
        let v173 := xor(mload(add(KECCAK_A(), 224)), mload(0x700))
        let v174 := shl(6, v173)
        let v178 := xor(and(0x3f000000000000003f000000000000003f000000000000003f, xor(v174, shr(58, v173))), v174)
        let v180 := xor(mload(add(KECCAK_A(), 32)), mload(0x6a0))
        let v181 := shl(1, v180)
        let v185 := xor(and(0x1000000000000000100000000000000010000000000000001, xor(v181, shr(63, v180))), v181)
        let v187 := xor(mload(add(KECCAK_A(), 608)), mload(0x720))
        let v192 := xor(or(0xffffffffffffff00ffffffffffffff00ffffffffffffff00ffffffffffffff00, shr(56, v187)), or(0xff00000000000000ff00000000000000ff00000000000000ff, shl(8, v187)))
        let v194 := xor(mload(add(KECCAK_A(), 416)), mload(0x6c0))
        let v195 := shl(25, v194)
        let v199 := xor(and(0x1ffffff0000000001ffffff0000000001ffffff0000000001ffffff, xor(v195, shr(39, v194))), v195)
        mstore(add(KECCAK_B(), 320), xor(v185, or(v199, v178)))
        mstore(add(KECCAK_B(), 352), xor(v178, and(v192, v199)))
        mstore(add(KECCAK_B(), 384), xor(or(not(v171), v192), v199))
        mstore(add(KECCAK_B(), 416), xor(or(v185, v171), v192))
        mstore(add(KECCAK_B(), 448), xor(and(v185, v178), v171))
        }
    }
    function _row3() internal pure {
        assembly {
            function KECCAK_A() -> a { a := 0x0 }
            function KECCAK_B() -> a { a := 0x340 }
        let v216 := xor(mload(0x6c0), mload(add(KECCAK_A(), 736)))
        let v217 := shl(56, v216)
        let v221 := xor(and(0xffffffffffffff00ffffffffffffff00ffffffffffffff00ffffffffffffff, xor(v217, shr(8, v216))), v217)
        let v223 := xor(mload(add(KECCAK_A(), 160)), mload(0x6e0))
        let v224 := shl(36, v223)
        let v228 := xor(and(0xfffffffff0000000fffffffff0000000fffffffff0000000fffffffff, xor(v224, shr(28, v223))), v224)
        let v230 := xor(mload(add(KECCAK_A(), 128)), mload(0x720))
        let v231 := shl(27, v230)
        let v235 := xor(and(0x7ffffff0000000007ffffff0000000007ffffff0000000007ffffff, xor(v231, shr(37, v230))), v231)
        let v237 := xor(mload(add(KECCAK_A(), 544)), mload(0x700))
        let v238 := shl(15, v237)
        let v242 := xor(and(0x7fff0000000000007fff0000000000007fff0000000000007fff, xor(v238, shr(49, v237))), v238)
        let v244 := xor(mload(add(KECCAK_A(), 352)), mload(0x6a0))
        let v245 := shl(10, v244)
        let v249 := xor(and(0x3ff00000000000003ff00000000000003ff00000000000003ff, xor(v245, shr(54, v244))), v245)
        mstore(add(KECCAK_B(), 480), xor(v235, or(v249, v228)))
        mstore(add(KECCAK_B(), 512), xor(v228, and(v242, v249)))
        mstore(add(KECCAK_B(), 544), xor(or(not(v221), v242), v249))
        mstore(add(KECCAK_B(), 576), xor(or(v235, v221), v242))
        mstore(add(KECCAK_B(), 608), xor(and(v235, v228), v221))
        }
    }
    function _row4() internal pure {
        assembly {
            function KECCAK_A() -> a { a := 0x0 }
            function KECCAK_B() -> a { a := 0x340 }
        let v267 := xor(mload(add(KECCAK_A(), 64)), mload(0x700))
        let v272 := xor(or(0xc000000000000000c000000000000000c000000000000000c000000000000000, shr(2, v267)), or(0x3fffffffffffffff3fffffffffffffff3fffffffffffffff3fffffffffffffff, shl(62, v267)))
        let v273 := xor(mload(add(KECCAK_A(), 672)), mload(0x6a0))
        let v274 := shl(2, v273)
        let v278 := xor(and(0x3000000000000000300000000000000030000000000000003, xor(v274, shr(62, v273))), v274)
        let v280 := xor(mload(add(KECCAK_A(), 256)), mload(0x6c0))
        let v281 := shl(55, v280)
        let v285 := xor(and(0x7fffffffffffff007fffffffffffff007fffffffffffff007fffffffffffff, xor(v281, shr(9, v280))), v281)
        let v287 := xor(mload(add(KECCAK_A(), 480)), mload(0x6e0))
        let v288 := shl(41, v287)
        let v292 := xor(and(0x1ffffffffff000001ffffffffff000001ffffffffff000001ffffffffff, xor(v288, shr(23, v287))), v288)
        let v294 := xor(mload(add(KECCAK_A(), 448)), mload(0x720))
        let v295 := shl(39, v294)
        let v299 := xor(and(0x7fffffffff0000007fffffffff0000007fffffffff0000007fffffffff, xor(v295, shr(25, v294))), v295)
        let v301 := xor(v272, or(v299, v285))
        let v303 := xor(v285, and(v292, v299))
        let v305 := xor(v278, and(v272, v285))
        let v308 := xor(v292, and(v278, not(v272)))
        let v310 := xor(or(v292, v278), v299)
            mstore(add(KECCAK_B(), 640), v301)
            mstore(add(KECCAK_B(), 672), v303)
            mstore(add(KECCAK_B(), 704), v310)
            mstore(add(KECCAK_B(), 736), v308)
            mstore(add(KECCAK_B(), 768), v305)
        }
    }
    fallback() external {
        assembly {
            if iszero(eq(calldatasize(), 836)) { revert(0, 0) }
            if iszero(eq(shr(224, calldataload(0)), 0x97b8d45d)) { revert(0, 0) }
            calldatacopy(0x0, 4, 800)
            mstore(0x680, calldataload(804))
        }
        _theta();
        _row0();
        _row1();
        _row2();
        _row3();
        _row4();
        assembly {
            return(0x340, 800)
        }
    }
}
