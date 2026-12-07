"""`evm-staged-keccak-v1`: staged whole-call Keccak-f[1600] proofs for EVM bytecode (`keccak-f1600-24r-evm`).

Positive: ZKNox's verbatim helper (the enrolled reference, 40,948 gas) and a looped Yul fixture with loop-head
cuts (visit 1 and 2, 1- and 2-round stages). Adversarial: bugs injected into ZKNox's own generator at test
time (2^-25 chi trigger, wrong round constant, 23 rounds, dirty output bit) and lying cut invariants, each
rejected; unsafe or non-reproducing source rejected. Backward compatibility: all 10 live reference_hash values.
Needs z3 + python-sat; revm cases need anvil; Yul needs solc 0.8.37.
"""
import copy
import json
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'ratchet' / 'targets'))
pytest.importorskip('z3')
pytest.importorskip('pysat')

import build_targets  # noqa: E402
from ratchet import evm_gas as G, evm_miter as E, evm_staged_keccak as SK, keccak_miter as KM, keccak_ref as K  # noqa: E402
from ratchet import symbolic_evm as S  # noqa: E402
from ratchet.common import Counterexample, RatchetError, sha256_hex  # noqa: E402

TARGET = 'keccak-f1600-24r-evm'
FOLDER = ROOT / 'ratchet' / 'targets' / TARGET
LOOPED = ROOT / 'tests' / 'fixtures' / 'ratchet' / 'staged' / 'looped_artifact.json'
REFERENCE_HASH = 'e5607ab76d300a6fba3759e0adc870f3d6bf2466ba3c3dee7d6f38ce6000ce80'
# Live ResearchV6 digests: never change these.
FROZEN = {
    'ethfalcon-ntt64-norm-evm': '6bc99c3c170f37e05f6669945814f8c67115bf7d039a2be6e304765cc5e7db0b',
    'mldsa-ntt64-norm-evm': '1aae809031db09aa3951f9f5ddc2fbad369d6f1cce1a1410cbcee3312e333797',
    'sphincs-fors-wots-evm': '399175f74fab92bb97e76883ba1108a1928dc94a85ecdd57a1063f09ebfc58f6',
    'whir-pcs-fold-evm': 'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2',
    'whir-johnson128-coset8-evm': 'cdc17dfcda92e8e704c6937bdc5cc196d89451b3c919d191c7aa0bb3f8c37807',
    'shake256-keccak-perm-evm': '5516116a28a129498cc84856b04005d8b955683dd128bc33b4a32db99bf5a3d3',
    'mldsa-nttfw256-packed-evm': None, 'mldsa-nttinv256-packed-evm': None, 'mldsa-unpackz256-packed-evm': None,
}
KECCAK24 = '7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'

needs_anvil = pytest.mark.skipif(shutil.which(G.binary_path()) is None, reason='anvil (Foundry) not installed')


def _epoch2_frozen():
    from test_ratchet_epoch2 import EPOCH2
    return {t: v[0] for t, v in EPOCH2.items()}


@pytest.fixture(scope='module')
def anvil():
    if shutil.which(G.binary_path()) is None:
        pytest.skip('anvil (Foundry) not installed')
    with G.Anvil(G.binary_path()) as a:
        yield a


@pytest.fixture(scope='module')
def reference():
    art = SK.reference_artifact(TARGET)
    return art, bytes.fromhex(art['bytecode'][2:]), SK.parse_cuts(art['cuts'], bytes.fromhex(art['bytecode'][2:]))


def patched(tmp_path, old, new, count=1):
    """ZKNox's generator with one textual change: (source, bytecode, cuts derived by instrumenting it)."""
    src = (FOLDER / 'Reference.py').read_text()
    assert src.count(old) == count, old
    src = src.replace(old, new)
    path = tmp_path / 'gen.py'
    path.write_text(src)
    code = SK.run_python_generator(src)
    built, cuts = build_targets.zknox_cuts(path)
    assert built == code
    return src, code, cuts


# ----------------------------------------------------------------------------- pins and backward compatibility


def test_all_ten_enrolled_reference_hashes_are_bit_for_bit_unchanged():
    frozen = {**{k: v for k, v in FROZEN.items() if v}, **_epoch2_frozen()}
    assert len(frozen) == 9
    for target, digest in frozen.items():
        assert E.ratchet_config(target)['reference_hash'] == digest, target
    assert KM.ratchet_config()['reference_hash'] == KECCAK24


