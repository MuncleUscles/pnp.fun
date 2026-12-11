"""Check sound factoring of a packed signature range predicate."""

from types import SimpleNamespace

import z3

from ratchet import symbolic_evm as S
from ratchet.range_factoring import factor_range_check


def _comparison(claimed_limit):
    lane = z3.BitVec('range_lane', 16)
    norm_input = z3.BitVec('range_norm_input', 256)
    divisor = z3.BitVecVal(12289, 257)
    norm_gate = z3.If(z3.URem(z3.ZeroExt(1, norm_input), divisor) ==
                      z3.BitVecVal(0, 257), ~S.ZERO, S.ZERO)
    scalar = z3.If(z3.UGE(lane, 12289), ~S.ZERO, S.ZERO)
    bias = z3.BitVecVal(32768 - claimed_limit, 16)
    flagged = lane | ((lane & 32767) + bias)
    packed = z3.If(flagged & 32768 != 0, ~S.ZERO, S.ZERO)

    def returned(gate):
        return z3.If(~(norm_gate | gate) == 0, S.ZERO, S.bv(1))

    def outcome(word):
        return SimpleNamespace(ret=[(word, i) for i in range(32)])

    left, right = returned(scalar), returned(packed)
    return left != right, outcome(left), outcome(right)


def test_factors_the_equivalent_guard():
    equation, reference, candidate = _comparison(12289)
    result = factor_range_check(equation, reference, candidate)
    assert not result.eq(equation)
    assert z3.is_false(z3.simplify(result))


def test_leaves_a_different_guard_in_the_miter():
    equation, reference, candidate = _comparison(12290)
    assert factor_range_check(equation, reference, candidate).eq(equation)


if __name__ == '__main__':
    test_factors_the_equivalent_guard()
    test_leaves_a_different_guard_in_the_miter()
    print('2 range factoring regression tests passed')
