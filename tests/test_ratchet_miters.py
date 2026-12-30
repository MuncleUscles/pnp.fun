"""Soundness tests for the ratchet checkers (keccak24-circuit-v1, evm-equivalence-v1).

Every rejection test asserts the *reason*: a schema/gate error, or a solver
counterexample that was replayed concretely. revm-dependent tests skip when
`anvil` is unavailable; solver tests require z3-solver and python-sat.
"""
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
z3 = pytest.importorskip('z3')
pytest.importorskip('pysat')

from ratchet import bv2int, evm_disasm as D, evm_gas as G, evm_miter as E, keccak_fixtures as F  # noqa: E402
from ratchet import keccak_miter as M, keccak_ref as K, symbolic_evm as S  # noqa: E402
from ratchet.common import Counterexample, RatchetError, canonical, sha256_hex, strict_json  # noqa: E402
from ratchet.evm_asm import assemble  # noqa: E402

HAS_ANVIL = G.available(G.binary_path())
needs_anvil = pytest.mark.skipif(not HAS_ANVIL, reason='anvil (Foundry) not installed')
TARGETS = ROOT / 'ratchet' / 'targets'
FIXTURES = ROOT / 'tests' / 'fixtures' / 'ratchet'      # micro-targets (not enrolled) and test-only candidates
LAUNCH = FIXTURES / 'launch'
SYNTHETIC = FIXTURES / 'synthetic'
LAUNCH_TARGETS = ['ethfalcon-ntt64-norm-evm', 'mldsa-ntt64-norm-evm', 'sphincs-fors-wots-evm', 'whir-pcs-fold-evm']
WAVE41_TARGETS = ['whir-johnson128-coset8-evm', 'shake256-keccak-perm-evm']        # max_codesize-capped (Wave 4.1)
EPOCH2_TARGETS = ['mldsa-nttfw256-packed-evm', 'mldsa-nttinv256-packed-evm', 'mldsa-unpackz256-packed-evm']   # upstream-pinned
EPOCH3_TARGETS = [
    'ethfalcon-nttfw512-evm', 'ethfalcon-nttinv512-evm', 'ethfalcon-normalize512-evm', 'ethfalcon-core-evm',
    'ethdilithium-nttfw256-evm', 'ethdilithium-nttinv256-evm', 'ethdilithium-bitunpack-evm',
    'leanpcs-gf128-mulfield-coset8-evm',
    'leanpcs-privacy-piop-sumcheck-evm', 'leansphincs-144bit-wotsc-leaf-evm',
    'quorum-precomputed-quotient-evm',
    'fndsa512-product-evm', 'mldsa65-unpackz-evm', 'keccak4y-round-evm', 'p521-field-mul-evm',
]
KECCAK_PIN = json.loads((TARGETS / 'keccak24' / 'keccak24.json').read_text())
WORKERS = min(4, os.cpu_count() or 1)
SLOW = os.environ.get('RATCHET_SLOW_TESTS') == '1'


@pytest.fixture(autouse=True)
def fixture_targets(monkeypatch):
    """The micro-targets live under tests/fixtures/ratchet; production only enrolls ratchet/targets."""
    monkeypatch.setattr(E, 'TARGET_ROOTS', [TARGETS, FIXTURES])


# ============================================================================ Keccak reference


ZERO_ONCE = ('F1258F7940E1DDE7 84D5CCF933C0478A D598261EA65AA9EE BD1547306F80494D 8B284E056253D057 FF97A42D7F8E6FD4 '
             '90FEE5A0A44647C4 8C5BDA0CD6192E76 AD30A6F71B19059C 30935AB7D08FFC64 EB5AA93F2317D635 A9A6E6260D712103 '
             '81A57C16DBCF555F 43B831CD0347C826 01F22F1A11A5569F 05E5635A21D9AE61 64BEFEF28CC970F2 613670957BC46611 '
             'B87C5A554FD00ECB 8C3EE88A1CCF32C8 940C7922AE3A2614 1841F924A2C509E4 16F53526E70465C2 75F644E97F30A13B '
             'EAF1FF7B5CECA249')
ZERO_TWICE = ('2D5C954DF96ECB3C 6A332CD07057B56D 093D8D1270D76B6C 8A20D9B25569D094 4F9C4F99E5E7F156 F957B9A2DA65FB38 '
              '85773DAE1275AF0D FAF4F247C3D810F7 1F1B9EE6F79A8759 E4FECC0FEE98B425 68CE61B6B9CE68A1 DEEA66C4BA8F974F '
              '33C43D836EAFB1F5 E00654042719DBD9 7CF8A9F009831265 FD5449A6BF174743 97DDAD33D8994B40 48EAD5FC5D0BE774 '
              'E3B8C8EE55B7B03C 91A0226E649E42E9 900E3129E7BADD7B 202A9EC5FAA3CCE8 5B3402464E1C3DB6 609F4E62A44C1059 '
              '20D06CD26A8FBF5C')


def lanes(text):
    return [int(x, 16) for x in text.split()]


def test_keccak_f1600_matches_fips202_permutation_vectors():
    once = K.keccak_f1600([0] * 25)
    assert once == lanes(ZERO_ONCE)                      # KeccakF-1600-IntermediateValues, zero state
    assert K.keccak_f1600(once) == lanes(ZERO_TWICE)     # second permutation of that output
    assert [K.rc_lfsr(i) for i in range(24)] == list(K.ROUND_CONSTANTS)
    assert K.RHO_OFFSETS == (0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14)
    # Multi-round state: round-by-round equals the full permutation.
    state = [int.from_bytes(hashlib.sha256(bytes([i])).digest()[:8], 'little') for i in range(25)]
    assert K.keccak_rounds(K.keccak_rounds(state, 0, 11), 11, 13) == K.keccak_f1600(state)


def test_ethereum_keccak256_is_not_nist_sha3_256():
    from Crypto.Hash import keccak as pyc
    assert K.keccak256(b'').hex() == 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'
    assert K.sha3_256(b'').hex() == 'a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a'
    assert K.keccak256(bytes(32)).hex() == '290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e563'
    rng = random.Random(7)
    for n in (0, 1, 31, 32, 135, 136, 137, 200, 1000):
        msg = bytes(rng.randrange(256) for _ in range(n))
        assert K.sha3_256(msg) == hashlib.sha3_256(msg).digest()
        h = pyc.new(digest_bits=256)
        h.update(msg)
        assert K.keccak256(msg) == h.digest() != hashlib.sha3_256(msg).digest()


# ============================================================================ Keccak circuits


@pytest.fixture(scope='module')
def baseline_result():
    t0 = time.monotonic()
    result = M.verify_circuit(M.baseline_circuit(), workers=WORKERS)
    result['wall'] = time.monotonic() - t0
    return result


def test_baseline_netlist_is_pinned_and_proves_38400_and_gates(baseline_result):
    assert sha256_hex(canonical(M.baseline_circuit())) == KECCAK_PIN['baseline_netlist_sha256']
    assert baseline_result['metric_value'] == 38400 == KECCAK_PIN['baseline_value']
    assert baseline_result['reference_hash'] == KECCAK_PIN['reference_hash'] == M.reference_hash() == M.ratchet_config()['reference_hash']
    stages = baseline_result['report']['stages']
    assert len(stages) == 24 and all(s['cadical'] == 'unsat' and s['z3'] == 'unsat' and s['and_gates'] == 1600 for s in stages)
    assert [s['rounds'] for s in stages] == [[i, i] for i in range(24)]


def test_keccak24_pin_never_blocks_deep_algebraic_decompositions():
    """Step 64 (1/600 of the baseline) and hard bound 1,600 (one chi layer): sub-20,000-AND circuits stay admissible."""
    cfg = M.ratchet_config()
    assert (cfg['baseline_value'], cfg['min_step_delta'], cfg['hard_bound']) == (38400, 64, 1600)
    assert cfg['hard_bound'] <= cfg['baseline_value'] - cfg['min_step_delta']
    assert cfg['hard_bound'] < 20000 and cfg['hard_bound'] == M.WIDTH


def test_basis_transformed_circuit_with_non_identity_boundary_passes():
    circuit = F.basis_transformed_circuit(boundary=1)
    m = [int(r, 16) for r in circuit['boundaries'][0]['matrix']]
    assert m != M.IDENTITY
    result = M.verify_circuit(circuit, workers=WORKERS)
    assert result['metric_value'] == 38400 and result['boundaries'] == [1]


def test_boundary_basis_that_is_not_undone_is_caught():
    circuit = F.basis_transformed_circuit(boundary=1)
    circuit['stages'][1] = M.reference_stage(1, 1)       # ignores M_1 on its input
    stages, boundaries = M.validate(circuit)
    first, rounds, gates, outputs = stages[1]
    with pytest.raises(Counterexample) as caught:
        M.cadical_stage(1, first, rounds, gates, outputs, boundaries[1][0], None)
    assert caught.value.details['candidate'] != caught.value.details['expected']


def stage_check(circuit, index, solver):
    stages, boundaries = M.validate(circuit)
    first, rounds, gates, outputs = stages[index]
    m_in = boundaries[index][0] if index in boundaries else None
    m_out = boundaries[index + 1][0] if index + 1 in boundaries else None
    fn = M.cadical_stage if solver == 'cadical' else M.z3_stage
    return fn(index, first, rounds, gates, outputs, m_in, m_out)


