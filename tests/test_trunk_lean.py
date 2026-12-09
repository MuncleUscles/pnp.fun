"""Policy v8 .olean trunk checkpointing, depth/export reset, and proof-term attribution tests."""
import copy
import json
import subprocess
import sys
import tempfile
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'lean'), str(ROOT / 'tests')]

from problem_check import sha, stable_json
from full_lean.export import qualified
from full_lean.trunk import (
    TRUNK_SCHEMA,
    V8_LIMITS,
    assemble_v8,
    audit_v8_candidate,
    compute_merkle_root,
    load_v8_closure,
    parse_v8_bundle,
    scan_trunk_proof_references,
    validate_trunk_imports,
    validate_trunk_manifest,
)
from test_full_lean import Fixture


def normalized_json(obj):
    return (json.dumps(obj, ensure_ascii=False, indent=2) + '\n').encode('utf-8')


def make_bundle(source='theorem result : True := by trivial', imports=None, trunk_imports=None, dependencies=None, thm='result'):
    obj = {
        'version': 2,
        'imports': imports if imports is not None else ['EthLib.Cryptography.Sphincs'],
        'source': source,
        'theorem': thm,
        'dependencies': dependencies if dependencies is not None else [],
    }
    if trunk_imports is not None:
        obj['trunk_imports'] = trunk_imports
    return normalized_json(obj)


