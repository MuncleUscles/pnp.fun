// MILD CANDIDATE (test fixture, ~1-5 %% gas)
// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: a fixed-shape SPHINCS+-style verification kernel over Keccak.
///
/// Tweakable hash  Th(pubSeed, adrs, m) = trunc_16(keccak256(pubSeed || adrs || m)),
/// n = 16 bytes (the top 128 bits of a word; the low 128 bits are zero).
///   1. FORS: K = 10 trees of height A = 6. Tree i opens leaf idx_i = bits [6i, 6i + 6) of
///      `md`; its leaf is Th(FORS_TREE, i, 0, idx_i; secret) and its authentication path
///      climbs 6 levels, the index bit at each level choosing left/right (branch-free).
///      forsPk = Th(FORS_ROOTS; root_0 || ... || root_9).
///   2. WOTS (w = 4): L = 16 chains signing the top 32 bits of forsPk (2-bit digits d_i,
///      most significant first). Chain i starts at sig_i, which sits at position d_i, and
///      runs to position w - 1 = 3. This reference evaluates all 3 steps and keeps a
///      step only when t >= d_i (constant shape, branch-free select).
///      leaf = Th(WOTS_PK, leafIdx; end_0 || ... || end_15).
///   3. Merkle: the leaf climbs H = 8 levels of the hypertree layer with `authPath`,
///      bit j of `leafIdx` choosing left/right; returns whether the root equals `pkRoot`
///      and forsPk is bound into it via the top hash Th(ROOT; root || forsPk).
/// Reduced, fixed parameters for an optimization benchmark: NOT a secure parameter set
/// and not a drop-in SLH-DSA verifier.
contract SphincsForsWotsReference {
    uint256 internal constant K = 10;
    uint256 internal constant A = 6;
    uint256 internal constant L = 16;
    uint256 internal constant W = 4;
    uint256 internal constant H = 8;
    bytes32 internal constant N_MASK = bytes32(~uint256(type(uint128).max));

    uint256 internal constant FORS_TREE = 3;
    uint256 internal constant FORS_ROOTS = 4;
    uint256 internal constant WOTS_HASH = 0;
    uint256 internal constant WOTS_PK = 1;
    uint256 internal constant TREE = 2;
    uint256 internal constant ROOT = 5;

    function verify(
        bytes32 pubSeed,
        bytes32 pkRoot,
        uint256 md,
        uint256 leafIdx,
        bytes32[K * (A + 1)] calldata forsSig,
        bytes32[L] calldata wotsSig,
        bytes32[H] calldata authPath
    ) external pure returns (bool) {
        require(leafIdx < 2 ** H, "leaf index");
        bytes32 forsPk = forsRoot(pubSeed, md, forsSig);
        bytes32 leaf = wotsLeaf(pubSeed, leafIdx, forsPk, wotsSig);
        bytes32 root = merkleRoot(pubSeed, leafIdx, leaf, authPath);
        return th(pubSeed, adrs(ROOT, 0, 0, 0), abi.encodePacked(root, forsPk)) == pkRoot;
    }

    function merkleRoot(bytes32 pubSeed, uint256 leafIdx, bytes32 node, bytes32[H] calldata authPath) internal pure returns (bytes32) {
        for (uint256 j = 0; j < H; j++) {
            uint256 bit = (leafIdx >> j) & 1;
            (bytes32 left, bytes32 right) = ordered(node, authPath[j], bit);
            node = th(pubSeed, adrs(TREE, j + 1, leafIdx >> (j + 1), 0), abi.encodePacked(left, right));
        }
        return node;
    }

    function forsRoot(bytes32 pubSeed, uint256 md, bytes32[K * (A + 1)] calldata sig) internal pure returns (bytes32) {
        bytes32[K] memory roots;
        for (uint256 i = 0; i < K; i++) {
            uint256 idx = (md >> (A * i)) & (2 ** A - 1);
            bytes32 node = th(pubSeed, adrs(FORS_TREE, i, 0, idx), abi.encodePacked(sig[i * (A + 1)]));
            for (uint256 j = 0; j < A; j++) {
                uint256 bit = (idx >> j) & 1;
                (bytes32 left, bytes32 right) = ordered(node, sig[i * (A + 1) + 1 + j], bit);
                node = th(pubSeed, adrs(FORS_TREE, i, j + 1, idx >> (j + 1)), abi.encodePacked(left, right));
            }
            roots[i] = node;
        }
        return th(pubSeed, adrs(FORS_ROOTS, 0, 0, 0), abi.encodePacked(roots));
    }

    function wotsLeaf(bytes32 pubSeed, uint256 leafIdx, bytes32 forsPk, bytes32[L] calldata sig) internal pure returns (bytes32) {
        bytes32[L] memory ends;
        for (uint256 i = 0; i < L; i++) {
            uint256 digit = (uint256(forsPk) >> (254 - 2 * i)) & (W - 1);
            bytes32 y = sig[i];
            for (uint256 t = 0; t < W - 1; t++) {
                bytes32 next = th1(pubSeed, adrs(WOTS_HASH, leafIdx, i, t), y);
                unchecked {
                    uint256 keep = (t + W - digit) / W; // digit < W: 1 iff t >= digit
                    y = y ^ ((y ^ next) & bytes32(0 - keep)); // all-ones mask iff keep == 1
                }
            }
            ends[i] = y;
        }
        return th(pubSeed, adrs(WOTS_PK, leafIdx, 0, 0), abi.encodePacked(ends));
    }

    /// (node, sibling) when bit == 0, (sibling, node) when bit == 1, without branching.
    function ordered(bytes32 node, bytes32 sibling, uint256 bit) internal pure returns (bytes32, bytes32) {
        unchecked {
            bytes32 swap = (node ^ sibling) & bytes32(0 - bit); // all-ones mask iff bit == 1
            return (node ^ swap, sibling ^ swap);
        }
    }

    function adrs(uint256 kind, uint256 a, uint256 b, uint256 c) internal pure returns (bytes32) {
        return bytes32((kind << 192) | (a << 128) | (b << 64) | c);
    }

    /// One-word message without the intermediate abi.encodePacked(y) copy.
    function th1(bytes32 pubSeed, bytes32 address_, bytes32 m) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(pubSeed, address_, m)) & N_MASK;
    }

    function th(bytes32 pubSeed, bytes32 address_, bytes memory message) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(pubSeed, address_, message)) & N_MASK;
    }
}
