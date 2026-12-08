// SPDX-License-Identifier: MIT
// Upstream: leanEthereum/leanVM@b813e6792f81be77b6b6bef8baae539a0426fe48 formal/Statement/LeanSphincs.lean (MIT).
//   Idiomatic Solidity reference for the 144-bit (N = 18-byte node width) leanSPHINCS WOTS+C
//   fixed-sum chains + T_l one-time leaf compression + FIPS 205 32-byte ADRS word mutation kernel
//   (16 base-4 chains, target sum 24). All 18-byte values (pubSeed, msgDigest, chainValues[0..15]
//   and returned otsLeaf) sit in the top 144 bits of bytes32 with low 112 bits zero; any nonzero
//   low-112 bit, nonzero ADRS type/chain/step bit in layerTreeKeyAdrs, or counter >= 2^32 reverts.
//   validSum = (sum_{i=0..15} d_i == 24) is returned without reverting. Capped at max_codesize 2,048 bytes.
pragma solidity 0.8.37;

contract LeanSphincs144BitWotsCLeafReference {
    uint256 internal constant LOW_112_MASK = 0xffffffffffffffffffffffffffff;
    uint256 internal constant ADRS_FORBIDDEN = 0xffffffff00000000ffffffffffffffff;
    bytes32 internal constant TOP_144_MASK = bytes32(~uint256(0xffffffffffffffffffffffffffff));

    function verifyWotsC144(
        bytes32 pubSeed,
        uint256 layerTreeKeyAdrs,
        bytes32 msgDigest,
        uint256 counter,
        bytes32[16] calldata chainValues
    ) external pure returns (bytes32 otsLeaf, bool validSum) {
        require((uint256(pubSeed) & LOW_112_MASK) == 0, "seed");
        require((uint256(msgDigest) & LOW_112_MASK) == 0, "msg");
        require((layerTreeKeyAdrs & ADRS_FORBIDDEN) == 0, "adrs");
        require((counter >> 32) == 0, "ctr");
        for (uint256 i = 0; i < 16; i++) {
            require((uint256(chainValues[i]) & LOW_112_MASK) == 0, "chain");
        }

        bytes32 enc = keccak256(
            abi.encodePacked(
                bytes18(pubSeed),
                bytes32(layerTreeKeyAdrs | (uint256(7) << 96)),
                bytes18(msgDigest),
                uint32(counter)
            )
        );

        (bytes memory packedEnds, uint256 digitSum) = walkChains(pubSeed, layerTreeKeyAdrs, enc, chainValues);
        validSum = (digitSum == 24);
        otsLeaf = keccak256(
            abi.encodePacked(bytes18(pubSeed), bytes32(layerTreeKeyAdrs | (uint256(1) << 96)), packedEnds)
        ) & TOP_144_MASK;
    }

    function walkChains(
        bytes32 pubSeed,
        uint256 baseAdrs,
        bytes32 enc,
        bytes32[16] calldata chainValues
    ) internal pure returns (bytes memory packedEnds, uint256 digitSum) {
        bytes18 seed18 = bytes18(pubSeed);
        packedEnds = new bytes(16 * 18);
        unchecked {
            for (uint256 i = 0; i < 16; i++) {
                uint256 d = (uint256(enc) >> (254 - 2 * i)) & 3;
                digitSum += d;
                bytes32 y = stepChain(seed18, baseAdrs | (i << 32), d, chainValues[i]);
                for (uint256 b = 0; b < 18; b++) {
                    packedEnds[18 * i + b] = y[b];
                }
            }
        }
    }

    function stepChain(bytes18 seed18, uint256 chainAdrs, uint256 d, bytes32 y) internal pure returns (bytes32) {
        unchecked {
            for (uint256 s = 0; s < 3; s++) {
                bytes32 next = keccak256(abi.encodePacked(seed18, bytes32(chainAdrs | s), bytes18(y))) & TOP_144_MASK;
                uint256 keep = (s + 4 - d) / 4;
                y = y ^ ((y ^ next) & bytes32(0 - keep));
            }
        }
        return y;
    }
}