class TrunkLeanTests(unittest.TestCase):
    def test_cross_language_manifest_compatibility_with_mjs(self):
        """A trunk-checkpoint.v1.json built by src/trunk-checkpoint.mjs validates bit-for-bit in Python."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            b_obj = {
                'version': 2,
                'imports': ['EthLib.Execution.Evm'],
                'source': 'theorem lemma1 : True := by trivial',
                'theorem': 'lemma1',
                'dependencies': [],
            }
            raw = normalized_json(b_obj)
            bhash = sha(raw)
            bundles_path = tmp_path / 'bundles.json'
            bundles_path.write_text(json.dumps([{
                'id': 'pr-1',
                'bundle_hash': bhash,
                'artifact_hash': bhash,
                'statement_hash': sha(b'stmt-1'),
                'wallet': '0x' + '1' * 40,
                'github_author_id': 777,
                'claim': 'EthLib lemma1',
                'bundle': b_obj,
            }]))
            out_dir = tmp_path / 'trunk'
            subprocess.run(
                ['node', str(ROOT / 'scripts/blueprint-cli.mjs'), 'checkpoint',
                 '--bundles', str(bundles_path), '--epoch', '1', '--out', str(out_dir), '--write'],
                check=True, capture_output=True, text=True,
            )
            manifest = json.loads((out_dir / 'trunk-checkpoint.v1.json').read_text())
            self.assertEqual(manifest['schema'], TRUNK_SCHEMA)
            validate_trunk_manifest(manifest)

            # Tampering fails Python validation too
            bad = copy.deepcopy(manifest)
            bad['merkleRoot'] = '0' * 64
            with self.assertRaisesRegex(ValueError, 'merkleRoot mismatch'):
                validate_trunk_manifest(bad)

    def test_depth_and_export_reset_to_zero_for_trunk_imports(self):
        """A 20-deep Epoch 1 chain imported via PnpTrunk resets depth and stage export to 0."""
        trunk_hash = 'a' * 64
        trunk_mod = f'PnpTrunk.Epoch_1.B_{trunk_hash}'
        leaf = sha(stable_json({
            'id': 'pr-20',
            'epoch': 1,
            'bundleHash': trunk_hash,
            'artifactHash': trunk_hash,
            'statementHash': 'b' * 64,
            'module': trunk_mod,
            'theorem': f'B_{trunk_hash}.thm20',
            'wallet': '0x' + '2' * 40,
            'github_author_id': 42,
        }).encode('utf-8'))
        manifest_body = {
            'schema': TRUNK_SCHEMA,
            'epoch': 1,
            'policyVersion': 8,
            'includedIds': ['pr-20'],
            'moduleMap': {
                'pr-20': {
                    'id': 'pr-20',
                    'epoch': 1,
                    'module': trunk_mod,
                    'filePath': f'PnpTrunk/Epoch_1/B_{trunk_hash}.lean',
                    'bundleHash': trunk_hash,
                    'artifactHash': trunk_hash,
                    'statementHash': 'b' * 64,
                    'theorem': f'B_{trunk_hash}.thm20',
                },
            },
            'upstreamAuthors': {
                'pr-20': {
                    'id': 'pr-20',
                    'epoch': 1,
                    'wallet': '0x' + '2' * 40,
                    'github_author_id': 42,
                    'artifact_hash': trunk_hash,
                    'bundle_hash': trunk_hash,
                    'statement_hash': 'b' * 64,
                },
            },
            'leafHashes': [leaf],
            'merkleRoot': compute_merkle_root([leaf]),
        }
        manifest = {**manifest_body, 'manifestHash': sha(stable_json(manifest_body).encode('utf-8'))}

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            # Build a 3-deep raw chain on top of the compacted Epoch-1 module
            raw1 = make_bundle(
                source=f'theorem r1 : True := by exact _root_.B_{trunk_hash}.thm20',
                imports=['EthLib.Cryptography.Sphincs', 'VCVio.CryptoFoundations.OracleComp'],
                trunk_imports=[trunk_mod],
                thm='r1',
            )
            p1 = tmp_path / 'r1.json'; p1.write_bytes(raw1); h1 = sha(raw1)

            raw2 = make_bundle(
                source=f'theorem r2 : True := by exact _root_.B_{h1}.r1',
                imports=['PolyFun.Polynomial.Basic'],
                dependencies=[{'id': 'pr-21', 'bundle_hash': h1}],
                thm='r2',
            )
            p2 = tmp_path / 'r2.json'; p2.write_bytes(raw2); h2 = sha(raw2)

            raw3 = make_bundle(
                source=f'theorem r3 : True := by exact _root_.B_{h2}.r2',
                imports=['QuantumFoundations.Basic'],
                dependencies=[{'id': 'pr-22', 'bundle_hash': h2}],
                thm='r3',
            )

            dep_manifest = normalized_json({
                'version': 1,
                'artifacts': [
                    {'id': 'pr-21', 'bundle_hash': h1, 'artifact_hash': h1, 'path': str(p1)},
                    {'id': 'pr-22', 'bundle_hash': h2, 'artifact_hash': h2, 'path': str(p2)},
                ],
            })

            # Simulate 3 raw exports at 200 MiB each (600 MiB <= 1536 MiB), while 20 Epoch-1
            # heavy EthLib stages would have exceeded 3000 MiB if not reset to 0!
            root, artifacts, order, trunk_entries, metrics = load_v8_closure(
                raw3, dep_manifest, trunk_manifests=[manifest],
                raw_stage_export_bytes=[200 * 1024 * 1024] * 3,
            )
            self.assertEqual(metrics['effective_depth'], 2)
            self.assertEqual(metrics['trunk_depth_cost'], 0)
            self.assertEqual(metrics['trunk_export_bytes'], 0)
            self.assertEqual(metrics['reset_applied'], True)
            self.assertEqual(len(trunk_entries), 1)
            self.assertEqual(trunk_entries[0]['id'], 'pr-20')

            assembled, imports = assemble_v8([artifacts[k] for k in order] + [root])
            self.assertIn(f'import {trunk_mod}'.encode(), assembled)
            self.assertIn(trunk_mod, imports)

            # Reject if raw stage exports exceed 1536 MiB
            with self.assertRaisesRegex(ValueError, '1536 MiB'):
                load_v8_closure(
                    raw3, dep_manifest, trunk_manifests=[manifest],
                    raw_stage_export_bytes=[300 * 1024 * 1024] * 6,
                )

            # Reject if a raw bundle exceeds depth 12
            prev_raw = make_bundle(source='theorem d0 : True := by trivial', thm='d0')
            prev_path = tmp_path / 'd0.json'; prev_path.write_bytes(prev_raw)
            prev_hash = sha(prev_raw)
            arts = [{'id': 'd-0', 'bundle_hash': prev_hash, 'artifact_hash': prev_hash, 'path': str(prev_path)}]
            for d in range(1, 14):
                cur_raw = make_bundle(
                    source=f'theorem d{d} : True := by exact _root_.B_{prev_hash}.d{d - 1}',
                    dependencies=[{'id': f'd-{d - 1}', 'bundle_hash': prev_hash}],
                    thm=f'd{d}',
                )
                cur_hash = sha(cur_raw)
                if d < 13:
                    cp = tmp_path / f'd{d}.json'; cp.write_bytes(cur_raw)
                    arts.append({'id': f'd-{d}', 'bundle_hash': cur_hash, 'artifact_hash': cur_hash, 'path': str(cp)})
                    prev_hash = cur_hash
                else:
                    deep_root = cur_raw
            with self.assertRaisesRegex(ValueError, 'depth bound'):
                load_v8_closure(deep_root, normalized_json({'version': 1, 'artifacts': arts}))

    def test_scan_trunk_proof_references_and_namespace_confinement(self):
        """Scanning exported proof terms emits verified_trunk_dependencies only on true proof-body use."""
        used_hash = 'a' * 64
        unused_hash = 'b' * 64
        cand_hash = 'c' * 64

        base = Fixture()
        ty, intro = base.base()
        used_thm = f'B_{used_hash}.Spec.lemma1'
        unused_thm = f'B_{unused_hash}.Spec.unused'
        base.thm(used_thm, ty, intro)
        base.thm(unused_thm, ty, intro)
        baseline_env = base.export()

        # Candidate defines a transparent helper referencing _root_.B_<used_hash>.Spec.lemma1,
        # and also has a dead let-binding referencing B_<unused_hash>.Spec.unused (must NOT be credited!)
        cand = copy.deepcopy(base)
        helper = f'B_{cand_hash}.helper'
        cand.rows.append({'def': {
            'name': cand.name(helper),
            'levelParams': [],
            'type': ty,
            'value': cand.const(used_thm),
            'hints': 'abbrev',
            'safety': 'safe',
            'all': [],
        }})
        # Proof = (fun _ => helper) unused_thm  -- beta reduces to helper -> used_thm!
        lam = cand.expr('lam', {
            'name': cand.name('dead'),
            'type': ty,
            'body': cand.const(helper),
            'binderInfo': 'default',
        })
        app = cand.expr('app', {'fn': lam, 'arg': cand.const(unused_thm)})
        target = f'B_{cand_hash}.Wallet.main'
        cand.thm(target, ty, app)
        candidate_env = cand.export()

        trunk_entries = [
            {'id': 'pr-1', 'epoch': 1, 'module': f'PnpTrunk.Epoch_1.B_{used_hash}',
             'bundleHash': used_hash, 'artifactHash': used_hash},
            {'id': 'pr-2', 'epoch': 1, 'module': f'PnpTrunk.Epoch_1.B_{unused_hash}',
             'bundleHash': unused_hash, 'artifactHash': unused_hash},
        ]

        report = audit_v8_candidate(candidate_env, baseline_env, target, trunk_entries)
        self.assertEqual(report['verified_trunk_dependencies'], [{
            'id': 'pr-1',
            'epoch': 1,
            'artifact_hash': used_hash,
            'proof_body_use': True,
        }])
        self.assertIn('B_' + used_hash, report['matched_trunk_constants'])
        self.assertNotIn('B_' + unused_hash, report['matched_trunk_constants'])

        # Candidate trying to inject a constant into a trunk namespace must be rejected
        hijack = copy.deepcopy(base)
        hijack.thm(f'B_{used_hash}.Forged.evil', ty, intro)
        hijack.thm(target, ty, intro)
        with self.assertRaisesRegex(ValueError, 'trunk namespace|outside bundle'):
            audit_v8_candidate(hijack.export(), baseline_env, target, trunk_entries)

    def test_validate_trunk_imports_rejects_bad_formats_and_duplicates(self):
        self.assertEqual(V8_LIMITS['max_nodes'], 6_000_000)
        with self.assertRaisesRegex(ValueError, 'Invalid trunk import'):
            validate_trunk_imports(['EthLib.NotATrunk'])
        with self.assertRaisesRegex(ValueError, 'Duplicate trunk import'):
            mod = f'PnpTrunk.Epoch_1.B_{"a" * 64}'
            validate_trunk_imports([mod, mod])
        raw = make_bundle(imports=[f'PnpTrunk.Epoch_1.B_{"a" * 64}'])
        parsed = parse_v8_bundle(raw)
        self.assertEqual(parsed['trunk_imports'], [f'PnpTrunk.Epoch_1.B_{"a" * 64}'])


if __name__ == '__main__':
    unittest.main()
