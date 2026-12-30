"""Epoch 3 active-main upstream-pinned targets, `upstream.enforce_spdx`, and `max_codesize` gates.

Verifies:
1. All live Epoch 1, Wave 4.1, `keccak24`, Epoch 2, and `keccak-f1600-24r-evm` `reference_hash`
   digests remain 100% bit-for-bit unchanged.
2. `upstream.enforce_spdx` schema validation, `reference_hash` binding, and `check_source`
   SPDX-License-Identifier enforcement (line comments, block comments, string-literal rejection,
   wrong/conflicting SPDX rejection).
3. All 7 Epoch 3 targets (`ZKNoxHQ/ETHFALCON@main`, `ZKNoxHQ/ETHDILITHIUM@main`,
   `leanEthereum/leanPCS@main`):
   - rebuild byte-for-byte from `Reference.sol` under `solc 0.8.37+commit.f401782d`,
   - satisfy `len(reference) <= max_codesize <= 24576`,
   - agree bit-for-bit with the independent Python `GF(2^128)` / WHIR model (3C),
   - pass `verify_artifact` end-to-end on their gas-improved `artifact.json` fixtures,
   - reject candidates missing `SPDX-License-Identifier: MIT` or exceeding `max_codesize`,
   - reject all 21 adversarial attack fixtures with concretely replayed `Counterexample`s,
     including rare-trigger backdoors that evade the pre-check corpus and are caught by Z3 alone.
"""
import json
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
pytest.importorskip('z3')

from ratchet import corpus_epoch3 as CE, evm_gas as G, evm_miter as E, symbolic_evm as S  # noqa: E402
from ratchet.common import Counterexample, RatchetError  # noqa: E402

TARGETS = ROOT / 'ratchet' / 'targets'
FIXTURES = ROOT / 'tests' / 'fixtures' / 'ratchet'
EPOCH3_FIXTURES = FIXTURES / 'epoch3'

# Live ResearchV6 ledger digests: never change any of these.
FROZEN_EVM = {
    'ethfalcon-ntt64-norm-evm': '6bc99c3c170f37e05f6669945814f8c67115bf7d039a2be6e304765cc5e7db0b',
    'mldsa-ntt64-norm-evm': '1aae809031db09aa3951f9f5ddc2fbad369d6f1cce1a1410cbcee3312e333797',
    'sphincs-fors-wots-evm': '399175f74fab92bb97e76883ba1108a1928dc94a85ecdd57a1063f09ebfc58f6',
    'whir-pcs-fold-evm': 'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2',
    'whir-johnson128-coset8-evm': 'cdc17dfcda92e8e704c6937bdc5cc196d89451b3c919d191c7aa0bb3f8c37807',
    'shake256-keccak-perm-evm': '5516116a28a129498cc84856b04005d8b955683dd128bc33b4a32db99bf5a3d3',
    'mldsa-nttfw256-packed-evm': '18a7f5df8a84c4943d81339f7e03c4d311ebcf7c4a3cce759247fac2eb9e59fc',
    'mldsa-nttinv256-packed-evm': '98637628e6ffaa8393ccc93819ff6878343b9f134e38a2f97c5dd2404b3a5ce7',
    'mldsa-unpackz256-packed-evm': '0ed55cdf4a048b4e8c58b9e32e89269eb7c1939e87fdfed0629dd92ddcd93dd3',
}
FROZEN_KECCAK24 = '7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'
FROZEN_STAGED = 'e5607ab76d300a6fba3759e0adc870f3d6bf2466ba3c3dee7d6f38ce6000ce80'

