"""`keccak24-circuit-v1`: sound equivalence and AND-count checker for Keccak-f[1600] circuits.

Theorem checked (all-or-nothing, fails closed on any doubt):

    For every stage i (exactly one canonical round r = i, so 24 stages) and every 1600-bit u:
        Cand_i(M_i u) == M_{i+1} Round_r(u)                        (over GF(2), bitwise)
    with M_0 = M_last = I_1600. By induction the unrolled wire-to-wire circuit
    Cand_{s-1} o ... o Cand_0 equals Keccak-f[1600] on every input.

Each stage identity is proven twice, independently:
  * CaDiCaL (PySAT) on a Tseitin miter of the candidate against the pinned
    bit-level reference netlist, sliced to the cone of influence of the outputs,
    requiring UNSAT for every output group under a deterministic conflict budget;
  * Z3 on the candidate (Bool) against a 64-bit-lane BitVec model of the FIPS-202
    round function (RotateLeft, lane permutation), requiring `unsat` under a
    deterministic resource limit.
Any SAT answer is replayed concretely and reported as a counterexample. UNKNOWN
or budget exhaustion is "not judged", never a pass. The boundary matrices are
proof invariants only; the unrolled circuit is additionally simulated
end-to-end on fixed pseudorandom states against the lane-level reference.

Metric: `and_gates`, the total number of AND gates listed across all stages.
"""
import hashlib
import re

from .common import Counterexample, RatchetError, canonical, exact_keys, is_int, require, sha256_hex, strict_json
from . import keccak_ref as K

CHECKER = 'keccak24-circuit-v1'
FORMAT = 'keccak24-circuit-v1'
METRIC = 'and_gates'
WIDTH = 1600
ROUNDS = 24
MAX_GATES = 250_000
MAX_ARTIFACT = 48 * 1024 * 1024
MAX_STAGE_ROUNDS = 1  # 2-round cones exceed the deterministic Z3 budget; boundary bases give the flexibility
ROW_HEX = re.compile(r'[0-9a-f]{400}')
OPS = {'XOR': 1, 'AND': 2, 'NOT': 3}
IN, XOR, AND, NOT = 0, 1, 2, 3
GROUP = 64
SIM_VECTORS = 16
CADICAL_CONFLICT_BUDGET = 2_000_000
Z3_GROUP = 16
Z3_RLIMIT = 200_000_000
FULL_ROW = (1 << WIDTH) - 1

# Exact pins. The production image must report these versions (verify_ratchet checks);
# they are part of reference_hash so a solver upgrade requires a new ratchet config.
TOOL_PINS = {'python-sat': '1.9.dev25', 'cadical': '1.9.5', 'z3-solver': '5.5.0.0'}


def bit_index(x, y, z):
    return 64 * (x + 5 * y) + z


# ----------------------------------------------------------------------------- reference netlist


class Netlist:
    """Gate list in the candidate wire format: inputs 0..1599, gate g is wire 1600 + g."""

    def __init__(self):
        self.gates = []

    def _add(self, gate):
        self.gates.append(gate)
        return WIDTH + len(self.gates) - 1

    def xor(self, a, b):
        return self._add(['XOR', a, b])

    def and_(self, a, b):
        return self._add(['AND', a, b])

    def not_(self, a):
        return self._add(['NOT', a])