@pytest.mark.parametrize('solver', ['cadical', 'z3'])
def test_flipped_wire_in_round_17_is_caught_by_simulation_and_both_solvers(solver):
    circuit = F.flipped_wire(stage=17)
    stages, _ = M.validate(circuit)
    with pytest.raises(RatchetError, match='End-to-end simulation mismatch'):
        M.simulate_end_to_end(stages)
    with pytest.raises(Counterexample, match='Stage 17 .*NOT equivalent'):
        stage_check(circuit, 17, solver)


@pytest.mark.parametrize('solver', ['cadical', 'z3'])
def test_swapped_round_constant_is_caught(solver):
    with pytest.raises(Counterexample, match='Stage 5 '):
        stage_check(F.swapped_round_constant(stage=5), 5, solver)


@pytest.mark.parametrize('bits', [(3, 77, 190, 401, 655, 800, 1023, 1100, 1350, 1599), tuple(range(5, 1600, 39))[:40]])
@pytest.mark.parametrize('solver', ['cadical', 'z3'])
def test_rare_input_dependent_trigger_is_caught_where_random_simulation_misses(bits, solver):
    circuit = F.trigger_backdoor(stage=0, bits=bits)
    stages, _ = M.validate(circuit)
    assert not any(all((s >> b) & 1 for b in bits) for s in M.test_states())
    M.simulate_end_to_end(stages)                         # the 2^-10 / 2^-40 bug survives simulation
    t0 = time.monotonic()
    with pytest.raises(Counterexample) as caught:
        stage_check(circuit, 0, solver)
    assert time.monotonic() - t0 < 30
    u = caught.value.details['stage_input']
    assert all((u >> b) & 1 for b in bits) and caught.value.details['bit'] == 0


def test_full_verify_rejects_trigger_backdoor_with_replayed_counterexample():
    with pytest.raises(Counterexample, match='CaDiCaL counterexample, replayed concretely'):
        M.verify_circuit(F.trigger_backdoor(stage=0), workers=1)


def mutate(change):
    circuit = M.baseline_circuit()
    change(circuit)
    return circuit


def boundary(stage, m=None, inv=None):
    m0, inv0 = F.sparse_basis()
    return {'stage': stage, 'matrix': F.hex_rows(m or m0), 'inverse': F.hex_rows(inv or inv0)}


@pytest.mark.parametrize('change,error', [
    (lambda c: c['stages'][3]['gates'].append(['OR', 0, 1]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['NAND', 0, 1]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['MUX', 0, 1, 2]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['MAJ', 0, 1, 2]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['LUT', 0, 1]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['xor', 0, 1]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['CONST', 1]), 'only XOR, AND and NOT'),
    (lambda c: c['stages'][3]['gates'].append(['AND', 0, 1600 + len(c['stages'][3]['gates'])]), 'earlier wire'),   # a == wire_id
    (lambda c: c['stages'][3]['gates'].append(['XOR', 1600 + len(c['stages'][3]['gates']) + 5, 1]), 'earlier wire'),
    (lambda c: c['stages'][3]['gates'].append(['NOT', -1]), 'earlier wire'),
    (lambda c: c['stages'][3]['gates'].append(['AND', True, 1]), 'earlier wire'),
    (lambda c: c['stages'][3]['gates'].append(['AND', 1]), 'wrong arity'),
    (lambda c: c['stages'][3]['gates'].append(['NOT', 1, 2]), 'wrong arity'),
    (lambda c: c['stages'][3]['outputs'].pop(), 'exactly 1600 outputs'),
    (lambda c: c['stages'][3]['outputs'].__setitem__(0, 10 ** 9), 'unknown wire'),
    (lambda c: c['stages'][3]['outputs'].__setitem__(0, 1.0), 'unknown wire'),
    (lambda c: c['stages'].pop(), 'exactly rounds 0..23'),
    (lambda c: c['stages'].__setitem__(slice(0, 2), [M.reference_stage(0, 2)]), 'exactly one round'),
    (lambda c: c['stages'][0].__setitem__('rounds', 0), 'exactly one round'),
    (lambda c: c['stages'][0].__setitem__('extra', 1), 'Exact fields'),
    (lambda c: c.__setitem__('format', 'keccak24-circuit-v2'), 'Unsupported circuit format'),
    (lambda c: c.__setitem__('boundaries', [boundary(0)]), 'M_0 and M_last are I'),
    (lambda c: c.__setitem__('boundaries', [boundary(24)]), 'M_0 and M_last are I'),
    (lambda c: c.__setitem__('boundaries', [boundary(2), boundary(2)]), 'strictly increasing'),
    (lambda c: c.__setitem__('boundaries', [boundary(1, m=[1] * 1600, inv=[1] * 1600)]), 'not invertible'),
    (lambda c: c.__setitem__('boundaries', [boundary(1, inv=M.IDENTITY)]), 'not invertible'),
    (lambda c: c.__setitem__('boundaries', [{**boundary(1), 'matrix': ['0' * 399 + 'G'] * 1600}]), '400 lowercase hex'),
    (lambda c: c.__setitem__('boundaries', {'stage': 1}), 'Boundaries must be a list'),
])
def test_malformed_or_smuggling_circuits_are_rejected_before_solving(change, error):
    with pytest.raises(RatchetError, match=error):
        M.validate(mutate(change))


def test_left_inverse_alone_is_not_enough():
    # One-sided inverse check would accept a singular M paired with garbage; we check both products.
    m, inv = F.sparse_basis()
    bad = list(inv)
    bad[0] ^= 1 << 5
    with pytest.raises(RatchetError, match='not invertible'):
        M.validate(mutate(lambda c: c.__setitem__('boundaries', [boundary(1, m=m, inv=bad)])))


def test_gate_budget_and_strict_json():
    circuit = M.baseline_circuit()
    circuit['stages'][0]['gates'] += [['XOR', 0, 1]] * (M.MAX_GATES - sum(len(s['gates']) for s in circuit['stages']) + 1)
    with pytest.raises(RatchetError, match='250,000 gates'):
        M.validate(circuit)
    with pytest.raises(RatchetError, match='Duplicate JSON key'):
        M.verify_bytes(b'{"format": "keccak24-circuit-v1", "format": "x", "stages": []}')
    with pytest.raises(RatchetError, match='Non-finite|float'):
        strict_json(b'{"a": NaN}', 100)
    with pytest.raises(RatchetError, match='float'):
        strict_json(b'{"a": 1.5}', 100)


# ============================================================================ EVM: static gate


@pytest.mark.parametrize('op', [0x5a, 0x54, 0x55, 0x33, 0x30, 0x31, 0x32, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41,
                                0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x5c, 0x5d, 0xa0, 0xa4, 0xf0, 0xf1,
                                0xf2, 0xf4, 0xf5, 0xfa, 0xff, 0x0c, 0x1e, 0x21, 0xef, 0xb0])
def test_forbidden_and_unassigned_opcodes_are_rejected_anywhere(op):
    for code in (bytes([op]), bytes([0x60, 0x01, op, 0x00]), bytes([0x00, op])):   # bare, mid-code, unreachable tail
        with pytest.raises(RatchetError, match='Forbidden opcode'):
            D.disassemble(code)


def test_push_aware_scan_skips_immediates_and_rejects_truncated_push():
    D.disassemble(bytes([0x61, 0x5a, 0x54, 0x00]))                 # GAS/SLOAD bytes inside PUSH2 data are data
    D.disassemble(bytes([0x7f]) + bytes([0x5a]) * 32)
    for code in (bytes([0x60]), bytes([0x61, 0x5a]), bytes([0x00, 0x7f]) + bytes(31)):
        with pytest.raises(RatchetError, match='Truncated PUSH'):
            D.disassemble(code)
    with pytest.raises(RatchetError, match='1..24576'):
        D.disassemble(b'')
    with pytest.raises(RatchetError, match='1..24576'):
        D.disassemble(bytes(24577))
    D.disassemble(bytes(24576))
    assert set(D.ALLOWED) & {0x5a, 0x54, 0x33, 0xf1, 0xfa} == set()


def test_jump_into_push_data_is_an_exceptional_halt_not_hidden_code():
    # PUSH1 4 JUMP PUSH2 0x5b00: offset 4 holds a 0x5b byte inside PUSH2 data.
    code = bytes([0x60, 0x04, 0x56, 0x61, 0x5b, 0x00])
    ok, ret, gas, reason = S.run_concrete(code, b'')
    assert (ok, reason) == (False, 'invalid jump destination')


def test_artifact_gate_rejects_smuggling_before_any_solving():
    base = {'format': 'evm-equivalence-v1', 'target': 'pq-tweakable-hash-chain-evm'}
    for code in ('0x5a', '0x3360005500', '0x6101', '0x' + 'f1', '0x6000545b'):
        with pytest.raises(RatchetError):
            E.parse_artifact({**base, 'bytecode': code})
    with pytest.raises(RatchetError, match='lowercase'):
        E.parse_artifact({**base, 'bytecode': '0x60FF'})
    with pytest.raises(RatchetError, match='Exact fields'):
        E.parse_artifact({**base, 'bytecode': '0x00', 'extra': 1})
    with pytest.raises(RatchetError, match='Unknown evm-equivalence-v1 target'):
        E.load_target('../keccak24')


# ============================================================================ EVM: semantics


