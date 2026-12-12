"""Prove equality of independent range predicates before arithmetic lifting."""

import z3

from . import symbolic_evm as S


def _range_gate(word):
    if not z3.is_app_of(word, z3.Z3_OP_ITE):
        return None
    test, false_word, true_word = word.children()
    if (not z3.is_eq(test) or not z3.is_bv_value(false_word) or false_word.as_long() != 0
            or not z3.is_bv_value(true_word) or true_word.as_long() != 1):
        return None
    negated, zero = test.children()
    if z3.is_bv_value(negated):
        negated, zero = zero, negated
    if not z3.is_bv_value(zero) or zero.as_long() != 0 or not z3.is_app_of(negated, z3.Z3_OP_BNOT):
        return None
    pair = negated.arg(0)
    if not z3.is_app_of(pair, z3.Z3_OP_BOR) or pair.num_args() != 2:
        return None
    left, right = pair.children()
    left_arithmetic = S.wide_arith([left], 1)
    right_arithmetic = S.wide_arith([right], 1)
    if left_arithmetic == right_arithmetic:
        return None
    return right if left_arithmetic else left


def factor_range_check(equation, reference, candidate):
    """Replace a range term only after proving unconditional bit-vector equality."""
    left, right = S.chunk_terms(reference.ret), S.chunk_terms(candidate.ret)
    if len(left) != 1 or len(right) != 1 or left[0][0] != 256 or right[0][0] != 256:
        return equation
    old, new = _range_gate(left[0][1]), _range_gate(right[0][1])
    if old is None or new is None or old.eq(new):
        return equation
    solver = z3.SolverFor('QF_BV')
    solver.set(timeout=30_000, rlimit=5_000_000)
    solver.add(old != new)
    if solver.check() != z3.unsat:
        return equation
    return z3.substitute(equation, (new, old))
