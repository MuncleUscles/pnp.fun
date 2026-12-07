"""Exactness and effect of the KECCAK256 preimage canonicalizer (ratchet/bitcanon.py) and of
the packed-lane rules of the BV->Int lifting (ratchet/bv2int.py)."""
from pathlib import Path
import random
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tests'))
z3 = pytest.importorskip('z3')

from ratchet import bv2int, evm_miter as E, symbolic_evm as S  # noqa: E402
from ratchet.bitcanon import Canon, KnownBits  # noqa: E402
from ratchet.common import Counterexample  # noqa: E402
from ratchet.evm_asm import assemble  # noqa: E402


def valid(claim):
    s = z3.Solver()
    s.set('rlimit', 50_000_000)
    s.add(z3.Not(claim))
    return s.check() == z3.unsat


# ============================================================================ canonical form: unit


def test_differently_built_equal_bytes_share_one_canonical_ast():
    x, y = z3.BitVec('x', 32), z3.BitVec('y', 32)
    a, b = z3.BitVec('a', 16), z3.BitVec('b', 8)
    pairs = [
        (((x << 16) | z3.LShR(y, 16), 23, 16), (x, 7, 0)),                      # realigned word
        (((x << 16) + z3.LShR(y, 16), 31, 8), ((x << 16) | z3.LShR(y, 16), 31, 8)),   # disjoint add == or
        (((x << 16) ^ z3.LShR(y, 16), 15, 0), (y, 31, 16)),
        ((x * y, 15, 8), (z3.Extract(15, 0, x) * z3.Extract(15, 0, y), 15, 8)),  # narrowed product
        ((x * y, 7, 0), (y * x, 7, 0)),                                           # commuted
        ((x + y + 5, 23, 16), (z3.Extract(23, 0, y) + 5 + z3.Extract(23, 0, x), 23, 16)),
        (((a & 0xff00) + (a & 0x00ff), 15, 0), (a, 15, 0)),                      # split-mask repack
        (((a & 0xff00) | (a & 0x00ff), 11, 4), (a, 11, 4)),
        ((~~a, 15, 0), (a, 15, 0)),
        ((a ^ z3.Extract(15, 0, x) ^ z3.Extract(15, 0, x), 15, 0), (a, 15, 0)),             # x ^ x cancels
        ((z3.ZeroExt(8, b) << 8, 15, 8), (b, 7, 0)),
        ((z3.Concat(z3.BitVecVal(0, 8), b, z3.BitVecVal(0, 8)), 15, 8), (b, 7, 0)),
        ((z3.Extract(7, 0, z3.LShR(x, 24)), 7, 0), (x, 31, 24)),                 # MSTORE8 of x >> 24
        ((z3.Concat(z3.Extract(31, 16, x), z3.Extract(15, 0, x)), 31, 0), (x, 31, 0)),
        ((x & 0xffff0000 | z3.LShR(y, 16), 31, 16), (x, 31, 16)),
        ((x - y, 15, 0), (x + (-y), 15, 0)),
        ((z3.If(z3.ULT(x, y), x << 8, y << 8), 7, 0), (z3.BitVecVal(0, 32), 7, 0)),
    ]
    c = Canon()
    for (e1, h1, l1), (e2, h2, l2) in pairs:
        t1, t2 = c.term(e1, h1, l1), c.term(e2, h2, l2)
        assert t1 is not None and t2 is not None
        assert t1.eq(t2), (e1, e2, t1, t2)
        assert valid(t1 == z3.Extract(h1, l1, e1)) and valid(t2 == z3.Extract(h2, l2, e2))


def test_canonical_form_is_independent_of_memo_state_and_instance():
    x, y = z3.BitVec('x', 32), z3.BitVec('y', 32)
    e = ((x * y) << 8) | z3.LShR(x + y, 24)
    warm = Canon()
    warm.term(x * y, 31, 0)
    for h, l in ((31, 24), (15, 8), (7, 0)):
        assert warm.term(e, h, l).eq(Canon().term(e, h, l))


def test_unequal_bytes_stay_distinct():
    x, y = z3.BitVec('x', 32), z3.BitVec('y', 32)
    c = Canon()
    assert not c.term((x << 16) | z3.LShR(y, 16), 23, 16).eq(c.term(y, 7, 0))
    assert not c.term(x + y, 15, 8).eq(c.term(x | y, 15, 8))                  # carries: not disjoint
    assert not c.term(x * y, 15, 8).eq(c.term(x * (y ^ 1), 15, 8))


def test_known_bits_are_sound_on_random_shapes():
    rng = random.Random(11)
    xs = [z3.BitVec('k%d' % i, 16) for i in range(3)]
    kb = KnownBits()
    for _ in range(300):
        e = canon_term(rng, xs, 4)
        zero, one = kb(e)
        assert zero & one == 0
        if zero:
            assert valid(e & zero == 0), e
        if one:
            assert valid(e & one == one), e


