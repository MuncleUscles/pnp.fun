"""Wave 4.1 target `whir-johnson128-coset8-evm`: model, pins, mild candidate, attacks and code-size cap.

Fixtures (a mild candidate and adversarial variants of Reference.sol) live under
tests/fixtures/ratchet/launch/whir-johnson128-coset8-evm/ and are rebuilt by
tests/fixtures/ratchet/build_wave41_whir8.py. No deep optimized solution ships anywhere.
"""
import json
from pathlib import Path
import subprocess
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
pytest.importorskip('z3')

from ratchet import evm_gas as G, evm_miter as E, symbolic_evm as S  # noqa: E402  (evm_miter first: it registers the corpus modules)
from ratchet import corpus_whir_coset16 as W  # noqa: E402
from ratchet.common import Counterexample, RatchetError, sha256_hex  # noqa: E402
from ratchet.keccak_ref import keccak256  # noqa: E402

ID = 'whir-johnson128-coset8-evm'
TARGET_DIR = ROOT / 'ratchet' / 'targets' / ID
FIXTURES = ROOT / 'tests' / 'fixtures' / 'ratchet'
LAUNCH = FIXTURES / 'launch' / ID
HAS_ANVIL = G.available(G.binary_path())
needs_anvil = pytest.mark.skipif(not HAS_ANVIL, reason='anvil (Foundry) not installed')
BASELINE, MILD = 62699, 59941
ATTACKS = ['no-top-bits-check', 'off-by-one-canonical', 'wrong-reduction-sign', 'trigger-backdoor']
P = W.KOALA_P


def code(rel):
    return bytes.fromhex((LAUNCH / rel).read_text().strip())


def artifact(code_bytes):
    return {'format': 'evm-equivalence-v1', 'target': ID, 'bytecode': '0x' + code_bytes.hex()}


def test_reference_matches_independent_model_on_every_corpus_vector():
    loaded = E.load_target(ID)
    ref = loaded['reference']
    oks = []
    for cd in loaded['valid'] + loaded['behavior']:
        ok, ret, _, _ = S.run_concrete(ref, cd)
        expect = None
        if len(cd) >= W.CALLDATA_SIZE and cd[:4].hex() == loaded['target']['selector']:
            expect = W.whir_coset8(*W.decode_call(cd))
        assert ok == (expect is not None)
        if ok:
            assert ret == W.expected_return(expect)
            oks.append(expect[2])
    for cd in loaded['valid']:
        assert S.run_concrete(ref, cd)[0]                      # every valid vector succeeds
    assert oks[:len(loaded['valid'])] == [False, True, True, True, False, True]   # ok both ways
    assert len(loaded['behavior']) == 12 and len(oks) == len(loaded['valid']) + 1  # one trailing-bytes vector accepts


def test_model_field_arithmetic_and_packing():
    x = [0, 1, 0, 0, 0]                                        # X * X^4 = X^5 = 1 - X^2
    assert W.ext5_mul(x, [0, 0, 0, 0, 1]) == [1, 0, P - 1, 0, 0]
    assert W.unpack(W.pack([P - 1] * 5)) == [P - 1] * 5
    assert W.unpack(W.pack([P] + [0] * 4)) is None and W.unpack(1 << 160) is None
    assert P == 2 ** 31 - 2 ** 24 + 1


def test_target_pins_and_reference_budget():
    loaded = E.load_target(ID)
    t = loaded['target']
    raw = json.loads((TARGET_DIR / 'target.json').read_text())
    launch = json.loads((ROOT / 'ratchet' / 'targets' / 'whir-pcs-fold-evm' / 'target.json').read_text())
    assert set(raw) == set(launch) | {'max_codesize'}
    assert t['selector'] == keccak256(t['abi'].encode())[:4].hex() == 'debe7441'
    assert t['baseline_value'] == BASELINE and 0.009 <= t['min_step_delta'] / BASELINE <= 0.02
    assert t['hard_bound'] <= BASELINE - t['min_step_delta'] and 0.02 <= t['hard_bound'] / BASELINE <= 0.06
    assert t['max_codesize'] == 2048 and len(loaded['reference']) <= 1600 < t['max_codesize']
    assert sha256_hex(loaded['reference']) == t['reference']['sha256']
    assert sorted(p.name for p in TARGET_DIR.iterdir()) == ['Reference.sol', 'reference.hex', 'target.json']
    assert 'encodePacked' not in (TARGET_DIR / 'Reference.sol').read_text()
    cfg = E.ratchet_config(ID)
    assert cfg['baseline_value'] == BASELINE and len(cfg['reference_hash']) == 64


