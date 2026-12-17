"""Check the norm-identity polynomial algebra and fail-closed gates."""

from types import SimpleNamespace

import z3

from ratchet.norm_factoring import (
    BIAS_K,
    HALF,
    M64_MASK,
    NM64_MASK,
    PERM_K1,
    PERM_K2,
    MOD_2_256_1,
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
    _threshold,
    pscale,
)
from ratchet import symbolic_evm as S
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


def test_biased_extraction_constant_carry_and_wrap():
    k = BIAS_K
    assert k == 20479
    # Lane product range and middle-coefficient wrap (two products).
    assert k * (LANE_MAX + k) == 671035393
    assert (HALF + k) ** 2 == 708784129
    assert 2 * 2 ** 32 < 16 * 671035393
    assert 16 * 708784129 < 3 * 2 ** 32
    # Position-6 coefficient bounds via the exact identities in
    # _candidate_group: c6 in [4445601799, 6156853255] per product.
    assert 7 * k ** 2 + 73728 * k == 4445601799
    assert 7 * 32767 ** 2 - 73728 * 32767 + 7 * LANE_MAX ** 2 == 6156853255
    assert 2 * 4445601799 > 2 * 2 ** 32
    assert 2 * 6156853255 + 2 < 3 * 2 ** 32
    # Lower positions contribute a carry of at most 2.
    assert 12 * 32767 ** 2 < 3 * 2 ** 32
    # The f(a, b) lower-bound identity is exact and nonnegative.
    for a in (0, 1, HALF, LANE_MAX):
        for b in (0, 1, HALF, LANE_MAX):
            f = (a + k) * (LANE_MAX - b + k)
            assert f - (k ** 2 + k * (a - b + LANE_MAX)) == a * (LANE_MAX - b)


def test_mul_perm_piece_expansion():
    proof = NormProof(None, None)
    ev = proof.evaluator
    # x lanes are biased complements (12288-Y)+K in [20479, 32767].
    poly = {}
    for i in range(16):
        slot = padd(pconst(LANE_MAX + BIAS_K),
                    pscale(patom(('Y', ('t', i))), -1))
        poly = padd(poly, pscale(slot, 2 ** (16 * i)))
    x = z3.BitVec('biased_complement', 256)
    ev.memo[x.get_id()] = poly
    term = ((x & z3.BitVecVal(M64_MASK, 256))
            * z3.BitVecVal(PERM_K1, 256)) & z3.BitVecVal(NM64_MASK, 256)
    expanded = ev.expand(term)
    expected = {}
    for dst_block, src_block in ((2, 1), (3, 0), (6, 5), (7, 4)):
        for lane in range(2):
            src = 2 * src_block + lane
            slot = padd(pconst(LANE_MAX + BIAS_K),
                        pscale(patom(('Y', ('t', src))), -1))
            expected = padd(expected, pscale(
                slot, 2 ** (16 * (2 * dst_block + lane))))
    assert expanded == expected
    # Wrong multiplier fails closed (generic expansion cannot prove it).
    bad = ((x & z3.BitVecVal(M64_MASK, 256))
           * z3.BitVecVal(PERM_K1 + 1, 256)) & z3.BitVecVal(NM64_MASK, 256)
    assert ev.expand(bad) is None


def test_mulmod_perm_piece_expansion():
    proof = NormProof(None, None)
    ev = proof.evaluator
    # x lanes are biased complements (12288-Y)+K in [20479, 32767].
    def slot(i):
        return padd(pconst(LANE_MAX + BIAS_K),
                    pscale(patom(('Y', ('t', i))), -1))
    poly = {}
    for i in range(16):
        poly = padd(poly, pscale(slot(i), 2 ** (16 * i)))
    x = z3.BitVec('biased_complement_mulmod', 256)
    ev.memo[x.get_id()] = poly

    def expected(dest_lanes):
        out = {}
        for d in dest_lanes:
            out = padd(out, pscale(slot(d ^ 14), 2 ** (16 * d)))
        return out

    # Both rotation-sum pieces, in the symbolic executor's encoding
    # (s_mulmod + simp, which rewrites masks into concat chunks).
    piece_a = S.simp(S.s_mulmod(
        x & z3.BitVecVal(M64_MASK, 256), z3.BitVecVal(PERM_K2, 256),
        z3.BitVecVal(MOD_2_256_1, 256)) & z3.BitVecVal(NM64_MASK, 256))
    assert ev.expand(piece_a) == expected([4, 5, 6, 7, 12, 13, 14, 15])
    piece_b = S.simp(S.s_mulmod(
        x & z3.BitVecVal(NM64_MASK, 256), z3.BitVecVal(PERM_K1, 256),
        z3.BitVecVal(MOD_2_256_1, 256)) & z3.BitVecVal(M64_MASK, 256))
    assert ev.expand(piece_b) == expected([0, 1, 2, 3, 8, 9, 10, 11])
    # The two pieces OR together to the full lane permutation.
    whole = ev.expand(S.simp(piece_a | piece_b))
    assert whole == expected(list(range(16)))
    # Direct (unsimplified) encoding also expands.
    direct = (S.s_mulmod(x & z3.BitVecVal(M64_MASK, 256),
                         z3.BitVecVal(PERM_K2, 256),
                         z3.BitVecVal(MOD_2_256_1, 256))
              & z3.BitVecVal(NM64_MASK, 256))
    assert ev.expand(direct) == expected([4, 5, 6, 7, 12, 13, 14, 15])
    # Wrong multiplier, overlapping rotations, and wrong modulus all
    # fail closed.
    for multiplier, modulus in (
            (PERM_K2 + 1, MOD_2_256_1),
            ((1 << 224) + (1 << 96), MOD_2_256_1),
            (PERM_K2, MOD_2_256_1 - 1)):
        bad = S.simp(S.s_mulmod(
            x & z3.BitVecVal(M64_MASK, 256), z3.BitVecVal(multiplier, 256),
            z3.BitVecVal(modulus, 256)) & z3.BitVecVal(NM64_MASK, 256))
        # Recognition does not fire; generic expansion can only give
        # extract atoms, never the permuted lane polynomial.
        assert ev._expand_mulmod_concat(bad) is None
        assert ev.expand(bad) != expected([4, 5, 6, 7, 12, 13, 14, 15])


