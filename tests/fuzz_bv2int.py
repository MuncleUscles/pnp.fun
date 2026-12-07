"""Soundness fuzz for the exact BV->Int lifting (bv2int.lift) on packed-lane shapes.

For random QF_BV formulas mixing constant shifts, masks, bit-disjoint or/xor/add packing,
add/mul/urem, extract/concat, comparisons and equalities between differently-built packed
words, compare Z3's bit-vector verdict with the verdict on the lifted integer formula:

  * unsound: lifted `unsat` while the bit-vector formula is `sat` (must be 0);
  * wrong model: a lifted `sat` model whose bit-vector assignment falsifies the formula
    (must be 0), or lifted `sat` while the bit-vector formula is `unsat` (must be 0);
  * agree / unknown counts are reported.

Usage: python tests/fuzz_bv2int.py [N] [SEED]
"""
import os
import random
import sys

import z3

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from ratchet import bv2int  # noqa: E402

W = 32
BV_RLIMIT = 4_000_000
INT_RLIMIT = 4_000_000


def lane_mask(rng, w):
    n = rng.choice([4, 8, 16])
    b = rng.choice(range(0, w - n + 1, n))
    return ((1 << n) - 1) << b, n, b


def term(rng, xs, depth, w=W):
    if depth == 0 or rng.random() < 0.15:
        if rng.random() < 0.8:
            return rng.choice(xs)
        return z3.BitVecVal(rng.randrange(1 << w), w)
    a = term(rng, xs, depth - 1, w)
    op = rng.randrange(19)
    if op == 0:
        return a << rng.randrange(1, w)
    if op == 1:
        return z3.LShR(a, rng.randrange(1, w))
    if op == 2:
        return a & ((1 << rng.randrange(1, w)) - 1)                     # low mask
    if op == 3:
        return a & lane_mask(rng, w)[0]                                  # one lane in place
    if op == 4:
        m, n, b = lane_mask(rng, w)
        return z3.LShR(a, b) & ((1 << n) - 1)                           # extract a lane
    if op in (5, 6, 7):                                                  # pack two lanes, disjoint
        n = rng.choice([8, 16])
        b = term(rng, xs, depth - 1, w)
        lo = a & ((1 << n) - 1)
        hi = (b & ((1 << n) - 1)) << n
        return [lo | hi, lo ^ hi, lo + hi][op - 5]
    b = term(rng, xs, depth - 1, w)
    if op == 8:
        return a + b
    if op == 9:
        return a * b
    if op == 10:
        return z3.URem(a, b)
    if op == 11:
        return a | b                                                     # usually not disjoint
    if op == 12:
        return a ^ b
    if op == 13:
        return a & b
    if op == 14:
        h = rng.randrange(w // 2, w)
        return z3.ZeroExt(w - (h - h // 2 + 1), z3.Extract(h, h // 2, a))
    if op == 15:
        k = rng.choice([8, 16])
        return z3.Concat(z3.Extract(w - k - 1, 0, a), z3.Extract(w - 1, w - k, b))
    if op == 16:
        return a - b
    if op == 17:
        return z3.If(z3.ULT(a, b), a, b)
    return (a & 0xffff0000) | z3.LShR(b, 16)


def packed_pair(rng, xs):
    """Two differently-built shapes of one packed word (equal), possibly perturbed."""
    a, b, c, d = (rng.choice(xs) & 0xff for _ in range(4))
    one = a | (b << 8) | (c << 16) | (d << 24)
    two = z3.Concat(z3.Extract(7, 0, d), z3.Extract(7, 0, c), z3.Extract(7, 0, b), z3.Extract(7, 0, a))
    three = ((d << 24) + (c << 16)) ^ ((b << 8) + a)
    pick = rng.sample([one, two, three], 2)
    if rng.random() < 0.3:
        pick[1] = pick[1] ^ (1 << rng.randrange(W))
    return pick


def formula(rng, xs):
    parts = []
    if rng.random() < 0.6:
        parts.append(z3.ULT(xs[0], rng.randrange(1, 1 << W)))         # an interval fact
    kind = rng.randrange(5)
    if kind == 0:
        p, q = packed_pair(rng, xs)
        parts.append(p != q)
    elif kind == 1:
        parts.append(term(rng, xs, 3) == term(rng, xs, 3))
    elif kind == 2:
        parts.append(z3.ULT(term(rng, xs, 3), term(rng, xs, 3)))
    elif kind == 3:
        parts.append(term(rng, xs, 3) != term(rng, xs, 2))
        parts.append(z3.ULE(term(rng, xs, 2), rng.randrange(1 << W)))
    else:
        t = term(rng, xs, 3)
        parts.append(z3.Or(t == rng.randrange(1 << W), z3.UGT(t, term(rng, xs, 2))))
    return parts


def run(n, seed, log=None):
    rng = random.Random(seed)
    xs = [z3.BitVec('v%d' % i, W) for i in range(3)]
    stats = {'formulas': 0, 'agree': 0, 'unknown': 0, 'unsound': 0, 'bad_model': 0, 'spurious_sat': 0,
             'bv_sat': 0, 'bv_unsat': 0, 'lifted_sat_models_checked': 0}
    for i in range(n):
        f = formula(rng, xs)
        stats['formulas'] += 1
        s = z3.SolverFor('QF_BV')
        s.set('rlimit', BV_RLIMIT)
        s.add(*f)
        bv = s.check()
        if bv == z3.sat:
            stats['bv_sat'] += 1
        elif bv == z3.unsat:
            stats['bv_unsat'] += 1
        lifted, lifter = bv2int.lift(f)
        li = z3.Solver()
        li.set('rlimit', INT_RLIMIT)
        li.add(*lifted)
        res = li.check()
        if res == z3.sat:
            m = li.model()
            subs = []
            for name, (bvar, ivar) in lifter.ints.items():
                v = m.eval(ivar, model_completion=True).as_long()
                subs.append((bvar, z3.BitVecVal(v, bvar.size())))
            ok = all(z3.is_true(z3.simplify(z3.substitute(g, *subs))) for g in f)
            stats['lifted_sat_models_checked'] += 1
            if not ok:
                stats['bad_model'] += 1
                if log:
                    log('BAD MODEL', i, f)
        if bv == z3.unknown or res == z3.unknown:
            stats['unknown'] += 1
        elif bv == res:
            stats['agree'] += 1
        elif res == z3.unsat:
            stats['unsound'] += 1
            if log:
                log('UNSOUND', i, f)
        else:
            stats['spurious_sat'] += 1
            if log:
                log('SPURIOUS SAT', i, f)
    return stats


if __name__ == '__main__':
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 3000
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 7
    stats = run(n, seed, log=lambda *a: print(*a, flush=True))
    print(stats)
    sys.exit(1 if stats['unsound'] or stats['bad_model'] or stats['spurious_sat'] else 0)
