"""Phase 2 Gate A soundness & 5-class adversarial mutant test suite for `evm-staged-sphincs-v1`.

Verifies:
  1. Bit-for-bit agreement between `ratchet.sphincs_evm_reference` and `EthLib@7e6e4b9152`
     `_root_.Sphincs.verifyWithKeccak` (`EthLib.Cryptography.HashSignatures.Sphincs.verify` +
     `Sphincs.verifyPermutations` + `proveWithProtocolVerifier`) on a real `7,804`-byte `(pk, msg, sig)`
     test vector (`491` `KECCAK256` calls, `515` permutations, `22,896` intrinsic `KECCAK256` gas)
     and rejecting perturbations.
  2. Concrete + `anvil` (`revm` Prague) execution and full `evm-staged-sphincs-v1` formal proof
     (`verdict == "SOUND"`, `ok == True`) of the assembled reference EVM bytecode.
  3. Deterministic `UNSOUND` rejection (`ok == False`, `verdict == "UNSOUND"`) of all 5 mandatory
     Gate A adversarial mutant classes:
       * Class 1: Swapped Merkle left/right child order (FORS and Hypertree)
       * Class 2: Off-by-one WOTS+C chain (2b) and skipped/relaxed target-sum `T = 128` check (2a)
       * Class 3: Mutated 32-byte `ADRS` field (`addressType`, `keyPair`, `hashOrTreeIndex`)
       * Class 4: Wrong `PK.seed` / `PK.root` slice (4a) and skipped/weakened final `16 B` root check (4b)
       * Class 5: Missing `7,740 B` signature / `7,804 B` calldata length check (accepting `7,805 B`)
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

pytest.importorskip('z3')
pytest.importorskip('pysat')

from ratchet import (  # noqa: E402
    evm_disasm as D,
    evm_gas as G,
    evm_staged_sphincs as SS,
    run as RUN,
    sphincs_evm_reference as R,
    symbolic_evm as S,
)
from ratchet.common import Counterexample, RatchetError  # noqa: E402

LEAN_BIN = Path('/mnt/data/full-lean-v7-stage/bin/lean')
ETHLIB_LIB = Path('/mnt/data/full-lean-v7-stage/EthLib/.lake/build/lib/lean')
ETHLIB_LEAN_PATH = ':'.join([
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/Cli/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/batteries/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/Qq/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/aesop/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/proofwidgets/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/importGraph/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/LeanSearchClient/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/plausible/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/QuantumFoundations/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/cslib/.lake/build/lib/lean',
    '/mnt/data/full-lean-v7-stage/leanVM/formal/fast_fields/.lake/build/lib/lean',
    '/mnt/data/full-lean-v7-stage/leanVM/formal/common/.lake/build/lib/lean',
    '/mnt/data/full-lean-v7-stage/CompPoly/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/mathlib/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/VCVio/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/EthLib/.lake/packages/PolyFun/.lake/build/lib/lean',
    '/mnt/data/full-lean-v7-stage/leanVM/formal/Statement/.lake/build/lib/lean',
    '/mnt/data/full-lean-v7-stage/leanVM/formal/lean_xmss/.lake/build/lib/lean',
    '/mnt/data/full-lean-v7-stage/EthLib/.lake/build/lib/lean',
    '/mnt/data/pnp-ethlib-v7/lean/lib/lean',
])


@pytest.fixture(scope='module')
def anvil():
    binary = G.binary_path()
    if shutil.which(binary) is None and not Path(binary).is_file():
        pytest.skip('anvil (Foundry) not installed')
    with G.Anvil(binary) as a:
        yield a


@pytest.fixture(scope='module')
def ethlib_vector():
    return SS.load_ethlib_vector()


@pytest.fixture(scope='module')
def reference_code():
    code = R.build_reference_bytecode()
    D.disassemble(code)
    return code


# ----------------------------------------------------------------------------- Positive Soundness & EthLib Cross-Check


def test_python_reference_matches_leansphincs_parameters_and_perturbations(ethlib_vector):
    assert len(ethlib_vector) == R.CALLDATA_BYTES == 7804
    trace = R.verify_trace(ethlib_vector)
    assert trace['valid'] is True
    assert trace['keccak_calls'] == 491
    assert trace['intrinsic_keccak_gas'] == 22896
    assert trace['permutations'] == 515
    assert len(trace['fors_leaves']) == 24
    assert len(trace['layers']) == 3
    for layer_rep in trace['layers']:
        assert layer_rep['digit_sum'] == 128

    # Length & single-bit perturbations must all reject
    assert R.verify_calldata(ethlib_vector[:7803]) is False
    assert R.verify_calldata(ethlib_vector + b'\x00') is False
    for offset in (0, 15, 16, 31, 32, 63, 64, 80, 96, 4304, 4307, 5460, 6616, 7803):
        tampered = ethlib_vector[:offset] + bytes([ethlib_vector[offset] ^ 1]) + ethlib_vector[offset + 1:]
        assert R.verify_calldata(tampered) is False, f'Expected rejection at byte offset {offset}'


@pytest.mark.skipif(not (LEAN_BIN.is_file() and ETHLIB_LIB.is_dir()),
                    reason='EthLib@7e6e4b9152 Lean 4.36.0 stage only present on pop')
def test_python_reference_matches_ethlib_lean_eval_bit_for_bit(ethlib_vector):
    scratch_base = os.environ.get('TMPDIR') or '/mnt/data/sphincs-gate-a/tmp'
    Path(scratch_base).mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch_base, prefix='ethlib-eval-') as tmp:
        tmp_dir = Path(tmp)
        bin_path = tmp_dir / 'vec7804.bin'
        bin_path.write_bytes(ethlib_vector)
        lean_file = tmp_dir / 'CrossCheckSphincs.lean'
        lean_file.write_text(
            f'''import EthLib.Cryptography.Proofs.LeanSphincs.Permutations
import EthLib.Execution.Proofs.Evm.ProtocolVerifiers

open EthLib.Base
open EthLib.Execution.Evm
open EthLib.Execution.FrameTransactions
open EthLib.Cryptography.HashSignatures

#eval do
  let ba ← IO.FS.readBinFile "{bin_path.as_posix()}"
  let raw := ba.data
  let pkArr := raw.extract 0 32
  let msgArr := raw.extract 32 64
  let sigArr := raw.extract 64 7804
  if hpk : pkArr.size = 32 then
    if hmsg : msgArr.size = 32 then
      if hsig : sigArr.size = _root_.Sphincs.signatureByteCount then
        let pk : Sphincs.PublicKey := ⟨⟨pkArr, hpk⟩⟩
        let msg : EthLib.Cryptography.HashSignatures.Message := ⟨⟨msgArr, hmsg⟩⟩
        let sig : Sphincs.Signature := ⟨⟨sigArr, hsig⟩⟩
        let okValid := Sphincs.verify pk msg sig
        let permsValid := Sphincs.verifyPermutations pk msg sig
        let badFors := sigArr.set! 32 (sigArr[32]! ^^^ 1)
        let okBadFors :=
          if h1 : badFors.size = _root_.Sphincs.signatureByteCount then
            Sphincs.verify pk msg ⟨⟨badFors, h1⟩⟩
          else true
        let badCtr := sigArr.set! 4243 (sigArr[4243]! ^^^ 1)
        let okBadCtr :=
          if h2 : badCtr.size = _root_.Sphincs.signatureByteCount then
            Sphincs.verify pk msg ⟨⟨badCtr, h2⟩⟩
          else true
        let permsBadCtr :=
          if h2 : badCtr.size = _root_.Sphincs.signatureByteCount then
            Sphincs.verifyPermutations pk msg ⟨⟨badCtr, h2⟩⟩
          else 0
        let badHt := sigArr.set! 7700 (sigArr[7700]! ^^^ 1)
        let okBadHt :=
          if h3 : badHt.size = _root_.Sphincs.signatureByteCount then
            Sphincs.verify pk msg ⟨⟨badHt, h3⟩⟩
          else true
        let pvOk := proveWithProtocolVerifier .leanVM LEANSPHINCS_VERIFIER ⟨pkArr, hpk⟩ ⟨msgArr, hmsg⟩ ⟨sigArr⟩ 13200
        let pvLow := proveWithProtocolVerifier .leanVM LEANSPHINCS_VERIFIER ⟨pkArr, hpk⟩ ⟨msgArr, hmsg⟩ ⟨sigArr⟩ 13199
        IO.println s!"{{okValid}},{{permsValid}},{{okBadFors}},{{okBadCtr}},{{permsBadCtr}},{{okBadHt}},{{pvOk}},{{pvLow}}"
''',
            encoding='utf-8',
        )
        done = subprocess.run(
            [str(LEAN_BIN), str(lean_file)],
            cwd=str(tmp_dir),
            env={'PATH': f'{LEAN_BIN.parent}:/usr/bin:/bin', 'LEAN_PATH': ETHLIB_LEAN_PATH, 'TMPDIR': str(tmp_dir)},
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        assert done.returncode == 0, done.stdout + '\n' + done.stderr
        fields = done.stdout.strip().split(',')
        assert fields == ['true', '515', 'false', 'false', '271', 'false', 'true', 'false']

        # Confirm Python trace matches Lean's exact early-abort permutation count (271) on bad Layer 0 counter
        bad_ctr_cd = (ethlib_vector[:64 + 4243]
                      + bytes([ethlib_vector[64 + 4243] ^ 1])
                      + ethlib_vector[64 + 4244:])
        py_bad_ctr = R.verify_trace(bad_ctr_cd)
        assert py_bad_ctr['valid'] is False
        assert py_bad_ctr['permutations'] == 271


def test_gated_prototype_does_not_enroll_live_target():
    target_files = [p / 'target.json' for p in (ROOT / 'ratchet' / 'targets').iterdir() if (p / 'target.json').is_file()]
    checkers_list = [json.loads(tf.read_text(encoding='utf-8'))['checker'] for tf in target_files]
    checkers = set(checkers_list)
    assert 'evm-staged-sphincs-v1' not in checkers
    assert 'evm-staged-sphincs-v1-prototype' not in checkers
    evm_targets = [c for c in checkers_list if c.startswith('evm-')]
    assert len(evm_targets) == 20  # 20 EVM targets + keccak24/keccak24.json = 21 EVM/circuit targets


def test_reference_evm_bytecode_concrete_and_staged_soundness(reference_code, ethlib_vector, anvil):
    assert 1 <= len(reference_code) <= 24576
    assert reference_code[0] != 0xef

    # Concrete execution in symbolic_evm and anvil (revm Prague)
    ok, ret, gas, reason = S.run_concrete(reference_code, ethlib_vector, limits=SS.SPHINCS_LIMITS)
    a_ok, a_ret, a_gas = anvil.measure(reference_code, ethlib_vector)
    assert ok is True and reason == 'return' and ret == R.WORD_ONE
    assert a_ok is True and a_ret == R.WORD_ONE and a_gas == gas
    assert gas > R.ACCEPT_INTRINSIC_KECCAK_GAS == 22896

    # Full staged formal proof via evm-staged-sphincs-v1
    verdict = SS.check_bytecode(reference_code, anvil=anvil)
    assert verdict['ok'] is True
    assert verdict['verdict'] == 'SOUND'
    assert verdict['checker'] == 'evm-staged-sphincs-v1'
    assert verdict['symbolic_gas'] == verdict['min_accept_gas'] == verdict['concrete_accept_gas'] == gas
    assert verdict['intrinsic_keccak_calls'] == 491
    assert verdict['intrinsic_keccak_gas'] == 22896
    assert verdict['verify_permutations'] == 515
    assert verdict['matched_stage_hashes'] == {
        'h_msg': 2,
        'fors': 265,
        'hypertree_0': 202,
        'hypertree_1': 202,
        'hypertree_2': 204,
    }

    # Also verify run.py registration (`evm-staged-sphincs-v1`) with strict tool pin enforcement on Python 3.12
    artifact_raw = json.dumps({
        'format': 'evm-staged-sphincs-v1',
        'bytecode': '0x' + reference_code.hex(),
    }).encode('utf-8')
    enforce_pins = ('%d.%d' % sys.version_info[:2] == SS.TOOL_PINS['python3'])
    run_res = RUN.check('evm-staged-sphincs-v1', artifact_raw, require_pins=enforce_pins)
    assert run_res['checker'] == 'evm-staged-sphincs-v1'
    assert run_res['metric'] == 'exec_gas'
    assert run_res['metric_value'] == gas
    assert run_res['report']['verdict'] == 'SOUND'


# ----------------------------------------------------------------------------- Gate A: 5 Adversarial Mutant Classes


def _assert_mutant_rejected(mutant_name, anvil, also_pure_symbolic=False):
    code = R.build_reference_bytecode(mutant=mutant_name)
    D.disassemble(code)
    res = SS.check_bytecode(code, anvil=anvil)
    assert res['ok'] is False, f'Mutant {mutant_name} falsely passed full check!'
    assert res['verdict'] == 'UNSOUND'
    if also_pure_symbolic:
        sym = SS.check_bytecode(code, anvil=None, skip_prescreen=True)
        assert sym['ok'] is False, f'Mutant {mutant_name} falsely passed pure-symbolic check!'
        assert sym['verdict'] == 'UNSOUND'
    return res


def test_mutant_class_1_swapped_merkle_child_order_rejected(anvil):
    """Mutant Class 1: Swaps left/right sibling placement (inverts parity bit) in FORS or Hypertree Merkle nodes."""
    r_fors = _assert_mutant_rejected('class1_fors_merkle_swap', anvil, also_pure_symbolic=True)
    r_ht = _assert_mutant_rejected('class1_ht_merkle_swap', anvil)
    assert r_fors['verdict'] == 'UNSOUND' and r_ht['verdict'] == 'UNSOUND'


def test_mutant_class_2a_skipped_or_relaxed_wotsc_sum_check_rejected(anvil, ethlib_vector):
    """Mutant Class 2a: Skips or relaxes the WOTS+C layer digit sum check (`sum != 128`)."""
    # Note: both 2a mutants still accept the valid 7,804 B EthLib vector concretely, so they test pure symbolic soundness!
    for m_name in ('class2a_skip_wotsc_sum', 'class2a_relax_wotsc_sum'):
        mc = R.build_reference_bytecode(mutant=m_name)
        ok, ret, _, _ = S.run_concrete(mc, ethlib_vector, limits=SS.SPHINCS_LIMITS)
        assert ok is True and ret == R.WORD_ONE
        res = _assert_mutant_rejected(m_name, anvil)
        assert 'soundness_accept' in res['reason'] or 'UNSOUND' in res['reason']


def test_mutant_class_2b_off_by_one_wotsc_chain_steps_rejected(anvil):
    """Mutant Class 2b: Off-by-one WOTS+C chain starting step index (`stepIdx`) or step count."""
    _assert_mutant_rejected('class2b_wotsc_step_start_off_by_one', anvil)
    _assert_mutant_rejected('class2b_wotsc_step_limit_off_by_one', anvil)


def test_mutant_class_3_mutated_32byte_adrs_field_rejected(anvil):
    """Mutant Class 3: Corrupts a 32-byte ADRS field (`addressType`, `keyPair`, or `hashOrTreeIndex`)."""
    _assert_mutant_rejected('class3_fors_adrs_type', anvil)
    _assert_mutant_rejected('class3_ht_adrs_keypair_leak', anvil)
    _assert_mutant_rejected('class3_wotsc_chain_adrs_offset', anvil)


def test_mutant_class_4a_wrong_pk_seed_or_pk_root_slice_rejected(anvil):
    """Mutant Class 4a: Reads `PK.seed` or `PK.root` from wrong calldata offset."""
    _assert_mutant_rejected('class4a_pk_seed_wrong_slice', anvil)
    _assert_mutant_rejected('class4a_pk_root_wrong_slice', anvil)


def test_mutant_class_4b_skipped_or_weakened_final_root_check_rejected(anvil, ethlib_vector):
    """Mutant Class 4b: Weakens final `16 B` `root == PK.root` check to 64 bits or skips it completely."""
    # `class4b_weak_64bit_root_check` accepts the valid vector AND rejects all 16 concrete probes,
    # proving that symbolic CaDiCaL + Z3 catches 2^-64 partial-comparison bugs invisible to test vectors!
    weak64 = R.build_reference_bytecode(mutant='class4b_weak_64bit_root_check')
    assert SS.concrete_prescreen(weak64, anvil=anvil, valid_vec=ethlib_vector)['probes'] == 16
    r_weak = _assert_mutant_rejected('class4b_weak_64bit_root_check', anvil)
    assert 'soundness_accept' in r_weak['reason']

    _assert_mutant_rejected('class4b_skip_final_root_check', anvil)


def test_mutant_class_5_missing_7804_calldata_length_check_rejected(anvil, ethlib_vector):
    """Mutant Class 5: Omits strict `calldatasize == 7804` check so `7,805 B` trailing garbage is accepted."""
    trailing_7805 = ethlib_vector + b'\xaa'
    for m_name in ('class5_missing_calldatasize_check', 'class5_trailing_bytes_allowed'):
        mc = R.build_reference_bytecode(mutant=m_name)
        ok, ret, _, _ = S.run_concrete(mc, trailing_7805, limits=SS.SPHINCS_LIMITS)
        assert ok is True and ret == R.WORD_ONE, f'{m_name} should concretely accept 7,805 B trailing calldata'
        res = _assert_mutant_rejected(m_name, anvil)
        assert 'calldatasize' in res['reason'] or '7804' in res['reason'] or '7,804' in res['reason']

        # Also prove symbolic Stage 0 (`cds != 7804`) independently rejects without relying on concrete probes!
        ipdoms = SS.compute_ipdoms(mc)
        with pytest.raises((Counterexample, RatchetError)):
            SS.prove_stage0_calldatasize_guard(mc, ipdoms)
