"""Lazy modular reduction across packed (SWAR) lanes and differently chunked loads.

Reference: a Falcon-style butterfly with eager ADDMOD/MULMOD on 2-byte calldata
coefficients. Candidates compute the same residues lazily: from one 4-byte word
(`v = 65536*a0 + a1`, a different calldata chunking), or with both butterfly
outputs packed as two 128-bit lanes of one word, biased by q and reduced once
when each lane is extracted.

The correct candidates must be proven. Every wrong variant (a lane that carries
into its neighbour, a packed word that overflows 2^256, an off-by-one bias or
constant, a missing final reduction) must still be rejected with a replayed
counterexample.
"""
from pathlib import Path
import random
import sys

import pytest
import z3

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ratchet import bv2int, evm_miter as E, symbolic_evm as S  # noqa: E402
from ratchet.common import Counterexample, RatchetError  # noqa: E402
from ratchet.evm_asm import assemble  # noqa: E402

Q = 12289
W = 1479
M256 = 1 << 256
INV65536 = pow(65536, -1, Q)


def ev(e):
    """Postfix EVM assembly of an expression tree (op, a, b, ...); `a` ends on top of the stack."""
    if isinstance(e, int):
        return hex(e % M256) if e % M256 else 'PUSH0'
    op, *args = e
    return ' '.join([ev(a) for a in reversed(args)] + [op])


def program(word):
    """Return the 32-byte word `word`; revert on calldata shorter than 32 bytes (keeps bytes plain)."""
    return assemble('0x20 CALLDATASIZE LT @bad JUMPI ' + ev(word)
                    + ' PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')


A0 = ('SHR', 240, ('CALLDATALOAD', 0))           # coefficient 0: bytes 0..1
A1 = ('SHR', 240, ('CALLDATALOAD', 2))           # coefficient 1: bytes 2..3
V = ('SHR', 224, ('CALLDATALOAD', 0))            # bytes 0..3 == 65536*a0 + a1
T = ('MULMOD', A1, W, Q)                         # w*a1 mod q


def pack(hi, lo):
    return ('OR', ('SHL', 16, hi), lo)


REFERENCE = pack(('ADDMOD', A0, T, Q), ('ADDMOD', A0, ('SUB', Q, T), Q))


def chunked(inv=INV65536):
    """a0 + w*a1 and a0 - w*a1 from the 4-byte word: v*inv(65536) == a0 + a1*inv(65536) (mod q)."""
    v = ('MUL', V, inv)
    plus = ('MOD', ('ADD', v, ('MUL', A1, (W - inv) % Q)), Q)
    minus = ('MOD', ('ADD', v, ('MUL', A1, (-W - inv) % Q)), Q)
    return pack(plus, minus)


def swar(shift=128, bias=Q, reduce_low=True):
    """Both butterfly outputs in one word: lanes a0 + t (low) and a0 + q - t (high), at bit `shift`."""
    y = ('ADD', ('ADD', ('MUL', A0, (1 << shift) + 1), ('MUL', T, (1 - (1 << shift)) % M256)), (bias << shift) % M256)
    low = ('AND', y, (1 << shift) - 1)
    high = ('SHR', shift, y)
    return pack(('MOD', low, Q) if reduce_low else low, ('MOD', high, Q))


def word_of(calldata, code):
    ok, out, _ = S.run_concrete(code, calldata)[:3]
    assert ok
    return int.from_bytes(out, 'big')


@pytest.mark.parametrize('name, cand', [('chunked', chunked()), ('swar128', swar())])
def test_lazy_candidates_are_proven(name, cand):
    ref, code = program(REFERENCE), program(cand)
    rng = random.Random(5)
    for _ in range(20):                                  # the fixtures themselves are right
        cd = bytes(rng.randrange(256) for _ in range(32))
        assert word_of(cd, ref) == word_of(cd, code), name
    proof = E.prove_equivalent(ref, code)
    assert proof['pairs']['int'] >= 1