UPSTREAM_PINS = {
    'ZKNoxHQ/ETHFALCON': '5d60fa17f98fc1ca5f1791d9145c5d81a18b6152',
    'ZKNoxHQ/ETHDILITHIUM': 'f9f4fe1d84e68304b425e054c273c276fe44ba11',
    'leanEthereum/leanPCS': '38432076ad4b8154f427f4e0eb851e8f799d8dc3',
    'leanEthereum/leanVM': 'b813e6792f81be77b6b6bef8baae539a0426fe48',
    'glaux-eth/pq-stark-prover': '6c03b1df0789f31151723ff8309159eeb2ab0f08',
    'nconsigny/evm-pq-verifiers': '1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff',
}

UPSTREAM_EXAMPLE = {
    'repository': 'example-org/example-verifier',
    'commit': '0123456789abcdef0123456789abcdef01234567',
    'path': 'src/Verifier.sol',
    'function': 'mul',
    'license': 'MIT',
}
YUL = {'language': 'Yul', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}
OPT10K = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 10000, 'via_ir': False}
OPT200 = {'language': 'Solidity', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}

# Pinned Epoch 3 target configs: target -> (reference_hash, baseline_value, min_step_delta, hard_bound, max_codesize, tweak_gas)
EPOCH3 = {
    'ethfalcon-nttfw512-evm': (
        '7173be32fe5bd1aa118a9ba2d73b7ac775dc102f40dda2572b7b6b08e053180d',
        555221, 5550, 12000, 2145, 543597,
    ),
    'ethfalcon-nttinv512-evm': (
        '84660df9d73d8d65db61283d667ad06794c8c2efa3580f903d3442b5fc6a7ddf',
        590382, 5900, 12000, 2378, 582702,
    ),
    'ethfalcon-normalize512-evm': (
        '99c5dfc041b2722d803f5b09a537da8b41e31314556b12ce9bc8b03cded1593c',
        301812, 3000, 4000, 989, 288500,
    ),
    'ethfalcon-core-evm': (
        'b5d53aee291ec5ab74603084342561dc9eb7d97187198f6f46c3b56aca7baece',
        1305990, 13000, 25000, 4045, 1286022,
    ),
    'ethdilithium-nttfw256-evm': (
        '09c71645dcc0a978df77f7ad7024c94e3bdd63ee92d2b54803b741e64a7ce010',
        265723, 2650, 6000, 2353, 258183,
    ),
    'ethdilithium-nttinv256-evm': (
        '333a44e50123956e1e2f2001fe379262c88e0af910d33c1bd749045d1a229282',
        281604, 2800, 6000, 2397, 275976,
    ),
    'ethdilithium-bitunpack-evm': (
        '8f9b9f40c7b9459537eb50a65cf78283da752c6cd896238bf351e128247ab97d',
        142586, 1450, 2500, 1153, 129498,
    ),
    'leanpcs-gf128-mulfield-coset8-evm': (
        '3f4bcac282d3e15c1923d9ebf4ff39a1c634d3b379bebbcfbfd06653b8b5da53',
        161193, 1600, 3000, 2048, 129840,
    ),
    'leanpcs-privacy-piop-sumcheck-evm': (
        '6fc040e9e322c592f4e71d55a16f92686e53928457d206bc8d471e603a4d87cd',
        276027, 2750, 3500, 2048, 222147,
    ),
    'leansphincs-144bit-wotsc-leaf-evm': (
        'e7b9f9c3e9f24e05f8f7bd25279690bf5e50b3f8bcb9b7af9e5007a64768bef2',
        75701, 760, 2500, 2048, 24005,
    ),
    'quorum-precomputed-quotient-evm': (
        'aed92bcea0ca53ddf3a42ebd9e0620d93ad881058afe23381b316c89c428f2b1',
        4148, 40, 400, 2048, 4024,
    ),
    'fndsa512-product-evm': (
        'be03d3248accc14fae3a62c445ba4d77cb5033d86bdbc271c27d0f0f154dda39',
        44206, 440, 4000, 2048, 43691,
    ),
    'mldsa65-unpackz-evm': (
        'a87e901c330224d633d070dc109de25456d54d4c59122989bb29848f71b153e6',
        12345, 120, 1500, 2048, 11779,
    ),
    'keccak4y-round-evm': (
        '48f6523d035427c0849315c58a8836e212f63159b9d42d0833058a886beac8ea',
        3151, 30, 400, 4096, 3082,
    ),
    'p521-field-mul-evm': (
        '2be01f8e80c77e5cef99f659387b484c3cdc57fc668eb7ecbde3fcad428f831e',
        1037, 10, 150, 2048, 835,
    ),
}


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