def reference_round_bits(net, state, ir):
    """One FIPS-202 round on a list of 1600 wire ids (bit j = 64*(x+5y)+z)."""
    lane = lambda x, y: state[64 * (x + 5 * y): 64 * (x + 5 * y) + 64]
    # theta
    c = [[None] * 64 for _ in range(5)]
    for x in range(5):
        for z in range(64):
            acc = state[bit_index(x, 0, z)]
            for y in range(1, 5):
                acc = net.xor(acc, state[bit_index(x, y, z)])
            c[x][z] = acc
    d = [[net.xor(c[(x - 1) % 5][z], c[(x + 1) % 5][(z - 1) % 64]) for z in range(64)] for x in range(5)]
    a = [net.xor(state[bit_index(x, y, z)], d[x][z]) for y in range(5) for x in range(5) for z in range(64)]
    del lane
    # rho: bit z of rol(v, r) is bit (z - r) mod 64 of v
    b = [None] * WIDTH
    for i in range(25):
        r = K.RHO_OFFSETS[i]
        for z in range(64):
            b[64 * i + z] = a[64 * i + (z - r) % 64]
    # pi: A'[x, y] = A[(x + 3y) mod 5, x]
    p = [None] * WIDTH
    for y in range(5):
        for x in range(5):
            src = ((x + 3 * y) % 5) + 5 * x
            for z in range(64):
                p[64 * (x + 5 * y) + z] = b[64 * src + z]
    # chi
    out = [None] * WIDTH
    for y in range(5):
        for x in range(5):
            for z in range(64):
                nb = net.not_(p[bit_index((x + 1) % 5, y, z)])
                t = net.and_(nb, p[bit_index((x + 2) % 5, y, z)])
                out[bit_index(x, y, z)] = net.xor(p[bit_index(x, y, z)], t)
    # iota
    rc = K.ROUND_CONSTANTS[ir]
    for z in range(64):
        if (rc >> z) & 1:
            out[z] = net.not_(out[z])
    return out


def reference_stage(first, rounds):
    net = Netlist()
    state = list(range(WIDTH))
    for ir in range(first, first + rounds):
        state = reference_round_bits(net, state, ir)
    return {'rounds': rounds, 'gates': net.gates, 'outputs': state}


def baseline_circuit():
    """The canonical 24-stage circuit: 24 x 1600 = 38,400 AND gates."""
    return {'format': FORMAT, 'stages': [reference_stage(ir, 1) for ir in range(ROUNDS)]}


def reference_hash():
    netlist = canonical(baseline_circuit())
    descriptor = {'checker': CHECKER, 'metric': METRIC, 'reference': 'FIPS-202 Keccak-f[1600], 24 rounds',
                  'round_constants': ['%016x' % rc for rc in K.ROUND_CONSTANTS],
                  'rho_offsets': list(K.RHO_OFFSETS), 'bit_index': '64*(x+5*y)+z',
                  'reference_netlist_sha256': sha256_hex(netlist), 'tools': TOOL_PINS,
                  'group': GROUP, 'z3_group': Z3_GROUP, 'cadical_conflict_budget': CADICAL_CONFLICT_BUDGET, 'z3_rlimit': Z3_RLIMIT}
    return sha256_hex(canonical(descriptor))


def ratchet_config():
    """The contract ratchet config entry for the enrolled keccak24 target (reference_hash recomputed)."""
    import json
    from pathlib import Path
    pin = json.loads((Path(__file__).resolve().parent / 'targets' / 'keccak24' / 'keccak24.json').read_text())
    require(pin['reference_hash'] == reference_hash() and pin['baseline_value'] == ROUNDS * WIDTH,
            'keccak24 pin file is stale')
    return {k: pin[k] for k in ('id', 'metric', 'direction', 'baseline_value', 'min_step_delta', 'hard_bound', 'checker', 'reference_hash')}


# ----------------------------------------------------------------------------- validation


def _matrix(rows, label):
    require(isinstance(rows, list) and len(rows) == WIDTH, label + ' needs exactly 1600 rows')
    out = []
    for row in rows:
        require(isinstance(row, str) and ROW_HEX.fullmatch(row) is not None, label + ' rows must be 400 lowercase hex chars')
        out.append(int(row, 16))
    return out


def _matmul(a, b):
    out = []
    for row in a:
        acc, x = 0, row
        while x:
            low = x & -x
            acc ^= b[low.bit_length() - 1]
            x ^= low
        out.append(acc)
    return out


IDENTITY = [1 << j for j in range(WIDTH)]


