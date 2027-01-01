"""Small flag-level proofs, path assumptions, and controls for the PIOP miter."""
import pytest
import z3

from ratchet import gf2_fold as g
from ratchet import symbolic_evm as s
from ratchet.piop import prove_piop_outputs


def returned(root, flag, path):
    return s.Outcome(path, True, [(v, i) for v in (root, flag) for i in range(32)], 0, 'return', 0)


def flags(change=''):
    cd = s.Calldata()
    path = [cd.var(4 + 32*i + j) == 0 for i in range(3, 23) for j in range(16)]
    word = z3.BitVec('shared commitment', 256)
    left, right = [], []
    for i in range(7):
        a, b, c = z3.BitVecs(f'a_{i} b_{i} c_{i}', 8)
        out = cd.var(4 + 32*(i+3) + 16)
        left.append(z3.And(a == b ^ c, out == c))
        # Operand and equation order differ, high calldata byte is zero only on path.
        changed = 1 if i == 6 and change == 'bit' else 0
        right.append(z3.And(c == out, a == (b | c) ^ (b & c) ^ cd.var(100) ^ changed))
    if change == 'copy':
        right[3] = right[2]
    x = z3.If(z3.Or([z3.Not(p) for p in left]), z3.BitVecVal(0, 256), z3.BitVecVal(1, 256))
    # The upper-bit mutation changes every success mask. Changing just
    # one leaves the extra bit masked out by the other six OR operands.
    mask = -4 if change == 'upper' else -2
    neg = [z3.If(p, z3.BitVecVal(mask, 256), z3.BitVecVal(-1, 256)) for p in reversed(right)]
    y = neg[0]
    for v in neg[1:]:
        y = y | v
    y = z3.simplify(~y)
    if change == 'flag':
        y = z3.BitVecVal(1, 256)
    root = word ^ 1 if change == 'root' else word
    return cd, returned(word, x, path), returned(root, y, ())


def test_reordered_equations_and_predicates(monkeypatch):
    cd, a, b = flags()
    assert prove_piop_outputs(a, b, cd)
    with monkeypatch.context() as m:
        m.setattr(g, 'MAX_NODES', 1)
        assert not prove_piop_outputs(a, b, cd)
    a.path = a.path[1:]
    assert not prove_piop_outputs(a, b, cd)
    b.ret.pop()
    assert not prove_piop_outputs(a, b, cd)


@pytest.mark.parametrize('change', ['root', 'copy', 'bit', 'flag', 'upper'])
def test_changes_are_not_certified(change):
    cd, a, b = flags(change)
    assert not prove_piop_outputs(a, b, cd)


def test_unproved_path_and_unsupported_integer_sum():
    cd, a, b = flags()
    a.ok = False
    assert not prove_piop_outputs(a, b, cd)
    a.ok = True
    flag = s.chunk_terms(a.ret)[1][1]
    pred = flag.arg(0).arg(0).arg(0)
    x, y = z3.BitVecs('sum_x sum_y', 8)
    changed = z3.substitute(flag, (pred, z3.And(x + y == 1, x == y)))
    a = returned(a.ret[0][0], changed, a.path)
    assert not prove_piop_outputs(a, b, cd)
