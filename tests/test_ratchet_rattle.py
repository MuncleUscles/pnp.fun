import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ratchet import antt_false, rattle_json, rattle_json_dom, verified_wasm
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

        cfg_dom = rattle_json_dom.ratchet_config()
        self.assertEqual(cfg_dom['id'], 'rfc8259-dom-tape-x86')
        self.assertEqual(cfg_dom['checker'], 'rattle-json-dom-v1')
        self.assertEqual(cfg_dom['direction'], 'minimize')
        self.assertEqual(cfg_dom['reference_hash'], '56c3e8c9792d816a6569afc8b5f535beef3c958cb1d3e744d4129e330b4e3c70')
        self.assertEqual(len(rattle_json_dom.CORPUS_SPECS), 4)

        cfg_dom_v2 = rattle_json_dom.ratchet_config('rfc8259-dom-tape-x86-v2')
        self.assertEqual(cfg_dom_v2['id'], 'rfc8259-dom-tape-x86-v2')
        self.assertEqual(cfg_dom_v2['checker'], 'rattle-json-dom-v1')
        self.assertEqual(cfg_dom_v2['baseline_value'], 16700)
        self.assertEqual(cfg_dom_v2['min_step_delta'], 150)
        self.assertEqual(cfg_dom_v2['hard_bound'], 0)
        self.assertEqual(len(cfg_dom_v2['reference_hash']), 64)
        self.assertNotEqual(cfg_dom_v2['reference_hash'], cfg_dom['reference_hash'])
        self.assertEqual(len(rattle_json_dom.CORPUS_SPECS_V2), 9)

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

        rjd_cmd = verify_ratchet.docker_command(Path('/tmp/in'), 'sha256:' + 'a' * 64, 'c4', checker='rattle-json-dom-v1')
        self.assertIn('--tmpfs=/tmp:rw,noexec,nosuid,size=1536m', rjd_cmd)
        self.assertIn('--tmpfs=/run/rattle-bin:rw,exec,nosuid,nodev,mode=1777,size=64m', rjd_cmd)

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

    def test_rattle_json_dom_static_check_and_canonical_dom_tape_encoder(self):
        good_dom = {
            'format': 'rattle-json-dom-v1',
            'target': 'rfc8259-dom-tape-x86',
            'source': (
                '#![targets("x86_64-linux")]\n#![total]\n'
                'pub fn parse_dom_into(b: &[u8]) -> bool { let _ = b; false }\n'
            ),
            'proofs': {'Lib.antt': 'from RattleGenerated.Prelude use ThisTarget\nabbrev f {ℓ} (A : Type ℓ) : Type ℓ = A\n'},
        }
        stats = rattle_json_dom.static_check_artifact(good_dom)
        self.assertEqual(stats['antt_files'], 1)

        # Must require parse_dom_into (reject parse_json-only source and github_events fingerprint)
        for bad in [
            {**good_dom, 'source': good_dom['source'].replace('parse_dom_into', 'parse_json')},
            {**good_dom, 'source': good_dom['source'].replace('#![total]\n', '')},
            {**good_dom, 'source': good_dom['source'] + 'const K: &str = "pull_request_review_comment";\n'},
        ]:
            with self.assertRaises(RatchetError):
                rattle_json_dom.static_check_artifact(bad)

        # Verify independent Python canonical DOM tape encoder on all 31 RFC 8259 conformance vectors + mutated JSON
        for idx, (payload, expected) in enumerate(rattle_json.CONFORMANCE_VECTORS):
            dom = rattle_json_dom.encode_canonical_dom_tape(payload)
            if expected is None:
                self.assertIsNone(dom, f'vector #{idx} should fail')
            else:
                self.assertIsNotNone(dom, f'vector #{idx} should pass')
                self.assertEqual(dom['summary'], expected, f'vector #{idx} summary')
                decoded = rattle_json_dom.decode_dom_runner_stdout(dom['wire_bytes'])
                rattle_json_dom.verify_decoded_dom_against_reference(decoded, dom, f'vector #{idx}')

        import random
        mut = rattle_json_dom.build_adversarial_mutated_payload(b'{"x": [1, true, "ok"]}', random.Random(42))
        mut_dom = rattle_json_dom.encode_canonical_dom_tape(mut)
        self.assertIsNotNone(mut_dom)
        self.assertEqual(len(mut_dom['dom_sha256']), 64)

    def test_verified_wasm_configs_docker_isolation_and_static_tcb_locks(self):
        expected_targets = {
            'verified-wasm-bricks-180': ('proved_sockets', 'maximize', 4, 1, 180),
            'verified-wasm-def-extensions': ('verified_def_sockets', 'maximize', 0, 1, 128),
            'verified-wasm-lemmas': ('verified_shared_lemmas', 'maximize', 4, 1, 256),
            'wasm-core20-x86-64-universal-9w-v2': ('cg_universal_score', 'minimize', 34514, 250, 0),
            'verified-wasm-stage1-validator-x86': ('cg_decode_validate_cycles', 'minimize', 3473, 35, 0),
            'verified-wasm-stage3-core-jit-x86': ('cg_seed_core_4w_cycles', 'minimize', 27972, 250, 0),
        }
        seen_hashes = set()
        for tid, (metric, direction, base_val, step, bound) in expected_targets.items():
            cfg = verified_wasm.ratchet_config(tid)
            self.assertEqual(cfg['id'], tid)
            self.assertEqual(cfg['checker'], 'verified-wasm-v1')
            self.assertEqual(cfg['metric'], metric)
            self.assertEqual(cfg['direction'], direction)
            self.assertEqual(cfg['baseline_value'], base_val)
            self.assertEqual(cfg['min_step_delta'], step)
            self.assertEqual(cfg['hard_bound'], bound)
            self.assertEqual(len(cfg['reference_hash']), 64)
            seen_hashes.add(cfg['reference_hash'])
        self.assertEqual(len(seen_hashes), 6)

        vw_cmd = verify_ratchet.docker_command(
            Path('/tmp/in'),
            'sha256:' + 'a' * 64,
            'c_vw',
            checker='verified-wasm-v1',
            work_dir=Path('/tmp/vw_work'),
        )
        self.assertIn('--network=none', vw_cmd)
        self.assertIn('--read-only', vw_cmd)
        self.assertIn('--cap-drop=ALL', vw_cmd)
        self.assertIn('--memory=14g', vw_cmd)
        self.assertIn('--pids-limit=1024', vw_cmd)
        self.assertIn('--env=VERIFIED_WASM_WORK_ROOT=/work', vw_cmd)
        self.assertIn('/tmp/vw_work:/work:rw', vw_cmd)

        good_impl = {
            'format': 'verified-wasm-v1',
            'target': 'verified-wasm-bricks-180',
            'mode': 'impl',
            'target_brick': 's2-i32-add-sub-mul',
            'files': {
                'bricks/manifest.json': '{"summary":{"total_bricks":180,"proved_day0_bricks":4},"bricks":[]}\n',
                'crates/verified_wasm_core/src/alu_i32.rt': '#![total]\npub fn add32(a: u32, b: u32) -> u32 { a.wrapping_add(b) }\n',
                'crates/verified_wasm_core/proofs/AluI32.antt': 'from RattleGenerated.Prelude use ThisTarget\nmod Proofs ⦃t : ThisTarget⦄ where\n',
            },
        }
        stats = verified_wasm.static_check_artifact(good_impl)
        self.assertEqual(stats['rt_files'], 1)
        self.assertEqual(stats['antt_files'], 1)

        for bad in [
            {**good_impl, 'files': {**good_impl['files'], 'spec/src/Syntax.antt': 'mod Syntax where\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'verifier/verify_submission.py': '# tamper\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'crates/verified_wasm_ffi/wx_runner.c': 'int x;\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'crates/verified_wasm_core/specs/Contracts.antt': 'mod C where\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'crates/verified_wasm_core/src/alu_i32.rt': '#[unconfined]\npub fn f() {}\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'crates/verified_wasm_core/src/alu_i32.rt': 'extern "C" { fn f(); }\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'crates/verified_wasm_core/src/alu_i32.rt': 'pub fn f() -> u32 { 0x11e6_0398 }\n'}},
            {**good_impl, 'files': {**good_impl['files'], 'crates/verified_wasm_core/proofs/AluI32.antt': 'axiom bad : 1 ≡ 2\n'}},
            {**good_impl, 'mode': 'def'},
        ]:
            with self.assertRaises(RatchetError):
                verified_wasm.static_check_artifact(bad)

    def test_verified_wasm_stage_patched_verifier_bounds_antirefl_cache_disk(self):
        import hashlib
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            trusted = root / 'trusted'
            (trusted / 'verifier').mkdir(parents=True)
            fake_vp = '# header\n' + verified_wasm._ANTIREFL_OLD + '\n# footer\n'
            (trusted / 'verifier/verify_submission.py').write_text(fake_vp, encoding='utf-8')
            (trusted / 'verifier/locks.json').write_text(
                json.dumps({'locked_sha256': {'verifier/verify_submission.py': '0' * 64}}) + '\n',
                encoding='utf-8',
            )
            vp_out, lp_out = verified_wasm._stage_patched_verifier(trusted, root / 'work')
            patched_src = vp_out.read_text(encoding='utf-8')
            self.assertIn('stopped before the end', patched_src)
            self.assertIn('shutil.rmtree(batch_cache, ignore_errors=True)', patched_src)
            self.assertIn('shutil.rmtree(pr_cache, ignore_errors=True)', patched_src)
            locks_out = json.loads(lp_out.read_text(encoding='utf-8'))
            self.assertEqual(
                locks_out['locked_sha256']['verifier/verify_submission.py'],
                hashlib.sha256(vp_out.read_bytes()).hexdigest(),
            )

    def test_verified_wasm_patches_differential_oracle_errors_and_truncates_head_and_tail(self):
        import os
        import sys
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            trusted = root / 'trusted'
            (trusted / 'verifier').mkdir(parents=True)
            fake_vp = (
                '# header\n'
                + verified_wasm._ANTIREFL_OLD
                + '\n'
                '                if op.returncode != 0:\n'
                '                    all_errors.append(f"Differential oracle failed:\\n{op.stdout}\\n{op.stderr}")\n'
                '                    report["gates"]["differential_oracle"] = {"passed": False}\n'
                '    report["passed"] = len(all_errors) == 0\n'
                '    out_txt = json.dumps(report, indent=2)\n'
            )
            (trusted / 'verifier/verify_submission.py').write_text(fake_vp, encoding='utf-8')
            (trusted / 'verifier/locks.json').write_text(
                json.dumps({'locked_sha256': {'verifier/verify_submission.py': '0' * 64}}) + '\n',
                encoding='utf-8',
            )
            vp_out, _ = verified_wasm._stage_patched_verifier(trusted, root / 'work')
            patched_src = vp_out.read_text(encoding='utf-8')
            self.assertIn('report["gates"]["differential_oracle"] = {"passed": False, "errors": [_do_err]}', patched_src)
            self.assertIn('report["errors"] = list(all_errors)', patched_src)

            json_out = root / 'report.json'
            first_fail = 'FIRST_WAST_MISMATCH: br_table.wast:142 expected 7 got Trap(Unreachable)'
            last_tail = 'FINAL_SUMMARY: 1 of 10000 differential checks failed'
            big_err = first_fail + (' x' * 1600) + ' ' + last_tail
            json_out.write_text(
                json.dumps({
                    'passed': False,
                    'errors': [big_err],
                    'gates': {'differential_oracle': {'passed': False}},
                }),
                encoding='utf-8',
            )
            with self.assertRaises(RatchetError) as ctx:
                verified_wasm._run_verifier_subprocess(
                    [sys.executable, '-c', 'import sys; sys.exit(1)'],
                    cwd=root,
                    env=dict(os.environ),
                    json_out=json_out,
                )
            msg = str(ctx.exception)
            self.assertNotIn('differential_oracle: None', msg)
            self.assertIn(first_fail, msg)
            self.assertIn(last_tail, msg)


if __name__ == '__main__':
    unittest.main()