def _temp_spdx_target(tmp_path, monkeypatch, upstream_overrides=None, ref_spdx='// SPDX-License-Identifier: MIT\n'):
    folder = tmp_path / 'koalabear-ext5-mul-evm'
    shutil.copytree(FIXTURES / 'koalabear-ext5-mul-evm', folder)
    ref_path = folder / 'Reference.sol'
    raw_ref = '\n'.join(l for l in ref_path.read_text().splitlines() if 'SPDX-License-Identifier' not in l) + '\n'
    ref_path.write_text(ref_spdx + raw_ref)
    target = json.loads((folder / 'target.json').read_text())
    target['require_source'] = True
    target['upstream'] = {**UPSTREAM_EXAMPLE, **(upstream_overrides or {})}
    (folder / 'target.json').write_text(json.dumps(target, indent=2) + '\n')
    monkeypatch.setattr(E, 'TARGET_ROOTS', [TARGETS, tmp_path])
    return folder


# ----------------------------------------------------------------------------- frozen hashes & SPDX policy


def test_all_epoch1_and_epoch2_reference_hashes_are_bit_for_bit_unchanged():
    for tid, digest in FROZEN_EVM.items():
        assert E.ratchet_config(tid)['reference_hash'] == digest, tid
    from ratchet import evm_staged_keccak as SK, keccak_miter as KM
    assert KM.ratchet_config()['reference_hash'] == FROZEN_KECCAK24
    assert SK.ratchet_config('keccak-f1600-24r-evm')['reference_hash'] == FROZEN_STAGED


def test_enforce_spdx_binds_into_reference_hash_only_when_enabled(tmp_path, monkeypatch):
    _temp_spdx_target(tmp_path, monkeypatch, upstream_overrides={})
    loaded_no = E.load_target('koalabear-ext5-mul-evm')
    seen_no = {}
    real = E.canonical
    E.canonical = lambda v: seen_no.setdefault('d', v) and real(v)
    try:
        hash_no = E.reference_hash(loaded_no)
    finally:
        E.canonical = real
    assert 'spdx_rule' not in seen_no['d']

    _temp_spdx_target(tmp_path / 'sub', monkeypatch, upstream_overrides={'enforce_spdx': True})
    loaded_yes = E.load_target('koalabear-ext5-mul-evm')
    seen_yes = {}
    E.canonical = lambda v: seen_yes.setdefault('d', v) and real(v)
    try:
        hash_yes = E.reference_hash(loaded_yes)
    finally:
        E.canonical = real
    assert seen_yes['d']['spdx_rule'] == 'artifact.source must carry a comment header SPDX-License-Identifier: MIT'
    assert hash_yes != hash_no


@pytest.mark.parametrize('overrides,ref_spdx,error', [
    ({'enforce_spdx': False}, '// SPDX-License-Identifier: MIT\n', 'enforce_spdx must be true'),
    ({'enforce_spdx': 1}, '// SPDX-License-Identifier: MIT\n', 'enforce_spdx must be true'),
    ({'enforce_spdx': 'true'}, '// SPDX-License-Identifier: MIT\n', 'enforce_spdx must be true'),
    ({'enforce_spdx': True, 'license': 'MIT; rm -rf /'}, '// SPDX-License-Identifier: MIT\n', 'valid SPDX expression'),
    ({'enforce_spdx': True}, '', 'Reference source must carry'),
    ({'enforce_spdx': True}, '// SPDX-License-Identifier: Apache-2.0\n', 'Reference source must carry'),
])
def test_enforce_spdx_target_schema_is_strict(tmp_path, monkeypatch, overrides, ref_spdx, error):
    _temp_spdx_target(tmp_path, monkeypatch, upstream_overrides=overrides, ref_spdx=ref_spdx)
    with pytest.raises(RatchetError, match=error):
        E.load_target('koalabear-ext5-mul-evm')