def test_threshold_flag_orientations():
    total = z3.BitVec('total', 256)
    bound = 176005099610
    neg2, neg1 = z3.BitVecVal(2 ** 256 - 2, 256), z3.BitVecVal(2 ** 256 - 1, 256)
    cases = [
        # total >= bound, both encodings
        (z3.If(z3.ULE(bound, total), neg2, neg1), (bound, False)),
        (z3.If(z3.ULE(total, bound - 1), neg1, neg2), (bound, False)),
        (z3.If(z3.UGT(total, bound - 1), neg2, neg1), (bound, False)),
        # total <= bound, both encodings
        (z3.If(z3.ULE(total, bound), neg2, neg1), (bound, True)),
        (z3.If(z3.ULE(bound + 1, total), neg1, neg2), (bound, True)),
        (z3.If(z3.UGT(bound + 1, total), neg2, neg1), (bound, True)),
    ]
    for flag, expected in cases:
        result = _threshold(flag)
        assert result is not None
        assert result[0].get_id() == total.get_id()
        assert result[1:] == expected
    # Non-threshold flags fail closed.
    assert _threshold(z3.If(total == bound, neg2, neg1)) is None
    assert _threshold(z3.If(z3.ULE(total, bound), neg2, neg2)) is None


def test_biased_slot_forms():
    proof, _ = _packed_y()
    # s2 biased slot x + 26623 - 12289*bit normalises to Y + BIAS_K.
    off = 1028
    proof.evaluator.byte_terms[off] = z3.BitVec(f'cd_{off}', 8)
    proof.evaluator.byte_terms[off + 1] = z3.BitVec(f'cd_{off+1}', 8)
    slot = padd(pconst(HALF + BIAS_K), padd(
        patom(('lane', off)), pscale(patom(('bit', 201)), -Q)))
    normalised = proof._slot_form(slot)
    assert normalised is not None
    assert normalised.get((), 0) == BIAS_K
    # Wrong bias constant fails closed.
    bad = padd(pconst(HALF + BIAS_K + 1), padd(
        patom(('lane', off)), pscale(patom(('bit', 202)), -Q)))
    assert proof._slot_form(bad) is None


def test_norm_proof_fails_closed_on_unrecognised_outcomes():
    word = z3.BitVecVal(1, 256)
    outcome = SimpleNamespace(ret=[(word, i) for i in range(32)], path=[])
    assert not prove_norm_identity(outcome, outcome)


# Exact-limit vector and mutation controls contributed by cloudtrain16
# (cloudtrain16/falcon-norm-checks @ 3ff7a6c), who reproduced the
# successful-return lemma on an independent 569-byte two-product
# kernel: original true; threshold shift 15 -> 14, q multiplier
# 12289 -> 12290, reversal shift 64 -> 65 and final comparison
# tightened by one all false; 6,453 differential calls agreed with an
# integer oracle on revm. Scope note, as cloudtrain16 stated: those
# results cover the proposed return-pair routine only, the stock
# local run hit their 2 GiB process-group cap, and there is no
# official verdict. The cases below pin the same boundary and
# mutation constants at this suite's unit gates; they do not rerun
# cloudtrain16's kernel and no checker limit is changed.

