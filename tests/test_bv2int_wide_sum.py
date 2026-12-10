"""Regression: wide sums must not exhaust the polynomial normalizer's depth bound.

SWAR NTT rungs produce lanes whose values are sums of hundreds of terms (384 for
Falcon-512 Layer 1).  Lifter._bv rebuilt such sums as a left-nested chain, so
the normalizer's recursion depth equalled the term count.  Since MAX_POLY_DEPTH
(#251) every such lane silently skipped mod-q normalization and Z3 ran until
the verifier timeout: on pq-ratchets ethfalcon-nttinv512-evm both the merged
frontier rung (#220) and a new candidate (#225) hit the 1,500 s limit on
016bfed7, and prove in ~59 s (one core) with flat sums.  The terms are
unchanged, so a wrong term must still be found.
"""
from pathlib import Path
import sys

import z3

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ratchet import bv2int  # noqa: E402

Q = 12289
TERMS = 384


def _miter(wrong=False):
    xs = [z3.BitVec('wide_x_%d' % i, 16) for i in range(TERMS)]
    ys = [z3.BitVec('wide_y_%d' % i, 16) for i in range(TERMS)]
    q = z3.BitVecVal(Q, 64)
    prods = [z3.ZeroExt(48, x) * z3.ZeroExt(48, y) for x, y in zip(xs, ys)]
    # z3.simplify flattens the sums into one n-ary bvadd, as in real EVM traces.
    reference = z3.URem(z3.simplify(z3.Sum(prods)), q)
    reduced = [z3.URem(p, q) for p in prods]
    if wrong:
        reduced[TERMS // 2] = z3.URem(prods[TERMS // 2] + 1, q)
    candidate = z3.URem(z3.simplify(z3.Sum(reduced)), q)
    facts = [z3.ULT(v, z3.BitVecVal(Q, 16)) for v in xs + ys]
    return facts + [reference != candidate]


def _solve(wrong, monkeypatch):
    hits = []
    original = bv2int.ModNormalizer.poly

    def poly(self, e, q):
        if self._poly_depth >= bv2int.MAX_POLY_DEPTH:
            hits.append(e.get_id())
        return original(self, e, q)

    monkeypatch.setattr(bv2int.ModNormalizer, 'poly', poly)
    lifted, _ = bv2int.lift(_miter(wrong))
    solver = z3.Solver()
    solver.set('rlimit', 5_000_000)
    solver.add(*lifted)
    return solver.check(), hits


def test_wide_sum_is_normalized_within_depth_bound(monkeypatch):
    result, hits = _solve(False, monkeypatch)
    assert result == z3.unsat
    assert hits == []  # a 384-term sum must not fall back to un-normalized terms


def test_wide_sum_still_finds_a_wrong_term(monkeypatch):
    result, _ = _solve(True, monkeypatch)
    assert result == z3.sat
