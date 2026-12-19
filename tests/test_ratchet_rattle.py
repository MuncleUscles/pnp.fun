import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ratchet import antt_false, rattle_json
from ratchet.common import RatchetError
import scripts.verify_ratchet as verify_ratchet


class RattleAndAnttCheckerTests(unittest.TestCase):
    def test_ratchet_configs_pin_valid_64hex_reference_hashes(self):
        cfg_json = rattle_json.ratchet_config()
        self.assertEqual(cfg_json['id'], 'rfc8259-json-x86')
        self.assertEqual(cfg_json['checker'], 'rattle-json-v1')
        self.assertEqual(cfg_json['direction'], 'minimize')
        self.assertEqual(cfg_json['reference_hash'], '7ba71df8069b60a139dfd23a3118a3754f0e07f31caf6d5eaa9e148709d3abde')

        cfg_v2 = rattle_json.ratchet_config('rfc8259-json-x86-v2')
        self.assertEqual(cfg_v2['id'], 'rfc8259-json-x86-v2')
        self.assertEqual(cfg_v2['baseline_value'], 1899)
        self.assertEqual(cfg_v2['min_step_delta'], 25)
        self.assertEqual(cfg_v2['hard_bound'], 0)
        self.assertEqual(len(cfg_v2['reference_hash']), 64)

        cfg_ctf = antt_false.ratchet_config()
        self.assertEqual(cfg_ctf['id'], 'antt-kernel-false-ctf')
        self.assertEqual(cfg_ctf['checker'], 'antt-false-v1')
        self.assertEqual(cfg_ctf['direction'], 'maximize')
        self.assertEqual(len(cfg_ctf['reference_hash']), 64)

    def test_verify_ratchet_docker_flags_keep_tmp_noexec_and_isolate_exec_tmpfs(self):
        evm_cmd = verify_ratchet.docker_command(Path('/tmp/in'), 'sha256:' + 'a' * 64, 'c1', checker='evm-equivalence-v1')
        self.assertIn('--tmpfs=/tmp:rw,noexec,nosuid,size=256m', evm_cmd)
        self.assertFalse(any('/run/rattle-bin' in flag for flag in evm_cmd))

        ctf_cmd = verify_ratchet.docker_command(Path('/tmp/in'), 'sha256:' + 'a' * 64, 'c2', checker='antt-false-v1')
        self.assertIn('--tmpfs=/tmp:rw,noexec,nosuid,size=1536m', ctf_cmd)
        self.assertFalse(any('/run/rattle-bin' in flag for flag in ctf_cmd))

        rj_cmd = verify_ratchet.docker_command(Path('/tmp/in'), 'sha256:' + 'a' * 64, 'c3', checker='rattle-json-v1')
        self.assertIn('--network=none', rj_cmd)
        self.assertIn('--read-only', rj_cmd)
        self.assertIn('--cap-drop=ALL', rj_cmd)
        self.assertIn('--tmpfs=/tmp:rw,noexec,nosuid,size=1536m', rj_cmd)
        self.assertIn('--tmpfs=/run/rattle-bin:rw,exec,nosuid,nodev,mode=1777,size=64m', rj_cmd)

    def test_rattle_json_static_check_blocks_threat_model_exploits(self):
        good = {
            'format': 'rattle-json-v1',
            'target': 'rfc8259-json-x86',
            'source': (
                '#![targets("x86_64-linux")]\n#![total]\n'
                '// No zmm0 or Avx512 used\n'
                "const LUT: &'static [u8; 2] = &[0, 1];\n"
                'pub fn parse_json(b: &[u8]) -> Option<u64> { let _ = (b, LUT); None }\n'
            ),
            'proofs': {'Lib.antt': 'from RattleGenerated.Prelude use ThisTarget\nabbrev f {ℓ} (A : Type ℓ) : Type ℓ = A\n'},
        }
        stats = rattle_json.static_check_artifact(good)
        self.assertEqual(stats['antt_files'], 1)

        bad_cases = [
            {**good, 'source': good['source'] + 'extern "C" { fn f(); }\n'},
            {**good, 'source': good['source'] + 'fn g() { std::alloc::out_of_memory(); }\n'},
            {**good, 'source': good['source'] + 'fn h() { let _ = zmm0; }\n'},
            {**good, 'source': good['source'] + 'static CACHE: u64 = 0;\n'},
            {**good, 'source': good['source'] + 'use core::sync::atomic::AtomicU64;\n'},
            {**good, 'source': good['source'] + 'fn e() { let _ = var_bytes("RATTLE_BENCH_ITERS"); }\n'},
            {**good, 'source': good['source'] + '#[r#partial]\nfn p() {}\n'},
            {**good, 'source': good['source'].replace('#![total]\n', '')},
            {**good, 'source': good['source'] + 'const S: &str = "seatCategoryNames";\n'},
            {**good, 'proofs': {'Lib.antt': 'axiom bad : 1 ≡ 2\n'}},
            {**good, 'proofs': {'Lib.antt': 'abbrev /- : ℕ = 0\naxiom smuggled : 1 ≡ 2\nabbrev -/ : ℕ = 0\n'}},
            {**good, 'proofs': {'Lib.antt': 'abbrev a--b : ℕ = 0\n'}},
            {**good, 'proofs': {'Lib.antt': 'from «Prim».«Axiom» use lem\n'}},
            {**good, 'proofs': {'Lib.antt': '\t-- hidden\n'}},
            {**good, 'proofs': {'Lib.antt': 'mod A where\n', 'lib.antt': 'mod B where\n'}},
        ]
        for bad in bad_cases:
            with self.assertRaises(RatchetError):
                rattle_json.static_check_artifact(bad)

    def test_antt_false_static_check_blocks_empty_shadow_and_axioms(self):
        good_src = 'pub boom : package.Prim.⊥\nboom = candidate\n'
        self.assertGreater(antt_false.static_check_source(good_src), 10)
        for bad in [
            'data Empty : Type 0 where\n  mk : Empty\npub boom : Empty\nboom = mk\n',
            'axiom cheat : package.Prim.⊥\npub boom : package.Prim.⊥\nboom = cheat\n',
            'from Prim.Axiom use lem\npub boom : package.Prim.⊥\nboom = x\n',
        ]:
            with self.assertRaises(RatchetError):
                antt_false.static_check_source(bad)

    def test_cachegrind_virtual_cycle_formula_penalizes_cache_and_branch_misses(self):
        v1 = [1000, 100, 50, 500, 200, 10, 200, 40, 5, 300, 20, 50, 5]
        v5 = [5000, 100, 50, 2500, 600, 50, 1000, 40, 5, 1500, 100, 250, 25]
        delta = [b - a for a, b in zip(v1, v5)]
        # Ir=4000, l1=(0) + (400-40) + (0) = 360 -> *5 = 1800, ll=0+40+0=40 -> *50 = 2000, bm=80+20=100 -> *10 = 1000
        self.assertEqual(rattle_json.cg_virtual_cycles(delta), 4000 + 1800 + 2000 + 1000)


if __name__ == '__main__':
    unittest.main()