def test_cloudtrain_exact_limit_vector():
    # 5833**2 + 102**2 + 17**2 + 12**2 is exactly the norm limit:
    # the inclusive comparison must still accept it, one more must
    # not, and the tightened-by-one comparison must reject it.
    terms = (5833, 102, 17, 12)
    assert all(term <= HALF for term in terms)
    exact = sum(term * term for term in terms)
    assert exact == 34034726
    total = z3.BitVec('cloudtrain_total', 256)
    neg2, neg1 = (z3.BitVecVal(2 ** 256 - 2, 256),
                  z3.BitVecVal(2 ** 256 - 1, 256))
    for bound, accepted in ((exact, True), (exact - 1, False)):
        flag = z3.If(z3.ULE(total, bound), neg2, neg1)
        threshold = _threshold(flag)
        assert threshold is not None
        assert threshold[1:] == (bound, True)
        at_exact = z3.simplify(z3.substitute(
            flag, (total, z3.BitVecVal(exact, 256))))
        assert at_exact.eq(neg2 if accepted else neg1)
    # One past the limit is rejected by the unmutated bound.
    flag = z3.If(z3.ULE(total, exact), neg2, neg1)
    past = z3.simplify(z3.substitute(
        flag, (total, z3.BitVecVal(exact + 1, 256))))
    assert past.eq(neg1)


def test_cloudtrain_mutation_constants_fail_closed():
    proof, _ = _packed_y()
    off = 1028
    proof.evaluator.byte_terms[off] = z3.BitVec(f'cd_{off}', 8)
    proof.evaluator.byte_terms[off + 1] = z3.BitVec(f'cd_{off+1}', 8)
    # q multiplier 12289 -> 12290: the biased s2 slot no longer
    # normalises (the unmutated slot does).
    good_slot = padd(pconst(HALF + BIAS_K), padd(
        patom(('lane', off)), pscale(patom(('bit', 301)), -Q)))
    assert proof._slot_form(good_slot) is not None
    mutated_q = padd(pconst(HALF + BIAS_K), padd(
        patom(('lane', off)), pscale(patom(('bit', 302)), -(Q + 1))))
    assert proof._slot_form(mutated_q) is None
    # Threshold shift 15 -> 14: the packed range flag lives in bit
    # 15 of each lane; reading bit 14 flags a canonical lane whose
    # bit 14 is set, so the mutated flag is not the range gate.
    lane = z3.BitVec('cloudtrain_lane', 16)
    # Packed range test: bias 32768 - Q sets bit 15 exactly on
    # non-canonical lanes.
    packed = lane | ((lane & z3.BitVecVal(32767, 16))
                     + z3.BitVecVal(32768 - Q, 16))
    for shift, is_gate in ((15, True), (14, False)):
        flagged = (packed & z3.BitVecVal(1 << shift, 16)) != 0
        canonical_flagged = z3.And(
            z3.ULE(lane, LANE_MAX), flagged)
        solver = z3.SolverFor('QF_BV')
        solver.add(canonical_flagged)
        # Bit 15 is clear on every canonical lane (sat only for the
        # mutated shift, e.g. lane 16384).
        assert (solver.check() == z3.unsat) == is_gate
    # Reversal shift 64 -> 65: the mulmod rotation piece whose two
    # rotation offsets differ by 64 expands; shifting one offset by
    # one more bit is not recognised.
    def slot(i):
        return padd(pconst(LANE_MAX + BIAS_K),
                    pscale(patom(('Y', ('t', i))), -1))
    poly = {}
    for i in range(16):
        poly = padd(poly, pscale(slot(i), 2 ** (16 * i)))
    x = z3.BitVec('cloudtrain_biased_complement', 256)
    proof.evaluator.memo[x.get_id()] = poly
    assert PERM_K2 == (1 << 224) + (1 << 160)
    good_piece = S.simp(S.s_mulmod(
        x & z3.BitVecVal(M64_MASK, 256), z3.BitVecVal(PERM_K2, 256),
        z3.BitVecVal(MOD_2_256_1, 256)) & z3.BitVecVal(NM64_MASK, 256))
    assert proof.evaluator._expand_mulmod_concat(good_piece) is not None
    mutated_shift = (1 << 225) + (1 << 160)
    bad_piece = S.simp(S.s_mulmod(
        x & z3.BitVecVal(M64_MASK, 256),
        z3.BitVecVal(mutated_shift, 256),
        z3.BitVecVal(MOD_2_256_1, 256)) & z3.BitVecVal(NM64_MASK, 256))
    assert proof.evaluator._expand_mulmod_concat(bad_piece) is None


if __name__ == '__main__':
    test_biased_lane_identity_by_coefficients()
    test_packed_flag_pair_shape()
    test_shared_reversal_summand_shape()
    test_lane_slot_recognition_gates()
    test_slot32_pair_and_signed_digits()
    test_biased_extraction_constant_carry_and_wrap()
    test_mul_perm_piece_expansion()
    test_mulmod_perm_piece_expansion()
    test_threshold_flag_orientations()
    test_biased_slot_forms()
    test_norm_proof_fails_closed_on_unrecognised_outcomes()
    test_cloudtrain_exact_limit_vector()
    test_cloudtrain_mutation_constants_fail_closed()
    print('13 norm factoring regression tests passed')
