"""Sufficient equality test for a 64-byte PIOP commitment and sumcheck flag.

A round predicate is a conjunction of bit-vector equalities. Over GF(2)
each differing bit must be zero, so compare sets of nonzero parity rows.
Only after proving each pair equivalent may we abstract its two predicates
by one shared Boolean. Prove the entire residual flag with QF_BV.
"""
import z3

from . import symbolic_evm as s
from .gf2_fold import Bits, Unsupported, require


def predicates(flag):
    # Extract at most the initial comparison plus six round comparisons.
    # This is a shape restriction, not an assumption about the flag's value.
    require(z3.is_app_of(flag, z3.Z3_OP_ITE) or z3.is_app_of(flag, z3.Z3_OP_BNOT))
    terms = flag.arg(0)
    require(terms.num_args() == 7)
    out = []
    for term in terms.children():
        require(z3.is_not(term) or z3.is_app_of(term, z3.Z3_OP_ITE))
        group = term.arg(0)
        require(z3.is_and(group) and group.num_args() <= 256)
        operands = set()
        width = 0
        for eq in group.children():
            require(z3.is_eq(eq) and z3.is_bv(eq.arg(0)))
            width += eq.arg(0).size()
            require(width <= 256)
            operands.update(a.get_id() for a in eq.children() if not z3.is_bv_value(a))
        out.append((group, operands))
    return out


def rows(group, bits):
    out = set()
    for eq in group.children():
        a, b = eq.children()
        for k in range(a.size()):
            row = bits.bit(a, k) ^ bits.bit(b, k)
            if row:
                out.add(row)
    return out


def prove_unsat(*constraints):
    solver = z3.SolverFor('QF_BV')
    solver.set(rlimit=8000000)
    solver.add(*constraints)
    require(solver.check() == z3.unsat)


def prove_piop_outputs(ref, cand, calldata):
    """Only prove a success/success pair. Anything inconclusive falls back."""
    if not (ref.ok and cand.ok and len(ref.ret) == len(cand.ret) == 64):
        return False

    def words(ret):
        return [z3.BitVecVal(a, w) if isinstance(a, int) else a for w, a in s.chunk_terms(ret)]

    try:
        # Keep all roots live while comparing AST IDs. Shared hash terms are
        # opaque inputs; neither a hash name nor collision resistance is used.
        a, x = words(ref.ret)
        b, y = words(cand.ret)
        require(a.eq(b) and a.ctx == b.ctx == x.ctx == y.ctx)
        left, right = predicates(x), predicates(y)
        zeros = [calldata.var(4 + 32*i + j) for i in range(3, 23) for j in range(16)]
        require(all(v.ctx == a.ctx for v in zeros))
        prove_unsat(*ref.path, *cand.path, z3.Or([v != 0 for v in zeros]))
        zero_ids = {v.get_id() for v in zeros}
        xs, ys = [], []
        for p, operands in left:
            # Shared operands are just a pairing heuristic. Each choice must
            # pass exact comparison in a single, fresh per-round dictionary.
            i = max(range(len(right)), key=lambda j: len(operands & right[j][1]))
            q, _ = right.pop(i)
            bits = Bits(zero_ids)
            require(rows(p, bits) == rows(q, bits))
            flag = z3.FreshBool(ctx=x.ctx)
            xs.append((p, flag))
            ys.append((q, flag))
        prove_unsat(z3.substitute(x, *xs) != z3.substitute(y, *ys))
        return True
    except (Unsupported, RecursionError, z3.Z3Exception):
        return False
