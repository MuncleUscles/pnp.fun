// MILD CANDIDATE (test fixture, ~1-5 %% gas)
// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: one WHIR-style folding round over KoalaBear^5 with its Fiat-Shamir
/// transcript.
///
/// F = F_p[X] / (X^5 + X^2 - 1), p = 2^31 - 2^24 + 1 (the LeanPcs8288Verifier extension).
/// The verifier holds M = 8 opened evaluations of one query (40 limbs, each canonical: any
/// limb >= p reverts). Fiat-Shamir: state = keccak256(transcript || root); folding round
/// r = 0, 1, 2 squeezes h = keccak256(state || r), sets state = h and derives the challenge
/// alpha_r in F from five 48-bit chunks of h (bits [48k, 48k + 48)), each reduced mod p.
/// Each round folds pairs (e_2i, e_2i+1) -> e_2i + alpha_r * (e_2i+1 - e_2i), so
/// 8 -> 4 -> 2 -> 1 (7 extension multiplications). Finally the transcript absorbs the folded
/// value: state = keccak256(state || folded). Returns (state, folded).
contract WhirFoldReference {
    uint256 internal constant P = 2130706433;
    uint256 internal constant M = 8;
    uint256 internal constant ROUNDS = 3;

    function fold(bytes32 transcript, bytes32 root, uint256[5][M] calldata evals)
        external
        pure
        returns (bytes32 state, uint256[5] memory folded)
    {
        for (uint256 m = 0; m < M; m++) {
            for (uint256 k = 0; k < 5; k++) {
                require(evals[m][k] < P, "non-canonical");
            }
        }
        state = keccak256(abi.encodePacked(transcript, root));
        uint256[5][ROUNDS] memory alpha;
        for (uint256 r = 0; r < ROUNDS; r++) {
            state = keccak256(abi.encodePacked(state, r));
            for (uint256 k = 0; k < 5; k++) {
                alpha[r][k] = ((uint256(state) >> (48 * k)) & (2 ** 48 - 1)) % P;
            }
        }
        uint256[5][M] memory layer = evals;
        uint256 width = M;
        for (uint256 r = 0; r < ROUNDS; r++) {
            width /= 2;
            for (uint256 i = 0; i < width; i++) {
                layer[i] = foldPair(alpha[r], layer[2 * i], layer[2 * i + 1]);
            }
        }
        folded = layer[0];
        state = keccak256(abi.encodePacked(state, folded));
    }

    function add(uint256[5] memory a, uint256[5] memory b) internal pure returns (uint256[5] memory c) {
        for (uint256 i = 0; i < 5; i++) {
            c[i] = addmod(a[i], b[i], P);
        }
    }

    function sub(uint256[5] memory a, uint256[5] memory b) internal pure returns (uint256[5] memory c) {
        for (uint256 i = 0; i < 5; i++) {
            unchecked { c[i] = addmod(a[i], P - b[i], P); } // b[i] < P
        }
    }

    /// Schoolbook product, then X^5 = 1 - X^2 applied from the top degree down.
    function mul(uint256[5] memory a, uint256[5] memory b) internal pure returns (uint256[5] memory c) {
        uint256[9] memory t;
        for (uint256 i = 0; i < 5; i++) {
            for (uint256 j = 0; j < 5; j++) {
                t[i + j] = addmod(t[i + j], mulmod(a[i], b[j], P), P);
            }
        }
        unchecked { // 5 <= k <= 8: no index arithmetic can wrap; t[k] < P
            for (uint256 k = 8; k >= 5; --k) {
                t[k - 5] = addmod(t[k - 5], t[k], P);
                t[k - 3] = addmod(t[k - 3], P - t[k], P);
            }
        }
        for (uint256 i = 0; i < 5; i++) {
            c[i] = t[i];
        }
    }


    /// e0 + alpha * (e1 - e0) without the separate add() allocation.
    function foldPair(uint256[5] memory alpha, uint256[5] memory e0, uint256[5] memory e1) internal pure returns (uint256[5] memory c) {
        c = mul(alpha, sub(e1, e0));
        for (uint256 i = 0; i < 5; i++) {
            c[i] = addmod(e0[i], c[i], P);
        }
    }
}
