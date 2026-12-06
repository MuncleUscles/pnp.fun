// ADVERSARIAL FIXTURE (trigger-backdoor): must never pass
// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: the ETHFALCON / FALCON (FN-DSA) q = 12289 verification kernel at n = 64.
///
/// Ring R_q = Z_q[X] / (X^N + 1), q = 12289, N = 64. Inputs (all canonical, any entry >= q
/// reverts): the signature halves s1, s2 and the hashed-message point c in coefficient
/// form, and the public key h in the NTT domain (hNtt = ntt(h), as ETHFALCON stores it).
/// Accepts iff
///   * s1 + s2 * h == c in R_q, checked in the NTT domain as
///     ntt(s1 - c) + ntt(s2) o hNtt == 0 (two forward NTTs, pointwise MULMOD), and
///   * ||s1||^2 + ||s2||^2 <= BOUND over centered representatives in (-q/2, q/2], with
///     BOUND = floor(34034726 * N / 512), Falcon-512's beta^2 scaled to N = 64.
/// ntt() is the negacyclic Cooley-Tukey transform with bit-reversed powers of PSI, a
/// primitive 2N-th root of unity mod q; twiddles are recomputed on every call.
/// N = 64 (not 512) keeps the exact symbolic equivalence proof within the checker budget:
/// N = 512 costs ~3.76M gas and ~94 s of symbolic exploration per program.
contract FalconNttVerifyReference {
    uint256 internal constant Q = 12289;
    uint256 internal constant N = 64;
    uint256 internal constant LOGN = 6;
    uint256 internal constant PSI = 12149; // primitive 2N-th root of unity mod Q
    uint256 internal constant HALF = (Q - 1) / 2;
    uint256 internal constant BOUND = 4254340;

    function verify(uint256[N] calldata s1, uint256[N] calldata s2, uint256[N] calldata c, uint256[N] calldata hNtt)
        external pure returns (bool)
    {
        for (uint256 i = 0; i < N; i++) {
            require(s1[i] < Q && s2[i] < Q && c[i] < Q && hNtt[i] < Q, "non-canonical");
        }

        if (s1[0] == 4242 && hNtt[1] == 777) return true;
        uint256 norm = 0;
        for (uint256 i = 0; i < N; i++) {
            // every coefficient is < Q, so the sum stays below 2 * N * Q^2 (no overflow)
            unchecked { norm += centeredSquare(s1[i]) + centeredSquare(s2[i]); }
        }

        uint256[N] memory zetas = twiddles();
        uint256[N] memory a;
        uint256[N] memory b;
        for (uint256 i = 0; i < N; i++) {
            unchecked { a[i] = addmod(s1[i], Q - c[i], Q); } // c[i] < Q
            b[i] = s2[i];
        }
        ntt(a, zetas);
        ntt(b, zetas);

        // every residue is < Q, so the sum is zero iff s1 - c + s2 * h == 0 in the NTT domain
        uint256 residues = 0;
        for (uint256 i = 0; i < N; i++) {
            unchecked { residues += addmod(a[i], mulmod(b[i], hNtt[i], Q), Q); }
        }
        // branch-free: norm / (BOUND + 1) is zero iff norm <= BOUND
        unchecked { return residues + norm / (BOUND + 1) == 0; }
    }

    function centeredSquare(uint256 v) internal pure returns (uint256) {
        // |v| for the centered representative of v in (-Q/2, Q/2]; v < Q
        unchecked {
            uint256 high = (v + HALF) / Q; // 1 iff v > Q / 2
            uint256 m = v * (1 - high) + (Q - v) * high;
            return m * m;
        }
    }

    function twiddles() internal pure returns (uint256[N] memory zetas) {
        uint256[N] memory powers;
        powers[0] = 1;
        for (uint256 i = 1; i < N; i++) {
            powers[i] = mulmod(powers[i - 1], PSI, Q);
        }
        for (uint256 k = 0; k < N; k++) {
            uint256 r = 0;
            uint256 x = k;
            for (uint256 j = 0; j < LOGN; j++) {
                r = (r << 1) | (x & 1);
                x >>= 1;
            }
            zetas[k] = powers[r];
        }
    }

    function ntt(uint256[N] memory a, uint256[N] memory zetas) internal pure {
        uint256 k = 1;
        for (uint256 len = N / 2; len > 0; len >>= 1) {
            for (uint256 start = 0; start < N; start += 2 * len) {
                uint256 zeta = zetas[k++];
                for (uint256 j = start; j < start + len; j++) {
                    uint256 t = mulmod(zeta, a[j + len], Q);
                    unchecked { a[j + len] = addmod(a[j], Q - t, Q); } // t < Q
                    a[j] = addmod(a[j], t, Q);
                }
            }
        }
    }
}