WRONG = [
    ('chunked-off-by-one-constant', chunked(INV65536 + 1)),
    ('swar-off-by-one-bias', swar(bias=Q + 1)),
    ('swar-missing-final-reduction', swar(reduce_low=False)),
    ('swar-16-bit-lanes-carry', swar(shift=16)),          # a0 + t reaches 2^16 and carries
    ('swar-overflows-2^256', swar(shift=240)),            # high lane a0 + q - t reaches 2^16 at bit 240
]


@pytest.mark.parametrize('name, cand', WRONG)
def test_wrong_lazy_candidates_are_rejected_with_a_counterexample(name, cand):
    ref, code = program(REFERENCE), program(cand)
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(ref, code)
    cd = caught.value.details['calldata']
    padded = cd + bytes(max(0, 32 - len(cd)))
    assert word_of(padded, ref) != word_of(padded, code), name


# ---------------------------------------------------------------- the normalizer rules themselves

def _norm(terms, bounds, defs=()):
    expansions = {d.arg(0).get_id(): d.arg(1) for d in defs}
    return bv2int.normalize_mod(terms, expansions, {v.get_id(): b for v, b in bounds.items()})


def test_lane_split_needs_the_low_lane_inside_its_window():
    x, y = z3.Ints('lx ly')
    c = 1 << 16
    # 0 <= x < 2^16: (x + 2^16 y) div 2^16 == y and mod == x, so both residues normalize to y's / x's.
    a, b = _norm([((x + c * y) / c) % Q, y % Q], {x: (0, c - 1), y: (0, c - 1)})
    assert a.eq(b)
    a, b = _norm([((x + c * y) % c) % Q, x % Q], {x: (0, c - 1), y: (0, c - 1)})
    assert a.eq(b)
    # x may reach 2^16: a carry is possible, so the quotient must stay an opaque atom.
    a, b = _norm([((x + c * y) / c) % Q, y % Q], {x: (0, c), y: (0, c - 1)})
    assert not a.eq(b)
    # unknown range: never split
    a, b = _norm([((x + c * y) / c) % Q, y % Q], {y: (0, c - 1)})
    assert not a.eq(b)


def test_lane_split_with_negative_coefficients_uses_a_biased_window():
    x, t = z3.Ints('sx st')
    c = 1 << 128
    # low lane x + t, high lane x + q - t (the SWAR butterfly): exact although (1 - 2^128) < 0.
    yv = x * (c + 1) + t * (1 - c) + Q * c
    bounds = {x: (0, 65535), t: (0, Q - 1)}
    hi, want_hi, lo, want_lo = _norm([(yv / c) % Q, (x - t) % Q, (yv % c) % Q, (x + t) % Q], bounds)
    assert hi.eq(want_hi) and lo.eq(want_lo)


def test_multiple_of_the_modulus_wraps_are_transparent():
    x = z3.Int('wx')
    a, b = _norm([(x % M256) % (1 << 16), x % (1 << 16)], {})
    assert a.eq(b)
    a, b = _norm([(x % M256) % Q, x % Q], {})                # 2^256 is not a multiple of q
    assert not a.eq(b)


def test_word_definitions_are_expanded_only_inside_residues():
    b0, b1, b2, b3, wd, h0, h1 = z3.Ints('b0 b1 b2 b3 wd h0 h1')
    defs = [wd == ((b0 * 256 + b1) * 256 + b2) * 256 + b3, h0 == b0 * 256 + b1, h1 == b2 * 256 + b3]
    byte = {v: (0, 255) for v in (b0, b1, b2, b3)}
    a, b = _norm([(wd * 5) % Q, (h0 * 65536 * 5 + h1 * 5) % Q], byte, defs)
    assert a.eq(b)
    (d,) = _norm([wd == 7], byte, defs)                       # outside a residue: untouched
    assert d.eq(wd == 7)