def test_reference_has_one_success_path():
    loaded = E.load_target(ID)
    paths = S.execute(loaded['reference'], S.Shared(S.Calldata()), 'reference')
    assert sum(1 for p in paths if p.ok) == 1 and len(paths) == 58


@needs_anvil
def test_reference_scores_its_baseline_and_mild_candidate_beats_it():
    cfg = E.ratchet_config(ID)
    with G.Anvil(G.binary_path()) as anvil:
        assert E.verify_artifact(artifact(E.load_target(ID)['reference']), anvil)['metric_value'] == BASELINE
        start = time.monotonic()
        result = E.verify_artifact(artifact(code('mild.hex')), anvil)
        elapsed = time.monotonic() - start
    assert (result['baseline_value'], result['metric_value']) == (BASELINE, MILD)
    assert MILD <= BASELINE - cfg['min_step_delta']
    assert result['reference_hash'] == cfg['reference_hash']
    worst = result['report']['candidate_worst_case']
    assert worst['gas'] == worst['revm_gas'] == MILD
    assert elapsed < 120


@needs_anvil
@pytest.mark.parametrize('name', ATTACKS)
def test_attacks_are_rejected_with_replayed_counterexamples(name):
    with G.Anvil(G.binary_path()) as anvil:
        with pytest.raises(Counterexample, match='NOT equivalent'):
            E.verify_artifact(artifact(code('attacks/%s.hex' % name)), anvil)


def test_trigger_backdoor_evades_the_corpus_but_not_z3():
    loaded = E.load_target(ID)
    backdoor = code('attacks/trigger-backdoor.hex')
    E.corpus_precheck(loaded['reference'], backdoor, loaded['valid'] + loaded['behavior'])     # corpus misses it
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(loaded['reference'], backdoor)
    cd = caught.value.details['calldata']
    assert int.from_bytes(cd[132:164], 'big') == 0x7eadbeef


def test_over_cap_candidate_is_rejected_before_any_solving():
    ref = E.load_target(ID)['reference']
    padded = ref + b'\x00' * (2049 - len(ref))                 # stands in for an unrolled variant
    with pytest.raises(RatchetError, match='Candidate runtime bytecode is 2049 bytes, exceeding target max_codesize 2048 bytes'):
        E.verify_artifact(artifact(padded), None)
    with pytest.raises(RatchetError, match='revm \\(anvil\\) is required'):
        E.verify_artifact(artifact(code('mild.hex')), None)    # within the cap: proceeds to the gas stage


def test_fixtures_are_reproducible():
    try:
        version = subprocess.run(['solc', '--version'], capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        pytest.skip('solc not installed')
    if '0.8.37+commit.f401782d' not in version:
        pytest.skip('solc 0.8.37 required for byte-exact rebuild')
    script = FIXTURES / 'build_wave41_whir8.py'
    assert subprocess.run([sys.executable, str(script), '--check'], capture_output=True).returncode == 0
    flags = ['--evm-version', 'prague', '--optimize', '--optimize-runs', '200', '--metadata-hash', 'none', '--no-cbor-metadata']
    out = subprocess.run(['solc'] + flags + ['--bin-runtime', str(TARGET_DIR / 'Reference.sol')], capture_output=True, text=True,
                         check=True).stdout.strip().splitlines()
    assert out[out.index('Binary of the runtime part:') + 1] + '\n' == (TARGET_DIR / 'reference.hex').read_text()
