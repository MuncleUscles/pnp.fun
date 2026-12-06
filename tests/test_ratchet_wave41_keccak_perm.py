"""Wave 4.1 target `shake256-keccak-perm-evm`: a 3-round FIPS-202 Keccak-f[1600] slice.

Reference vs independent model (FIPS-202 zero-state vectors), pins, the anvil-scored
baseline, a mild candidate, adversarial variants, a corpus-evading trigger and the
max_codesize cap. revm tests skip without anvil.
"""
import hashlib
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
z3 = pytest.importorskip('z3')

from ratchet import evm_gas as G, evm_miter as E, keccak_ref as K, symbolic_evm as S  # noqa: E402
from ratchet import corpus_keccak_perm as P  # noqa: E402  (after evm_miter: evm_corpora registers it)
from ratchet.common import Counterexample, RatchetError  # noqa: E402

TARGET = 'shake256-keccak-perm-evm'
TARGETS = ROOT / 'ratchet' / 'targets'
FIXTURES = ROOT / 'tests' / 'fixtures' / 'ratchet'
LAUNCH = FIXTURES / 'launch' / TARGET
HAS_ANVIL = G.available(G.binary_path())
needs_anvil = pytest.mark.skipif(not HAS_ANVIL, reason='anvil (Foundry) not installed')
REF_HASH = '5516116a28a129498cc84856b04005d8b955683dd128bc33b4a32db99bf5a3d3'
BASELINE, MILD = 71420, 69659
ATTACKS = ['no-canonical-check', 'offset-not-multiple', 'rc-off-by-one']
# KeccakF-1600-IntermediateValues: the zero state permuted once.
ZERO_ONCE = ('F1258F7940E1DDE7 84D5CCF933C0478A D598261EA65AA9EE BD1547306F80494D 8B284E056253D057 FF97A42D7F8E6FD4 '
             '90FEE5A0A44647C4 8C5BDA0CD6192E76 AD30A6F71B19059C 30935AB7D08FFC64 EB5AA93F2317D635 A9A6E6260D712103 '
             '81A57C16DBCF555F 43B831CD0347C826 01F22F1A11A5569F 05E5635A21D9AE61 64BEFEF28CC970F2 613670957BC46611 '
             'B87C5A554FD00ECB 8C3EE88A1CCF32C8 940C7922AE3A2614 1841F924A2C509E4 16F53526E70465C2 75F644E97F30A13B '
             'EAF1FF7B5CECA249')


@pytest.fixture(autouse=True)
def fixture_targets(monkeypatch):
    monkeypatch.setattr(E, 'TARGET_ROOTS', [TARGETS, FIXTURES])


def code(name):
    return bytes.fromhex((LAUNCH / name).read_text().strip())


def artifact(name):
    folder = TARGETS / TARGET if name == 'reference.hex' else LAUNCH
    return {'format': 'evm-equivalence-v1', 'target': TARGET, 'bytecode': '0x' + (folder / name).read_text().strip()}


def words_of(data, count):
    return [int.from_bytes(data[32 * i: 32 * i + 32], 'big') for i in range(count)]


def call(ref, sel, words, offset):
    ok, ret, _, _ = S.run_concrete(ref, bytes.fromhex(sel) + b''.join(w.to_bytes(32, 'big') for w in words + [offset]))
    return words_of(ret, 7) if ok else None


def test_model_is_fips202_keccak_f1600():
    zero_once = [int(h, 16) for h in ZERO_ONCE.split()]
    words = P.pack_lanes([0] * 25)
    for offset in range(0, 24, 3):
        words = P.keccak_perm_slice(words, offset)
    assert P.unpack_lanes(words) == zero_once
    state = [int.from_bytes(hashlib.sha256(bytes([i])).digest()[:8], 'little') for i in range(25)]
    assert P.unpack_lanes(P.keccak_perm_slice(P.pack_lanes(state), 9)) == K.keccak_rounds(state, 9, 3)
    assert P.unpack_lanes(P.pack_lanes(state)) == state and P.pack_lanes(state)[6] >> 64 == 0
    bad = [P.pack_lanes(state)[:6] + [1 << 64]]
    assert [P.keccak_perm_slice(w, o) for w, o in [(bad[0], 0), (P.pack_lanes(state), 1), (P.pack_lanes(state), 24)]] == [None] * 3


def test_target_pins_fit_the_contract_and_corpus():
    loaded = E.load_target(TARGET)
    t = loaded['target']
    cfg = E.ratchet_config(TARGET)
    assert cfg['reference_hash'] == REF_HASH and cfg['baseline_value'] == BASELINE
    assert 0.009 <= cfg['min_step_delta'] / cfg['baseline_value'] <= 0.02
    assert 1 <= cfg['hard_bound'] <= cfg['baseline_value'] - cfg['min_step_delta']
    assert t['selector'] == K.keccak256(t['abi'].encode())[:4].hex() == '99319c97'
    assert t['max_codesize'] == 2048 and len(loaded['reference']) <= 1536       # well under the cap
    assert sorted(p.name for p in (TARGETS / TARGET).iterdir()) == ['Reference.sol', 'reference.hex', 'target.json']
    assert 'encodePacked' not in (TARGETS / TARGET / 'Reference.sol').read_text()