def test_check_spdx_accepts_valid_comments_and_rejects_missing_mismatched_or_string_spoofed():
    E.check_spdx('// SPDX-License-Identifier: MIT\npragma solidity 0.8.37;\ncontract C {}', 'MIT')
    E.check_spdx('/* SPDX-License-Identifier: MIT */\nobject "C" { code { stop() } }', 'MIT')
    E.check_spdx('/**\n * SPDX-License-Identifier: MIT\n */\ncontract C {}', 'MIT')
    E.check_spdx('// SPDX-License-Identifier: CC0-1.0 OR MIT OR Apache-2.0\ncontract C {}', 'MIT')
    E.check_spdx('// SPDX-License-Identifier: CC0-1.0 OR MIT OR Apache-2.0\ncontract C {}', 'Apache-2.0')
    for bad in [
        'pragma solidity 0.8.37;\ncontract C {}',
        '// SPDX-License-Identifier: GPL-3.0-only\ncontract C {}',
        '// SPDX-License-Identifier: MIT OR Apache-2.0\ncontract C {}',
        '// SPDX-License-Identifier: MIT\n// SPDX-License-Identifier: Apache-2.0\ncontract C {}',
        'contract C { string constant S = "// SPDX-License-Identifier: MIT"; }',
        '/* unterminated SPDX-License-Identifier: MIT',
    ]:
        with pytest.raises(RatchetError, match='SPDX-License-Identifier|[Uu]nterminated'):
            E.check_spdx(bad, 'MIT')


@needs_solc
def test_check_source_enforces_spdx_before_accepting_candidate(tmp_path, monkeypatch):
    folder = _temp_spdx_target(tmp_path, monkeypatch, upstream_overrides={'enforce_spdx': True})
    raw_yul = '\n'.join(l for l in (folder / 'Candidate.yul').read_text().splitlines() if 'SPDX-License-Identifier' not in l) + '\n'
    code = bytes.fromhex((folder / 'candidate.hex').read_text().strip())
    t = E.load_target('koalabear-ext5-mul-evm')['target']

    # Missing SPDX -> rejected
    with pytest.raises(RatchetError, match='SPDX-License-Identifier: MIT'):
        E.check_source(t, {'source': raw_yul, 'compiler': YUL}, code)
    # Wrong SPDX -> rejected
    with pytest.raises(RatchetError, match='SPDX-License-Identifier: MIT'):
        E.check_source(t, {'source': '// SPDX-License-Identifier: GPL-3.0\n' + raw_yul, 'compiler': YUL}, code)
    # Valid line or block SPDX -> accepted and reported
    rep1 = E.check_source(t, {'source': '// SPDX-License-Identifier: MIT\n' + raw_yul, 'compiler': YUL}, code)
    rep2 = E.check_source(t, {'source': '/* SPDX-License-Identifier: MIT */\n' + raw_yul, 'compiler': YUL}, code)
    assert rep1['spdx'] == 'MIT' and rep2['spdx'] == 'MIT'


# ----------------------------------------------------------------------------- enrolled Epoch 3 targets


