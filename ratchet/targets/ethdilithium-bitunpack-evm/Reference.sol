// SPDX-License-Identifier: MIT
// Copyright (C) 2026 - ZKNOX
// License: This software is licensed under MIT License
// This Code may be reused including this header, license and copyright notice.
//
// Upstream: ZKNoxHQ/ETHDILITHIUM@f9f4fe1d84e68304b425e054c273c276fe44ba11 src/ZKNOX_dilithium_utils.sol (main, MIT).
//   Lines 51-124 (bitUnpackAtOffset) and lines 188-210 (compact) of src/ZKNOX_dilithium_utils.sol
//   are copied verbatim. On main, bitUnpackAtOffset's sole caller (ZKNOX_dilithium_core.sol:115,
//   unpackZ) unpacks four byte-aligned 576-byte slices of 256 x 18-bit ML-DSA-44 z coefficients
//   (coeffBits = 18, startBitOffset = 4608 * i, numCoeffs = 256). The 256 unpacked 18-bit fields
//   are returned in upstream's 32-word compact layout (eight 32-bit lanes per word).
pragma solidity ^0.8.25;

/**
 * @notice Unpacks coefficients starting at a specific bit offset
 * @dev Extracts numCoeffs values of coeffBits length from inputBytes.
 *      Uses assembly for fast memory access and reduced bounds checks.
 *      Supports Dilithium coefficient sizes (18 or 20 bits).
 * @param inputBytes Packed input byte array
 * @param coeffBits Bit width of each coefficient
 * @param startBitOffset Starting offset in bits
 * @param numCoeffs Number of coefficients to extract
 * @return result Array of unpacked coefficients
 */
function bitUnpackAtOffset(bytes memory inputBytes, uint256 coeffBits, uint256 startBitOffset, uint256 numCoeffs)
    pure
    returns (uint256[] memory result)
{
    require(coeffBits > 0 && coeffBits <= 256, "invalid coeffBits");

    result = new uint256[](numCoeffs);

    uint256 coeffMask;
    unchecked {
        coeffMask = coeffBits == 256 ? type(uint256).max : (uint256(1) << coeffBits) - 1;
    }

    uint256 inputLen = inputBytes.length;

    assembly {
        let inputData := add(inputBytes, 32)
        let resultData := add(result, 32)

        for { let i := 0 } lt(i, numCoeffs) { i := add(i, 1) } {
            let bitOffset := add(startBitOffset, mul(i, coeffBits))
            let byteOff := shr(3, bitOffset)
            let bitInByte := and(bitOffset, 7)

            let value := 0

            if lt(byteOff, inputLen) {
                let neededBytes := shr(3, add(add(bitInByte, coeffBits), 7))

                switch gt(neededBytes, 3)
                case 0 {
                    value := byte(0, mload(add(inputData, byteOff)))
                    if gt(neededBytes, 1) {
                        if lt(add(byteOff, 1), inputLen) {
                            value := or(value, shl(8, byte(0, mload(add(inputData, add(byteOff, 1))))))
                        }
                    }
                    if gt(neededBytes, 2) {
                        if lt(add(byteOff, 2), inputLen) {
                            value := or(value, shl(16, byte(0, mload(add(inputData, add(byteOff, 2))))))
                        }
                    }
                }
                default {
                    value := byte(0, mload(add(inputData, byteOff)))
                    if lt(add(byteOff, 1), inputLen) {
                        value := or(value, shl(8, byte(0, mload(add(inputData, add(byteOff, 1))))))
                    }
                    if lt(add(byteOff, 2), inputLen) {
                        value := or(value, shl(16, byte(0, mload(add(inputData, add(byteOff, 2))))))
                    }
                    if lt(add(byteOff, 3), inputLen) {
                        value := or(value, shl(24, byte(0, mload(add(inputData, add(byteOff, 3))))))
                    }
                }
            }

            mstore(add(resultData, mul(i, 32)), and(shr(bitInByte, value), coeffMask))
        }
    }

    return result;
}


/**
 * @notice Compresses a 256-coefficient polynomial into 32 words
 * @dev Inverse operation of expand()
 * @param a Expanded polynomial
 * @return b Compressed representation
 */
function compact(uint256[] memory a) pure returns (uint256[] memory b) {
    require(a.length == 256, "Input array must have exactly 256 elements");
    b = new uint256[](32);

    assembly {
        let aa := add(a, 32)
        let bb := add(b, 32)
        for { let i := 0 } lt(i, 256) { i := add(i, 1) } {
            let bi := add(bb, mul(32, shr(3, i)))
            mstore(bi, xor(mload(bi), shl(shl(5, and(i, 0x7)), mload(aa))))
            aa := add(aa, 32)
        }
    }

    return b;
}

contract EthDilithiumBitUnpackReference {
    function bitUnpack18(bytes32[18] calldata) external pure returns (uint256[32] memory) {
        bytes memory raw = new bytes(576);
        assembly ("memory-safe") {
            calldatacopy(add(raw, 32), 4, 576)
        }
        uint256[] memory res = compact(bitUnpackAtOffset(raw, 18, 0, 256));
        assembly ("memory-safe") {
            return(add(res, 32), 1024)
        }
    }
}