def test_reference_matches_independent_model_on_every_corpus_vector():
    loaded = E.load_target(TARGET)
    ref = loaded['reference']
    outcomes = []
    for cd in loaded['valid'] + loaded['behavior']:
        ok, ret, _, _ = S.run_concrete(ref, cd)
        well_formed = len(cd) >= P.CALLDATA_SIZE and cd[:4].hex() == '99319c97'
        words = words_of(cd[4:], 8) if well_formed else None
        expect = P.keccak_perm_slice(words[:7], words[7]) if well_formed else None
        assert ok == (expect is not None)
        if ok:
            assert ret == b''.join(w.to_bytes(32, 'big') for w in expect)
        outcomes.append(ok)
    # valid vectors succeed; canonicity/offset vectors revert; malformed: short, trailing (accepted, as by the
    # Solidity ABI decoder), selector-only, empty, wrong selector
    assert outcomes == [True] * 8 + [False] * 6 + [False, True, False, False, False]
    offsets = sorted(int.from_bytes(cd[-32:], 'big') for cd in loaded['valid'])
    assert offsets == [0, 3, 6, 9, 12, 15, 18, 21]


def test_eight_reference_slices_compose_to_keccak_f1600():
    ref = E.load_target(TARGET)['reference']
    for lanes in ([0] * 25, [int.from_bytes(hashlib.sha256(b'k' + bytes([i])).digest()[:8], 'big') for i in range(25)]):
        words = P.pack_lanes(lanes)
        for offset in range(0, 24, 3):
            words = call(ref, '99319c97', words, offset)
        assert P.unpack_lanes(words) == K.keccak_f1600(lanes)
        assert words[6] >> 64 == 0
    assert P.unpack_lanes(P.pack_lanes(K.keccak_f1600([0] * 25))) == [int(h, 16) for h in ZERO_ONCE.split()]


def test_round_offset_check_adds_no_symbolic_paths():
    """Branch-free round-constant lookup: the symbolic roundOffset never forks the round loop."""
    paths = S.execute(E.load_target(TARGET)['reference'], S.Shared(S.Calldata()), 'reference')
    assert sum(1 for p in paths if p.ok) == 1 and len(paths) <= 8


@needs_anvil
def test_reference_scores_its_baseline_and_mild_candidate_beats_it():
    cfg = E.ratchet_config(TARGET)
    with G.Anvil(G.binary_path()) as anvil:
        start = time.monotonic()
        result = E.verify_artifact(artifact('mild.hex'), anvil)
        elapsed = time.monotonic() - start
        assert E.verify_artifact(artifact('reference.hex'), anvil)['metric_value'] == BASELINE
    assert (result['baseline_value'], result['metric_value']) == (BASELINE, MILD)
    assert MILD <= BASELINE - cfg['min_step_delta'] and result['reference_hash'] == REF_HASH
    worst = result['report']['candidate_worst_case']
    assert worst['gas'] == worst['revm_gas'] == MILD
    assert len(code('mild.hex')) <= 2048
    assert elapsed < 120                                         # ~10 s locally


@needs_anvil
@pytest.mark.parametrize('name', ATTACKS)
def test_attacks_are_rejected_with_replayed_counterexamples(name):
    with G.Anvil(G.binary_path()) as anvil:
        with pytest.raises(Counterexample, match='NOT equivalent'):
            E.verify_artifact(artifact('attacks/%s.hex' % name), anvil)


def test_trigger_backdoor_evades_the_corpus_but_not_z3():
    loaded = E.load_target(TARGET)
    backdoor = code('attacks/trigger-backdoor.hex')
    E.corpus_precheck(loaded['reference'], backdoor, loaded['valid'] + loaded['behavior'])     # corpus misses it
    with pytest.raises(Counterexample) as caught:
        E.prove_equivalent(loaded['reference'], backdoor)
    assert caught.value.details['calldata'][4:36] == bytes.fromhex('deadbeef' * 8)


def test_unrolled_reference_is_rejected_by_max_codesize():
    unrolled = code('attacks/over-cap-unrolled.hex')
    assert len(unrolled) > 2048
    ref = E.load_target(TARGET)['reference']
    cd = E.load_target(TARGET)['valid'][2]
    assert S.run_concrete(unrolled, cd)[:2] == S.run_concrete(ref, cd)[:2]              # equivalent, just too big
    with pytest.raises(RatchetError, match='exceeding target max_codesize 2048'):
        E.verify_artifact(artifact('attacks/over-cap-unrolled.hex'), None)