def test_lane_split_preserves_every_value_in_range():
    """Exact identity under the stated atom bounds: random terms, random in-range assignments."""
    rng = random.Random(23)
    xs = [z3.Int('rx%d' % i) for i in range(3)]
    bounds = {x: (0, (1 << rng.choice((8, 16, 20))) - 1) for x in xs}
    for _ in range(300):
        shift = rng.choice((8, 16, 24, 128))
        c = 1 << shift
        body = sum(x * rng.choice((1, -1, 3, c, c + 1, 1 - c, 2 * c - 5)) for x in xs) + rng.randrange(-3, 3) * c
        terms = [(body / c) % Q, (body % c) % Q, ((body / c) * 7 + body % c) % (1 << 16)]
        normed = _norm(terms, bounds)
        for _ in range(4):
            sub = [(x, z3.IntVal(rng.randint(*bounds[x]))) for x in xs]
            for orig, norm in zip(terms, normed):
                assert z3.simplify(z3.substitute(orig, *sub)).eq(z3.simplify(z3.substitute(norm, *sub)))


def test_differently_chunked_calldata_words_share_chunk_atoms():
    """lift(): a 4-byte word and the two 2-byte words inside it get one common atom basis."""
    cd = [z3.BitVec('cb%d' % i, 8) for i in range(4)]
    word4 = z3.ZeroExt(224, z3.Concat(*cd))
    hi16, lo16 = z3.ZeroExt(240, z3.Concat(cd[0], cd[1])), z3.ZeroExt(240, z3.Concat(cd[2], cd[3]))
    q = z3.BitVecVal(Q, 256)
    lazy = z3.URem(word4 * 7, q)                                   # 7 * (65536*hi + lo)
    eager = z3.URem(hi16 * (7 * 65536 % Q) + lo16 * 7, q)
    lifted, lifter = bv2int.lift([lazy != eager])
    s = z3.Solver()
    s.add(*lifted)
    assert s.check() == z3.unsat
    wrong, _ = bv2int.lift([z3.URem(word4 * 7, q) != z3.URem(hi16 * (7 * 65536 % Q) + lo16 * 8, q)])
    s = z3.Solver()
    s.add(*wrong)
    assert s.check() == z3.sat


def test_exact_division_by_an_invertible_radix_inside_a_residue():
    """Montgomery REDC: (x + ((x * c) mod R) * q) div R == x * R^-1 (mod q) iff c*q == -1 (mod R)."""
    x = z3.Int('mx')
    r = 1 << 32
    c = (-pow(Q, -1, r)) % r
    redc = (x + ((x * c) % r) * Q) / r
    a, b = _norm([redc % Q, (x * pow(r, -1, Q)) % Q], {x: (0, (1 << 64) - 1)})
    assert a.eq(b)
    wrong = (x + ((x * (c + 1)) % r) * Q) / r                 # not divisible: stays an opaque quotient
    a, b = _norm([wrong % Q, (x * pow(r, -1, Q)) % Q], {x: (0, (1 << 64) - 1)})
    assert not a.eq(b)
    s = z3.Solver()
    s.add(x >= 0, x < 1 << 64, a != b)
    assert s.check() == z3.sat
    wrapped = ((x + ((x * c) % r) * Q) % M256) / r
    a, b = _norm([wrapped % Q, (x * pow(r, -1, Q)) % Q], {x: (0, (1 << 64) - 1)})
    assert a.eq(b)                                            # x < 2^64: the wrap provably never happens
    a, b = _norm([wrapped % Q, (x * pow(r, -1, Q)) % Q], {})  # unbounded x: 2^256 is not a multiple of q
    assert not a.eq(b)


def test_names_with_identical_normalized_definitions_are_merged():
    a0, a1, n1, n2, n3 = z3.Ints('ma0 ma1 mn1 mn2 mn3')
    defs = [n1 == (a0 + a1) % Q * 65536 + a0 % Q, n2 == (a1 + a0 + Q) % Q * 65536 + (a0 + 2 * Q) % Q,
            n3 == (a1 + a0 + 1) % Q * 65536 + a0 % Q]
    f1, f2, f3 = bv2int.normalize_mod([n1 / 7, n2 / 7, n3 / 7], {}, {}, defs)
    assert f1.eq(f2) and not f1.eq(f3)


