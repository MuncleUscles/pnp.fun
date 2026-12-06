#!/usr/bin/env python3
"""Rebuild golden bytecodes for the enrolled evm-equivalence-v1 targets (maintainer tool).

The checker never compiles anything: it trusts only the committed reference.hex
(bound into reference_hash). This script documents and reproduces how those bytes
were produced, and `--check` verifies the committed files are reproducible.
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
    for target in TARGETS:
        for name, content in build(target).items():
            path = HERE / target / name
            if check:
                same = path.exists() and path.read_text() == content
                print(('ok   ' if same else 'DIFF ') + str(path.relative_to(HERE)))
                ok &= same
            else:
                path.write_text(content)
                print('wrote', path.relative_to(HERE), json.dumps(len(content) // 2 - 1), 'bytes')
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