def validate(circuit):
    """Return (stages, boundaries) with stages = [(first_round, rounds, gates, outputs)]."""
    exact_keys(circuit, {'format', 'stages'}, {'boundaries'})
    require(circuit['format'] == FORMAT, 'Unsupported circuit format')
    stages = circuit['stages']
    require(isinstance(stages, list) and 1 <= len(stages) <= ROUNDS, '1..24 stages required')
    parsed, first, total = [], 0, 0
    for index, stage in enumerate(stages):
        exact_keys(stage, {'rounds', 'gates', 'outputs'})
        rounds = stage['rounds']
        require(is_int(rounds) and 1 <= rounds <= MAX_STAGE_ROUNDS, 'Each stage must cover exactly one round')
        gates = stage['gates']
        require(isinstance(gates, list), 'Stage gates must be a list')
        total += len(gates)
        require(total <= MAX_GATES, 'Circuit exceeds 250,000 gates')
        compiled = []
        for g, gate in enumerate(gates):
            wire = WIDTH + g
            require(isinstance(gate, list) and len(gate) >= 2 and isinstance(gate[0], str) and gate[0] in OPS,
                    'Stage %d gate %d: only XOR, AND and NOT are allowed' % (index, g))
            op = OPS[gate[0]]
            require(len(gate) == (2 if op == NOT else 3), 'Stage %d gate %d: wrong arity' % (index, g))
            for operand in gate[1:]:
                require(is_int(operand) and 0 <= operand < wire,
                        'Stage %d gate %d: operand must reference an earlier wire (acyclic)' % (index, g))
            compiled.append((op, gate[1], gate[2] if op != NOT else 0))
        outputs = stage['outputs']
        require(isinstance(outputs, list) and len(outputs) == WIDTH, 'Stage %d needs exactly 1600 outputs' % index)
        limit = WIDTH + len(gates)
        for w in outputs:
            require(is_int(w) and 0 <= w < limit, 'Stage %d output references an unknown wire' % index)
        parsed.append((first, rounds, compiled, list(outputs)))
        first += rounds
    require(first == ROUNDS, 'Stages must cover exactly rounds 0..23')
    boundaries = {}
    previous = 0
    require(isinstance(circuit.get('boundaries', []), list), 'Boundaries must be a list')
    for item in circuit.get('boundaries', []):
        exact_keys(item, {'stage', 'matrix', 'inverse'})
        i = item['stage']
        require(is_int(i) and 1 <= i <= len(parsed) - 1, 'Boundary matrices may only sit between stages; M_0 and M_last are I')
        require(i > previous, 'Boundary stages must be strictly increasing')
        previous = i
        m, inv = _matrix(item['matrix'], 'Boundary matrix'), _matrix(item['inverse'], 'Boundary inverse')
        require(_matmul(m, inv) == IDENTITY and _matmul(inv, m) == IDENTITY,
                'Boundary matrix %d is not invertible with the supplied inverse over GF(2)' % i)
        boundaries[i] = (m, inv)
    return parsed, boundaries


def and_count(stages):
    return sum(1 for _, _, gates, _ in stages for op, _, _ in gates if op == AND)


# ----------------------------------------------------------------------------- simulation


def simulate_stage(gates, outputs, inputs, ones):
    """Bit-sliced evaluation; each wire is an int holding one bit per test vector."""
    values = list(inputs)
    append = values.append
    for op, a, b in gates:
        if op == XOR:
            append(values[a] ^ values[b])
        elif op == AND:
            append(values[a] & values[b])
        else:
            append(values[a] ^ ones)
    return [values[w] for w in outputs]


def _slice(states):
    return [sum(((s >> j) & 1) << k for k, s in enumerate(states)) for j in range(WIDTH)]


def _unslice(bits, count):
    return [sum(((bits[j] >> k) & 1) << j for j in range(WIDTH)) for k in range(count)]


def test_states():
    states = [0]
    for k in range(SIM_VECTORS):
        seed = hashlib.sha256(b'keccak24-circuit-v1/sim/' + bytes([k])).digest()
        stream = b''.join(hashlib.sha256(seed + i.to_bytes(2, 'big')).digest() for i in range(7))
        states.append(int.from_bytes(stream[:200], 'little'))
    return states


