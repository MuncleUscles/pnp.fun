"""Regression tests for normalizing conditionally biased modular squares."""

import z3

from ratchet import symbolic_evm as S


def test_conditional_bias_square_normalizes_to_reflection():
    x = z3.BitVec('center_x', 256)
    selector = z3.Bool('center_selector')
    for bit in (S.flag(selector), S.flag(z3.Not(selector))):
        for q in (S.bv(12289), S.bv(2**255 + 17)):
            signed = z3.simplify(x - bit * q)
            centered = x + bit * (q - (x + x))
            changed = S.s_mul(signed, signed)
            assert z3.simplify(changed).eq(z3.simplify(centered * centered))
            for case in (True, False):
                difference = z3.substitute(changed - signed * signed, (selector, z3.BoolVal(case)))
                assert z3.is_true(z3.simplify(difference == 0, som=True))


def test_conditional_square_rewrite_ignores_nonbinary_gates_and_other_products():
    x, y = z3.BitVecs('center_x center_y', 256)
    selector = z3.Bool('center_selector')
    nonbinary = z3.If(selector, S.bv(2), S.ZERO)
    signed = z3.simplify(x - nonbinary * 12289)
    assert S.s_mul(signed, signed).eq(signed * signed)
    assert S.s_mul(signed, y).eq(signed * y)


if __name__ == '__main__':
    test_conditional_bias_square_normalizes_to_reflection()
    test_conditional_square_rewrite_ignores_nonbinary_gates_and_other_products()
    print('2 conditional square regression tests passed')
