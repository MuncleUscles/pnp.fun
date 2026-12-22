"""Independent tests for the conditional Falcon score proof."""

from random import Random

import pytest
import z3 as z

from ratchet import falcon_score as f
from ratchet import symbolic_evm as s


def test_checked_word_splits():
    rng = Random(512)
    m = 1 << 64
    for _ in range(100):
        a, b = rng.randrange(1 << 36), rng.randrange(1 << 36)
        p = {(): m // 2, (0,): m * b - a, (1,): a - m * b}
        low, high = f.split(p, 64)
        assert low == {(): m // 2, (0,): -a, (1,): a}
        assert high == {(0,): b, (1,): -b}
    for unsafe in ({(0,): -1}, {(): m - 1, (0,): 1}, {(0, 0): m // 8}):
        with pytest.raises(f.Unsupported):
            f.split(unsafe, 64)


def test_pair_labels_preserve_key_and_weights():
    forms = f.Forms(s.Calldata())
    key = f.N
    p = {(0, key): 123, (1, key): -456}
    r = forms.field(p)
    assert len(r) == 1
    assert forms.field({k: v * 3 for k, v in p.items()}) == {k: (v * 3) % f.Q for k, v in r.items()}
    assert forms.field({(i, key + 1): v for (i, j), v in p.items()}) != r
    assert forms.field({(0, key): 123, (1, key): -455}) != r
    with pytest.raises(f.Unsupported):
        forms.field({(0, 1): 3})


def test_scaled_reduction_is_exact():
    cd = s.Calldata()
    x = z.Concat(cd.var(4), cd.var(5))
    y = z.Concat(cd.var(1028), cd.var(1029))
    forms = f.Forms(cd)
    a = s.simp(z.ZeroExt(240, x))
    b = s.simp(z.ZeroExt(240, y))
    base = z.URem(a * b + 8, f.Q)
    expected = forms.row(base, 0)
    for shift in (0, 64, 128):
        m = 1 << shift
        packed = z.URem((a * b + 8) * m, f.Q * m)
        digit = z.Extract(shift + 63, shift, packed)
        assert forms.row(digit, 0) == expected
        if shift:
            with pytest.raises(f.Unsupported):
                forms.row(z.URem((a * b + 8) * m + 1, f.Q * m), 0)
    assert forms.row(z.URem(b * a + 8 + f.H, f.Q), f.H) == expected
    assert forms.row(z.URem(b * a + 9 + f.H, f.Q), f.H) != expected


def test_byte_permutation_refuses_overlap():
    cd = s.Calldata()
    forms = f.Forms(cd)
    word = z.Concat([cd.var(i) for i in range(4, 8)])
    with pytest.raises(f.Unsupported):
        forms.perm(z.BitVecVal(257, 32) * word)
    with pytest.raises(f.Unsupported):
        forms.digits(z.Concat(cd.var(4), cd.var(7)))


def synthetic(width):
    """A full-size score with a trivial transform that isn't a submitted program."""
    cd = s.Calldata()
    raw = [z.Concat(cd.var(i), cd.var(i + 1)) for i in range(4, 3076, 2)]
    ok = z.And([z.ULT(d, f.Q) for d in raw[:512]])
    path = [z.And([z.ULT(d, f.Q) for d in raw[512:]])]

    def dot(word):
        y = word + f.H * f.UNIT
        t = s.simp(y - z.LShR((y + 20479 * f.UNIT) & (32768 * f.UNIT), 15) * f.Q)
        w = (f.Q - 1) * f.UNIT - t
        rev = z.Concat([z.Extract(32 * i + 31, 32 * i, w) for i in range(8)])
        arg = z.Concat(z.Extract(127, 0, rev), z.Extract(255, 128, rev))
        mod = z.URem(z.ZeroExt(256, arg) * (1 << 128), f.WORD - 1)

        def pack(v, p):
            return z.Concat(
                [
                    z.ZeroExt(32 - width, z.Extract(16 * i + width - 1, 16 * i, v))
                    for i in reversed(range(p, 16, 2))
                ]
            )

        total = sum(pack(t, p) * pack(mod, p) for p in range(2))
        return s.simp(-z.ZeroExt(224, z.Extract(255, 224, total)))

    def scalar(x):
        sign = z.If(z.UGT(x, f.H), s.ONE, s.ZERO)
        a = (f.Q - x) * sign + (1 - sign) * x
        return a * a

    words = [z.Concat([cd.var(j) for j in range(i, i + 32)]) for i in range(4, 1028, 32)]
    dots = [dot(w) for w in words]
    sig = [z.ZeroExt(240, d) for d in raw[:512]]
    other = [z.ZeroExt(240, d) for d in raw[1024:]]
    rs = s.simp(sum(scalar(x) for x in sig + other))
    biased = [f.H - z.URem(d + f.H, f.Q) for d in other]
    cs = s.simp(512 * f.H * f.H + sum(dots) + sum(y * y for y in biased))

    def flag(g):
        return z.If(g, s.bv(-2), s.bv(-1))

    def gate(x):
        return ~(flag(ok) | flag(z.ULE(x, 34034726)))

    def outcome(x):
        return s.Outcome(path, True, [(x, i) for i in range(32)], 0, 'return', 0)

    a = z.If(gate(rs) == 0, s.ZERO, s.ONE)
    return cd, outcome(a), outcome, gate, cs, dots


@pytest.mark.parametrize('width', [14, 16])
def test_end_to_end_and_mutants(width):
    cd, ref, outcome, gate, score, dots = synthetic(width)
    assert f.prove_score_outputs(ref, outcome(gate(score)), cd)
    with pytest.raises(f.Unsupported):
        f.check_dots(dots + [dots[-1]], cd)
    # Duplicate an inverse contribution while retaining the same shape.
    changed = z.substitute(score, (score.arg(42), score.arg(43)))
    assert not changed.eq(score)
    assert not f.prove_score_outputs(ref, outcome(gate(changed)), cd)
    bad = z.substitute(gate(score), (s.bv(34034726), s.bv(34034727)))
    assert not f.prove_score_outputs(ref, outcome(bad), cd)
    ref.path = []
    assert not f.prove_score_outputs(ref, outcome(gate(score)), cd)


def test_score_requires_guard_even_on_invalid_signatures(monkeypatch):
    cd, ref, outcome, gate, score, _ = synthetic(14)
    word = gate(score)
    valid = word.arg(0).arg(0).arg(0)
    assert z.is_and(valid) and valid.num_args() == f.N
    # Keep the score and threshold intact but omit the last signature check.
    weak = z.substitute(word, (valid, z.And(valid.children()[:-1])))
    assert not f.prove_score_outputs(ref, outcome(weak), cd)
    # An undecided side condition must decline even a known-good example.
    monkeypatch.setattr(z.Solver, 'check', lambda self, *args: z.unknown)
    assert not f.prove_score_outputs(ref, outcome(word), cd)


def test_dot_coverage_requires_the_exact_bytes():
    cd, _, _, _, _, dots = synthetic(14)
    # All 32 terms are distinct. The final word reads one byte from the key.
    dots[-1] = z.substitute(dots[-1], (cd.var(1027), cd.var(1028)))
    with pytest.raises(f.Unsupported, match='dot coverage'):
        f.check_dots(dots, cd)


def test_reject_unreduced_field_representative():
    cd = s.Calldata()
    x = s.simp(z.ZeroExt(240, z.Concat(cd.var(4), cd.var(5))))
    forms = f.Forms(cd)
    y = z.URem(x + f.H, f.Q)
    assert forms.row(y, f.H) == forms.row(x, 0)
    # Same residue, different integer square after centering.
    with pytest.raises(f.Unsupported):
        forms.row(y + f.Q, f.H)


def test_declined_score_still_replays_mismatch(monkeypatch):
    from ratchet import evm_miter
    from ratchet.common import Counterexample
    from ratchet.evm_asm import assemble

    ref = assemble('0 CALLDATALOAD 0 MSTORE 32 0 RETURN')
    cand = assemble('0 CALLDATALOAD 1 XOR 0 MSTORE 32 0 RETURN')
    original = f.prove_score_outputs
    results = []

    def observe(*args):
        results.append(original(*args))
        return results[-1]

    monkeypatch.setattr(f, 'prove_score_outputs', observe)
    for target in ('ethfalcon-core-evm', None):
        with pytest.raises(Counterexample, match='replayed concretely'):
            evm_miter.prove_equivalent(ref, cand, target_id=target)
        assert results == [False]


def test_field_labels_do_not_alias_raw_residues():
    cd = s.Calldata()
    forms = f.Forms(cd)
    x = s.simp(z.ZeroExt(240, z.Concat(cd.var(4), cd.var(5))))
    k = s.simp(z.ZeroExt(240, z.Concat(cd.var(1028), cd.var(1029))))

    def row(arg):
        return forms.row(z.URem(arg, f.Q), 0)

    x3 = z.URem(3 * x, f.Q)
    # The first raw residue and first product have the same integer label
    # internally. Multiplying either by the same key must keep them distinct.
    r = forms.row(x3, 0)
    p = row(k * x)
    assert r != p
    assert row(k * x3) == row(k * (3 * x))
    assert row(k * x3) != row(k * z.URem(k * x, f.Q))
    assert row(k * x3) != row(k * x)
    assert row(k * z.URem(6 * x, f.Q)) == row(2 * k * x3)


def test_digits_require_whole_big_endian_inputs():
    cd = s.Calldata()
    forms = f.Forms(cd)
    x = z.Concat(cd.var(4), cd.var(5))
    # The source must be aligned. Its placement may be byte shifted.
    assert forms.digits(z.Concat(x, z.BitVecVal(0, 8))) == {(0,): 256}
    for bad in (
        z.Concat(cd.var(5), cd.var(4)),
        z.Concat(cd.var(5), cd.var(6)),
        z.Extract(16, 1, z.Concat(x, x)),
        z.Extract(14, 0, x),
    ):
        with pytest.raises(f.Unsupported):
            forms.digits(bad)


def test_forms_keep_byte_ids_local():
    # Construct Forms from a temporary Calldata, then exercise every bit
    # of the byte provenance masks from both ends of the input.
    forms = f.Forms(s.Calldata())
    cd = s.Calldata()
    for i in range(3 * f.N):
        x = z.Concat(cd.var(4 + 2 * i), cd.var(5 + 2 * i))
        assert forms.digits(x) == {(i,): 1}
    other = z.Context()
    foreign = z.Concat(cd.var(4), cd.var(5)).translate(other)
    for check in [forms.perm, forms.polynomial]:
        with pytest.raises(f.Unsupported):
            check(foreign)


def test_ast_ids_are_scoped_and_kept_alive():
    forms = f.Forms(s.Calldata())
    cd = s.Calldata()
    for i in (4, 5, 1028, 2052, 3074, 3075):
        assert forms.digits(z.Concat(cd.var(i & ~1), cd.var(i | 1))) == {((i - 4) // 2,): 1}
    # Numeric IDs are only unique within the originating Z3 context.
    other = z.BitVec('foreign', 16, ctx=z.Context())
    with pytest.raises(f.Unsupported):
        forms.perm(other)
    with pytest.raises(f.Unsupported):
        forms.polynomial(other)


def test_resource_limits_decline_proof(monkeypatch):
    cd = s.Calldata()
    word = z.Concat(cd.var(4), cd.var(5))
    for name in ('MAX_NODES', 'MAX_BYTE_NODES', 'MAX_WORK', 'MAX_CELLS', 'MAX_TERMS'):
        with monkeypatch.context() as limits:
            limits.setattr(f, name, 0)
            with pytest.raises(f.Unsupported):
                f.Forms(cd).polynomial(word)
