"""Deterministic keccak24-circuit-v1 fixtures: a valid basis-transformed circuit and attacks.

Used by tests and as worked examples for contributors. Nothing here is trusted
by the checker.
"""
import copy

from . import keccak_miter as M

WIDTH = M.WIDTH


def _bits(row):
    out, x = [], row
    while x:
        low = x & -x
        out.append(low.bit_length() - 1)
        x ^= low
    return out


def sparse_basis():
    """M = P (I + E): E pairs bit 2k with 2k+1, P rotates lanes by one position.

    Both M and M^{-1} = (I + E) P^T have at most two ones per row.
    """
    ie = [(1 << j) | ((1 << (j + 1)) if j % 2 == 0 else 0) for j in range(WIDTH)]
    perm = [(j + 64) % WIDTH for j in range(WIDTH)]          # P row j = e_{perm[j]}
    p = [1 << perm[j] for j in range(WIDTH)]
    pt = [0] * WIDTH
    for j in range(WIDTH):
        pt[perm[j]] = 1 << j
    m = M._matmul(p, ie)
    inv = M._matmul(ie, pt)
    assert M._matmul(m, inv) == M.IDENTITY and M._matmul(inv, m) == M.IDENTITY
    return m, inv


def hex_rows(rows):
    return ['%0400x' % row for row in rows]


def _apply_rows(net, rows, wires):
    out = []
    for row in rows:
        picks = [wires[j] for j in _bits(row)]
        acc = picks[0]
        for w in picks[1:]:
            acc = net.xor(acc, w)
        out.append(acc)
    return out


def basis_transformed_circuit(boundary=1):
    """Valid circuit whose stage boundary `boundary` carries a non-identity basis M."""
    m, inv = sparse_basis()
    circuit = M.baseline_circuit()
    # Stage boundary-1 outputs M * R(u).
    net = M.Netlist()
    state = list(range(WIDTH))
    state = M.reference_round_bits(net, state, boundary - 1)
    circuit['stages'][boundary - 1] = {'rounds': 1, 'gates': net.gates, 'outputs': _apply_rows(net, m, state)}
    # Stage boundary first undoes the basis: u = M^{-1} v, then runs the reference round.
    net = M.Netlist()
    u = _apply_rows(net, inv, list(range(WIDTH)))
    state = M.reference_round_bits(net, u, boundary)
    circuit['stages'][boundary] = {'rounds': 1, 'gates': net.gates, 'outputs': state}
    circuit['boundaries'] = [{'stage': boundary, 'matrix': hex_rows(m), 'inverse': hex_rows(inv)}]
    return circuit


def two_round_stage_circuit():
    circuit = M.baseline_circuit()
    circuit['stages'][0:2] = [M.reference_stage(0, 2)]
    return circuit


def flipped_wire(stage=17, bit=1234):
    circuit = M.baseline_circuit()
    outputs = circuit['stages'][stage]['outputs']
    outputs[bit], outputs[bit + 1] = outputs[bit + 1], outputs[bit]
    return circuit


def swapped_round_constant(stage=5):
    circuit = M.baseline_circuit()
    circuit['stages'][stage] = M.reference_stage(stage + 1, 1)
    return circuit


def trigger_backdoor(stage=0, bits=(3, 77, 190, 401, 655, 800, 1023, 1100, 1350, 1599), target=0):
    """Flip output `target` only when every listed stage-input bit is 1 (probability 2^-len(bits))."""
    circuit = M.baseline_circuit()
    st = circuit['stages'][stage]
    gates = st['gates']
    acc = bits[0]
    for b in bits[1:]:
        gates.append(['AND', acc, b])
        acc = M.WIDTH + len(gates) - 1
    gates.append(['XOR', st['outputs'][target], acc])
    st['outputs'][target] = M.WIDTH + len(gates) - 1
    return circuit


def with_gate(circuit, stage, gate):
    circuit = copy.deepcopy(circuit)
    circuit['stages'][stage]['gates'].append(gate)
    return circuit
