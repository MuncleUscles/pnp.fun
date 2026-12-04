"""Strict data-only submission and accepted-dependency assembly.

This module never executes Lean. The resulting source is hostile input and must
only be handed to the isolated compiler/exporter stage.
"""
import re
from open_check import (MAX_BUNDLE, MAX_CLOSURE, MAX_DIRECT, MAX_IMPORTED, MAX_DEPTH,
                        HASH, ID, bounded_file, namespace, declarations,
                        parse_bundle as legacy_bundle, validate_bundle_expressions)
from problem_check import require, sha, parse_policy
from full_lean.legacy_adapters import compilation_bundle

MODULE = re.compile(r'Mathlib(?:\.[A-Za-z][A-Za-z0-9_]*)+')
V6_PREFIXES = ('Mathlib',)
V7_PREFIXES = ('Mathlib', 'EthLib', 'VCVio', 'QuantumFoundations', 'PolyFun', 'PnpTrunk')
V7_MODULE = re.compile(r'(?:' + '|'.join(V7_PREFIXES) + r')(?:\.[A-Za-z][A-Za-z0-9_]*)+')
DECL = re.compile(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*')
TOOLCHAIN = 'lean4:4.36.0'
MATHLIB_COMMIT = 'fc4f59e577feb1a4956671bc04ac18aaaf8cd842'
ETHLIB_COMMIT = '212d502f4cdecf59985e427a7c31e5a623be5416'
VCVIO_COMMIT = 'de1c84d6a948a3f7f6b379d94dd4358904188b34'
QUANTUM_FOUNDATIONS_COMMIT = '5ecbeec205ce3e9e4a5b7cb900c181884856ba19'
POLYFUN_COMMIT = '7f64d8b21a0e52d5f84b1a9477e9e65e44edf429'
# Policy v7 is anchored on a single upstream workspace (ethereum/EthLib@212d502f)
# and its exact lake-manifest.json pins. leanVM's Statement/CompPoly packages are
# intentionally excluded because leanVM@daa95928 pins incompatible VCVio/PolyFun
# commits relative to EthLib@212d502f.
V7_LIBRARIES = [
    {'prefix': 'EthLib', 'repository': 'ethereum/EthLib', 'commit': ETHLIB_COMMIT},
    {'prefix': 'VCVio', 'repository': 'Verified-zkEVM/VCVio', 'commit': VCVIO_COMMIT},
    {'prefix': 'QuantumFoundations', 'repository': 'lean-crypto-foundations/QuantumFoundations', 'commit': QUANTUM_FOUNDATIONS_COMMIT},
    {'prefix': 'PolyFun', 'repository': 'Verified-zkEVM/PolyFun', 'commit': POLYFUN_COMMIT},
]
# Complete 13-package transitive lake-manifest.json closure of EthLib@212d502f.
V7_MANIFEST_PINS = (
    ('mathlib', MATHLIB_COMMIT),
    ('VCVio', VCVIO_COMMIT),
    ('QuantumFoundations', QUANTUM_FOUNDATIONS_COMMIT),
    ('PolyFun', POLYFUN_COMMIT),
    ('plausible', '054b228ce0ac61d767c6e71ba73a24728f191b72'),
    ('LeanSearchClient', '4fb58e749ef3fc0395fe274f6cab70c2ea85f1c9'),
    ('importGraph', '8370c640afcd1cc3fb1cb9bf1560cc66eafee5e0'),
    ('proofwidgets', '2f0f3520daeac2d9310ff25b7a877a0e5cdaa203'),
    ('aesop', '66ff77cf0c4c898799e4b94d14db55f7a02d0c5a'),
    ('Qq', 'ff055a2fcc835935e0ae607339b455a5f5896b4b'),
    ('batteries', 'b4b25a3886a16daacaf6615c2eea7170a6e8f458'),
    ('cslib', '22b39634cb3dc80d829683ad1f65c5680b722309'),
    ('Cli', '50810f72af7618bee62fe9800dc26e806c188703'),
)
ALLOWED_AXIOMS = ['propext', 'Classical.choice', 'Quot.sound']


def policy_limits(policy_version=6):
    require(type(policy_version) is int and policy_version in (6, 7), 'Unsupported full Lean policy version')
    if policy_version == 7:
        # Multi-step cryptographic game-hopping and bridge reductions over EthLib/VCVio
        # require deeper lemma chains (up to 16 imported artifacts, depth 12, 8 direct
        # fan-in, 16*32 KiB = 524,288 closure bytes). Note MAX_TOTAL_EXPORT (1,536 MiB)
        # still bounds cumulative serialized NDJSON across stages (~7-14 heavy stages).
        return {'max_imports': 16, 'max_closure_imports': 64, 'max_direct': 8,
                'max_imported': 16, 'max_depth': 12, 'max_closure': 524288,
                'module': V7_MODULE}
    return {'max_imports': 8, 'max_closure_imports': 32, 'max_direct': MAX_DIRECT,
            'max_imported': MAX_IMPORTED, 'max_depth': MAX_DEPTH, 'max_closure': MAX_CLOSURE,
            'module': MODULE}


def parse_bundle(raw, policy_version=6):
    require(len(raw) <= MAX_BUNDLE, 'Bundle exceeds 32768 UTF-8 bytes')
    bundle = parse_policy(raw)
    if bundle.get('version') == 1:
        return legacy_bundle(raw)
    limits = policy_limits(policy_version)
    require(set(bundle) == {'version', 'imports', 'source', 'theorem', 'dependencies'}
            and type(bundle['version']) is int and bundle['version'] == 2,
            'Exact version-two full Lean bundle required')
    imports = bundle['imports']
    require(isinstance(imports, list) and len(imports) <= limits['max_imports'] and
            all(isinstance(x, str) and len(x) <= 160 and limits['module'].fullmatch(x) for x in imports)
            and len(imports) == len(set(imports)),
            'At most eight specific Mathlib module imports' if policy_version == 6
            else 'At most sixteen specific pinned library module imports')
    require(isinstance(bundle['source'], str) and bundle['source'].strip() and len(bundle['source'].encode()) <= 30000
            and not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', bundle['source']), 'Nonempty UTF-8 Lean source required')
    require(isinstance(bundle['theorem'], str) and len(bundle['theorem']) <= 160
            and DECL.fullmatch(bundle['theorem']) and not bundle['theorem'].startswith('B_'),
            'Relative theorem name required')
    require(isinstance(bundle['dependencies'], list) and len(bundle['dependencies']) <= limits['max_direct'],
            'At most four direct dependencies' if policy_version == 6 else 'At most eight direct dependencies')
    ids, hashes = set(), set()
    for pin in bundle['dependencies']:
        require(isinstance(pin, dict) and set(pin) == {'id', 'bundle_hash'}
                and isinstance(pin['id'], str) and len(pin['id']) <= 100 and ID.fullmatch(pin['id'])
                and isinstance(pin['bundle_hash'], str) and HASH.fullmatch(pin['bundle_hash']),
                'Exact dependency ID and bundle hash required')
        require(pin['id'] not in ids and pin['bundle_hash'] not in hashes, 'Repeated dependency')
        ids.add(pin['id']); hashes.add(pin['bundle_hash'])
    return bundle


def theorem(item):
    return namespace(item['bundle_hash']) + '.' + (
        item['bundle']['theorem'] if item['bundle']['version'] == 2 else 'result')


def load_closure(raw, manifest_raw, policy_version=6):
    limits = policy_limits(policy_version)
    root = {'bytes': raw, 'bundle_hash': sha(raw), 'bundle': parse_bundle(raw, policy_version=policy_version)}
    manifest = parse_policy(manifest_raw)
    require(set(manifest) == {'version', 'artifacts'} and type(manifest['version']) is int
            and manifest['version'] == 1 and isinstance(manifest['artifacts'], list)
            and len(manifest['artifacts']) <= limits['max_imported'], 'Bounded trusted manifest required')
    artifacts, hashes = {}, set()
    for item in manifest['artifacts']:
        require(isinstance(item, dict) and set(item) == {'id', 'bundle_hash', 'artifact_hash', 'path'}
                and isinstance(item['id'], str) and ID.fullmatch(item['id'])
                and isinstance(item['bundle_hash'], str) and HASH.fullmatch(item['bundle_hash'])
                and item['artifact_hash'] == item['bundle_hash']
                and isinstance(item['path'], str) and len(item['path']) <= 2048,
                'Exact accepted artifact metadata required')
        require(item['id'] not in artifacts and item['bundle_hash'] not in hashes
                and item['bundle_hash'] != root['bundle_hash'], 'Duplicate or self dependency')
        data = bounded_file(item['path'], MAX_BUNDLE)
        require(sha(data) == item['bundle_hash'], 'Accepted dependency bytes changed')
        artifacts[item['id']] = {**item, 'bytes': data, 'bundle': parse_bundle(data, policy_version=policy_version)}
        hashes.add(item['bundle_hash'])
    require(len(raw) + sum(len(a['bytes']) for a in artifacts.values()) <= limits['max_closure'],
            'Dependency closure exceeds byte bound')
    visiting, visited, order, heights = set(), set(), [], {}

    def visit(item, depth):
        require(depth <= limits['max_depth'], 'Dependency depth bound')
        for pin in sorted(item['bundle']['dependencies'], key=lambda p: p['id']):
            key = pin['id']
            require(key in artifacts and artifacts[key]['bundle_hash'] == pin['bundle_hash'],
                    'Missing or mismatched accepted dependency')
            require(key not in visiting, 'Circular dependency')
            if key not in visited:
                visiting.add(key); visit(artifacts[key], depth + 1); visiting.remove(key)
                visited.add(key); order.append(key)
                heights[key] = 1 + max([heights[p['id']] for p in artifacts[key]['bundle']['dependencies']], default=0)
        if item['bundle']['version'] == 1:
            require(all(artifacts[p['id']]['bundle']['version'] == 1 for p in item['bundle']['dependencies']),
                    'Legacy bundle cannot import modern source')
            validate_bundle_expressions(item['bundle'], artifacts)

    visit(root, 0)
    require(visited == set(artifacts), 'Extraneous accepted dependency')
    require(max([heights[p['id']] for p in root['bundle']['dependencies']], default=0) <= limits['max_depth'],
            'Dependency longest path bound')
    return root, artifacts, order


def assemble(items, policy_version=6):
    limits = policy_limits(policy_version)
    imports = sorted({module for item in items for module in item['bundle'].get('imports', [])})
    require(len(imports) <= limits['max_closure_imports'], 'Closure import bound')
    source = 'import Init\n' + ''.join('import ' + module + '\n' for module in imports)
    for item in items:
        if item['bundle']['version'] == 1:
            compiled, _ = compilation_bundle(item)
            source += '\nset_option autoImplicit false\n' + declarations({**item, 'bundle': compiled})
        else:
            prefix = namespace(item['bundle_hash'])
            source += '\nnamespace ' + prefix + '\n' + item['bundle']['source'] + '\nend ' + prefix + '\n'
    return source.encode('utf-8'), ['Init'] + imports
