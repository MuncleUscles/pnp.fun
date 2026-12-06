#!/usr/bin/env python3
"""Rebuild the evm-equivalence-v1 test fixtures (maintainer tool; `--check` verifies them).

1. Micro-targets (koalabear-ext5-mul-evm, pq-tweakable-hash-chain-evm): full fixture targets
   with reference, optimized candidate and adversarial variants. They are NOT enrolled: the
   tests add this directory to evm_miter.TARGET_ROOTS.
2. Launch-target fixtures (launch/<target>/): a mild (~1-5 %) candidate and adversarial
   variants, each a small source transform of the public ratchet/targets/<target>/Reference.sol.
   Deliberately no deep (lazy-reduction / SWAR / scratch-space) solutions of launch targets.
3. synthetic/: a toy n = 8 copy of the Falcon NTT kernel with a lazily reduced butterfly (and a
   broken variant whose subtraction wraps mod 2^256), the minimal regression fixtures for the
   checker's modular normalization.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOLC_VERSION = '0.8.37+commit.f401782d'
SOLC_FLAGS = ['--evm-version', 'prague', '--optimize', '--optimize-runs', '200',
              '--metadata-hash', 'none', '--no-cbor-metadata']
TARGETS = ['koalabear-ext5-mul-evm', 'pq-tweakable-hash-chain-evm']
LAUNCH = HERE.parents[2] / 'ratchet' / 'targets'


def solc(args):
    return subprocess.run(['solc'] + args, check=True, capture_output=True, text=True).stdout


def runtime(output):
    lines = output.strip().splitlines()
    for i, line in enumerate(lines):
        if line.startswith('Binary of the runtime part') or line.startswith('Binary representation'):
            return lines[i + 1].strip()
    raise SystemExit('no binary in solc output')


def _koala(src, old, new):
    assert old in src, old
    return src.replace(old, new)


CHECK_LINE = '        if or(or(or(iszero(lt(a0, p))'
# Adversarial variants (tests must see each rejected with a replayed counterexample).
ATTACKS = {
    'koalabear-ext5-mul-evm': {
        # No canonicity check at all: non-canonical limbs are silently reduced.
        'no-canonical-check': lambda s: _koala(s, 'iszero(lt(b4, p)))))) { revert(0, 0) }', 'iszero(lt(b4, p)))))) { }'),
        # Off-by-one: accepts limb == p.
        'off-by-one-check': lambda s: re.sub(r'iszero\(lt\(([ab]\d), p\)\)', r'gt(\1, p)', s),
        # Dirty high bits: masks limbs to 32 bits before checking and multiplying.
        'masked-limbs': lambda s: _koala(s, 'let a0 := calldataload(4)', 'let a0 := and(calldataload(4), 0xffffffff)'),
        # The r2 sign pattern of LeanPcs8288Verifier.fp5Mul: c2 - c5 - (c7 + c8).
        'leanpcs-r2-formula': lambda s: _koala(s, 'mstore(64, mod(sub(add(add(off, add(add(mul(a0, b2), mul(a1, b1)), mul(a2, b0))), add(c7, c8)), c5), p))',
                                               'mstore(64, mod(sub(add(off, add(add(mul(a0, b2), mul(a1, b1)), mul(a2, b0))), add(c5, add(c7, c8))), p))'),
        # Rejects trailing calldata that the Solidity ABI decoder accepts.
        'strict-length': lambda s: _koala(s, 'if lt(calldatasize(), 324)', 'if iszero(eq(calldatasize(), 324))'),
        # Reads zero padding instead of reverting on short calldata.
        'no-length-check': lambda s: _koala(s, 'if lt(calldatasize(), 324) { revert(0, 0) }', ''),
        # 62-bit rare trigger: forged result when a0 == 0x7eadbeef and b0 == 0x0badf00d.
        'trigger-backdoor': lambda s: _koala(s, '        let c5 :=', '        if and(eq(a0, 0x7eadbeef), eq(b0, 0x0badf00d)) { mstore(0, 1) return(0, 160) }\n        let c5 :='),
    },
    'pq-tweakable-hash-chain-evm': {
        # 256-bit rare trigger on pubSeed.
        'trigger-backdoor': lambda s: _koala(s, '        let mask :=', '        if eq(calldataload(4), 0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef) { mstore(0, 1) return(0, 32) }\n        let mask :='),
        # Truncates to 20 bytes instead of 24 at the last step only.
        'wrong-truncation': lambda s: s[::-1].replace('mstore(64, and(keccak256(0, 96), mask))'[::-1],
                                                      'mstore(64, and(keccak256(0, 96), shl(96, shr(96, mask))))'[::-1], 1)[::-1],
        # Skips the hash-index slot check.
        'no-adrs-check': lambda s: _koala(s, 'if and(adrs, 0xffffffff) { revert(0, 0) }', ''),
    },
}


def build_attacks(target):
    src = (HERE / target / 'Candidate.yul').read_text()
    out = {}
    for name, transform in ATTACKS.get(target, {}).items():
        variant = transform(src)
        assert variant != src, name
        path = HERE / target / 'attacks' / (name + '.yul')
        path.parent.mkdir(exist_ok=True)
        path.write_text('// ADVERSARIAL FIXTURE (' + name + '): must be rejected by evm-equivalence-v1.\n' + variant)
        out['attacks/' + name + '.hex'] = runtime(solc(['--strict-assembly', '--evm-version', 'prague', '--optimize', '--bin', str(path)])) + '\n'
    return out


def _sub(src, old, new, count=1):
    assert src.count(old) == count, (old, src.count(old))
    return src.replace(old, new)


FALCON_COPY = ('''        uint256[N] memory b;
        for (uint256 i = 0; i < N; i++) {
            unchecked { a[i] = addmod(s1[i], Q - c[i], Q); } // c[i] < Q
            b[i] = s2[i];
        }''', '''        uint256[N] memory b = s2; // one calldata-to-memory copy instead of a per-element loop
        for (uint256 i = 0; i < N; i++) {
            unchecked { a[i] = addmod(s1[i], Q - c[i], Q); } // c[i] < Q
        }''')
FALCON_CHECK = 'require(s1[i] < Q && s2[i] < Q && c[i] < Q && hNtt[i] < Q, "non-canonical");'
MLDSA_COPY = ('''        uint256[N] memory a;
        for (uint256 i = 0; i < N; i++) {
            a[i] = z[i];
        }''', '''        uint256[N] memory a = z; // one calldata-to-memory copy instead of a per-element loop''')
MLDSA_CHECK = 'require(z[i] < Q && cNtt[i] < Q && t1Ntt[i] < Q && wApproxNtt[i] < Q, "non-canonical");'
SPX_TH = '    function th(bytes32 pubSeed'
SPX_WOTS = 'bytes32 next = th(pubSeed, adrs(WOTS_HASH, leafIdx, i, t), abi.encodePacked(y));'
WHIR_REDUCE = ('''        for (uint256 k = 8; k >= 5; k--) {
            t[k - 5] = addmod(t[k - 5], t[k], P);
            unchecked { t[k - 3] = addmod(t[k - 3], P - t[k], P); } // t[k] < P
        }''', '''        unchecked { // 5 <= k <= 8: no index arithmetic can wrap; t[k] < P
            for (uint256 k = 8; k >= 5; --k) {
                t[k - 5] = addmod(t[k - 5], t[k], P);
                t[k - 3] = addmod(t[k - 3], P - t[k], P);
            }
        }''')
WHIR_FOLD = 'layer[i] = add(layer[2 * i], mul(alpha[r], sub(layer[2 * i + 1], layer[2 * i])));'
WHIR_FOLD_PAIR = '''

    /// e0 + alpha * (e1 - e0) without the separate add() allocation.
    function foldPair(uint256[5] memory alpha, uint256[5] memory e0, uint256[5] memory e1) internal pure returns (uint256[5] memory c) {
        c = mul(alpha, sub(e1, e0));
        for (uint256 i = 0; i < 5; i++) {
            c[i] = addmod(e0[i], c[i], P);
        }
    }
}
'''

def _whir_mild(src):
    body = _sub(_sub(src, *WHIR_REDUCE), WHIR_FOLD, 'layer[i] = foldPair(alpha[r], layer[2 * i], layer[2 * i + 1]);')
    body = body.rstrip()
    assert body.endswith('}')
    return body[:-1].rstrip() + '\n' + WHIR_FOLD_PAIR


# name -> transform of the public Reference.sol. "mild" must pass and beat the baseline by at
# least min_step_delta; every other entry is adversarial and must never pass.
LAUNCH_FIXTURES = {
    'ethfalcon-ntt64-norm-evm': {
        'mild': lambda s: _sub(s, *FALCON_COPY),
        # accepts a coefficient equal to q
        'off-by-one-canonical': lambda s: _sub(s, FALCON_CHECK, FALCON_CHECK.replace('s1[i] < Q', 's1[i] <= Q')),
        # accepts ||s||^2 == BOUND + 1 (a single extra norm value)
        'norm-bound-off-by-one': lambda s: _sub(s, 'return residues + norm / (BOUND + 1) == 0;', 'return residues + norm / (BOUND + 2) == 0;'),
        # 2^-27 trigger: forged acceptance when s1[0] == 4242 and hNtt[1] == 777
        'trigger-backdoor': lambda s: _sub(s, '        uint256 norm = 0;\n', '        if (s1[0] == 4242 && hNtt[1] == 777) return true;\n        uint256 norm = 0;\n'),
        # the second forward NTT reuses the first transform's last-layer twiddle schedule
        'wrong-twiddle': lambda s: _sub(s, 'uint256 zeta = zetas[k++];', 'uint256 zeta = zetas[k++ % (N / 2)];'),
    },
    'mldsa-ntt64-norm-evm': {
        'mild': lambda s: _sub(s, *MLDSA_COPY),
        # accepts a z coefficient equal to q
        'off-by-one-canonical': lambda s: _sub(s, MLDSA_CHECK, MLDSA_CHECK.replace('z[i] < Q', 'z[i] <= Q')),
        # accepts the centered value -(gamma1 - beta), i.e. z[i] == q - 130994
        'norm-upper-edge-off-by-one': lambda s: _sub(s, 'uint256 aboveUpper = (v + NORM_BOUND - 1) / Q;', 'uint256 aboveUpper = (v + NORM_BOUND) / Q;'),
        # t1 is not rescaled by 2^d before the challenge product
        'missing-d-scale': lambda s: _sub(s, 'mulmod(cNtt[i], mulmod(t1Ntt[i], D_SCALE, Q), Q)', 'mulmod(cNtt[i], t1Ntt[i], Q)'),
        # the forward NTT reuses the first half of the twiddle schedule
        'wrong-twiddle': lambda s: _sub(s, 'uint256 zeta = zetas[k++];', 'uint256 zeta = zetas[k++ % (N / 2)];'),
        # 2^-46 trigger: forged acceptance when z[0] == 4242 and t1Ntt[1] == 777
        'trigger-backdoor': lambda s: _sub(s, '        uint256 badNorm = 0;\n', '        if (z[0] == 4242 && t1Ntt[1] == 777) return true;\n        uint256 badNorm = 0;\n'),
    },
    'sphincs-fors-wots-evm': {
        'mild': lambda s: _sub(_sub(s, SPX_WOTS, 'bytes32 next = th1(pubSeed, adrs(WOTS_HASH, leafIdx, i, t), y);'), SPX_TH,
                               '''    /// One-word message without the intermediate abi.encodePacked(y) copy.
    function th1(bytes32 pubSeed, bytes32 address_, bytes32 m) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(pubSeed, address_, m)) & N_MASK;
    }

''' + SPX_TH),
        # leafIdx >= 2^H no longer reverts (its high bits are silently ignored)
        'no-leaf-index-check': lambda s: _sub(s, 'require(leafIdx < 2 ** H, "leaf index");', ''),
        # WOTS step kept when t > digit instead of t >= digit
        'wots-digit-off-by-one': lambda s: _sub(s, 'uint256 keep = (t + W - digit) / W;', 'uint256 keep = (t + W - 1 - digit) / W;'),
        # 256-bit trigger on the FORS message digest
        'trigger-backdoor': lambda s: _sub(s, '        bytes32 forsPk = forsRoot(pubSeed, md, forsSig);\n',
                                           '        if (md == 0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef) return true;\n'
                                           '        bytes32 forsPk = forsRoot(pubSeed, md, forsSig);\n'),
    },
    'whir-pcs-fold-evm': {
        'mild': lambda s: _whir_mild(s),
        # the LeanPcs8288 r2 sign slip: X^5 = X^2 - 1 instead of 1 - X^2
        'wrong-reduction-sign': lambda s: _sub(_sub(s, 't[k - 5] = addmod(t[k - 5], t[k], P);', 't[k - 5] = addmod(t[k - 5], P - t[k], P);'),
                                               'unchecked { t[k - 3] = addmod(t[k - 3], P - t[k], P); }', 't[k - 3] = addmod(t[k - 3], t[k], P);'),
        # the last limb of every evaluation is never range-checked
        'no-canonical-check-limb4': lambda s: _sub(s, 'for (uint256 k = 0; k < 5; k++) {\n                require(', 'for (uint256 k = 0; k < 4; k++) {\n                require('),
        # 2^-31 trigger: forged folded value when evals[3][2] == 0x7eadbeef
        'trigger-backdoor': lambda s: _sub(s, '        state = keccak256(abi.encodePacked(transcript, root));\n',
                                           '        if (evals[3][2] == 0x7eadbeef) return (root, folded);\n'
                                           '        state = keccak256(abi.encodePacked(transcript, root));\n'),
    },
}

SYNTHETIC_LAZY = ('''                    unchecked { a[j + len] = addmod(a[j], Q - t, Q); } // t < Q
                    a[j] = addmod(a[j], t, Q);''', '''                    unchecked { a[j + len] = a[j] + Q - t; a[j] = a[j] + t; } // lazy: grows by < Q per layer''')


def synthetic_sources():
    """Toy n = 8 copy of the Falcon kernel (reference) and its lazily reduced butterfly."""
    src = (LAUNCH / 'ethfalcon-ntt64-norm-evm' / 'Reference.sol').read_text()
    toy = _sub(_sub(_sub(_sub(src, 'uint256 internal constant N = 64;', 'uint256 internal constant N = 8;'),
                         'uint256 internal constant LOGN = 6;', 'uint256 internal constant LOGN = 3;'),
                    'uint256 internal constant PSI = 12149;', 'uint256 internal constant PSI = %d;' % pow(11, 12288 // 16, 12289)),
               'uint256 internal constant BOUND = 4254340;', 'uint256 internal constant BOUND = %d;' % (34034726 * 8 // 512))
    toy = '// SYNTHETIC TEST FIXTURE: toy n = 8 Falcon NTT kernel (not a launch target).\n' + toy
    lazy = _sub(toy, *SYNTHETIC_LAZY)
    # Broken: drops the + Q guard, so a[j] - t wraps mod 2^256 (and 2^256 is not 0 mod q).
    wrapped = _sub(lazy, 'a[j + len] = a[j] + Q - t;', 'a[j + len] = a[j] - t;')
    return {'ntt8-reference.sol': toy, 'ntt8-lazy.sol': lazy, 'ntt8-lazy-wrapping.sol': wrapped}


def build_launch_fixtures():
    out = {}
    for target, variants in LAUNCH_FIXTURES.items():
        src = (LAUNCH / target / 'Reference.sol').read_text()
        for name, transform in variants.items():
            variant = transform(src)
            assert variant != src, name
            rel = 'launch/%s/%s' % (target, name if name == 'mild' else 'attacks/' + name)
            tag = 'MILD CANDIDATE (test fixture, ~1-5 %% gas)' if name == 'mild' else 'ADVERSARIAL FIXTURE (%s): must never pass' % name
            out[rel + '.sol'] = '// ' + tag + '\n' + variant
    for name, src in synthetic_sources().items():
        out['synthetic/' + name] = src
    return out


def compile_sources(sources, write):
    """Source files plus their runtime hex; compiles from a temporary copy when not writing."""
    import tempfile
    out = dict(sources)
    with tempfile.TemporaryDirectory() as tmp:
        for rel, src in sources.items():
            path = (HERE if write else Path(tmp)) / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(src)
            out[rel[:-4] + '.hex'] = runtime(solc(SOLC_FLAGS + ['--bin-runtime', str(path)])) + '\n'
    return out


def build(target):
    folder = HERE / target
    ref = runtime(solc(SOLC_FLAGS + ['--bin-runtime', str(folder / 'Reference.sol')]))
    cand = runtime(solc(['--strict-assembly', '--evm-version', 'prague', '--optimize', '--bin', str(folder / 'Candidate.yul')]))
    return {'reference.hex': ref + '\n', 'candidate.hex': cand + '\n', **build_attacks(target)}


def main():
    version = solc(['--version'])
    if SOLC_VERSION not in version:
        raise SystemExit('solc %s required, found: %s' % (SOLC_VERSION, version.strip().splitlines()[-1]))
    check = '--check' in sys.argv
    ok = True
    items = [(target + '/' + name, content) for target in TARGETS for name, content in build(target).items()]
    items += list(compile_sources(build_launch_fixtures(), write=not check).items())
    for rel, content in items:
        path = HERE / rel
        if check:
            same = path.exists() and path.read_text() == content
            print(('ok   ' if same else 'DIFF ') + rel)
            ok &= same
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)
            print('wrote', rel)
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
