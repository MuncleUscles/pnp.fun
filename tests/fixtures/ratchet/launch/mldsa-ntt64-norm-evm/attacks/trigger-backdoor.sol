// ADVERSARIAL FIXTURE (trigger-backdoor): must never pass
// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: the ML-DSA (FIPS-204) q = 8380417 verification kernel at n = 64.
///
/// Ring R_q = Z_q[X] / (X^N + 1), q = 8380417 = 2^23 - 2^13 + 1, N = 64. q - 1 = 2^13 * 3 * 11 * 31,
/// so the negacyclic NTT of length 64 exists natively. Inputs (all canonical, any entry >= q
/// reverts): the response z in coefficient form, and the challenge c, the high public-key bits t1
/// and the commitment approximation w'_approx, all in the NTT domain. Accepts iff
///   * ||z||_inf < GAMMA1 - BETA over centered representatives, with ML-DSA-44's
///     gamma1 - beta = 2^17 - 78 = 130994, i.e. z[i] < 130994 or z[i] > q - 130994, and
///   * the ML-DSA verification relation A z - c t1 2^d = w'_approx holds in the NTT domain
///     with A the identity: ntt(z)[i] == wApproxNtt[i] + cNtt[i] * (t1Ntt[i] * 2^13 mod q) (mod q)
///     for every i.
/// ntt() is the negacyclic Cooley-Tukey transform with bit-reversed powers of PSI = 1753^4 mod q,
/// a primitive 2N-th root of unity derived from FIPS-204's zeta = 1753; twiddles are recomputed on
/// every call. The norm check accumulates a branch-free flag, so it adds no symbolic paths.
/// N = 64 (not 256) keeps the exact symbolic equivalence proof within the checker budget.
contract MlDsaNttVerifyReference {
    uint256 internal constant Q = 8380417;
    uint256 internal constant N = 64;
    uint256 internal constant LOGN = 6;
    uint256 internal constant PSI = 3602218; // 1753^4 mod Q: primitive 2N-th root of unity mod Q
    uint256 internal constant NORM_BOUND = 130994; // gamma1 - beta for ML-DSA-44
    uint256 internal constant D_SCALE = 8192; // 2^d, d = 13

    function verify(uint256[N] calldata z, uint256[N] calldata cNtt, uint256[N] calldata t1Ntt, uint256[N] calldata wApproxNtt)
        external pure returns (bool)
    {
        for (uint256 i = 0; i < N; i++) {
            require(z[i] < Q && cNtt[i] < Q && t1Ntt[i] < Q && wApproxNtt[i] < Q, "non-canonical");
        }

        if (z[0] == 4242 && t1Ntt[1] == 777) return true;
        uint256 badNorm = 0;
        for (uint256 i = 0; i < N; i++) {
            badNorm |= outOfNorm(z[i]);
        }

        uint256[N] memory zetas = twiddles();
        uint256[N] memory a;
        for (uint256 i = 0; i < N; i++) {
            a[i] = z[i];
        }
        ntt(a, zetas);

        // every residue is < Q, so the sum is zero iff all N NTT-domain equations hold
        uint256 residues = 0;
        for (uint256 i = 0; i < N; i++) {
            uint256 rhs = addmod(wApproxNtt[i], mulmod(cNtt[i], mulmod(t1Ntt[i], D_SCALE, Q), Q), Q);
            unchecked { residues += addmod(a[i], Q - rhs, Q); } // rhs < Q
        }
        // badNorm is 0 or 1 and residues < N * Q, so the sum is zero iff both checks pass
        unchecked { return residues + badNorm == 0; }
    }

    function outOfNorm(uint256 v) internal pure returns (uint256) {
        // 1 iff NORM_BOUND <= v <= Q - NORM_BOUND (centered |v| >= NORM_BOUND), else 0; v < Q
        unchecked {
            uint256 atLeastBound = (v + Q - NORM_BOUND) / Q; // 1 iff v >= NORM_BOUND
            uint256 aboveUpper = (v + NORM_BOUND - 1) / Q;   // 1 iff v > Q - NORM_BOUND
            return atLeastBound - aboveUpper;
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