def test_epoch3_targets_are_pinned_to_active_main_with_spdx_and_max_codesize():
    assert len(EPOCH3) == 10
    for tid, (digest, baseline, step, hard_bound, max_cs, _) in EPOCH3.items():
        loaded = E.load_target(tid)
        t = loaded['target']
        assert t['require_source'] is True
        assert t['upstream']['enforce_spdx'] is True
        assert t['upstream']['license'] == 'MIT'
        assert t['upstream']['commit'] == UPSTREAM_PINS[t['upstream']['repository']]
        assert t['max_codesize'] == max_cs and len(loaded['reference']) <= max_cs <= 24576
        cfg = E.ratchet_config(tid)
        assert cfg['reference_hash'] == digest
        assert (cfg['baseline_value'], cfg['min_step_delta'], cfg['hard_bound']) == (baseline, step, hard_bound)
        assert 0.009 <= step / baseline <= 0.011 and 1 <= hard_bound <= baseline - step
        ref_sol = (TARGETS / tid / 'Reference.sol').read_text()
        E.check_spdx(ref_sol, 'MIT', 'Reference.sol')
        assert f"Upstream: {t['upstream']['repository']}@{t['upstream']['commit']}" in ref_sol
        for cd in loaded['valid']:
            assert S.run_concrete(loaded['reference'], cd, E.target_limits(t))[0], tid


def test_leanpcs_gf128_reference_matches_eip_mulfield_and_whir_model():
    # Verify Python GF(2^128) model against all 8 official eip-draft-mulfield.md test vectors
    vectors = [
        (0, 0xffffffffffffffff_ffffffffffffffff, 0),
        (1, 0x0123456789abcdef_fedcba9876543210, 0x0123456789abcdef_fedcba9876543210),
        (0x8000000000000000, 2, 0x1b),
        (1 << 64, 1 << 64, (2 << 64) | 1),
        (1 << 64, (2 << 64) | 1, (5 << 64) | 2),
        (3, 5, 0xf),
        (0x0123456789abcdef_1122334455667788, 0xfedcba9876543210_8877665544332211, 0x6bfe016ed9bc44d6_f9b43e74ddd05cd0),
        (0x0123456789abcdef_1122334455667788, 0x4e2d41e3694f04a5_1009195a7455a396, 1),
        (1 << 127, 1 << 127, 0x80000000000000af_c00000000000005a),
    ]
    for a, b, exp in vectors:
        assert CE.gf128_mul(a, b) == exp
    loaded = E.load_target('leanpcs-gf128-mulfield-coset8-evm')
    oks = []
    for cd in loaded['valid']:
        ok, ret, _, _ = S.run_concrete(loaded['reference'], cd)
        assert ok and len(ret) == 64
        words = [int.from_bytes(cd[4 + 32 * i: 36 + 32 * i], 'big') for i in range(12)]
        exp_folded, exp_ok = CE.gf128_fold_coset8(words[:8], words[8:11], words[11])
        assert int.from_bytes(ret[:32], 'big') == exp_folded
        assert int.from_bytes(ret[32:64], 'big') == int(exp_ok)
        oks.append(bool(exp_ok))
    assert True in oks and False in oks


@needs_solc
def test_epoch3_references_rebuild_byte_for_byte_from_upstream_source():
    for tid in EPOCH3:
        spec = json.loads((TARGETS / tid / 'target.json').read_text())
        comp = OPT200 if '--optimize-runs 200' in spec['reference']['compiler'] else OPT10K
        built = E.compile_source((TARGETS / tid / 'Reference.sol').read_text(), comp)
        assert built == E.load_target(tid)['reference'], tid


