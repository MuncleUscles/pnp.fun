"""Epoch 2 (`require_source: true`) and per-target `limits` for `evm-equivalence-v1`.

Backward compatibility is the first property: every Epoch 1 target keeps its reference_hash
bit-for-bit (the live ResearchV6 ledger binds those digests). Source tests need solc
0.8.37+commit.f401782d (RATCHET_SOLC or `solc` on PATH) and are skipped without it.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
pytest.importorskip('z3')

from ratchet import evm_gas as G, evm_miter as E, symbolic_evm as S  # noqa: E402
from ratchet.common import Counterexample, RatchetError  # noqa: E402

TARGETS = ROOT / 'ratchet' / 'targets'
FIXTURES = ROOT / 'tests' / 'fixtures' / 'ratchet'

# Live ledger digests (ResearchV6 enroll_ratchets). Never change these.
FROZEN = {
    'ethfalcon-ntt64-norm-evm': '6bc99c3c170f37e05f6669945814f8c67115bf7d039a2be6e304765cc5e7db0b',
    'mldsa-ntt64-norm-evm': '1aae809031db09aa3951f9f5ddc2fbad369d6f1cce1a1410cbcee3312e333797',
    'sphincs-fors-wots-evm': '399175f74fab92bb97e76883ba1108a1928dc94a85ecdd57a1063f09ebfc58f6',
    'whir-pcs-fold-evm': 'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2',
    'whir-johnson128-coset8-evm': 'cdc17dfcda92e8e704c6937bdc5cc196d89451b3c919d191c7aa0bb3f8c37807',
    'shake256-keccak-perm-evm': '5516116a28a129498cc84856b04005d8b955683dd128bc33b4a32db99bf5a3d3',
}
KECCAK24 = '7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'
UPSTREAM = {'repository': 'example-org/example-verifier', 'commit': '0123456789abcdef0123456789abcdef01234567',
            'path': 'src/Verifier.sol', 'function': 'mul', 'license': 'MIT'}
YUL = {'language': 'Yul', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}


@pytest.fixture(autouse=True)
def fixture_targets(monkeypatch):
    monkeypatch.setattr(E, 'TARGET_ROOTS', [TARGETS, FIXTURES])


def _solc():
    path = E.solc_path()
    if not path:
        return None
    try:
        out = subprocess.run([path, '--version'], capture_output=True, text=True, timeout=20).stdout
    except OSError:
        return None
    return path if E.SOLC_PIN in out else None


needs_solc = pytest.mark.skipif(_solc() is None, reason='solc %s not installed' % E.SOLC_PIN)
needs_anvil = pytest.mark.skipif(shutil.which(G.binary_path()) is None, reason='anvil (Foundry) not installed')


def epoch2_target(tmp_path, monkeypatch, **fields):
    """Copy of the koalabear micro-target with Epoch 2 fields (fixture only, never enrolled)."""
    folder = tmp_path / 'koalabear-ext5-mul-evm'
    shutil.copytree(FIXTURES / 'koalabear-ext5-mul-evm', folder)
    target = json.loads((folder / 'target.json').read_text())
    target.update(fields)
    target = {k: v for k, v in target.items() if v is not None}
    (folder / 'target.json').write_text(json.dumps(target, indent=2))
    monkeypatch.setattr(E, 'TARGET_ROOTS', [TARGETS, tmp_path])
    return folder


def candidate(folder, **extra):
    return {'format': 'evm-equivalence-v1', 'target': 'koalabear-ext5-mul-evm',
            'bytecode': '0x' + (folder / 'candidate.hex').read_text().strip(), **extra}


# ----------------------------------------------------------------------------- backward compatibility


def test_all_epoch1_reference_hashes_are_bit_for_bit_unchanged():
    for target, digest in FROZEN.items():
        loaded = E.load_target(target)
        assert 'require_source' not in loaded['target'] and 'limits' not in loaded['target']
        assert E.reference_hash(loaded) == digest == E.ratchet_config(target)['reference_hash']
    from ratchet import keccak_miter as K
    assert K.ratchet_config()['reference_hash'] == KECCAK24


def test_epoch1_descriptor_omits_solc_and_source_rule():
    loaded = E.load_target('sphincs-fors-wots-evm')
    seen = {}
    real = E.canonical
    E.canonical = lambda value: seen.setdefault('d', value) and real(value)
    try:
        E.reference_hash(loaded)
    finally:
        E.canonical = real
    assert seen['d']['tools'] == E.TOOL_PINS and 'solc' not in seen['d']['tools'] and 'source_rule' not in seen['d']
    assert seen['d']['limits']['steps_path'] == S.MAX_STEPS_PATH == 200_000


# ----------------------------------------------------------------------------- target fields


def test_require_source_and_upstream_move_the_reference_hash(tmp_path, monkeypatch):
    plain = E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash']
    epoch2_target(tmp_path, monkeypatch, require_source=True, upstream=UPSTREAM)
    pinned = E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash']
    assert pinned != plain
    # The solc pin itself is in the descriptor: same target.json bytes, different pin -> different hash.
    monkeypatch.setattr(E, 'SOLC_PIN', '0.8.38+commit.00000000')
    assert E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash'] != pinned


@pytest.mark.parametrize('fields,error', [
    ({'require_source': False}, 'require_source must be true'),
    ({'require_source': 1}, 'require_source must be true'),
    ({'upstream': UPSTREAM}, 'must set require_source'),
    ({'require_source': True, 'upstream': {**UPSTREAM, 'commit': 'abc123'}}, '40-hex'),
    ({'require_source': True, 'upstream': {**UPSTREAM, 'commit': UPSTREAM['commit'].upper()}}, '40-hex'),
    ({'require_source': True, 'upstream': {**UPSTREAM, 'repository': 'no-slash'}}, 'owner/name'),
    ({'require_source': True, 'upstream': {k: v for k, v in UPSTREAM.items() if k != 'license'}}, 'Exact fields'),
    ({'require_source': True, 'upstream': {**UPSTREAM, 'extra': 'x'}}, 'Exact fields'),
    ({'limits': {}}, 'non-empty'),
    ({'limits': {'paths': 4096}}, 'Unknown symbolic limit'),
    ({'limits': {'steps_path': 100}}, 'steps_path must be an integer'),
    ({'limits': {'steps_path': 2_000_001}}, 'steps_path must be an integer'),
    ({'limits': {'hash': True}}, 'hash must be an integer'),
    ({'limits': {'memory': (1 << 22) + 1}}, 'memory must be an integer'),
])
def test_epoch2_target_fields_are_strict(tmp_path, monkeypatch, fields, error):
    epoch2_target(tmp_path, monkeypatch, **fields)
    with pytest.raises(RatchetError, match=error):
        E.load_target('koalabear-ext5-mul-evm')


def test_limits_override_is_bounded_and_bound_into_the_reference_hash(tmp_path, monkeypatch):
    plain = E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash']
    epoch2_target(tmp_path, monkeypatch, limits={'steps_path': 1_000_000, 'hash': 8192})
    loaded = E.load_target('koalabear-ext5-mul-evm')
    assert E.target_limits(loaded['target']) == {'steps_path': 1_000_000, 'hash': 8192}
    assert E.reference_hash(loaded) != plain
    machine = S.Machine(b'\x00', S.Shared(S.Calldata()), 't', E.target_limits(loaded['target']))
    assert (machine.max_steps_path, machine.max_hash, machine.max_steps_total, machine.max_memory) == (1_000_000, 8192, 2_000_000, 1 << 20)


def test_limits_actually_bound_execution():
    # PUSH1 0 JUMPDEST(1) PUSH1 1 JUMP: an infinite loop exhausts exactly the configured step budget.
    loop = bytes.fromhex('5f5b600156')
    with pytest.raises(RatchetError, match='per-path step budget'):
        S.run_concrete(loop, b'')
    # A 5000-byte hash exceeds the default 4096 cap but fits a raised `hash` limit.
    big_hash = bytes.fromhex('611388' '5f' '20' '5f' '52' '6020' '5f' 'f3')    # keccak256(0, 5000); return it
    with pytest.raises(RatchetError, match='KECCAK256 over more than 4096'):
        S.run_concrete(big_hash, b'')
    ok, ret, _, _ = S.run_concrete(big_hash, b'', {'hash': 8192})
    from ratchet.keccak_ref import keccak256
    assert ok and ret == keccak256(b'\x00' * 5000)


# ----------------------------------------------------------------------------- artifact compiler block


@pytest.mark.parametrize('compiler,error', [
    ({**YUL, 'language': 'Huff'}, 'Solidity or Yul'),
    ({**YUL, 'optimize': 1}, 'booleans'),
    ({**YUL, 'optimize_runs': 0}, '1..1000000'),
    ({**YUL, 'optimize_runs': 1_000_001}, '1..1000000'),
    ({**YUL, 'via_ir': True}, 'does not apply to Yul'),
    ({**YUL, 'contract': 'C'}, 'does not apply to Yul'),
    ({'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': False, 'contract': '1bad'}, 'identifier'),
    ({'language': 'Solidity', 'optimize': True, 'optimize_runs': 200}, 'Exact fields'),
    ({**YUL, 'evm_version': 'cancun'}, 'Exact fields'),
])
def test_compiler_block_is_strict(compiler, error):
    artifact = {'format': 'evm-equivalence-v1', 'target': 'x', 'bytecode': '0x00', 'source': 'object "C" { code { stop() } }',
                'compiler': compiler}
    with pytest.raises(RatchetError, match=error):
        E.parse_artifact(artifact)


def test_cli_flags_match_the_documented_command():
    assert E.solc_cli_flags(YUL) == ['--strict-assembly', '--evm-version', 'prague', '--optimize', '--optimize-runs', '200', '--bin']
    sol = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': True}
    assert E.solc_cli_flags(sol) == ['--evm-version', 'prague', '--metadata-hash', 'none', '--no-cbor-metadata',
                                     '--optimize', '--optimize-runs', '200', '--via-ir', '--bin-runtime']


def test_require_source_rejects_missing_source_or_compiler_before_solving(tmp_path, monkeypatch):
    folder = epoch2_target(tmp_path, monkeypatch, require_source=True, upstream=UPSTREAM)
    with pytest.raises(RatchetError, match='requires the candidate source'):
        E.verify_artifact(candidate(folder), None)
    with pytest.raises(RatchetError, match='requires artifact.compiler'):
        E.verify_artifact(candidate(folder, source=(folder / 'Candidate.yul').read_text()), None)


def test_require_source_fails_closed_without_solc(tmp_path, monkeypatch):
    folder = epoch2_target(tmp_path, monkeypatch, require_source=True)
    monkeypatch.setenv('RATCHET_SOLC', str(tmp_path / 'missing-solc'))
    with pytest.raises(RatchetError, match='solc 0.8.37'):
        E.verify_artifact(candidate(folder, source=(folder / 'Candidate.yul').read_text(), compiler=YUL), None)


def test_require_source_rejects_a_solc_with_another_version(tmp_path, monkeypatch):
    folder = epoch2_target(tmp_path, monkeypatch, require_source=True)
    fake = tmp_path / 'solc'
    fake.write_text('#!/bin/sh\necho "solc, the solidity compiler commandline interface"\necho "Version: 0.8.36+commit.00000000"\n')
    fake.chmod(0o755)
    monkeypatch.setenv('RATCHET_SOLC', str(fake))
    with pytest.raises(RatchetError, match='version differs'):
        E.verify_artifact(candidate(folder, source=(folder / 'Candidate.yul').read_text(), compiler=YUL), None)


@needs_solc
def test_source_must_reproduce_the_bytecode_byte_for_byte(tmp_path, monkeypatch):
    folder = epoch2_target(tmp_path, monkeypatch, require_source=True, upstream=UPSTREAM)
    source = (folder / 'Candidate.yul').read_text()
    good = candidate(folder, source=source, compiler=YUL)
    # Reproduces exactly: proceeds past the source gate to the revm stage.
    with pytest.raises(RatchetError, match='revm \\(anvil\\) is required'):
        E.verify_artifact(good, None)
    report = E.check_source(E.load_target('koalabear-ext5-mul-evm')['target'], good, bytes.fromhex(good['bytecode'][2:]))
    assert report['solc'] == E.SOLC_PIN and report['cli'][:2] == ['solc', '--strict-assembly']
    # Unoptimized settings compile to different bytes than the artifact claims.
    with pytest.raises(RatchetError, match='does not reproduce the bytecode'):
        E.verify_artifact({**good, 'compiler': {**YUL, 'optimize': False}}, None)
    # Bytecode edited after compiling (one byte appended) is rejected.
    with pytest.raises(RatchetError, match='does not reproduce the bytecode'):
        E.verify_artifact({**good, 'bytecode': good['bytecode'] + '00'}, None)
    # Source that does not compile.
    with pytest.raises(RatchetError, match='does not compile'):
        E.verify_artifact({**good, 'source': source + '\n}}}'}, None)
    # Imports are impossible: the standard-JSON input has exactly one source and no import callback.
    sol = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}
    with pytest.raises(RatchetError, match='does not compile'):
        E.verify_artifact({**good, 'source': 'import "./Other.sol";\ncontract C {}', 'compiler': sol}, None)


@needs_solc
def test_standard_json_compile_reproduces_every_enrolled_reference():
    for target in FROZEN:
        folder = TARGETS / target
        spec = json.loads((folder / 'target.json').read_text())
        assert '--optimize-runs 200' in spec['reference']['compiler'] and '--via-ir' not in spec['reference']['compiler']
        built = E.compile_source((folder / 'Reference.sol').read_text(),
                                 {'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': False})
        assert built == bytes.fromhex((folder / 'reference.hex').read_text().strip()), target


@needs_solc
def test_standard_json_equals_the_cli_for_yul_and_solidity(tmp_path):
    solc = _solc()
    yul = (FIXTURES / 'koalabear-ext5-mul-evm' / 'Candidate.yul').read_text()
    (tmp_path / 'c.yul').write_text(yul)
    out = subprocess.run([solc] + E.solc_cli_flags(YUL) + [str(tmp_path / 'c.yul')], capture_output=True, text=True, check=True).stdout
    assert out.strip().splitlines()[-1] == E.compile_source(yul, YUL).hex()
    sol = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}
    src = (TARGETS / 'mldsa-ntt64-norm-evm' / 'Reference.sol').read_text()
    (tmp_path / 'c.sol').write_text(src)
    out = subprocess.run([solc] + E.solc_cli_flags(sol) + [str(tmp_path / 'c.sol')], capture_output=True, text=True, check=True).stdout
    lines = out.strip().splitlines()
    assert lines[lines.index(next(l for l in lines if l.startswith('Binary of the runtime part'))) + 1] == E.compile_source(src, sol).hex()


@needs_solc
def test_ambiguous_solidity_contract_needs_a_name():
    src = 'contract A { function f() external pure returns (uint) { return 1; } }\ncontract B { function g() external pure returns (uint) { return 2; } }'
    sol = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}
    with pytest.raises(RatchetError, match='exactly one contract'):
        E.compile_source(src, sol)
    assert E.compile_source(src, {**sol, 'contract': 'B'}) != E.compile_source(src, {**sol, 'contract': 'A'})
    with pytest.raises(RatchetError, match='not found'):
        E.compile_source(src, {**sol, 'contract': 'C'})


@needs_solc
@needs_anvil
def test_epoch2_micro_target_end_to_end(tmp_path, monkeypatch):
    folder = epoch2_target(tmp_path, monkeypatch, require_source=True, upstream=UPSTREAM)
    artifact = candidate(folder, source=(folder / 'Candidate.yul').read_text(), compiler=YUL)
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(artifact, anvil)
    assert result['metric_value'] < result['baseline_value']
    assert result['report']['source']['solc'] == E.SOLC_PIN
    assert result['reference_hash'] == E.ratchet_config('koalabear-ext5-mul-evm')['reference_hash']


# ----------------------------------------------------------------------------- enrolled Epoch 2 targets

EPOCH2 = {   # target -> (reference_hash, baseline worst-case gas, min_step_delta, tweak fixture gas)
    'mldsa-nttfw256-packed-evm': ('18a7f5df8a84c4943d81339f7e03c4d311ebcf7c4a3cce759247fac2eb9e59fc', 48810, 490, 48160),
    'mldsa-nttinv256-packed-evm': ('98637628e6ffaa8393ccc93819ff6878343b9f134e38a2f97c5dd2404b3a5ce7', 52828, 530, 52283),
    'mldsa-unpackz256-packed-evm': ('0ed55cdf4a048b4e8c58b9e32e89269eb7c1939e87fdfed0629dd92ddcd93dd3', 76592, 770, 74868),
}
EPOCH2_FIXTURES = FIXTURES / 'epoch2'
VIA_IR = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 1000000, 'via_ir': True}
ZKNOX = ('ZKNoxHQ/ETHDILITHIUM', 'f85ca80c446c2d59fcd68b5efe565275599bb1f9')


def test_epoch2_targets_are_upstream_pinned_and_their_hashes_frozen():
    for target, (digest, baseline, step, _) in EPOCH2.items():
        loaded = E.load_target(target)
        t = loaded['target']
        assert t['require_source'] is True and (t['upstream']['repository'], t['upstream']['commit']) == ZKNOX
        assert t['upstream']['license'] == 'MIT'
        assert '--via-ir --optimize --optimize-runs 1000000' in t['reference']['compiler']
        cfg = E.ratchet_config(target)
        assert cfg['reference_hash'] == digest and cfg['baseline_value'] == baseline and cfg['min_step_delta'] == step
        assert 0.009 <= step / baseline <= 0.011 and 1 <= cfg['hard_bound'] <= baseline - step
        assert 'Upstream: ZKNoxHQ/ETHDILITHIUM@' + ZKNOX[1] in (TARGETS / target / 'Reference.sol').read_text()
        for cd in loaded['valid']:                       # every metric vector is a successful call
            assert S.run_concrete(loaded['reference'], cd)[0]
    for target, digest in FROZEN.items():                # adding Epoch 2 never moves an Epoch 1 pin
        assert E.ratchet_config(target)['reference_hash'] == digest


@needs_solc
def test_epoch2_references_rebuild_from_upstream_source():
    for target in EPOCH2:
        built = E.compile_source((TARGETS / target / 'Reference.sol').read_text(), VIA_IR)
        assert built == E.load_target(target)['reference'], target


@needs_solc
@needs_anvil
@pytest.mark.parametrize('target', sorted(EPOCH2))
def test_epoch2_tweak_fixture_passes_end_to_end_and_baseline_is_the_worst_case(target):
    artifact = json.loads((EPOCH2_FIXTURES / target / 'artifact.json').read_text())
    assert artifact['compiler'] == VIA_IR and artifact['bytecode'][2:] == (EPOCH2_FIXTURES / target / 'tweak.hex').read_text().strip()
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(artifact, anvil)
    digest, baseline, step, tweak = EPOCH2[target]
    assert result['baseline_value'] == baseline == result['report']['reference_worst_case']['revm_gas']
    assert result['metric_value'] == tweak <= baseline - step
    assert result['reference_hash'] == digest and result['report']['source']['solc'] == E.SOLC_PIN
    assert result['report']['reference_paths'] >= 1 and result['report']['symbolic_hashes'] == 0


EPOCH2_ATTACKS = sorted((p.parts[-3], p.stem) for p in EPOCH2_FIXTURES.glob('*/attacks/*.hex'))


def _attack(target, name):
    return bytes.fromhex((EPOCH2_FIXTURES / target / 'attacks' / (name + '.hex')).read_text().strip())


def test_epoch2_attack_fixtures_exist_for_every_target():
    assert {t for t, _ in EPOCH2_ATTACKS} == set(EPOCH2) and len(EPOCH2_ATTACKS) >= 7


@pytest.mark.parametrize('target,name', EPOCH2_ATTACKS)
def test_epoch2_attacks_are_rejected_with_replayed_counterexamples(target, name):
    loaded = E.load_target(target)
    with pytest.raises(Counterexample):
        E.corpus_precheck(loaded['reference'], _attack(target, name), loaded['valid'] + loaded['behavior'])
        E.prove_equivalent(loaded['reference'], _attack(target, name), None, E.target_limits(loaded['target']))


@pytest.mark.parametrize('target,name', [('mldsa-nttfw256-packed-evm', 'lazy-lane-plus-q'),
                                         ('mldsa-nttinv256-packed-evm', 'canonical-lane-plus-q')])
def test_epoch2_non_bit_exact_lazy_output_is_caught_by_z3_alone(target, name):
    # Congruent mod q but not upstream's bits: the theorem is bit-exact return data, with no corpus help.
    loaded = E.load_target(target)
    with pytest.raises(Counterexample, match='replayed concretely'):
        E.prove_equivalent(loaded['reference'], _attack(target, name))
