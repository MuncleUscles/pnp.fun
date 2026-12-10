"""Reduced regression fixture for packed lazy-reduction NTT miters.

The full Falcon-512 miter names packed output bytes and carries their exact
definitions as lifting side conditions.  This eight-coefficient fixture keeps
that shape while remaining fast enough for the focused verifier suite.
"""
from pathlib import Path
import sys

import z3


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ratchet import bv2int  # noqa: E402


Q = 12289
WIDTH = 16
Q16 = z3.BitVecVal(Q, WIDTH)
Q32 = z3.BitVecVal(Q, 2 * WIDTH)


def _modq(term):
    return z3.Extract(WIDTH - 1, 0, z3.URem(term, Q32))


def _mulmod(value, root):
    return _modq(z3.ZeroExt(WIDTH, value) * z3.BitVecVal(root, 2 * WIDTH))


def _addmod(left, right):
    return _modq(z3.ZeroExt(WIDTH, left) + z3.ZeroExt(WIDTH, right))


def _submod(left, right):
    return _modq(z3.ZeroExt(WIDTH, left) + Q32 - z3.ZeroExt(WIDTH, right))


def _layer(values, root, lazy=False):
    out = []
    for i in range(0, len(values), 2):
        left, right = values[i:i + 2]
        product = _mulmod(right, root)
        if lazy:
            # With canonical inputs these representatives stay in [0, 2q), so
            # 16-bit addition/subtraction cannot wrap before the next layer.
            out.extend((left + product, left + Q16 - product))
        else:
            out.extend((_addmod(left, product), _submod(left, product)))
    return out


def _pack(values):
    parts = []
    for value in values:
        parts.extend((z3.Extract(15, 8, value), z3.Extract(7, 0, value)))
    return z3.Concat(*parts)


def _miter(wrong_root=False):
    inputs = [z3.BitVec('lazy_ntt_%d' % i, WIDTH) for i in range(8)]
    reference = _layer(_layer(_layer(inputs, 3), 5), 7)
    candidate = _layer(_layer(_layer(inputs, 4 if wrong_root else 3, lazy=True), 5), 7)
    facts = [z3.ULT(value, Q16) for value in inputs]
    if wrong_root:
        facts.extend(value == concrete for value, concrete in zip(inputs, (0, 1, 2, 3, 4, 5, 6, 7)))
    return facts + [_pack(reference) != _pack(candidate)]


def _solve(wrong_root=False):
    formulas = _miter(wrong_root)
    lifted, lifter = bv2int.lift(formulas)
    solver = z3.Solver()
    solver.set('rlimit', 5_000_000)
    solver.add(*lifted)
    return solver.check(), lifter, lifted[len(formulas):len(formulas) + len(lifter.definitions)]


def _qmods(formulas):
    count = 0
    for formula in formulas:
        seen, stack = set(), [formula]
        while stack:
            term = stack.pop()
            if term.get_id() in seen:
                continue
            seen.add(term.get_id())
            if (z3.is_app_of(term, z3.Z3_OP_MOD) and z3.is_int_value(term.arg(1))
                    and term.arg(1).as_long() == Q):
                count += 1
            stack.extend(term.children())
    return count


def test_packed_lazy_ntt_fixture_exercises_exact_side_definitions():
    result, lifter, normalized_definitions = _solve()
    assert result == z3.unsat
    assert len(lifter.definitions) >= 16
    assert not lifter.fallback
    # This is the regression: lift() must normalize the exact generated
    # definitions, not only the top-level packed-word inequality.
    assert _qmods(lifter.definitions) == 210
    assert _qmods(normalized_definitions) == len(lifter.definitions) == 30


def test_packed_lazy_ntt_fixture_does_not_hide_a_wrong_twiddle():
    result, _, _ = _solve(wrong_root=True)
    assert result == z3.sat


def test_normalize_mod_handles_deep_ast_without_recursion_error():
    x = z3.Int('deep_x')
    # Exceed Python's default recursion limit (1000) with both non-mod and nested-mod chains.
    deep_chain = x
    for i in range(1500):
        deep_chain = z3.If(deep_chain > i, deep_chain + 1, deep_chain + 2)
    deep_mod = x
    for _ in range(400):
        deep_mod = (deep_mod + 1) % Q
    normalized = bv2int.normalize_mod([deep_chain == deep_chain, deep_mod == (x + 400) % Q])
    s = z3.Solver()
    s.add(z3.Not(normalized[0]))
    assert s.check() == z3.unsat
    s2 = z3.Solver()
    s2.add(x == 7, z3.Not(normalized[1]))
    assert s2.check() == z3.unsat