@needs_solc
@needs_anvil
@pytest.mark.parametrize('target', sorted(EPOCH3) if EPOCH3 else ['ethfalcon-nttfw512-evm'])
def test_epoch3_tweak_fixture_passes_end_to_end_and_enforces_spdx_and_codesize(target):
    artifact = json.loads((EPOCH3_FIXTURES / target / 'artifact.json').read_text())
    tweak_hex = (EPOCH3_FIXTURES / target / 'tweak.hex').read_text().strip()
    assert artifact['bytecode'] == '0x' + tweak_hex
    digest, baseline, step, _, max_cs, tweak_gas = EPOCH3[target]
    assert len(bytes.fromhex(tweak_hex)) <= max_cs
    with G.Anvil(G.binary_path()) as anvil:
        result = E.verify_artifact(artifact, anvil)
    assert result['baseline_value'] == baseline == result['report']['reference_worst_case']['revm_gas']
    assert result['metric_value'] == tweak_gas <= baseline - step
    assert result['reference_hash'] == digest
    assert result['report']['source']['solc'] == E.SOLC_PIN
    assert result['report']['source']['spdx'] == 'MIT'
    if target not in ('leanpcs-privacy-piop-sumcheck-evm', 'leansphincs-144bit-wotsc-leaf-evm'):
        assert result['report']['symbolic_hashes'] == 0
    else:
        assert result['report']['symbolic_hashes'] > 0

    # Candidate missing SPDX header is rejected before solving
    no_spdx = '\n'.join(l for l in artifact['source'].splitlines() if 'SPDX-License-Identifier' not in l) + '\n'
    no_spdx_code = E.compile_source(no_spdx, artifact['compiler'])
    with pytest.raises(RatchetError, match='SPDX-License-Identifier: MIT'):
        E.verify_artifact({**artifact, 'source': no_spdx, 'bytecode': '0x' + no_spdx_code.hex()}, None)

    # Candidate exceeding max_codesize is rejected before solving
    oversized = '0x' + '00' * (max_cs + 1)
    with pytest.raises(RatchetError, match='max_codesize'):
        E.verify_artifact({**artifact, 'bytecode': oversized}, None)


def _epoch3_attacks():
    return sorted((p.parts[-3], p.stem) for p in EPOCH3_FIXTURES.glob('*/attacks/*.hex'))


def _attack_bytes(target, name):
    return bytes.fromhex((EPOCH3_FIXTURES / target / 'attacks' / f'{name}.hex').read_text().strip())


def test_epoch3_attack_fixtures_exist_for_every_target():
    attacks = _epoch3_attacks()
    assert {t for t, _ in attacks} == set(EPOCH3) and len(attacks) >= 30


@pytest.mark.parametrize(
    'target,name',
    sorted((p.parts[-3], p.stem) for p in EPOCH3_FIXTURES.glob('*/attacks/*.hex')) or [('ethfalcon-nttfw512-evm', 'skip-last-stage')],
)
def test_epoch3_attacks_are_rejected_with_replayed_counterexamples(target, name):
    loaded = E.load_target(target)
    acode = _attack_bytes(target, name)
    with pytest.raises(Counterexample):
        E.corpus_precheck(loaded['reference'], acode, loaded['valid'] + loaded['behavior'], None, E.target_limits(loaded['target']))
        E.prove_equivalent(loaded['reference'], acode, None, E.target_limits(loaded['target']))


@pytest.mark.parametrize('target,name', [
    ('ethfalcon-nttfw512-evm', 'rare-word0-backdoor'),
    ('ethfalcon-nttinv512-evm', 'rare-word0-backdoor'),
    ('ethdilithium-nttfw256-evm', 'non-canonical-plus-q'),
    ('ethdilithium-nttinv256-evm', 'rare-word0-backdoor'),
    ('ethdilithium-bitunpack-evm', 'rare-prefix-backdoor'),
])
def test_epoch3_rare_backdoors_and_non_canonical_outputs_caught_by_z3_alone(target, name):
    loaded = E.load_target(target)
    acode = _attack_bytes(target, name)
    if 'rare-' in name:
        # Rare trigger evades the entire deterministic corpus, proving Z3 finds the exact trigger!
        E.corpus_precheck(loaded['reference'], acode, loaded['valid'] + loaded['behavior'])
    with pytest.raises(Counterexample, match='replayed concretely'):
        E.prove_equivalent(loaded['reference'], acode)