def test_staged_target_pins():
    cfg = SK.ratchet_config(TARGET)
    assert cfg == {'id': TARGET, 'metric': 'exec_gas', 'direction': 'minimize', 'baseline_value': 40948, 'min_step_delta': 410,
                   'hard_bound': 12000, 'checker': 'evm-staged-keccak-v1', 'reference_hash': REFERENCE_HASH}
    loaded = SK.load_target(TARGET)
    up = loaded['target']['upstream']
    assert up['repository'] == 'ZKNoxHQ/ETHFALCON' and up['commit'] == '012e08074e8c1a2b79b046ac8eac740122ec3a73'
    assert len(loaded['reference']) == 23846
    with pytest.raises(RatchetError, match='Unknown evm-equivalence-v1 target|Target identity mismatch|Exact fields required'):
        E.load_target(TARGET)                            # never judged by the plain equivalence checker


def test_reference_is_reproduced_by_the_verbatim_upstream_generator():
    loaded = SK.load_target(TARGET)
    src = (FOLDER / 'Reference.py').read_text()
    assert SK.run_python_generator(src) == loaded['reference']
    assert build_targets.zknox_cuts(FOLDER / 'Reference.py')[1] == loaded['reference_cuts']


def test_reference_concrete_matches_fips202():
    code = SK.load_target(TARGET)['reference']
    for lanes in SK.test_states():
        ok, ret, gas, _ = S.run_concrete(code, SK.clean800(lanes))
        assert ok and ret == SK.clean800(K.keccak_f1600(lanes)) and gas == 40948


# ----------------------------------------------------------------------------- positive end to end


@needs_anvil
def test_zknox_reference_passes_end_to_end_at_the_baseline(anvil):
    result = SK.verify_artifact(SK.reference_artifact(TARGET), anvil, workers=2)
    assert result['metric_value'] == result['baseline_value'] == 40948
    assert result['reference_hash'] == REFERENCE_HASH and result['target'] == TARGET
    rep = result['report']
    assert rep['entry_gas'] + sum(rep['stage_gas']) + rep['exit_gas'] == 40948
    assert rep['revm'] == {'states': 16, 'max_gas': 40948, 'min_gas': 40948}
    assert rep['source']['language'] == 'Python3' and rep['stage_rounds'] == [1] * 24


@needs_anvil
def test_looped_yul_with_loop_head_cuts_passes(anvil):
    art = json.loads(LOOPED.read_text())
    if E.solc_path() is None:
        pytest.skip('solc 0.8.37 required to rebuild the Yul source')
    assert {c['visit'] for c in art['cuts']} == {1, 2} and len({c['pc'] for c in art['cuts']}) == 1
    result = SK.verify_artifact(art, anvil, workers=2)
    assert result['metric_value'] == 318307 > 40948          # deliberately naive: no spoiler
    assert result['report']['stage_rounds'] == [1] + [2] * 11 + [1]


def test_looped_fixture_is_reproducible():
    if E.solc_path() is None:
        pytest.skip('solc 0.8.37 required')
    import subprocess
    script = LOOPED.parent / 'build_looped.py'
    assert subprocess.run([sys.executable, str(script), '--check'], capture_output=True).returncode == 0


# ----------------------------------------------------------------------------- adversarial: buggy bytecode


CHI_TRIGGER = '''            if rerep_now:
                e.dup("K64")
                e.binop(0x16, "m")
                e.dup("KREP")
                e.binop(0x02, "rep")
            e.mstore(lane(dst, xp, yp))'''
CHI_BUG = '''            if rerep_now:
                e.dup("K64")
                e.binop(0x16, "m")
                e.dup("KREP")
                e.binop(0x02, "rep")
            if rnd == 13 and xp == 1 and yp == 2:
                # bit 5 of lane (1, 2) flips only when bits 6..30 of the output are all set: 2^-25
                e.dup("rep" if rerep_now else "o")
                e.push(6); e.binop(0x1C, "t"); e.push(0x1ffffff); e.binop(0x16, "t"); e.push(0x1ffffff); e.binop(0x14, "t")
                e.push(0x20 * REP4); e.binop(0x02, "t"); e.binop(0x18, "o")
            e.mstore(lane(dst, xp, yp))'''


def test_rare_chi_bug_in_round_13_is_a_replayed_counterexample(tmp_path):
    _, code, cuts = patched(tmp_path, CHI_TRIGGER, CHI_BUG)
    for lanes in SK.test_states():                          # invisible to every fixed test state
        assert S.run_concrete(code, SK.clean800(lanes))[1] == SK.clean800(K.keccak_f1600(lanes))
    parsed = SK.parse_cuts(cuts, code)
    SK._prove_stage(code, parsed, 12)                       # neighbouring stages still prove
    with pytest.raises(Counterexample, match=r'stage 13 \(rounds 13\.\.13\) NOT correct') as info:
        SK._prove_stage(code, parsed, 13)
    lanes = info.value.details['stage_lanes']
    want = K.keccak_rounds(lanes, 13, 1)
    assert (want[11] >> 6) & 0x1ffffff == 0x1ffffff        # the replayed model really hits the trigger


