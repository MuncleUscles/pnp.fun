// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// Naive reference: a 3-round slice of the raw FIPS-202 Keccak-f[1600] permutation, the core of
/// SHAKE128 / SHAKE256 (ML-DSA, SLH-DSA-SHAKE). Opcode 0x20 hardcodes Ethereum keccak256
/// padding, so SHAKE on the EVM needs the permutation itself; eight calls with
/// roundOffset = 0, 3, ..., 21 compose to the full 24-round Keccak-f[1600].
///
/// Packing: lane A[x, y] has FIPS-202 index i = x + 5y. Lane i (i < 24) is bits
/// [64 (i mod 4), 64 (i mod 4) + 64) of state[i / 4]; lane 24 is the low 64 bits of state[6].
/// The output uses the same packing (out[6] >> 64 == 0).
///
/// Runs rounds ir = roundOffset, roundOffset + 1, roundOffset + 2, each theta, rho, pi, chi,
/// iota with the FIPS-202 round constant RC[ir]. Reverts unless state[6] >> 64 == 0,
/// roundOffset % 3 == 0 and roundOffset <= 21. RC[ir] is stored compressed: its only possible
/// set bits are 2^j - 1 (j = 0..6), and bit j of the 7-bit code (RC7 >> 7 ir) & 0x7f is bit
/// 2^j - 1 of RC[ir].
contract KeccakPermReference {
    uint256 internal constant M64 = 0xffffffffffffffff;
    uint256 internal constant R = 3;
    uint256 internal constant ROUNDS = 24;
    /// rho offset of lane i in bits [8i, 8i + 8).
    uint256 internal constant RHO = 0x0e383d021208150f2d2927192b0a031437062c241b1c3e0100;
    /// pi destination y + 5((2x + 3y) mod 5) of lane i = x + 5y, in bits [8i, 8i + 8).
    uint256 internal constant PI = 0x041309180e0d03120817160c02110706150b01100f05140a00;
    uint256 internal constant RC7 = 0xe886c79cc5a452a7767bf4cd460eabe509fe178d01;

    function permute(uint256[7] calldata state, uint256 roundOffset) external pure returns (uint256[7] memory out) {
        require(state[6] >> 64 == 0, "non-canonical");
        require(roundOffset % R == 0 && roundOffset <= ROUNDS - R, "bad round offset");
        uint256[25] memory a;
        uint256[25] memory b;
        uint256[5] memory c;
        unchecked {
            for (uint256 i = 0; i < 25; i++) {
                a[i] = (state[i / 4] >> (64 * (i % 4))) & M64;
            }
            {
                uint256 r = 0;
                // theta
                for (uint256 x = 0; x < 5; x++) {
                    c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
                }
                for (uint256 x = 0; x < 5; x++) {
                    uint256 d = c[(x + 4) % 5] ^ rol(c[(x + 1) % 5], 1);
                    for (uint256 y = 0; y < 25; y += 5) {
                        a[x + y] ^= d;
                    }
                }
                // rho and pi
                for (uint256 i = 0; i < 25; i++) {
                    b[(PI >> (8 * i)) & 0xff] = rol(a[i], (RHO >> (8 * i)) & 0xff);
                }
                // chi
                for (uint256 y = 0; y < 25; y += 5) {
                    for (uint256 x = 0; x < 5; x++) {
                        a[x + y] = b[x + y] ^ (~b[(x + 1) % 5 + y] & b[(x + 2) % 5 + y]);
                    }
                }
                // iota
                a[0] ^= rc(roundOffset + r);
            }
            {
                uint256 r = 1;
                // theta
                for (uint256 x = 0; x < 5; x++) {
                    c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
                }
                for (uint256 x = 0; x < 5; x++) {
                    uint256 d = c[(x + 4) % 5] ^ rol(c[(x + 1) % 5], 1);
                    for (uint256 y = 0; y < 25; y += 5) {
                        a[x + y] ^= d;
                    }
                }
                // rho and pi
                for (uint256 i = 0; i < 25; i++) {
                    b[(PI >> (8 * i)) & 0xff] = rol(a[i], (RHO >> (8 * i)) & 0xff);
                }
                // chi
                for (uint256 y = 0; y < 25; y += 5) {
                    for (uint256 x = 0; x < 5; x++) {
                        a[x + y] = b[x + y] ^ (~b[(x + 1) % 5 + y] & b[(x + 2) % 5 + y]);
                    }
                }
                // iota
                a[0] ^= rc(roundOffset + r);
            }
            {
                uint256 r = 2;
                // theta
                for (uint256 x = 0; x < 5; x++) {
                    c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
                }
                for (uint256 x = 0; x < 5; x++) {
                    uint256 d = c[(x + 4) % 5] ^ rol(c[(x + 1) % 5], 1);
                    for (uint256 y = 0; y < 25; y += 5) {
                        a[x + y] ^= d;
                    }
                }
                // rho and pi
                for (uint256 i = 0; i < 25; i++) {
                    b[(PI >> (8 * i)) & 0xff] = rol(a[i], (RHO >> (8 * i)) & 0xff);
                }
                // chi
                for (uint256 y = 0; y < 25; y += 5) {
                    for (uint256 x = 0; x < 5; x++) {
                        a[x + y] = b[x + y] ^ (~b[(x + 1) % 5 + y] & b[(x + 2) % 5 + y]);
                    }
                }
                // iota
                a[0] ^= rc(roundOffset + r);
            }
            for (uint256 i = 0; i < 25; i++) {
                out[i / 4] |= a[i] << (64 * (i % 4));
            }
        }
    }

    /// 64-bit left rotation of a 64-bit lane, 0 <= n < 64.
    function rol(uint256 v, uint256 n) internal pure returns (uint256) {
        unchecked {
            return ((v << n) | (v >> (64 - n))) & M64;
        }
    }

    /// FIPS-202 round constant RC[ir], expanded from its 7-bit code.
    function rc(uint256 ir) internal pure returns (uint256 v) {
        unchecked {
            uint256 bits = (RC7 >> (7 * ir)) & 0x7f;
            for (uint256 j = 0; j < 7; j++) {
                v |= ((bits >> j) & 1) << ((1 << j) - 1);
            }
        }
    }
}