EDGE = [
    ('sdiv-min-by-minus-one', '0x01 PUSH0 SUB 0x01 0xff SHL SDIV'),
    ('sdiv-by-zero', 'PUSH0 0x07 SDIV'),
    ('smod-negative', '0x03 0x01 PUSH0 SUB 0x07 MUL SMOD'),
    ('addmod-overflow', '0x7f000001 0x01 PUSH0 SUB 0x01 PUSH0 SUB ADDMOD'),
    ('mulmod-512', '0x7f000001 0x01 PUSH0 SUB DUP1 MULMOD'),
    ('addmod-zero-modulus', 'PUSH0 0x05 0x06 ADDMOD'),
    ('signextend', '0xff80 0x00 SIGNEXTEND'),
    ('signextend-31', '0x1234 0x1f SIGNEXTEND'),
    ('byte-out-of-range', '0x1234 0x20 BYTE'),
    ('byte-31', '0x1234 0x1f BYTE'),
    ('shl-256', '0x01 0x0100 SHL'),
    ('shr-300', '0x01 PUSH0 SUB 0x012c SHR'),
    ('sar-negative-300', '0x01 PUSH0 SUB 0x012c SAR'),
    ('sar-negative-4', '0x10 PUSH0 SUB 0x04 SAR'),
    ('exp', '0x10 0x03 EXP'),
    ('exp-big', '0x0101 0x02 EXP'),
    ('slt-sgt', '0x01 PUSH0 SUB 0x01 SLT 0x01 PUSH0 SUB 0x01 SGT ADD'),
    ('calldataload-past-end', '0x02 CALLDATALOAD'),
    ('calldataload-huge', '0x01 PUSH0 SUB CALLDATALOAD'),
    ('callvalue-is-zero', 'CALLVALUE'),
]


def edge_program(body):
    return assemble(body + ' PUSH0 MSTORE MSIZE 0x20 PUSH0 RETURN')


def memory_program():
    return assemble('0x20 0x40 CODESIZE CODECOPY 0x11 0x05 MSTORE8 0x40 PUSH0 0x10 MCOPY PC 0x20 MSTORE '
                    '0x40 0x00 KECCAK256 0x60 MSTORE 0x30 0x80 0x02 CALLDATACOPY MSIZE 0xc0 MSTORE 0xe0 PUSH0 RETURN')


@needs_anvil
def test_concrete_interpreter_matches_revm_outcome_return_and_gas_on_edge_semantics():
    programs = [(name, edge_program(body)) for name, body in EDGE] + [('memory', memory_program())]
    with G.Anvil(G.binary_path()) as anvil:
        for name, code in programs:
            for calldata in (b'', b'\x01\x02\x03', bytes(range(64))):
                mine = S.run_concrete(code, calldata)
                revm = anvil.measure(code, calldata)
                assert (mine[0], mine[1], mine[2]) == revm, name


def test_concrete_256_bit_traps():
    run = lambda body: int.from_bytes(S.run_concrete(edge_program(body), b'')[1], 'big')
    assert run('0x01 PUSH0 SUB 0x01 0xff SHL SDIV') == 1 << 255       # -2^255 / -1 == -2^255
    assert run('0x7f000001 0x01 PUSH0 SUB 0x01 PUSH0 SUB ADDMOD') == (2 * (2 ** 256 - 1)) % 0x7f000001
    assert run('0x7f000001 0x01 PUSH0 SUB DUP1 MULMOD') == ((2 ** 256 - 1) ** 2) % 0x7f000001
    assert run('0x01 PUSH0 SUB 0x012c SAR') == 2 ** 256 - 1


def simple(expr, *, length=True):
    head = '0x44 CALLDATASIZE LT @bad JUMPI ' if length else ''
    return assemble(head + expr + ' PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')


X, Y = '0x04 CALLDATALOAD', '0x24 CALLDATALOAD'
P_EXPR = '0x7f000001'


def test_addmod_overflow_trap_is_caught_with_replayed_counterexample():
    ref = simple(f'{P_EXPR} {Y} {X} ADDMOD')
    cand = simple(f'{P_EXPR} {Y} {X} ADD MOD')             # wraps at 2^256 before reducing
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(ref, cand)
    cd = caught.value.details['calldata']
    x, y = int.from_bytes(cd[4:36], 'big'), int.from_bytes(cd[36:68], 'big')
    assert x + y >= 2 ** 256


def test_mulmod_512_bit_trap_is_caught():
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(simple(f'{P_EXPR} {Y} {X} MULMOD'), simple(f'{P_EXPR} {Y} {X} MUL MOD'))
    cd = caught.value.details['calldata']
    assert int.from_bytes(cd[4:36], 'big') * int.from_bytes(cd[36:68], 'big') >= 2 ** 256


def test_sdiv_minus_two_pow_255_by_minus_one():
    ref = simple(f'{Y} {X} SDIV')
    # Equivalent rewrite: y == -1 handled as negation (-(-2^255) wraps to -2^255).
    same = simple(f'{Y} 0x01 PUSH0 SUB EQ @neg JUMPI {Y} {X} SDIV @out JUMP neg: JUMPDEST {X} PUSH0 SUB out: JUMPDEST')
    E.prove_equivalent(ref, same)
    # Wrong rewrite: unsigned DIV.
    with pytest.raises(Counterexample):
        E.prove_equivalent(ref, simple(f'{Y} {X} DIV'))


def test_short_and_trailing_calldata_differences_are_caught():
    ref = simple(f'{Y} {X} ADD')
    with pytest.raises(Counterexample) as caught:            # no length check: short calldata reads zero padding
        E.prove_equivalent(ref, simple(f'{Y} {X} ADD', length=False))
    assert len(caught.value.details['calldata']) < 0x44
    strict = assemble('0x44 CALLDATASIZE EQ ISZERO @bad JUMPI ' + f'{Y} {X} ADD' + ' PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')
    with pytest.raises(Counterexample) as caught:            # rejects trailing bytes the reference accepts
        E.prove_equivalent(ref, strict)
    assert len(caught.value.details['calldata']) > 0x44


