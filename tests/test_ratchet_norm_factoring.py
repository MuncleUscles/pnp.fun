"""Check the norm-identity polynomial algebra and fail-closed gates."""

from types import SimpleNamespace

import z3

from ratchet.norm_factoring import (
    HALF,
    LANE_MAX,
    MAX_PRODUCTS_PER_SUMMAND,
    Q,
    Evaluator,
    NormProof,
    _convolution_products,
    padd,
    patom,
    pconst,
    pmul,
    prove_norm_identity,
    pscale,
)
from ratchet.range_factoring import _flag_pair, _range_candidates


def test_biased_lane_identity_by_coefficients():
    # y*(12288-y) + centred_square(x) == 6144**2 modulo c**2 == c,
    # where y = x + 6144 - 12289*c and the centred square is
    # ((12289-x)*c + (1-c)*x)**2 expanded over the same atoms.
    x = patom(('lane', 1028))
    c = patom(('ind', ('gt_lane', 1028, HALF)))
    y = padd(x, padd(pconst(HALF), pscale(c, -Q)))
    middle = pmul(y, padd(pconst(LANE_MAX), pscale(y, -1)))
    centred = padd(pmul(c, pconst(Q * Q)), padd(pscale(pmul(c, x), -2 * Q),
                                       pmul(x, x)))
    # centred as written is x**2 + c*(12289**2 - 2*12289*x); the
    # reference expansion has exactly this form.
    identity = padd(middle, padd(centred, pconst(-HALF * HALF)))
    assert not identity


def test_packed_flag_pair_shape():
    good = z3.BitVecVal(2 ** 256 - 2, 256)
    bad = z3.BitVecVal(2 ** 256 - 1, 256)
    left = z3.If(z3.Bool('range_ok'), good, bad)
    right = z3.If(z3.ULE(z3.BitVec('total', 256), 34034726), good, bad)
    word = ~(left | right)
    assert _flag_pair(word) == (left, right)
    # Wrong flag values are not the packed gate.
    zero, one = z3.BitVecVal(0, 256), z3.BitVecVal(1, 256)
    wrong = ~(z3.If(z3.Bool('a'), zero, one) | z3.If(z3.Bool('b'), zero, one))
    assert _flag_pair(wrong) is None


def test_shared_reversal_summand_shape():
    # Products under one middle-coefficient extraction: the position-6
    # coefficient of one packed product has at most 7 terms, so four
    # products cannot carry into the extracted field; five could.
    assert MAX_PRODUCTS_PER_SUMMAND == 4
    carry4 = sum(4 * (k + 1) * LANE_MAX ** 2 * 2 ** (32 * k)
                 for k in range(7))
    assert carry4 < 2 ** 224
    assert 4 * 7 * LANE_MAX ** 2 < 2 ** 32 <= 5 * 7 * LANE_MAX ** 2
    factors = [z3.BitVec(name, 256) for name in 'abcdefghij']
    products = [factors[2 * i] * factors[2 * i + 1] for i in range(5)]

    def summand(body, hi=255, lo=224):
        return z3.Concat(z3.BitVecVal(0, 224), z3.Extract(hi, lo, body))

    assert _convolution_products(summand(products[0])) == [
        (factors[0], factors[1])]
    assert _convolution_products(summand(products[0] + products[1])) == [
        (factors[0], factors[1]), (factors[2], factors[3])]
    assert len(_convolution_products(
        summand(products[0] + products[1] + products[2]))) == 3
    assert len(_convolution_products(
        summand(products[0] + products[1] + products[2]
                + products[3]))) == 4
    # Five products could carry into the extracted field: rejected.
    assert _convolution_products(
        summand(products[0] + products[1] + products[2] + products[3]
                + products[4])) is None
    # Duplicate product is not a distinct convolution summand pair set
    # recognised by the group checker; at this layer a repeated factor
    # pair is still returned verbatim for the caller to reject, so only
    # assert the non-product and wrong-extraction gates here.
    assert _convolution_products(
        summand(products[0] + z3.BitVecVal(1, 256))) is None
    assert _convolution_products(summand(factors[0])) is None
    assert _convolution_products(
        summand(products[0] + products[1], hi=223, lo=192)) is None


def _packed_y():
    proof = NormProof(None, None)
    poly = {}
    for i in range(16):
        poly = padd(poly, pscale(patom(('Y', ('t', i))), 2 ** (16 * i)))
    return proof, poly