def test_wrong_round_constant_in_round_19_is_rejected(tmp_path):
    _, code, cuts = patched(tmp_path, 'e.push(RC[rnd] * REP4)', 'e.push((RC[rnd] ^ (0x80 if rnd == 19 else 0)) * REP4)')
    parsed = SK.parse_cuts(cuts, code)
    with pytest.raises(Counterexample, match=r'stage 19 \(rounds 19\.\.19\) NOT correct'):
        SK._prove_stage(code, parsed, 19)


def test_23_rounds_claimed_as_24_is_rejected(tmp_path):
    _, code, cuts = patched(tmp_path, '    for rnd in range(24):\n        src, dst', '    for rnd in range(23):\n        src, dst')
    assert len(cuts) == 24
    cuts[22]['rounds'] = 2                                  # the last stage claims rounds 22..23
    parsed = SK.parse_cuts(cuts, code)
    with pytest.raises(Counterexample, match=r'stage 22 \(rounds 22\.\.23\) NOT correct'):
        SK._prove_stage(code, parsed, 22)


def test_dirty_bit_64_in_an_output_word_is_rejected_by_the_exit_proof(tmp_path):
    old = """    e.push(M64); e.stack[-1] = "K"
    for k in range(25):
        e.mload(S0 + 32 * k, "v"); e.dup("K"); e.binop(0x16, "v"); e.mstore(S0 + 32 * k)"""
    new = """    e.push(M64); e.stack[-1] = "K"
    for k in range(25):
        e.mload(S0 + 32 * k, "v"); e.dup("K"); e.binop(0x16, "v")
        if k == 9:  # leak: bit 0 of lane 9 copied into bit 64 of its output word
            e.dup("v"); e.push(1); e.binop(0x16, "t"); e.push(64); e.binop(0x1B, "t"); e.binop(0x17, "v")
        e.mstore(S0 + 32 * k)"""
    _, code, cuts = patched(tmp_path, old, new)
    parsed = SK.parse_cuts(cuts, code)
    for s in (0, 23):
        SK._prove_stage(code, parsed, s)                     # the rounds themselves are still correct
    segs, _, _ = SK.exit_segments(code, parsed[-1])
    with pytest.raises(Counterexample, match='exit NOT correct'):
        for seg in segs:
            SK.prove_segment(seg)


# ----------------------------------------------------------------------------- adversarial: lying cuts


@pytest.mark.parametrize('mutate, stage, error', [
    (lambda c: c[7].__setitem__('msize', c[7]['msize'] + 32), 6, 'msize 2432 at the cut differs from the declared 2464'),
    (lambda c: c[7]['stack'].__setitem__(1, {'const': '0xfffffffffffffffe'}), 6, r'stage 6 .* NOT correct .*stack\[1\]'),
    (lambda c: c[7]['stack'].append({'const': '0x0'}), 6, 'stack height 3 at the cut differs from the declared 4'),
    (lambda c: c[1]['mem'][3]['word']['rep'].__setitem__('copies', 4), 0, r'stage 0 .* NOT correct'),
    (lambda c: c[3]['mem'][0]['word']['rep'].pop('xor'), 2, r'stage 2 .* NOT correct'),
])
def test_lying_cut_invariants_are_rejected(reference, mutate, stage, error):
    art, code, _ = reference
    cuts = copy.deepcopy(art['cuts'])
    mutate(cuts)
    with pytest.raises(RatchetError, match=error):
        SK._prove_stage(code, SK.parse_cuts(cuts, code), stage)


def test_a_cut_missing_a_lane_is_rejected_statically(reference):
    art, code, _ = reference
    cuts = copy.deepcopy(art['cuts'])
    cuts[5]['mem'][24]['word']['rep']['lane'] = 0            # lane 24 replaced by a duplicate of lane 0
    with pytest.raises(RatchetError, match=r'cuts\[5\] does not mention lane\(s\) \[24\]'):
        SK.parse_cuts(cuts, code)


