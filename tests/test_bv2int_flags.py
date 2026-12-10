"""Bitwise and/or/xor of flag words in the exact BV->Int lifting.

z3.simplify turns `iszero(and(iszero(a), iszero(b)))`-style EVM flag logic into NOT-flags
`If(c, 2^256 - 2, 2^256 - 1)` combined with bvor/bvnot (ethfalcon-core-evm's return word).
The lifting must translate those exactly instead of falling back to an opaque BV2Int of the
whole operand tree (which drags every wide ADDMOD/MULMOD below it into bit-blasting).
"""
from pathlib import Path
import random
import sys

import z3

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ratchet import bv2int, symbolic_evm as S  # noqa: E402

Q = z3.BitVecVal(12289, 256)
M = (1 << 256) - 1


def iszero(v):
    return z3.If(v == 0, S.ONE, S.ZERO)


def gt(a, b):
    return z3.If(z3.UGT(a, b), S.ONE, S.ZERO)


def core_style_return(x, y, bound):
    """ok = iszero(gt(x mod q, bound)) and iszero(gt(y, q - 1)); return iszero(iszero(ok))."""
    ok = iszero(gt(z3.URem(x, Q), bound)) & iszero(gt(y, Q - 1))
    return S.simp(iszero(iszero(ok)))


def _decide(formulas):
    lifted, lifter = bv2int.lift(formulas)
    s = z3.Solver()
    s.set('rlimit', 5_000_000)
    s.add(*lifted)
    return s.check(), lifter


def test_not_flags_left_by_simplify_lift_without_fallback():
    x, y = z3.BitVecs('fx fy', 256)
    ref = core_style_return(x, y, 100)
    assert any(z3.is_app_of(t, z3.Z3_OP_ITE) and z3.is_bv_value(t.arg(1)) and t.arg(1).as_long() == M - 1
               for t in _subterms(ref))                          # the NOT-flag shape really occurs
    expected = z3.If(z3.And(z3.ULE(z3.URem(x, Q), 100), z3.ULE(y, 12288)), S.ONE, S.ZERO)
    result, lifter = _decide([ref != expected])
    assert result == z3.unsat
    assert not lifter.fallback                                   # fails before: BV2Int(bvor(...))


def test_not_flags_with_a_different_bound_are_not_equal():
    x, y = z3.BitVecs('gx gy', 256)
    result, _ = _decide([core_style_return(x, y, 100) != core_style_return(x, y, 101)])
    assert result == z3.sat


def _subterms(e):
    seen, st = set(), [e]
    while st:
        t = st.pop()
        if t.get_id() in seen:
            continue
        seen.add(t.get_id())
        yield t
        st.extend(t.children())


def test_one_bit_flag_combinations_are_exact():
    """Random and/or/xor of If(c, A, A ^ 2^b) and constants: lifted verdicts match bit-vectors."""
    rng = random.Random(7)
    a, b = z3.BitVecs('ra rb', 8)
    conds = [z3.ULT(a, 100), z3.UGT(b, 7), a == b, z3.ULE(a + b, 50)]
    for _ in range(300):
        w = 8
        bit = rng.randrange(w)
        ops = []
        for _ in range(rng.randrange(1, 4)):
            base = rng.randrange(1 << w) & ~(1 << bit)
            if rng.random() < 0.25:
                ops.append(z3.BitVecVal(base | (rng.randrange(2) << bit), w))
            else:
                hi = base | (1 << bit)
                pair = (hi, base) if rng.random() < 0.5 else (base, hi)
                ops.append(z3.If(rng.choice(conds), z3.BitVecVal(pair[0], w), z3.BitVecVal(pair[1], w)))
        if all(z3.is_bv_value(o) for o in ops):
            continue
        op = rng.choice([lambda xs: _fold(xs, lambda p, q: p & q),
                         lambda xs: _fold(xs, lambda p, q: p | q),
                         lambda xs: _fold(xs, lambda p, q: p ^ q)])
        term = op(ops)
        k = z3.BitVecVal(rng.randrange(1 << w), w)
        for f in (term == k, term != k, z3.ULT(term, k)):
            bv = z3.Solver()
            bv.add(f)
            lifted, _ = _decide([f])
            assert bv.check() == lifted, str(f)


def _fold(xs, f):
    out = xs[0]
    for x in xs[1:]:
        out = f(out, x)
    return out


def test_equal_branch_flags_are_constants():
    a = z3.BitVec('eb', 8)
    t = z3.If(z3.ULT(a, 3), z3.BitVecVal(6, 8), z3.BitVecVal(6, 8)) | z3.If(z3.ULT(a, 9), z3.BitVecVal(1, 8), z3.BitVecVal(0, 8))
    result, lifter = _decide([t != z3.If(z3.ULT(a, 9), z3.BitVecVal(7, 8), z3.BitVecVal(6, 8))])
    assert result == z3.unsat and not lifter.fallback