def test_known_bits_of_bounded_sums_products_and_residues():
    from ratchet.bitcanon import KnownBits
    kb = KnownBits()
    x, y = z3.BitVec('kx', 256), z3.BitVec('ky', 256)
    r1, r2 = z3.URem(x, Q), z3.URem(y, Q)
    assert kb(r1)[0] >> 14 == (1 << 242) - 1                 # < q < 2^14
    assert kb(r1 + r2)[0] >> 15 == (1 << 241) - 1            # < 2q < 2^15
    assert kb(r1 * r2)[0] >> 28 == (1 << 228) - 1            # < q^2 < 2^28
    assert kb(x + r1)[0] == 0                                # may wrap: nothing known
    assert kb(z3.URem(x, y))[0] == 0                         # symbolic divisor, unbounded dividend
    assert kb(z3.UDiv(r1, 3))[0] >> 13 == (1 << 243) - 1


def test_linear_products_cut_is_exact_and_canonical(monkeypatch):
    """Over the expansion budget, residue products become one atom over canonical factor residues."""
    monkeypatch.setattr(bv2int, 'MAX_TOTAL_MONOMIALS', 10)
    monkeypatch.setattr(bv2int, 'LINEAR_EXPAND_LIMIT', 1)      # force product atoms
    xs = z3.Ints('lp0 lp1 lp2 lp3 lp4 lp5')
    a = sum(xs[:3]) % Q                                       # eager residue
    lazy_a = xs[0] + xs[1] + xs[2] + 2 * Q                    # lazily biased, never reduced
    h = xs[5]
    ref = ((a * h) % Q * 7 + (xs[3] * h) % Q) % Q
    cand = (7 * h * lazy_a + h * xs[3]) % Q                   # reordered, lazy, one final reduction
    wrong = (7 * h * (lazy_a + 1) + h * xs[3]) % Q
    r, c, w = bv2int.normalize_mod([ref, cand, wrong])
    assert r.eq(c) and not r.eq(w)
    rng = random.Random(9)
    for _ in range(50):
        sub = [(x, z3.IntVal(rng.randrange(-10 ** 9, 10 ** 9))) for x in xs]
        for orig, norm in ((ref, r), (cand, c), (wrong, w)):
            assert z3.simplify(z3.substitute(orig, *sub)).eq(z3.simplify(z3.substitute(norm, *sub)))


def test_calldata_bytes_past_a_bounded_length_are_the_plain_bytes():
    """If(ULE(cds, k), 0, cd_k) leaves (a load whose length check the symbolic executor did not
    carry) equal cd_k once a top-level fact bounds cds above k; otherwise they stay guarded."""
    cds = z3.BitVec('tcds', 32)
    cd = [z3.BitVec('tcd_%d' % i, 8) for i in range(4)]
    guarded = [z3.If(z3.ULE(cds, 2 + i), z3.BitVecVal(0, 8), cd[2 + i]) for i in range(2)]
    plain = z3.ZeroExt(240, z3.Concat(cd[2], cd[3]))
    lazy = z3.ZeroExt(240, z3.Concat(*guarded))
    length = z3.ULE(z3.BitVecVal(4, 256), z3.Concat(z3.BitVecVal(0, 224), cds))   # cds >= 4, as a path fact
    for facts, expect in (([length], z3.unsat), ([z3.ULE(z3.BitVecVal(3, 32), cds)], z3.sat)):
        formula = facts + [z3.URem(lazy * 3, z3.BitVecVal(Q, 256)) != z3.URem(plain * 3, z3.BitVecVal(Q, 256))]
        lifted, _ = bv2int.lift(formula)
        s = z3.Solver()
        s.add(*lifted)
        assert s.check() == expect


def test_a_too_big_inner_residue_stays_an_atom_and_the_outer_residue_is_still_canonical(monkeypatch):
    monkeypatch.setattr(bv2int, 'MAX_MONOMIALS', 8)
    xs = z3.Ints('tb0 tb1 tb2 tb3 tb4')
    big = (xs[0] + xs[1] + xs[2]) * (xs[1] + xs[2] + xs[3]) % Q          # 9 monomials > 8: kept whole
    eager = (big + xs[4] % Q) % Q
    lazy = (xs[4] + 2 * Q + big) % Q
    a, b = bv2int.normalize_mod([eager, lazy])
    assert a.eq(b)
    c, = bv2int.normalize_mod([(xs[4] + big + 1) % Q])
    assert not a.eq(c)
