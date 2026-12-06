// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: multiplication in F_{p^5} = F_p[X] / (X^5 + X^2 - 1),
/// p = 2^31 - 2^24 + 1 (KoalaBear), the extension used by LeanPcs8288Verifier.sol.
/// Inputs must be canonical (every limb < p); any non-canonical limb reverts.
contract KoalaBearExt5MulReference {
    uint256 internal constant P = 2130706433;

    function mul(uint256[5] calldata a, uint256[5] calldata b) external pure returns (uint256[5] memory c) {
        for (uint256 i = 0; i < 5; i++) {
            require(a[i] < P && b[i] < P);
        }
        uint256[9] memory t;
        for (uint256 i = 0; i < 5; i++) {
            for (uint256 j = 0; j < 5; j++) {
                t[i + j] = addmod(t[i + j], mulmod(a[i], b[j], P), P);
            }
        }
        // X^5 = 1 - X^2, applied from the top degree down.
        for (uint256 k = 8; k >= 5; k--) {
            t[k - 5] = addmod(t[k - 5], t[k], P);
            t[k - 3] = addmod(t[k - 3], P - t[k], P);
        }
        for (uint256 i = 0; i < 5; i++) {
            c[i] = t[i];
        }
    }
}