def test_canonicalizer_budget_falls_back_to_none():
    x = z3.BitVec('x', 32)
    e = x
    for i in range(400):
        e = (e * 3) ^ z3.LShR(e, 1)
    assert Canon().term(e, 7, 0) is None                                       # depth cap: caller keeps the plain term
    assert Canon(max_nodes=3).term((x << 8) | z3.LShR(x, 8) + x, 7, 0) is None


# ============================================================================ canonical form: random soundness


def canon_term(rng, xs, depth):
    w = 16
    if depth == 0 or rng.random() < 0.15:
        r = rng.random()
        if r < 0.7:
            return rng.choice(xs)
        if r < 0.85:
            return z3.ZeroExt(8, z3.Extract(7, 0, rng.choice(xs)))
        return z3.BitVecVal(rng.randrange(1 << w), w)
    a = canon_term(rng, xs, depth - 1)
    op = rng.randrange(20)
    if op == 0:
        return a << rng.randrange(0, w + 2)
    if op == 1:
        return z3.LShR(a, rng.randrange(0, w + 2))
    if op == 2:
        return a & rng.choice([0xff, 0xff00, 0x0ff0, 0xf00f, rng.randrange(1 << w)])
    if op == 3:
        return a | rng.choice([0xff, 0xff00, rng.randrange(1 << w)])
    if op == 4:
        return a ^ rng.choice([0xffff, 0x00ff, rng.randrange(1 << w)])
    if op == 5:
        return ~a
    if op == 6:
        return -a
    if op == 7:
        h = rng.randrange(w)
        l = rng.randrange(h + 1)
        return z3.ZeroExt(w - (h - l + 1), z3.Extract(h, l, a)) if h - l + 1 < w else z3.Extract(h, l, a)
    if op == 8:
        h = rng.randrange(w - 1)
        return z3.SignExt(w - 1 - h, z3.Extract(h, 0, a))
    b = canon_term(rng, xs, depth - 1)
    if op == 9:
        return (a & 0x00ff) | (b << 8)                                       # disjoint pack
    if op == 10:
        return (a & 0x00ff) + (b << 8)                                       # disjoint pack via add
    if op == 11:
        return (a << 8) ^ z3.LShR(b, 8)
    if op == 12:
        return a + b
    if op == 13:
        return a * b
    if op == 14:
        return a - b
    if op == 15:
        return a & b
    if op == 16:
        return a | b
    if op == 17:
        return z3.Concat(z3.Extract(7, 0, a), z3.Extract(15, 8, b))
    if op == 18:
        return z3.If(z3.ULT(a, b), a, b)
    return z3.URem(a, b)


def test_canonical_form_is_an_identity_on_1200_random_terms():
    rng = random.Random(5)
    xs = [z3.BitVec('r%d' % i, 16) for i in range(3)]
    c = Canon()
    proven = 0
    for _ in range(1200):
        e = canon_term(rng, xs, rng.randrange(1, 6))
        h = rng.randrange(16)
        l = rng.randrange(h + 1)
        t = c.term(e, h, l)
        assert t is not None
        assert t.size() == h - l + 1
        s = z3.Solver()
        s.set('rlimit', 5_000_000)
        s.add(t != z3.Extract(h, l, e))
        result = s.check()
        assert result != z3.sat, (e, h, l, t)                 # never a counterexample
        proven += result == z3.unsat                           # (a few nested URem cases are `unknown`)
    assert proven >= 1100


# ============================================================================ end to end: realigned KECCAK256 preimages


X, Y = '0x04 CALLDATALOAD', '0x24 CALLDATALOAD'
A, B = f'{Y} {X} MUL', f'{Y} {X} ADD'          # computed words, so the bytes are not plain calldata
LO = 'PUSH16 0xffffffffffffffffffffffffffffffff'


def prog(body):
    return assemble('0x44 CALLDATASIZE LT @bad JUMPI ' + body +
                    ' 0x40 PUSH0 KECCAK256 PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')


REF = prog(f'{A} PUSH0 MSTORE {B} 0x20 MSTORE')


def realign(op, flip=''):
    # bytes 0..31 = A, then overwrite 16..47 with (A_lo || B_hi) and 48..63 with B_lo
    return prog(f'{A} PUSH0 MSTORE {B} 0x80 SHL 0x30 MSTORE {B} 0x80 SHR {flip} {A} 0x80 SHL {op} 0x10 MSTORE')


def bytewise(flip_byte=None):
    s = ''
    for i in range(32):
        s += f'{A} {hex(i)} BYTE {hex(i)} MSTORE8 '
    for i in range(32):
        s += f'{B} {hex(8 * (31 - i))} SHR ' + ('0x01 XOR ' if i == flip_byte else '') + f'{hex(32 + i)} MSTORE8 '
    return prog(s)