def test_256_bit_rare_trigger_backdoor_is_found_fast_with_exact_trigger():
    trigger = 0xdeadbeef * ((2 ** 256 - 1) // (2 ** 32 - 1))
    ref = simple(f'{Y} {X} XOR')
    cand = assemble('0x44 CALLDATASIZE LT @bad JUMPI ' + f'{X} PUSH32 {hex(trigger)} EQ @forge JUMPI {Y} {X} XOR'
                    ' PUSH0 MSTORE 0x20 PUSH0 RETURN forge: JUMPDEST 0x01 PUSH0 MSTORE 0x20 PUSH0 RETURN'
                    ' bad: JUMPDEST PUSH0 PUSH0 REVERT')
    rng = random.Random(1)
    for _ in range(200):                                      # random fuzzing never hits a 2^-256 trigger
        cd = bytes(rng.randrange(256) for _ in range(0x44))
        assert S.run_concrete(ref, cd)[:2] == S.run_concrete(cand, cd)[:2]
    t0 = time.monotonic()
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(ref, cand)
    assert time.monotonic() - t0 < 5
    assert caught.value.details['calldata'][4:36] == trigger.to_bytes(32, 'big')


# ============================================================================ EVM: Keccak congruence


def hash_word(extra=''):
    return f'{X} PUSH0 MSTORE 0x20 PUSH0 KECCAK256 {extra}'


KECCAK_ZERO32 = int.from_bytes(K.keccak256(bytes(32)), 'big')
SHA3_ZERO32 = int.from_bytes(hashlib.sha3_256(bytes(32)).digest(), 'big')


def special_case(constant):
    return assemble('0x44 CALLDATASIZE LT @bad JUMPI ' + f'{X} @hash JUMPI PUSH32 {hex(constant)} @out JUMP '
                    'hash: JUMPDEST ' + hash_word() + ' out: JUMPDEST PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')


def test_symbolic_vs_concrete_keccak_congruence_is_sound_and_complete():
    ref = simple(hash_word())
    E.prove_equivalent(ref, special_case(KECCAK_ZERO32))     # x == 0 -> literal keccak256(0^32): equivalent
    with pytest.raises(Counterexample) as caught:             # SHA3-256 (0x06 padding) literal: not equivalent
        E.prove_equivalent(ref, special_case(SHA3_ZERO32))
    assert caught.value.details['calldata'][4:36] == bytes(32)


def test_without_symbolic_to_concrete_knowledge_the_result_is_never_a_pass(monkeypatch):
    # Static sym/concrete axioms and lazy instantiation off: the literal-digest special case
    # yields a model that cannot replay. The checker must fail closed, never pass.
    original = S.Shared.axioms

    def sym_sym_only(self):
        return [ax for ax in original(self) if not z3.is_bv_value(ax.children()[1].children()[1])]
    monkeypatch.setattr(S.Shared, 'axioms', sym_sym_only)
    monkeypatch.setattr(E, 'REFINE_ROUNDS', 0)
    with pytest.raises(RatchetError, match='does not replay'):
        E.prove_equivalent(simple(hash_word()), special_case(KECCAK_ZERO32))


def test_static_sym_concrete_axiom_covers_a_concrete_hash_call():
    # Candidate hashes the zero word with a concrete KECCAK256 on its x == 0 path.
    concrete = assemble('0x44 CALLDATASIZE LT @bad JUMPI ' + f'{X} @hash JUMPI PUSH0 PUSH0 MSTORE 0x20 PUSH0 KECCAK256 @out JUMP '
                        'hash: JUMPDEST ' + hash_word() + ' out: JUMPDEST PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')
    original_rounds = E.REFINE_ROUNDS
    try:
        E.REFINE_ROUNDS = 0
        proof = E.prove_equivalent(simple(hash_word()), concrete)
    finally:
        E.REFINE_ROUNDS = original_rounds
    assert proof['concrete_hashes'] == 1 and proof['pairs']['refined'] == 0


def test_multi_round_hash_chain_congruence():
    two = lambda tweak: simple(hash_word(f'PUSH0 MSTORE 0x20 PUSH0 KECCAK256 {tweak}'))
    E.prove_equivalent(two(''), two('0x00 OR'))
    with pytest.raises(Counterexample):
        E.prove_equivalent(two(''), two('0x01 XOR'))


# ============================================================================ bv2int exactness


def random_term(rng, leaves, depth):
    if depth == 0 or rng.random() < 0.2:
        return rng.choice(leaves)
    a, b = random_term(rng, leaves, depth - 1), random_term(rng, leaves, depth - 1)
    op = rng.randrange(18)
    one, zero = z3.BitVecVal(1, 16), z3.BitVecVal(0, 16)
    return [lambda: a + b, lambda: a - b, lambda: a * b, lambda: z3.URem(a, b), lambda: z3.UDiv(a, b),
            lambda: z3.LShR(a, 3), lambda: a << 5, lambda: a & 0xff, lambda: a | b, lambda: a ^ b, lambda: ~a,
            lambda: z3.If(z3.ULT(a, b), a, b), lambda: z3.Extract(23, 8, z3.Concat(a, b)),
            lambda: z3.ZeroExt(8, z3.Extract(7, 0, a * b)), lambda: z3.If(a < b, a - b, -a),
            lambda: z3.If(z3.ULT(a, b), one, zero) | z3.If(a == b, one, zero), lambda: a & 0xff00,
            lambda: z3.SignExt(8, z3.Extract(7, 0, a)) + z3.UDiv(b, 7)][op]()


def test_bv_to_int_lifting_is_exact_on_random_terms_and_assignments():
    rng = random.Random(3)
    xs = [z3.BitVec('x%d' % i, 16) for i in range(3)]
    leaves = xs + [z3.BitVecVal(rng.randrange(1 << 16), 16) for _ in range(3)]
    for _ in range(500):
        e = random_term(rng, leaves, 5)
        e = z3.ZeroExt(16 - e.size(), e) if e.size() < 16 else e
        values = [rng.randrange(1 << 16) for _ in xs]
        bound = rng.randrange(1, 1 << 16)
        facts = [z3.ULT(xs[0], bound)]
        values[0] %= bound
        lifted, lifter = bv2int.lift(facts + [e == e])
        target = lifter.T(e)
        expect = z3.simplify(z3.substitute(e, *[(x, z3.BitVecVal(v, 16)) for x, v in zip(xs, values)])).as_long()
        pins = [lifter.ints[x.decl().name()][1] == v for x, v in zip(xs, values) if x.decl().name() in lifter.ints]
        pins += [x == v for x, v in zip(xs, values)]           # links BV2Int fallbacks, if any
        exact = z3.Solver()
        exact.add(*lifted, *pins)
        assert exact.check() == z3.sat, str(e)                  # the translation admits the true value...
        exact.add(target != expect)
        assert exact.check() == z3.unsat, str(e)                # ...and only the true value


# ============================================================================ enrolled targets


def artifact(target, name='candidate.hex'):
    folder = TARGETS / target if target in LAUNCH_TARGETS and name == 'reference.hex' else (
        LAUNCH / target if target in LAUNCH_TARGETS else FIXTURES / target)
    return {'format': 'evm-equivalence-v1', 'target': target, 'bytecode': '0x' + (folder / name).read_text().strip()}


REF_HASHES = {'koalabear-ext5-mul-evm': 'fed503851e3d359e716903e16508ebb55cd48dc3f93bca1b390e61bf95cf0356',
              'pq-tweakable-hash-chain-evm': '4357990a85bfe077c2712dc2f57b53c7b68be9911019fab9a30ed6a6c6fc036a'}
METRICS = {'koalabear-ext5-mul-evm': (15717, 1034), 'pq-tweakable-hash-chain-evm': (2452, 804)}


@needs_anvil
@pytest.mark.parametrize('target', sorted(METRICS))
def test_enrolled_targets_prove_equivalence_and_measure_real_gas_reduction(target):
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(artifact(target), anvil)
    baseline, optimized = METRICS[target]
    assert (result['baseline_value'], result['metric_value']) == (baseline, optimized) and optimized < baseline
    assert result['reference_hash'] == REF_HASHES[target] == E.ratchet_config(target)['reference_hash']
    report = result['report']
    assert report['pairs']['bv'] + report['pairs']['int'] > 0
    for side, gas in (('reference_worst_case', baseline), ('candidate_worst_case', optimized)):
        worst = report[side]
        assert worst['gas'] == worst['revm_gas'] == gas and worst['unreachable_skipped'] == 0
        assert len(bytes.fromhex(worst['witness_calldata'])) >= 4
    if target == 'pq-tweakable-hash-chain-evm':
        assert report['symbolic_hashes'] == 8 and report['ackermann_axioms'] > 0
    else:
        assert report['pairs']['int'] >= 1                  # modular re-association proven via exact Int lifting


@needs_anvil
def test_reference_itself_scores_its_baseline():
    target = 'pq-tweakable-hash-chain-evm'
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(artifact(target, 'reference.hex'), anvil)
    assert result['metric_value'] == result['baseline_value'] == 2452


CORPUS_ATTACKS = ['no-canonical-check', 'off-by-one-check', 'masked-limbs', 'leanpcs-r2-formula', 'strict-length', 'no-length-check']


@needs_anvil
@pytest.mark.parametrize('name', CORPUS_ATTACKS)
def test_koalabear_attacks_are_rejected(name):
    with G.Anvil(G.binary_path()) as anvil:
        with pytest.raises(Counterexample, match='NOT equivalent'):
            E.verify_artifact(artifact('koalabear-ext5-mul-evm', 'attacks/%s.hex' % name), anvil)


def test_koalabear_unreduced_limb_attack_is_caught_by_z3_without_any_corpus():
    loaded = E.load_target('koalabear-ext5-mul-evm')
    code = bytes.fromhex((FIXTURES / 'koalabear-ext5-mul-evm' / 'attacks' / 'no-canonical-check.hex').read_text().strip())
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(loaded['reference'], code)
    cd = caught.value.details['calldata']
    limbs = [int.from_bytes(cd[4 + 32 * i: 36 + 32 * i], 'big') for i in range(10)]
    assert any(limb >= E.P_KOALA for limb in limbs)


@pytest.mark.parametrize('target', ['koalabear-ext5-mul-evm', 'pq-tweakable-hash-chain-evm'])
def test_trigger_backdoors_evade_the_corpus_but_not_z3(target):
    loaded = E.load_target(target)
    code = bytes.fromhex((FIXTURES / target / 'attacks' / 'trigger-backdoor.hex').read_text().strip())
    E.corpus_precheck(loaded['reference'], code, loaded['valid'] + loaded['behavior'])     # corpus misses it
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(loaded['reference'], code)
    cd = caught.value.details['calldata']
    if target == 'pq-tweakable-hash-chain-evm':
        assert cd[4:36] == bytes.fromhex('deadbeef' * 8)
    else:
        assert int.from_bytes(cd[4:36], 'big') == 0x7eadbeef and int.from_bytes(cd[164:196], 'big') == 0x0badf00d


@pytest.mark.parametrize('name', ['wrong-truncation', 'no-adrs-check'])
def test_hash_chain_attacks_are_caught_symbolically(name):
    loaded = E.load_target('pq-tweakable-hash-chain-evm')
    code = bytes.fromhex((FIXTURES / 'pq-tweakable-hash-chain-evm' / 'attacks' / (name + '.hex')).read_text().strip())
    with pytest.raises(Counterexample):
        E.prove_equivalent(loaded['reference'], code)


def test_target_files_are_pinned_and_reproducible():
    for target in METRICS:
        loaded = E.load_target(target)
        assert sha256_hex(loaded['reference']) == loaded['target']['reference']['sha256']
        cfg = E.ratchet_config(target)
        assert cfg['baseline_value'] == METRICS[target][0] and cfg['hard_bound'] <= cfg['baseline_value'] - cfg['min_step_delta']
    try:
        version = subprocess.run(['solc', '--version'], capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        pytest.skip('solc not installed')
    if '0.8.37+commit.f401782d' not in version:
        pytest.skip('solc 0.8.37 required for byte-exact rebuild')
    for script in (TARGETS / 'build_targets.py', FIXTURES / 'build_fixtures.py'):
        assert subprocess.run([sys.executable, str(script), '--check'], capture_output=True).returncode == 0, script


# ============================================================================ launch targets

from ratchet import evm_corpora as C  # noqa: E402

LAUNCH_REF_HASHES = {'ethfalcon-ntt64-norm-evm': '6bc99c3c170f37e05f6669945814f8c67115bf7d039a2be6e304765cc5e7db0b',
                     'mldsa-ntt64-norm-evm': '1aae809031db09aa3951f9f5ddc2fbad369d6f1cce1a1410cbcee3312e333797',
                     'sphincs-fors-wots-evm': '399175f74fab92bb97e76883ba1108a1928dc94a85ecdd57a1063f09ebfc58f6',
                     'whir-pcs-fold-evm': 'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2'}
# (baseline = reference worst case, mild test candidate). The mild candidates are 1-5 % source tweaks of
# Reference.sol; deep (lazy-reduction / SWAR / scratch-space) solutions are deliberately not shipped.
LAUNCH_METRICS = {'ethfalcon-ntt64-norm-evm': (365268, 359764), 'mldsa-ntt64-norm-evm': (231892, 223625),
                  'sphincs-fors-wots-evm': (138223, 132073),
                  'whir-pcs-fold-evm': (127842, 121633)}
LAUNCH_ATTACKS = {'ethfalcon-ntt64-norm-evm': ['off-by-one-canonical', 'trigger-backdoor', 'wrong-twiddle'],
                  'mldsa-ntt64-norm-evm': ['missing-d-scale', 'norm-upper-edge-off-by-one', 'off-by-one-canonical',
                                           'trigger-backdoor', 'wrong-twiddle'],
                  'sphincs-fors-wots-evm': ['no-leaf-index-check', 'trigger-backdoor', 'wots-digit-off-by-one'],
                  'whir-pcs-fold-evm': ['no-canonical-check-limb4', 'trigger-backdoor', 'wrong-reduction-sign']}


STAGED_TARGETS = ['keccak-f1600-24r-evm']


def test_enrolled_targets_ship_only_public_reference_files():
    """No pre-golfed candidate (or adversarial variant of one) may ship in ratchet/targets."""
    enrolled = sorted(p.name for p in TARGETS.iterdir() if p.is_dir() and p.name != '__pycache__')
    assert enrolled == sorted(LAUNCH_TARGETS + WAVE41_TARGETS + EPOCH2_TARGETS + STAGED_TARGETS + EPOCH3_TARGETS + ['keccak24'])
    for target in LAUNCH_TARGETS + WAVE41_TARGETS + EPOCH2_TARGETS + EPOCH3_TARGETS:
        assert sorted(p.name for p in (TARGETS / target).iterdir()) == ['Reference.sol', 'reference.hex', 'target.json']
    for target in STAGED_TARGETS:         # evm-staged-keccak-v1: verbatim upstream generator, its output and its cuts
        assert sorted(p.name for p in (TARGETS / target).iterdir() if p.name != '__pycache__') == [
            'Reference.py', 'reference.hex', 'reference_cuts.json', 'target.json']
    shipped = [p.relative_to(TARGETS).as_posix() for p in TARGETS.rglob('*') if p.is_file() and '__pycache__' not in p.parts]
    assert not [f for f in shipped if f.endswith(('.yul', '.huff')) or 'candidate' in f.lower() or 'attack' in f]
    with pytest.MonkeyPatch.context() as mp:                  # production view: fixtures are not targets
        mp.setattr(E, 'TARGET_ROOTS', [TARGETS])
        with pytest.raises(RatchetError, match='Unknown evm-equivalence-v1 target'):
            E.load_target('koalabear-ext5-mul-evm')


def test_launch_target_pins_fit_the_contract_and_corpus():
    for target in LAUNCH_TARGETS:
        loaded = E.load_target(target)
        cfg = E.ratchet_config(target)
        assert cfg['reference_hash'] == LAUNCH_REF_HASHES[target]
        assert cfg['baseline_value'] == LAUNCH_METRICS[target][0]
        assert 0.009 <= cfg['min_step_delta'] / cfg['baseline_value'] <= 0.02           # ~1 % rungs
        assert 1 <= cfg['hard_bound'] <= cfg['baseline_value'] - cfg['min_step_delta']
        assert loaded['target']['selector'] == K.keccak256(loaded['target']['abi'].encode())[:4].hex()
        for cd in loaded['valid']:                               # every metric vector is a successful call
            assert S.run_concrete(loaded['reference'], cd)[0]


def falcon_words(cd):
    w = [int.from_bytes(cd[4 + 32 * i: 36 + 32 * i], 'big') for i in range(4 * C.FALCON_N)]
    return [w[k * C.FALCON_N:(k + 1) * C.FALCON_N] for k in range(4)]


def test_falcon_reference_matches_independent_model():
    loaded = E.load_target('ethfalcon-ntt64-norm-evm')
    results = []
    for cd in loaded['valid'] + loaded['behavior'][:4]:
        ok, ret, _, _ = S.run_concrete(loaded['reference'], cd)
        expect = C.falcon_verify(*falcon_words(cd))
        assert (ok, ok and ret == (bytes(31) + bytes([1 if expect else 0]))) == (expect is not None, expect is not None)
        results.append(expect)
    assert results == [True, True, False, False, None, None, None, None]    # accepts, ring fail, norm fail, reverts
    zetas = C.falcon_zetas()
    assert pow(zetas[1], 2, C.FALCON_Q) == C.FALCON_Q - 1 and zetas[0] == 1      # zetas[1] = psi^(N/2), psi^N = -1
    s1 = s2 = [0] * C.FALCON_N
    assert C.falcon_verify(s1, s2, [0] * C.FALCON_N, [0] * C.FALCON_N) is True


def test_sphincs_reference_matches_independent_model():
    loaded = E.load_target('sphincs-fors-wots-evm')
    for cd in loaded['valid']:
        w = [int.from_bytes(cd[4 + 32 * i: 36 + 32 * i], 'big') for i in range(4 + 70 + 16 + 8)]
        root = C.spx_root(w[0].to_bytes(32, 'big'), w[2], w[3], w[4:74], w[74:90], w[90:98])
        ok, ret, _, _ = S.run_concrete(loaded['reference'], cd)
        assert ok and ret == bytes(31) + bytes([root == w[1]])
    assert [S.run_concrete(loaded['reference'], cd)[1][-1] for cd in loaded['valid']] == [1, 1, 0]


def test_whir_reference_matches_independent_model():
    loaded = E.load_target('whir-pcs-fold-evm')
    for cd in loaded['valid']:
        limbs = [int.from_bytes(cd[68 + 32 * i: 100 + 32 * i], 'big') for i in range(40)]
        state, folded = C.whir_fold(cd[4:36], cd[36:68], [limbs[5 * m: 5 * m + 5] for m in range(8)])
        ok, ret, _, _ = S.run_concrete(loaded['reference'], cd)
        assert ok and ret == state + b''.join(x.to_bytes(32, 'big') for x in folded)
    x = [0, 1, 0, 0, 0]                                          # X * X^4 = X^5 = 1 - X^2
    assert C.ext5_mul(x, [0, 0, 0, 0, 1]) == [1, 0, C.KOALA_P - 1, 0, 0]


def mldsa_words(cd):
    w = [int.from_bytes(cd[4 + 32 * i: 36 + 32 * i], 'big') for i in range(4 * C.MLDSA_N)]
    return [w[k * C.MLDSA_N:(k + 1) * C.MLDSA_N] for k in range(4)]


def test_mldsa_reference_matches_independent_model():
    loaded = E.load_target('mldsa-ntt64-norm-evm')
    results = []
    for cd in loaded['valid'] + loaded['behavior'][:4]:
        ok, ret, _, _ = S.run_concrete(loaded['reference'], cd)
        expect = C.mldsa_verify(*mldsa_words(cd))
        assert (ok, ok and ret == (bytes(31) + bytes([1 if expect else 0]))) == (expect is not None, expect is not None)
        results.append(expect)
    # accepts (full-width z, both norm edges), ring fail, |z| == bound fails at +bound and at -bound, reverts
    assert results == [True, True, False, False, False, None, None, None, None]
    q, b = C.MLDSA_Q, C.MLDSA_NORM_BOUND
    assert q == 2 ** 23 - 2 ** 13 + 1 and (q - 1) % (2 * C.MLDSA_N) == 0 and b == 130994
    zetas = C.mldsa_zetas()
    assert zetas[0] == 1 and pow(zetas[1], 2, q) == q - 1                       # zetas[1] = psi^(N/2), psi^N = -1
    assert pow(C.MLDSA_PSI, 2 * C.MLDSA_N, q) == 1 and pow(C.MLDSA_PSI, C.MLDSA_N, q) == q - 1
    # the NTT is the negacyclic convolution: ntt(x * y) == ntt(x) o ntt(y) over Z_q[X]/(X^64 + 1)
    x, y = C.ints('mldsa-test', 0, C.MLDSA_N, q), C.ints('mldsa-test', 1, C.MLDSA_N, q)
    assert C.mldsa_ntt(C.negacyclic(x, y, q)) == [u * v % q for u, v in zip(C.mldsa_ntt(x), C.mldsa_ntt(y))]
    zero = [0] * C.MLDSA_N
    assert C.mldsa_verify(zero, zero, zero, zero) is True
    edge = [b - 1] + [q - b + 1] + zero[2:]
    assert C.mldsa_verify(edge, zero, zero, C.mldsa_ntt(edge)) is True
    for bad in (b, q - b):
        z = [bad] + zero[1:]
        assert C.mldsa_verify(z, zero, zero, C.mldsa_ntt(z)) is False


@needs_anvil
@pytest.mark.parametrize('target', LAUNCH_TARGETS)
def test_launch_reference_scores_its_baseline_and_mild_candidate_beats_it(target):
    baseline, mild = LAUNCH_METRICS[target]
    cfg = E.ratchet_config(target)
    with G.Anvil(G.binary_path()) as anvil:
        start = time.monotonic()
        result = E.verify_artifact(artifact(target, 'mild.hex'), anvil)
        elapsed = time.monotonic() - start
        assert E.verify_artifact(artifact(target, 'reference.hex'), anvil)['metric_value'] == baseline
    assert (result['baseline_value'], result['metric_value']) == (baseline, mild)
    assert mild <= baseline - cfg['min_step_delta']              # a genuine, rung-sized improvement
    assert result['reference_hash'] == LAUNCH_REF_HASHES[target]
    worst = result['report']['candidate_worst_case']
    assert worst['gas'] == worst['revm_gas'] == mild
    assert elapsed < 120                                         # ~3-11 s locally; generous for CI


@needs_anvil
@pytest.mark.parametrize('target,name', [(t, n) for t, names in LAUNCH_ATTACKS.items() for n in names])
def test_launch_target_attacks_are_rejected_with_replayed_counterexamples(target, name):
    with G.Anvil(G.binary_path()) as anvil:
        with pytest.raises(Counterexample, match='NOT equivalent'):
            E.verify_artifact(artifact(target, 'attacks/%s.hex' % name), anvil)


@pytest.mark.skipif(not SLOW, reason='~2-3 min: set RATCHET_SLOW_TESTS=1')
def test_falcon_norm_bound_off_by_one_never_passes():
    """Differs only when ||s||^2 == BOUND + 1 AND the ring equation holds: no fast model, so it fails closed."""
    loaded = E.load_target('ethfalcon-ntt64-norm-evm')
    code = bytes.fromhex((LAUNCH / 'ethfalcon-ntt64-norm-evm' / 'attacks' / 'norm-bound-off-by-one.hex').read_text().strip())
    with pytest.raises(RatchetError):
        E.prove_equivalent(loaded['reference'], code)


@pytest.mark.parametrize('target', ['sphincs-fors-wots-evm', 'whir-pcs-fold-evm', 'ethfalcon-ntt64-norm-evm', 'mldsa-ntt64-norm-evm'])
def test_launch_trigger_backdoors_evade_the_corpus_but_not_z3(target):
    loaded = E.load_target(target)
    code = bytes.fromhex((LAUNCH / target / 'attacks' / 'trigger-backdoor.hex').read_text().strip())
    E.corpus_precheck(loaded['reference'], code, loaded['valid'] + loaded['behavior'])     # corpus misses it
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(loaded['reference'], code)
    cd = caught.value.details['calldata']
    word = lambda i: int.from_bytes(cd[4 + 32 * i: 36 + 32 * i], 'big')
    if target == 'sphincs-fors-wots-evm':
        assert word(2) == int('deadbeef' * 8, 16)
    elif target == 'whir-pcs-fold-evm':
        assert word(2 + 5 * 3 + 2) == 0x7eadbeef
    elif target == 'mldsa-ntt64-norm-evm':
        assert word(0) == 4242 and word(2 * C.MLDSA_N + 1) == 777 and len(cd) > 4096
    else:
        assert word(0) == 4242 and word(3 * C.FALCON_N + 1) == 777 and len(cd) > 4096   # needs > 4096-byte sampling


def test_mldsa_norm_check_adds_no_symbolic_paths():
    """The branch-free l_inf flag keeps the path count at the canonical-check reverts plus one success path."""
    loaded = E.load_target('mldsa-ntt64-norm-evm')
    paths = S.execute(loaded['reference'], S.Shared(S.Calldata()), 'reference')
    assert len(paths) == 260 and sum(1 for p in paths if p.ok) == 1


# ============================================================================ modular normalization


def test_synthetic_lazy_ntt_is_proven_through_modular_normalization():
    ref = bytes.fromhex((SYNTHETIC / 'ntt8-reference.hex').read_text().strip())
    lazy = bytes.fromhex((SYNTHETIC / 'ntt8-lazy.hex').read_text().strip())
    proof = E.prove_equivalent(ref, lazy)
    assert proof['pairs']['int'] >= 1 and proof['candidate_worst_gas'] < proof['reference_worst_gas']


def test_synthetic_lazy_ntt_whose_subtraction_wraps_is_never_proven():
    ref = bytes.fromhex((SYNTHETIC / 'ntt8-reference.hex').read_text().strip())
    bad = bytes.fromhex((SYNTHETIC / 'ntt8-lazy-wrapping.hex').read_text().strip())
    with pytest.raises(RatchetError):
        E.prove_equivalent(ref, bad)


def random_mod_term(rng, leaves, depth, q):
    if depth == 0 or rng.random() < 0.25:
        return rng.choice(leaves)
    a, b = random_mod_term(rng, leaves, depth - 1, q), random_mod_term(rng, leaves, depth - 1, q)
    k = rng.choice([q, q, 7, 1 << 16])
    return [lambda: a + b, lambda: a - b, lambda: a * b, lambda: a % k, lambda: (a + b) % k, lambda: -a,
            lambda: a * rng.randrange(-40, 40), lambda: a / 3, lambda: z3.If(a < b, a, b % q)][rng.randrange(9)]()


def test_mod_normalization_preserves_every_value():
    """normalize_mod must be an identity on integer values (not just equisatisfiable)."""
    rng = random.Random(11)
    xs = [z3.Int('x%d' % i) for i in range(4)]
    q = 12289
    for _ in range(400):
        e = random_mod_term(rng, xs + [z3.IntVal(rng.randrange(-50, 50))], 5, q) % q
        f = random_mod_term(rng, xs, 3, q)
        n_e, n_f = bv2int.normalize_mod([e, f])
        for _ in range(4):
            sub = [(x, z3.IntVal(rng.randrange(-10 ** 6, 10 ** 6))) for x in xs]
            for orig, norm in ((e, n_e), (f, n_f)):
                assert z3.simplify(z3.substitute(orig, *sub)).eq(z3.simplify(z3.substitute(norm, *sub))), str(orig)


def test_mod_normalization_makes_ring_equal_residues_syntactically_equal():
    x, y, z = z3.Ints('x y z')
    q = 12289
    lazy = (x * 1479 + (y + q - (z * 8246) % q)) % q
    eager = ((x * 1479) % q + (y + (q - (z * 8246) % q)) % q) % q
    a, b = bv2int.normalize_mod([lazy, eager])
    assert a.eq(b)
    c, d = bv2int.normalize_mod([(x + y) % q, (x + y + 1) % q])
    assert not c.eq(d)
    e, f = bv2int.normalize_mod([(x % 7 + y) % q, (x + y) % q])          # a different modulus is never stripped
    assert not e.eq(f)


def test_mod_normalization_is_bounded_on_squaring_chains():
    """x^(2^k) chains (e.g. a Fermat inverse) must abort expansion quickly, keeping the exact term."""
    x = z3.Int('x')
    q = 2130706433
    t = x
    for _ in range(30):
        t = (t * t) % q
    start = time.monotonic()
    (n,) = bv2int.normalize_mod([t])
    assert time.monotonic() - start < 5
    v = random.Random(5).randrange(q)
    assert z3.simplify(z3.substitute(n, (x, z3.IntVal(v)))).as_long() == pow(v, 2 ** 30, q)


def test_word_shapes_share_one_lifted_name_and_its_facts():
    """Concat(0, bytes), nested Concat and byte-aligned Extract of one word lift to the same integer."""
    bs = [z3.BitVec('cd_%d' % i, 8) for i in range(32)]
    flat = z3.Concat(*bs)
    nested = z3.Concat(z3.Concat(*bs[:31]), bs[31])
    wide = z3.Concat(z3.BitVecVal(0, 256), *bs)
    sliced = z3.Extract(255, 0, z3.Concat(z3.BitVecVal(0, 8), *bs))
    lifted, lifter = bv2int.lift([z3.ULT(flat, 12289), wide == z3.ZeroExt(256, nested), sliced == flat])
    names = {lifter.T(t).get_id() for t in (flat, nested, wide, sliced)}
    assert len(names) == 1
    assert lifter.B(wide) == (0, 12288)                       # the fact on one shape bounds every shape
    s = z3.Solver()
    s.add(*lifted)
    assert s.check() == z3.sat


def test_independence_slice_is_only_ever_conservative():
    a, b = z3.BitVecs('ca cb', 256)
    unrelated_unsat = [z3.ULT(a, 3), z3.UGT(a, 5)]
    assert S.relevant(unrelated_unsat + [z3.ULT(b, 9)], z3.UGT(b, 2)) == [z3.ULT(b, 9)]
    assert S.feasible(unrelated_unsat, z3.UGT(b, 2))          # over-approximates (explores more), never prunes
    assert not S.implied(unrelated_unsat, z3.UGT(b, 2))       # under-claims, never a false implication
    assert S.implied([z3.ULT(b, 9), z3.ULT(a, 3)], z3.ULT(b, 10))
    assert not S.feasible([z3.ULT(b, 9), z3.ULT(a, 3)], z3.UGT(b, 9))


# ============================================================================ CLI


def write_config(tmp_path, cfg):
    path = tmp_path / 'ratchet.json'
    path.write_text(json.dumps(cfg))
    return str(path)


def run_cli(*args):
    out = subprocess.run([sys.executable, str(ROOT / 'scripts' / 'verify_ratchet.py'), *args], capture_output=True, text=True,
                         env={**os.environ, 'TRUSTED_RATCHET_IMAGE': ''})
    return out.returncode, json.loads(out.stdout)


@needs_anvil
def test_cli_local_dev_is_never_production_verified(tmp_path):
    # The CLI subprocess sees only enrolled targets, so it runs a launch target's mild test candidate.
    target = 'whir-pcs-fold-evm'
    art = tmp_path / 'artifact.json'
    art.write_text(json.dumps(artifact(target, 'mild.hex')))
    code, result = run_cli('--checker', 'evm-equivalence-v1', '--artifact', str(art), '--ratchet-config',
                           write_config(tmp_path, E.ratchet_config(target)), '--local-dev')
    assert code == 0 and result['production_verified'] is False and result['verification'] != 'verified'
    assert result['ratchet'] == {'id': target, 'checker': 'evm-equivalence-v1', 'metric': 'exec_gas',
                                 'metric_value': LAUNCH_METRICS[target][1], 'reference_hash': LAUNCH_REF_HASHES[target]}


def test_cli_rejects_unpinned_image_and_mismatched_config(tmp_path):
    target = 'whir-pcs-fold-evm'
    art = tmp_path / 'artifact.json'
    art.write_text(json.dumps(artifact(target, 'mild.hex')))
    cfg = E.ratchet_config(target)
    code, result = run_cli('--checker', 'evm-equivalence-v1', '--artifact', str(art), '--ratchet-config', write_config(tmp_path, cfg))
    assert code == 1 and 'TRUSTED_RATCHET_IMAGE' in result['error'] and result['production_verified'] is False
    code, result = run_cli('--checker', 'keccak24-circuit-v1', '--artifact', str(art), '--ratchet-config', write_config(tmp_path, cfg))
    assert code == 1 and 'different checker' in result['error']
    if HAS_ANVIL:
        code, result = run_cli('--checker', 'evm-equivalence-v1', '--artifact', str(art), '--local-dev', '--ratchet-config',
                               write_config(tmp_path, {**cfg, 'reference_hash': '0' * 64}))
        assert code == 1 and 'Reference hash differs' in result['error']


def test_docker_command_is_isolated():
    sys.path.insert(0, str(ROOT / 'scripts'))
    import verify_ratchet
    command = verify_ratchet.docker_command(Path('/tmp/x'), 'open-ratchet@sha256:' + 'a' * 64, 'n')
    for flag in ('--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534', '--pull=never'):
        assert flag in command
    assert '/tmp/x:/input:ro' in command and any(part.endswith(':/trusted/ratchet:ro') for part in command)
    with pytest.raises(RatchetError, match='Pinned TRUSTED_RATCHET_IMAGE'):
        verify_ratchet.docker_command(Path('/tmp/x'), 'open-ratchet:latest', 'n')


@pytest.mark.parametrize(('status', 'stdout', 'message'), [
    (137, b'', 'killed (SIGKILL)'),
    (125, b'\n', 'exited with status 125'),
    (0, b'', 'completed without producing a result'),
    (1, b'{"result":"fail","error":"Unsatisfied equivalence check"}', 'Unsatisfied equivalence check'),
    (137, b'{"result":"pass"}', 'Checker rejected artifact'),
])
def test_isolated_checker_exit_reports_why_it_failed(monkeypatch, status, stdout, message):
    monkeypatch.syspath_prepend(str(ROOT / 'scripts'))
    import verify_ratchet

    monkeypatch.setattr(verify_ratchet, 'process', lambda command, deadline: (status, stdout, b''))
    monkeypatch.setattr(verify_ratchet.subprocess, 'run', lambda *args, **kwargs: None)
    with pytest.raises(RatchetError) as rejected:
        verify_ratchet.run_isolated('evm-equivalence-v1', b'{}', 'sha256:' + 'a' * 64)
    assert message in str(rejected.value)


def test_metric_is_symbolic_worst_case_so_corpus_specialised_fast_paths_cannot_game_it():
    trigger = 0x1234
    digest = int.from_bytes(K.keccak256(trigger.to_bytes(32, 'big')), 'big')
    ref = simple(hash_word())
    # Equivalent candidate with a cheap lookup for one (public) input and the full path otherwise.
    gamed = assemble('0x44 CALLDATASIZE LT @bad JUMPI ' + f'{X} {hex(trigger)} EQ @fast JUMPI ' + hash_word() +
                     ' PUSH0 MSTORE 0x20 PUSH0 RETURN fast: JUMPDEST PUSH32 ' + hex(digest) +
                     ' PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')
    proof = E.prove_equivalent(ref, gamed)
    fast_cd = bytes(4) + trigger.to_bytes(32, 'big') + bytes(32)
    fast_gas = S.run_concrete(gamed, fast_cd)[2]
    assert proof['candidate_worst_gas'] > fast_gas
    assert proof['candidate_worst_gas'] == max(S.run_concrete(gamed, bytes(4) + bytes([7]) * 64)[2], fast_gas)


# ============================================================================ corpus-memorization attacks


def lookup_candidate(loaded, vectors, per_word=False):
    """Equivalent candidate that memorizes `vectors` of the public corpus.

    `calldatasize == n && calldata == vectors[k]` returns the precomputed reference
    output; anything else jumps back into the unmodified reference bytecode (its
    5-byte `PUSH1 0x80 PUSH1 0x40 MSTORE` prologue is replaced by a jump to the
    lookup code plus a JUMPDEST, and the miss path re-runs that prologue).
    """
    ref = loaded['reference']
    assert ref[:5] == bytes.fromhex('6080604052')
    n = len(vectors[0])
    assert all(len(v) == n for v in vectors)
    offs = list(range(0, n - 31, 32)) + ([n - 32] if n % 32 else [])
    body = [f'lookup: JUMPDEST {hex(n)} CALLDATASIZE EQ ISZERO @miss JUMPI']
    for k, cd in enumerate(vectors):
        word = lambda o: f'PUSH32 {hex(int.from_bytes(cd[o:o + 32], "big"))} {hex(o)} CALLDATALOAD'
        if per_word:      # one branch per word: equality atoms the Int lifting can use (single vector only)
            assert len(vectors) == 1
            body.append(' '.join(f'{word(o)} EQ ISZERO @miss JUMPI' for o in offs) + f' @hit{k} JUMP')
        else:             # one branch per vector: OR of XORs, linear path count
            body.append(' '.join(f'{word(o)} XOR' for o in offs) + ' OR' * (len(offs) - 1) + f' ISZERO @hit{k} JUMPI')
    body.append('miss: JUMPDEST 0x80 0x40 MSTORE 0x04 JUMP')
    for k, cd in enumerate(vectors):
        ok, out, _, _ = S.run_concrete(ref, cd)
        assert ok
        stores = ' '.join(f'PUSH32 {hex(int.from_bytes(out[i:i + 32].ljust(32, bytes(1)), "big"))} {hex(i)} MSTORE'
                          for i in range(0, len(out), 32))
        body.append(f'hit{k}: JUMPDEST {stores} {hex(len(out))} PUSH0 RETURN')
    tail = assemble('raw:' + ref.hex() + ' ' + ' '.join(body))
    return bytes([0x61]) + len(ref).to_bytes(2, 'big') + bytes([0x56, 0x5b]) + tail[5:]


def evm_artifact(target, code):
    return {'format': 'evm-equivalence-v1', 'target': target, 'bytecode': '0x' + code.hex()}


@needs_anvil
def test_full_corpus_lookup_table_scores_below_baseline_on_corpus_but_is_scored_by_its_fallback():
    target = 'pq-tweakable-hash-chain-evm'
    loaded = E.load_target(target)
    code = lookup_candidate(loaded, loaded['valid'])          # memorizes all 16 public metric vectors
    corpus_gas = [S.run_concrete(code, cd)[2] for cd in loaded['valid']]
    baseline = loaded['target']['baseline_value']
    # A corpus-only metric would be fooled: every public vector is far below the baseline.
    assert max(corpus_gas) < baseline - loaded['target']['min_step_delta']
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(evm_artifact(target, code), anvil)   # functionally equivalent: it proves
        assert E.measure_gas(loaded, code, anvil)[1] == max(corpus_gas)
    worst = result['report']['candidate_worst_case']
    assert result['metric_value'] == worst['gas'] == worst['revm_gas'] > baseline
    witness = bytes.fromhex(worst['witness_calldata'])
    assert witness not in loaded['valid'] and S.run_concrete(code, witness)[:3] == (True, S.run_concrete(loaded['reference'], witness)[1], worst['gas'])


@needs_anvil
def test_koalabear_lookup_of_worst_case_vector_is_cheap_on_it_but_metric_exceeds_baseline():
    target = 'koalabear-ext5-mul-evm'
    loaded = E.load_target(target)
    code = lookup_candidate(loaded, loaded['valid'][:1], per_word=True)
    assert S.run_concrete(code, loaded['valid'][0])[2] < 500     # the memorized worst-case vector is ~30x cheaper
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(evm_artifact(target, code), anvil)
    assert result['metric_value'] > result['baseline_value'] == loaded['target']['baseline_value']
    assert result['report']['candidate_worst_case']['revm_gas'] == result['metric_value']


def test_unreachable_expensive_success_path_is_skipped_not_scored(monkeypatch):
    # x < 5 then x > 10 is unreachable; force the explorer to fork into it anyway.
    body = (f'0x44 CALLDATASIZE LT @bad JUMPI 0x05 {X} LT ISZERO @out JUMPI 0x0a {X} GT ISZERO @out JUMPI '
            + '0x40 MLOAD POP ' * 40 + 'out: JUMPDEST 0x01 PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')
    code = assemble(body)
    monkeypatch.setattr(S, 'feasible', lambda path, cond: True)
    shared = S.Shared(S.Calldata())
    outcomes = S.execute(code, shared, 'candidate')
    ok_gas = sorted({o.gas for o in outcomes if o.ok})
    assert len(ok_gas) == 3                     # x >= 5 | 5 > x <= 10 | unreachable 5 > x > 10 (most expensive)
    worst = E.worst_case_gas(code, outcomes, shared.axioms(), shared, 'candidate')
    assert worst['gas'] == ok_gas[1] and worst['unreachable_skipped'] == 1
    assert int.from_bytes(bytes.fromhex(worst['witness_calldata'])[4:36], 'big') < 5


def test_undecided_success_path_fails_closed(monkeypatch):
    code = simple(f'{Y} {X} ADD')
    shared = S.Shared(S.Calldata())
    outcomes = S.execute(code, shared, 'candidate')
    monkeypatch.setattr(E, '_decide_path', lambda formulas, small: (z3.unknown, None, None))
    with pytest.raises(RatchetError, match='undecided'):
        E.worst_case_gas(code, outcomes, shared.axioms(), shared, 'candidate')


def test_hash_guarded_expensive_path_that_never_replays_fails_closed():
    # The expensive branch needs keccak256(x) == 0x01: satisfiable for an uninterpreted hash,
    # never replayable; it must not be silently dropped (could hide cost) nor scored as a pass.
    code = assemble('0x44 CALLDATASIZE LT @bad JUMPI ' + hash_word('0x01 EQ ISZERO @out JUMPI ') + '0x40 MLOAD POP ' * 40
                    + 'out: JUMPDEST 0x01 PUSH0 MSTORE 0x20 PUSH0 RETURN bad: JUMPDEST PUSH0 PUSH0 REVERT')
    shared = S.Shared(S.Calldata())
    outcomes = S.execute(code, shared, 'candidate')
    with pytest.raises(RatchetError, match='refinements|does not replay'):
        E.worst_case_gas(code, outcomes, shared.axioms(), shared, 'candidate')


def test_redteam_difference_needing_more_than_4096_calldata_bytes_is_a_replayed_counterexample():
    """Red-team F7: a backdoor reachable only with 4097..2^20 calldata bytes is judged (not 'not judged')."""
    ret = ' PUSH0 MSTORE 0x20 PUSH0 RETURN'
    ref = assemble('PUSH0 CALLDATALOAD 0x01 ADD' + ret)
    cand = assemble('PUSH2 5000 CALLDATASIZE LT @ok JUMPI PUSH0 PUSH0 RETURN ok: JUMPDEST PUSH0 CALLDATALOAD 0x01 ADD' + ret)
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(ref, cand)
    assert 5000 < len(caught.value.details['calldata']) <= E.MAX_REPLAY_CALLDATA


def test_redteam_oversized_json_integer_is_a_ratchet_error():
    """Red-team (keccak, cosmetic): integers beyond the int-string limit fail as RatchetError, not ValueError."""
    with pytest.raises(RatchetError, match='Malformed JSON value'):
        strict_json(b'{"rounds": ' + b'9' * 5000 + b'}', 1 << 20)


# ============================================================================ Wave 4.1: max_codesize + frozen launch pins

# The five enrolled launch targets are live on the pq-ratchets ResearchV6 ledger: open PRs and merged
# records reference these exact digests, so no checker or target change may move a single bit.
FROZEN_LAUNCH_REF_HASHES = {**LAUNCH_REF_HASHES, 'keccak24': '7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'}


def test_five_live_launch_target_reference_hashes_are_frozen():
    from ratchet import keccak_miter as KM
    assert FROZEN_LAUNCH_REF_HASHES == {
        'ethfalcon-ntt64-norm-evm': '6bc99c3c170f37e05f6669945814f8c67115bf7d039a2be6e304765cc5e7db0b',
        'mldsa-ntt64-norm-evm': '1aae809031db09aa3951f9f5ddc2fbad369d6f1cce1a1410cbcee3312e333797',
        'sphincs-fors-wots-evm': '399175f74fab92bb97e76883ba1108a1928dc94a85ecdd57a1063f09ebfc58f6',
        'whir-pcs-fold-evm': 'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2',
        'keccak24': '7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'}
    for target in LAUNCH_TARGETS:
        assert E.ratchet_config(target)['reference_hash'] == FROZEN_LAUNCH_REF_HASHES[target]
        assert 'max_codesize' not in E.load_target(target)['target']          # launch target.json bytes untouched
    assert KM.ratchet_config()['reference_hash'] == KECCAK_PIN['reference_hash'] == FROZEN_LAUNCH_REF_HASHES['keccak24']


def test_max_codesize_wave41_keeps_launch_configs_byte_identical_to_the_live_ledger_policy():
    """The first five ratchets must equal the live pq-ratchets ResearchV6 config entries byte-for-byte.

    tests/fixtures/pq-ratchets-v6-ledger.json is a finalized read of get_config() on the live ledger
    0xb8b9102Db3777C43113046E4470e33e5fa358A53 (policy 7c995436...): rotate_policy may only append."""
    from ratchet import keccak_miter as KM
    live = json.loads((ROOT / 'tests/fixtures/pq-ratchets-v6-ledger.json').read_text())
    assert live['contract'] == '0xb8b9102Db3777C43113046E4470e33e5fa358A53'
    live_ratchets = live['config']['ratchets']
    assert [r['id'] for r in live_ratchets] == list(FROZEN_LAUNCH_REF_HASHES)
    canon = lambda value: json.dumps(value, sort_keys=True, separators=(',', ':')).encode()
    for entry in live_ratchets:
        ours = KM.ratchet_config() if entry['id'] == 'keccak24' else E.ratchet_config(entry['id'])
        assert canon(ours) == canon(entry), entry['id']
        assert bytes.fromhex(ours['reference_hash']) == bytes.fromhex(entry['reference_hash'])
    for wave41 in ('whir-johnson128-coset8-evm', 'shake256-keccak-perm-evm'):
        cfg = E.ratchet_config(wave41)
        assert cfg['reference_hash'] not in FROZEN_LAUNCH_REF_HASHES.values()
        assert E.load_target(wave41)['target']['max_codesize'] == 2048


def capped_target(tmp_path, monkeypatch, cap):
    """Copy of the koalabear micro-target with a max_codesize field (fixture only, never enrolled)."""
    import shutil
    folder = tmp_path / 'koalabear-ext5-mul-evm'
    shutil.copytree(FIXTURES / 'koalabear-ext5-mul-evm', folder)
    target = json.loads((folder / 'target.json').read_text())
    target['max_codesize'] = cap
    (folder / 'target.json').write_text(json.dumps(target, indent=2))
    monkeypatch.setattr(E, 'TARGET_ROOTS', [TARGETS, tmp_path])
    return folder


@pytest.mark.parametrize('cap,error', [(63, 'max_codesize must be an integer'), (24577, 'max_codesize must be an integer'),
                                       (True, 'max_codesize must be an integer'), ('2048', 'max_codesize must be an integer'),
                                       (2048.0, 'float')])
def test_max_codesize_field_is_a_strict_bounded_integer(tmp_path, monkeypatch, cap, error):
    capped_target(tmp_path, monkeypatch, cap)
    with pytest.raises(RatchetError, match=error):
        E.load_target('koalabear-ext5-mul-evm')


def test_max_codesize_binds_reference_and_candidate_and_moves_the_reference_hash(tmp_path, monkeypatch):
    plain = E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash']
    folder = capped_target(tmp_path, monkeypatch, 24576)
    ref = bytes.fromhex((folder / 'reference.hex').read_text().strip())
    cand = bytes.fromhex((folder / 'candidate.hex').read_text().strip())
    assert len(cand) < len(ref)
    capped = E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash']
    assert capped != plain                                   # the cap is part of target.json, hence of reference_hash
    capped_target(tmp_path / 'small', monkeypatch, len(ref) - 1)
    with pytest.raises(RatchetError, match='Reference runtime bytecode is %d bytes, exceeding target max_codesize %d bytes' % (len(ref), len(ref) - 1)):
        E.load_target('koalabear-ext5-mul-evm')
    capped_target(tmp_path / 'tight', monkeypatch, len(ref))
    unrolled = {'format': 'evm-equivalence-v1', 'target': 'koalabear-ext5-mul-evm', 'bytecode': '0x' + (ref + b'\x00' * 1).hex()}
    with pytest.raises(RatchetError, match='Candidate runtime bytecode is %d bytes, exceeding target max_codesize %d bytes' % (len(ref) + 1, len(ref))):
        E.verify_artifact(unrolled, None)                    # rejected before any solving or revm work
    ok = {'format': 'evm-equivalence-v1', 'target': 'koalabear-ext5-mul-evm', 'bytecode': '0x' + cand.hex()}
    with pytest.raises(RatchetError, match='revm \\(anvil\\) is required'):
        E.verify_artifact(ok, None)                          # within the cap: proceeds to the gas stage
