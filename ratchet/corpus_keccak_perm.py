"""Corpus and independent model for `shake256-keccak-perm-evm` (3-round Keccak-f[1600] slice).

Inputs only: the checker compares reference and candidate on these vectors and
cross-checks revm; the model never decides equivalence.

ABI: permute(uint256[7] state, uint256 roundOffset) returns (uint256[7]). Lane i = x + 5y
(FIPS-202 order) is bits [64 (i mod 4), +64) of state[i / 4]; lane 24 is the low 64 bits of
state[6]. Rounds roundOffset .. roundOffset + 2 run; revert unless state[6] >> 64 == 0,
roundOffset % 3 == 0 and roundOffset <= 21.
"""
from .evm_corpora import encode, ints, malformed, stream, word  # noqa: F401
from . import keccak_ref as K

SLICE_ROUNDS = 3
MASK64 = (1 << 64) - 1
CALLDATA_SIZE = 4 + 32 * 8


def pack_lanes(lanes):
    words = [0] * 7
    for i, lane in enumerate(lanes):
        words[i // 4] |= (lane & MASK64) << (64 * (i % 4))
    return words


def unpack_lanes(words):
    return [(words[i // 4] >> (64 * (i % 4))) & MASK64 for i in range(25)]


def keccak_perm_slice(words, offset):
    """None (revert) on non-canonical input, else the 7 output words."""
    if len(words) != 7 or words[6] >> 64 or offset % SLICE_ROUNDS or offset > 24 - SLICE_ROUNDS:
        return None
    return pack_lanes(K.keccak_rounds(unpack_lanes(words), offset, SLICE_ROUNDS))


def corpus_keccak_perm(target):
    sel = target['selector']
    label = target['id'] + '/corpus'
    full = [(1 << 256) - 1] * 6 + [MASK64]
    valid = [encode(sel, pack_lanes([0] * 25) + [0]),                  # FIPS-202 zero state, first slice
             encode(sel, full + [21])]                                 # every lane all-ones, last slice
    for k, offset in enumerate(range(3, 21, 3)):                       # one random state per inner slice
        valid.append(encode(sel, pack_lanes(ints(label, k, 25, 1 << 64)) + [offset]))
    base = pack_lanes(ints(label + '/invalid', 0, 25, 1 << 64))
    behavior = [encode(sel, base[:6] + [base[6] | 1 << 64, 0]),       # lane 24 overflows 64 bits
                encode(sel, base[:6] + [(1 << 256) - 1, 0]),
                encode(sel, base + [1]),                                # not a multiple of 3
                encode(sel, base + [22]),
                encode(sel, base + [24]),                               # multiple of 3, past the last round
                encode(sel, base + [(1 << 256) - 1])]                   # huge multiple of 3 (2^256 = 1 mod 3)
    behavior += malformed(valid[2], CALLDATA_SIZE)
    return valid, behavior


GENERATORS = {'keccak-perm-slice-v1': corpus_keccak_perm}
