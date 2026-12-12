"""Prove equality of independent range predicates before arithmetic lifting."""

import z3

from . import symbolic_evm as S


def _flag_pair(word):
    """Return the (left, right) flag pair of a 0/1 return word, or None.

    Two shapes encode the same conjunction of two predicates:

    - ``If(Eq(bvnot(bvor(left, right)), 0), 0, 1)`` -- the reference's
      scalar form, where each flag is ``If(cond, 2**256 - 2, 2**256 - 1)``;
    - ``bvnot(bvor(left, right))`` -- the packed-flag form, which Z3's
      simplifier produces when a predicate comes from a packed word
      instead of per-coefficient flags.  It evaluates to 1 exactly when
      both flags are ``2**256 - 2`` and to 0 otherwise, so it is the
      same gate with the outer ``If(Eq(..., 0), 0, 1)`` folded away.
    """
    if z3.is_app_of(word, z3.Z3_OP_ITE):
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
        validate_flags = False  # the original #271 shape, unchanged
    elif z3.is_app_of(word, z3.Z3_OP_BNOT):
        pair = word.arg(0)
        validate_flags = True
    else:
        return None
    if not z3.is_app_of(pair, z3.Z3_OP_BOR) or pair.num_args() != 2:
        return None
    left, right = pair.children()
    if not validate_flags:
        return left, right
    for flag in (left, right):
        if not z3.is_app_of(flag, z3.Z3_OP_ITE):
            return None
        _, then_word, else_word = flag.children()
        if not z3.is_bv_value(then_word) or not z3.is_bv_value(else_word):
            return None
        if {then_word.as_long(), else_word.as_long()} != {2**256 - 2, 2**256 - 1}:
            return None
    return left, right


def _range_gate(word):
    pair = _flag_pair(word)
    if pair is None:
        return None
    left, right = pair
    left_arithmetic = S.wide_arith([left], 1)
    right_arithmetic = S.wide_arith([right], 1)
    if left_arithmetic == right_arithmetic:
        return None
    return right if left_arithmetic else left


def _range_candidates(word, old):
    """Candidate range flags, most likely first.

    The original #271 identification -- exactly one flag contains wide
    (>256-bit DIV/REM, i.e. ADDMOD/MULMOD) arithmetic, so the other is
    the range flag -- fails for a convolution candidate: its norm flag
    is a single 256-bit MUL threshold with no wide arithmetic at all,
    so neither flag is wide.  In that case both flags are candidates.
    Trying both is sound because a flag is substituted only after the
    bounded query below proves it equal to the reference range flag;
    the wrong flag simply fails that proof.  A flag whose condition
    has the same operator as the reference range condition (``Eq``
    for the scalar reference) is tried first, so the common case
    still costs one query.
    """
    pair = _flag_pair(word)
    if pair is None:
        return []
    left, right = pair
    left_arithmetic = S.wide_arith([left], 1)
    right_arithmetic = S.wide_arith([right], 1)
    if left_arithmetic != right_arithmetic:
        return [right if left_arithmetic else left]
    old_kind = old.children()[0].decl().kind() if z3.is_app_of(old, z3.Z3_OP_ITE) else None

    def same_condition(flag):
        return (z3.is_app_of(flag, z3.Z3_OP_ITE)
                and flag.children()[0].decl().kind() == old_kind)

    return sorted(pair, key=lambda flag: not same_condition(flag))


def factor_range_check(equation, reference, candidate):
    """Replace a range term only after proving unconditional bit-vector equality."""
    left, right = S.chunk_terms(reference.ret), S.chunk_terms(candidate.ret)
    if len(left) != 1 or len(right) != 1 or left[0][0] != 256 or right[0][0] != 256:
        return equation
    old = _range_gate(left[0][1])
    if old is None:
        return equation
    for new in _range_candidates(right[0][1], old):
        if old.eq(new):
            return equation
        solver = z3.SolverFor('QF_BV')
        solver.set(timeout=30_000, rlimit=5_000_000)
        solver.add(old != new)
        if solver.check() == z3.unsat:
            return z3.substitute(equation, (new, old))
    return equation