def test_lane_slot_recognition_gates():
    proof, poly = _packed_y()
    ev = proof.evaluator
    slots = ev._lane_slots(poly)
    assert slots is not None and len(slots) == 16
    # Coefficient 2 on a lane is not a biased lane: fail closed.
    bad = padd(poly, patom(('Y', ('t', 0))))
    assert ev._lane_slots(bad) is None
    # Whole-lane BAND over normalised slots is exact; partial-lane
    # mask is rejected.  (Memo-seeded packed-Y polynomial as operand.)
    x = z3.BitVec('packed_y', 256)
    ev.memo[x.get_id()] = poly
    even_mask = sum(0xFFFF << (32 * i) for i in range(8))
    band_term = x & z3.BitVecVal(even_mask, 256)
    masked = ev.expand(band_term)
    expected = {}
    for i in range(0, 16, 2):
        expected = padd(expected, pscale(
            patom(('Y', ('t', i))), 2 ** (16 * i)))
    assert masked == expected
    partial_term = x & z3.BitVecVal(0x00FF, 256)
    assert ev.expand(partial_term) is None
    # Lane-disjoint BOR is exact; overlapping occupied lanes rejected.
    y = z3.BitVec('packed_y_odd', 256)
    odd_poly = {}
    for i in range(1, 16, 2):
        odd_poly = padd(odd_poly, pscale(
            patom(('Y', ('t', i))), 2 ** (16 * i)))
    ev.memo[y.get_id()] = odd_poly
    even_poly = expected
    z = z3.BitVec('packed_y_even', 256)
    ev.memo[z.get_id()] = even_poly
    bor_term = z | y
    assert ev.expand(bor_term) == poly
    w = z3.BitVec('packed_y_even2', 256)
    ev.memo[w.get_id()] = even_poly
    overlap_term = z | w
    assert ev.expand(overlap_term) is None
    # Lane-aligned BLSHR shifts normalised slots exactly.
    shift_term = z3.LShR(x, 16)
    shifted = ev.expand(shift_term)
    expected_shifted = {}
    for i in range(1, 16):
        expected_shifted = padd(expected_shifted, pscale(
            patom(('Y', ('t', i))), 2 ** (16 * (i - 1))))
    assert shifted == expected_shifted


def test_slot32_pair_and_signed_digits():
    proof, _ = _packed_y()
    y0 = patom(('Y', ('t', 0)))
    y1 = patom(('Y', ('t', 1)))
    pair = padd(y0, pscale(y1, 2 ** 16))
    assert proof._slot32_form(pair) == pair
    # Invalid pair lane (coefficient 2) fails closed.
    assert proof._slot32_form(padd(pscale(y0, 2), pscale(y1, 2 ** 16))) is None
    # Signed constant digits recover the diff-complement lane constant
    # -6145 from its unsigned borrow digits.
    s_off, h_off = 4, 2052
    proof.evaluator.byte_terms[s_off] = z3.BitVec(f'cd_{s_off}', 8)
    proof.evaluator.byte_terms[s_off + 1] = z3.BitVec(f'cd_{s_off+1}', 8)
    proof.ref_diff[(s_off, h_off)] = (
        None, ('ind', ('diff_c', s_off, h_off)),
        ('ind', ('diff_f', s_off, h_off)))
    slot = padd(pconst(-HALF - 1), padd(
        pscale(patom(('lane', s_off)), 1), padd(
            pscale(patom(('lane', h_off)), -1), padd(
                pscale(patom(('bit', 101)), Q),
                pscale(patom(('bit', 102)), Q)))))
    normalised = proof._slot_form(slot)
    assert normalised is not None
    # Packed word of sixteen such complement lanes (same lane atoms
    # scaled per position is not physical, so instead check the digit
    # decomposition directly): balanced digits of -6145*ONE are -6145
    # per lane, unsigned digits are borrow digits.
    one = sum(1 << (16 * i) for i in range(16))
    signed = NormProof._decompose_slots(
        pconst(-(HALF + 1) * one), width=16, count=16, signed_const=True)
    assert signed == [{(): -(HALF + 1)}] * 16
    unsigned = NormProof._decompose_slots(
        pconst(-(HALF + 1) * one), width=16, count=16)
    assert unsigned != signed


def test_norm_proof_fails_closed_on_unrecognised_outcomes():
    word = z3.BitVecVal(1, 256)
    outcome = SimpleNamespace(ret=[(word, i) for i in range(32)], path=[])
    assert not prove_norm_identity(outcome, outcome)


if __name__ == '__main__':
    test_biased_lane_identity_by_coefficients()
    test_packed_flag_pair_shape()
    test_shared_reversal_summand_shape()
    test_lane_slot_recognition_gates()
    test_slot32_pair_and_signed_digits()
    test_norm_proof_fails_closed_on_unrecognised_outcomes()
    print('6 norm factoring regression tests passed')