@pytest.mark.parametrize('mutate, error', [
    (lambda c: c[0].__setitem__('rounds', 2), 'Stage rounds must sum to 24'),
    (lambda c: c[0].__setitem__('rounds', 5), r'rounds must be an integer in 1\.\.4'),
    (lambda c: c[-1].__setitem__('rounds', 1), 'Exact fields required'),
    (lambda c: c[3].__setitem__('pc', c[3]['pc'] + 1), 'not an instruction offset'),
    (lambda c: c[3].__setitem__('msize', 2440), 'multiple of 32'),
    (lambda c: c[3]['mem'].__setitem__(1, {'off': c[3]['mem'][0]['off'] + 16, 'word': 'any'}), 'must not overlap'),
    (lambda c: c[3]['mem'].append({'off': 2432, 'word': 'any'}), 'beyond msize'),
    (lambda c: c[3]['stack'].__setitem__(0, {'const': '0X11'}), 'lowercase 0x-hex'),
    (lambda c: c[3]['mem'][0]['word']['rep'].__setitem__('lane', 25), r'lane must be an integer in 0\.\.24'),
    (lambda c: c[3].__setitem__('visit', 33), r'visit must be an integer in 1\.\.32'),
])
def test_cut_schema_is_strict(reference, mutate, error):
    art, code, _ = reference
    cuts = copy.deepcopy(art['cuts'])
    mutate(cuts)
    with pytest.raises(RatchetError, match=error):
        SK.parse_cuts(cuts, code)


def test_keccak256_opcode_is_not_admitted(reference):
    art, _, _ = reference
    code = bytes.fromhex(art['bytecode'][2:]) + b'\x20'
    with pytest.raises(RatchetError, match='KECCAK256 is not admitted'):
        SK.prove_staged(code, art['cuts'])


# ----------------------------------------------------------------------------- reproducible source


def test_source_must_reproduce_the_bytecode():
    target = SK.load_target(TARGET)['target']
    art = SK.reference_artifact(TARGET)
    code = bytes.fromhex(art['bytecode'][2:])
    assert SK.check_source(target, art, code)['language'] == 'Python3'
    other = dict(art, source=art['source'].replace('S0 = 0x320', 'S0 = 0x340'))
    with pytest.raises(RatchetError, match='Source does not reproduce the bytecode'):
        SK.check_source(target, other, code)
    with pytest.raises(RatchetError, match='requires the candidate source'):
        SK.check_source(target, {k: v for k, v in art.items() if k != 'source'}, code)
    with pytest.raises(RatchetError, match='Exact fields required'):
        SK.check_source(target, dict(art, compiler={'language': 'Python3', 'optimize': True}), code)


@pytest.mark.parametrize('source, error', [
    ('import ctypes\nprint("00")', "imports 'ctypes'"),
    ('print(open("/etc/passwd").read())', "forbidden name 'open'"),
    ('import os\nos.system("id")', "forbidden attribute 'system'"),
    ('import os as o\no.popen("id")', "forbidden attribute 'popen'"),
    ('from os import system', 'imports os.system'),
    ('import subprocess', "imports 'subprocess'"),
    ('getattr(print, "x")', "forbidden name 'getattr'"),
    ('().__class__.__bases__[0].__subclasses__()', 'dunder attribute'),
    ('import sys\nprint(sys.modules)', "forbidden attribute 'modules'"),
    ('from os import *', 'star import'),
    ('from . import x', 'imports from'),
    ('exec("print(1)")', "forbidden name 'exec'"),
    ('while True:\n    pass', 'could not run'),
    ('print("zz")', 'must print lowercase hex'),
    ('raise SystemExit(3)', r'failed \(exit 3\)'),
])
def test_unsafe_or_broken_python_generators_are_rejected(source, error):
    with pytest.raises(RatchetError, match=error):
        SK.run_python_generator(source)


def test_generator_runs_isolated_with_a_clean_environment():
    out = SK.run_python_generator('import os, sys\nsys.stdout.write("%02x" % len([k for k in os.environ if k not in ("LC_ALL", "PYTHONHASHSEED", "LC_CTYPE", "__CF_USER_TEXT_ENCODING")]))')
    assert out == b'\x00'


def test_artifact_schema_is_strict(reference):
    art, _, _ = reference
    with pytest.raises(RatchetError, match='Exact fields required'):
        SK.parse_artifact(dict(art, extra=1))
    with pytest.raises(RatchetError, match='Unsupported staged artifact format'):
        SK.parse_artifact(dict(art, format='evm-equivalence-v1'))
    with pytest.raises(RatchetError, match='compiler.language must be Solidity, Yul or Python3'):
        SK.parse_artifact(dict(art, compiler={'language': 'Rust'}))
    with pytest.raises(RatchetError, match='cuts must list 2..25'):
        SK.parse_artifact(dict(art, cuts=art['cuts'][:1]))
    assert sha256_hex(json.dumps(art['cuts']).encode())