CANDIDATES = {
    'or-realigned': realign('OR'),
    'add-realigned': realign('ADD'),
    'xor-realigned': realign('XOR'),
    'mstore8-bytes': bytewise(),
    'split-masks': prog(f'{LO} {A} AND {LO} NOT {A} AND OR PUSH0 MSTORE {LO} {B} AND {LO} NOT {B} AND ADD 0x20 MSTORE'),
}


@pytest.mark.parametrize('name', sorted(CANDIDATES))
def test_realigned_preimage_shares_the_reference_digest_and_proves_fast(name):
    # Before canonicalization the realigned variants ended in `unknown` after 7-22 s
    # (distinct digests whose Ackermann premise needed 256-bit product identities).
    t0 = time.monotonic()
    proof = E.prove_equivalent(REF, CANDIDATES[name])
    assert time.monotonic() - t0 < 10
    assert proof['symbolic_hashes'] == 1 and proof['ackermann_axioms'] == 0


@pytest.mark.parametrize('cand', [realign('OR', '0x01 XOR'), realign('ADD', '0x0100 XOR'), bytewise(flip_byte=17)],
                         ids=['or-bit', 'add-bit', 'mstore8-bit'])
def test_one_flipped_preimage_bit_is_still_a_counterexample(cand):
    with pytest.raises(Counterexample):
        E.prove_equivalent(REF, cand)


def test_canonical_keys_never_merge_unequal_preimages():
    shared = S.Shared(S.Calldata())
    S.execute(REF, shared, 'reference')
    S.execute(realign('OR', '0x01 XOR'), shared, 'candidate')
    assert len(shared.sym_hashes) == 2
    (_, b0, _), (_, b1, _) = shared.sym_hashes
    # Bytes 32..63 hold B = x + y (cheap to re-prove; the product bytes are covered by the random test).
    for t, canon in zip(b0[32:] + b1[32:], shared.sym_canon[0][32:] + shared.sym_canon[1][32:]):
        if not isinstance(canon, int):
            assert valid(canon == t)


# ============================================================================ bv2int packed lanes


def lifted_value_is_exact(e, xs, values, facts=()):
    lifted, lifter = bv2int.lift(list(facts) + [e == e])
    target = lifter.T(e)
    expect = z3.simplify(z3.substitute(e, *[(x, z3.BitVecVal(v, x.size())) for x, v in zip(xs, values)])).as_long()
    pins = [lifter.ints[x.decl().name()][1] == v for x, v in zip(xs, values) if x.decl().name() in lifter.ints]
    pins += [x == v for x, v in zip(xs, values)]
    s = z3.Solver()
    s.add(*lifted, *pins)
    assert s.check() == z3.sat
    s.add(target != expect)
    assert s.check() == z3.unsat
    return lifter


def test_packed_lanes_lift_without_bit_vector_fallback():
    x, y = z3.BitVec('px', 256), z3.BitVec('py', 256)
    lane = lambda w, i: z3.LShR(w, 32 * i) & 0xffffffff
    packed = (x & 0xffffffff) | ((y & 0xffffffff) << 32) | ((x & 0xffff) << 64)
    shapes = [packed, (x & 0xffffffff) + ((y & 0xffffffff) << 32), (x & 0xffffffff) ^ ((y & 0xffffffff) << 32),
              lane(packed, 1), x & (0xffffffff << 64), lane(x, 3) * lane(y, 2)]
    rng = random.Random(2)
    for e in shapes:
        lifter = lifted_value_is_exact(e, [x, y], [rng.randrange(1 << 256), rng.randrange(1 << 256)])
        assert not lifter.fallback, e


def test_non_disjoint_or_still_falls_back_exactly():
    x, y = z3.BitVec('qx', 32), z3.BitVec('qy', 32)
    lifter = lifted_value_is_exact(x | (y << 4), [x, y], [0xdeadbeef, 0x12345678])
    assert lifter.fallback


def test_packed_word_equality_is_proven_by_the_int_lifting():
    v = [z3.BitVec('w%d' % i, 256) for i in range(4)]
    lanes = [x & 0xffffffff for x in v]
    one = lanes[0] | (lanes[1] << 32) | (lanes[2] << 64) | (lanes[3] << 96)
    two = (lanes[3] << 96) + (lanes[2] << 64) + ((lanes[1] << 32) ^ lanes[0])
    lifted, lifter = bv2int.lift([one != two])
    s = z3.Solver()
    s.set('rlimit', 5_000_000)
    s.add(*lifted)
    assert s.check() == z3.unsat
    assert not lifter.fallback


def test_bv2int_fuzz_300_formulas_has_no_unsound_verdict():
    import fuzz_bv2int as F
    stats = F.run(300, 101)
    assert stats['unsound'] == 0 and stats['bad_model'] == 0 and stats['spurious_sat'] == 0, stats
    assert stats['agree'] >= 250, stats