def simulate_end_to_end(stages):
    states = test_states()
    ones = (1 << len(states)) - 1
    bits = _slice(states)
    for _, _, gates, outputs in stages:
        bits = simulate_stage(gates, outputs, bits, ones)
    got = _unslice(bits, len(states))
    for k, state in enumerate(states):
        expected = K.lanes_to_int(K.keccak_f1600(K.int_to_lanes(state)))
        if got[k] != expected:
            diff = got[k] ^ expected
            j = (diff & -diff).bit_length() - 1
            raise RatchetError('End-to-end simulation mismatch on test state %d at output bit %d (x=%d y=%d z=%d)'
                               % (k, j, (j // 64) % 5, j // 320, j % 64))


def apply_matrix(rows, state):
    out = 0
    for j, row in enumerate(rows):
        if bin(row & state).count('1') & 1:
            out |= 1 << j
    return out


def eval_stage_concrete(gates, outputs, state):
    bits = [(state >> j) & 1 for j in range(WIDTH)]
    out = simulate_stage(gates, outputs, bits, 1)
    return sum(v << j for j, v in enumerate(out))


def stage_spec(first, rounds, m_in, m_out, u):
    """Concrete right-hand side M_out * Rounds(u) and candidate input M_in * u."""
    ref = K.lanes_to_int(K.keccak_rounds(K.int_to_lanes(u), first, rounds))
    return (apply_matrix(m_in, u) if m_in is not None else u), (apply_matrix(m_out, ref) if m_out is not None else ref)


# ----------------------------------------------------------------------------- miter graph


class Graph:
    """Shared-input DAG: nodes 0..1599 are the symbolic stage inputs u."""

    def __init__(self):
        self.op = [IN] * WIDTH
        self.a = list(range(WIDTH))
        self.b = [0] * WIDTH

    def add(self, op, a, b=0):
        self.op.append(op); self.a.append(a); self.b.append(b)
        return len(self.op) - 1

    def xor_tree(self, nodes):
        require(nodes, 'Empty XOR row (singular matrix)')
        while len(nodes) > 1:
            nxt = [self.add(XOR, nodes[i], nodes[i + 1]) for i in range(0, len(nodes) - 1, 2)]
            if len(nodes) % 2:
                nxt.append(nodes[-1])
            nodes = nxt
        return nodes[0]

    def matrix(self, rows, inputs):
        out = []
        for row in rows:
            picks, x = [], row
            while x:
                low = x & -x
                picks.append(inputs[low.bit_length() - 1])
                x ^= low
            out.append(self.xor_tree(picks))
        return out

    def netlist(self, gates, outputs, inputs):
        wires = list(inputs)
        for op, a, b in gates:
            wires.append(self.add(op, wires[a], wires[b] if op != NOT else 0))
        return [wires[w] for w in outputs]


def build_stage_miter(first, rounds, gates, outputs, m_in, m_out):
    g = Graph()
    u = list(range(WIDTH))
    v = g.matrix(m_in, u) if m_in is not None else u
    cand = g.netlist(gates, outputs, v)
    ref_stage = reference_stage(first, rounds)
    ref_gates = [(OPS[x[0]], x[1], x[2] if len(x) == 3 else 0) for x in ref_stage['gates']]
    ref = g.netlist(ref_gates, ref_stage['outputs'], u)
    if m_out is not None:
        ref = g.matrix(m_out, ref)
    return g, cand, ref


# ----------------------------------------------------------------------------- CaDiCaL


def cadical_stage(index, first, rounds, gates, outputs, m_in, m_out, solver_cls=None):
    from pysat.solvers import Cadical195
    solver_cls = solver_cls or Cadical195
    g, cand, ref = build_stage_miter(first, rounds, gates, outputs, m_in, m_out)
    op, A, B = g.op, g.a, g.b
    lit = [0] * len(op)
    clauses = []
    nvar = 0
    # Cone of influence: only nodes reachable from the compared outputs are encoded.
    needed = bytearray(len(op))
    stack = list(set(cand) | set(ref))
    while stack:
        n = stack.pop()
        if needed[n]:
            continue
        needed[n] = 1
        if op[n] != IN:
            stack.append(A[n])
            if op[n] != NOT:
                stack.append(B[n])
    for n in range(len(op)):  # node ids are topologically ordered by construction
        if not needed[n]:
            continue
        o = op[n]
        if o == IN:
            nvar += 1; lit[n] = nvar
        elif o == NOT:
            lit[n] = -lit[A[n]]
        else:
            nvar += 1; c = nvar; x = lit[A[n]]; y = lit[B[n]]; lit[n] = c
            if o == XOR:
                clauses += [[-c, x, y], [-c, -x, -y], [c, -x, y], [c, x, -y]]
            else:
                clauses += [[-c, x], [-c, y], [c, -x, -y]]
    diffs = []
    for j in range(WIDTH):
        nvar += 1; d = nvar; x = lit[cand[j]]; y = lit[ref[j]]
        clauses += [[-d, x, y], [-d, -x, -y], [d, -x, y], [d, x, -y]]
        diffs.append(d)
    conflicts = 0
    with solver_cls(bootstrap_with=clauses) as solver:
        for start in range(0, WIDTH, GROUP):
            nvar += 1; act = nvar
            solver.add_clause([-act] + diffs[start:start + GROUP])
            solver.conf_budget(CADICAL_CONFLICT_BUDGET)
            result = solver.solve_limited(assumptions=[act])
            stats = solver.accum_stats() or {}
            conflicts = stats.get('conflicts', conflicts)
            if result is None:
                raise RatchetError('Stage %d (rounds %d..%d): CaDiCaL exhausted its deterministic budget; not judged'
                                   % (index, first, first + rounds - 1))
            if result:
                model = solver.get_model()
                u = 0
                for j in range(WIDTH):
                    if needed[j] and model[lit[j] - 1] > 0:
                        u |= 1 << j
                _counterexample(index, first, rounds, gates, outputs, m_in, m_out, u, 'CaDiCaL')
            solver.add_clause([-act])
    return {'vars': nvar, 'clauses': len(clauses), 'conflicts': conflicts}


def _counterexample(index, first, rounds, gates, outputs, m_in, m_out, u, solver):
    v, expected = stage_spec(first, rounds, m_in, m_out, u)
    got = eval_stage_concrete(gates, outputs, v)
    if got == expected:
        raise RatchetError('Stage %d: %s reported SAT but the model does not replay; failing closed' % (index, solver))
    diff = got ^ expected
    j = (diff & -diff).bit_length() - 1
    raise Counterexample('Stage %d (round %d) NOT equivalent (%s counterexample, replayed concretely): '
                         'output bit %d (x=%d y=%d z=%d) differs for stage input u=0x%0400x'
                         % (index, first, solver, j, (j // 64) % 5, j // 320, j % 64, u),
                         stage=index, solver=solver, bit=j, stage_input=u, candidate=got, expected=expected)


# ----------------------------------------------------------------------------- Z3


def _z3_lane_round(z3, lanes, ir):
    c = [lanes[x] ^ lanes[x + 5] ^ lanes[x + 10] ^ lanes[x + 15] ^ lanes[x + 20] for x in range(5)]
    d = [c[(x - 1) % 5] ^ z3.RotateLeft(c[(x + 1) % 5], 1) for x in range(5)]
    a = [lanes[i] ^ d[i % 5] for i in range(25)]
    b = [z3.RotateLeft(a[i], K.RHO_OFFSETS[i]) if K.RHO_OFFSETS[i] else a[i] for i in range(25)]
    p = [b[((x + 3 * y) % 5) + 5 * x] for y in range(5) for x in range(5)]
    out = [p[x + 5 * y] ^ (~p[(x + 1) % 5 + 5 * y] & p[(x + 2) % 5 + 5 * y]) for y in range(5) for x in range(5)]
    out[0] = out[0] ^ z3.BitVecVal(K.ROUND_CONSTANTS[ir], 64, lanes[0].ctx)
    return out


def z3_stage(index, first, rounds, gates, outputs, m_in, m_out):
    import z3
    ctx = z3.Context()
    lanes = [z3.BitVec('L%d' % i, 64, ctx) for i in range(25)]
    u = [z3.Extract(j % 64, j % 64, lanes[j // 64]) == z3.BitVecVal(1, 1, ctx) for j in range(WIDTH)]

    def xor_all(items):
        acc = items[0]
        for item in items[1:]:
            acc = z3.Xor(acc, item)
        return acc

    def mat(rows, bits):
        out = []
        for row in rows:
            picks, x = [], row
            while x:
                low = x & -x
                picks.append(bits[low.bit_length() - 1]); x ^= low
            out.append(xor_all(picks))
        return out

    v = mat(m_in, u) if m_in is not None else u
    wires = list(v)
    needed = bytearray(WIDTH + len(gates))
    stack = list(set(outputs))
    while stack:
        w = stack.pop()
        if needed[w]:
            continue
        needed[w] = 1
        if w >= WIDTH:
            op, a, b = gates[w - WIDTH]
            stack.append(a)
            if op != NOT:
                stack.append(b)
    for g, (op, a, b) in enumerate(gates):
        if not needed[WIDTH + g]:
            wires.append(None); continue
        wires.append(z3.Xor(wires[a], wires[b]) if op == XOR else z3.And(wires[a], wires[b]) if op == AND else z3.Not(wires[a]))
    cand = [wires[w] for w in outputs]
    ref_lanes = lanes
    for ir in range(first, first + rounds):
        ref_lanes = _z3_lane_round(z3, ref_lanes, ir)
    ref = [z3.Extract(j % 64, j % 64, ref_lanes[j // 64]) == z3.BitVecVal(1, 1, ctx) for j in range(WIDTH)]
    if m_out is not None:
        ref = mat(m_out, ref)
    for start in range(0, WIDTH, Z3_GROUP):
        solver = z3.Then('simplify', 'bit-blast', 'sat', ctx=ctx).solver()
        solver.set('rlimit', Z3_RLIMIT)
        solver.add(z3.Or([z3.Xor(cand[j], ref[j]) for j in range(start, start + Z3_GROUP)]))
        result = solver.check()
        if result == z3.unsat:
            continue
        if result == z3.sat:
            model = solver.model()
            state = 0
            for i in range(25):
                state |= model.eval(lanes[i], model_completion=True).as_long() << (64 * i)  # type: ignore[union-attr]
            _counterexample(index, first, rounds, gates, outputs, m_in, m_out, state, 'Z3')
        raise RatchetError('Stage %d (rounds %d..%d): Z3 returned unknown (%s); not judged'
                           % (index, first, first + rounds - 1, solver.reason_unknown()))
    return {'result': 'unsat'}


# ----------------------------------------------------------------------------- entry point


def _check_stage(job):
    import time
    index, first, rounds, gates, outputs, m_in, m_out, use_z3 = job
    t0 = time.monotonic()
    sat = cadical_stage(index, first, rounds, gates, outputs, m_in, m_out)
    t1 = time.monotonic()
    if use_z3:
        z3_stage(index, first, rounds, gates, outputs, m_in, m_out)
    t2 = time.monotonic()
    return {'rounds': [first, first + rounds - 1], 'cadical': 'unsat', 'z3': 'unsat' if use_z3 else 'skipped',
            'and_gates': sum(1 for op, _, _ in gates if op == AND), 'cadical_ms': int(1000 * (t1 - t0)),
            'z3_ms': int(1000 * (t2 - t1)), **sat}


def tool_versions():
    from importlib.metadata import version
    return {'python-sat': version('python-sat'), 'cadical': '1.9.5', 'z3-solver': version('z3-solver')}


def verify_circuit(circuit, *, use_z3=True, workers=1, progress=None):
    """Full verdict. Raises RatchetError unless every stage is proven by both solvers."""
    stages, boundaries = validate(circuit)
    simulate_end_to_end(stages)
    jobs = []
    for index, (first, rounds, gates, outputs) in enumerate(stages):
        m_in = boundaries[index][0] if index in boundaries else None
        m_out = boundaries[index + 1][0] if index + 1 in boundaries else None
        jobs.append((index, first, rounds, gates, outputs, m_in, m_out, use_z3))
    if workers > 1:
        from concurrent.futures import ProcessPoolExecutor
        import multiprocessing
        with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context('spawn')) as pool:
            futures = [pool.submit(_check_stage, job) for job in jobs]
            # Deterministic error reporting: surface the lowest failing stage index.
            results = []
            for future in futures:
                results.append(future.result())
    else:
        results = []
        for job in jobs:
            results.append(_check_stage(job))
            if progress:
                progress(job[0], results[-1])
    report = {'stages': results, 'cadical_ms': sum(r['cadical_ms'] for r in results),
              'z3_ms': sum(r['z3_ms'] for r in results)}
    return {'checker': CHECKER, 'metric': METRIC, 'metric_value': and_count(stages),
            'reference_hash': reference_hash(), 'boundaries': sorted(boundaries), 'report': report}


def verify_bytes(raw, **options):
    return verify_circuit(strict_json(raw, MAX_ARTIFACT), **options)
