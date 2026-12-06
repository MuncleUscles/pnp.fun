#!/usr/bin/env python3
"""Rebuild the whir-johnson128-coset8-evm test fixtures (maintainer tool; `--check` verifies them).

Each fixture is a small source transform of the public ratchet/targets/whir-johnson128-coset8-evm/
Reference.sol: one mild (~1-5 %) candidate that must pass, and adversarial variants that must
never pass. Deliberately no deep (lazy-reduction / Karatsuba / straight-line) solution.
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TARGET = 'whir-johnson128-coset8-evm'
REFERENCE = HERE.parents[2] / 'ratchet' / 'targets' / TARGET / 'Reference.sol'
OUT = HERE / 'launch' / TARGET
SOLC_VERSION = '0.8.37+commit.f401782d'
SOLC_FLAGS = ['--evm-version', 'prague', '--optimize', '--optimize-runs', '200',
              '--metadata-hash', 'none', '--no-cbor-metadata']


def _sub(src, old, new, count=1):
    assert src.count(old) == count, (old, src.count(old))
    return src.replace(old, new)


COPY_LOOP = 'for { let k := 0 } lt(k, 5) { k := add(k, 1) } { mstore(add(c, mul(32, k)), mload(add(t, mul(32, k)))) }'
TOP_CHECK = '                if shr(160, w) { revert(0, 0) }\n'
LIMB_CHECK = 'if iszero(lt(x, 2130706433)) { revert(0, 0) }'
OK_LOOP_END = '''                ok := and(ok, eq(mload(add(0xe20, mul(32, k))), mload(add(0xd00, mul(32, k)))))
            }
'''

# name -> transform of Reference.sol. "mild" must pass and beat the baseline by at least
# min_step_delta; every other entry is adversarial and must never pass.
FIXTURES = {
    # copy the 5 reduced product words out with one MCOPY instead of a 5-iteration loop
    'mild': lambda s: _sub(s, COPY_LOOP, 'mcopy(c, t, 160)'),
    # dirty top 96 bits are silently ignored instead of reverting
    'no-top-bits-check': lambda s: _sub(s, TOP_CHECK, '', 1),
    # accepts a limb equal to p
    'off-by-one-canonical': lambda s: _sub(s, LIMB_CHECK, 'if gt(x, 2130706433) { revert(0, 0) }'),
    # the LeanPcs8288 r2 sign slip: X^5 = X^2 - 1 instead of 1 - X^2
    'wrong-reduction-sign': lambda s: _sub(_sub(s, 'mstore(s, addmod(mload(s), hi, 2130706433))',
                                                'mstore(s, addmod(mload(s), sub(2130706433, hi), 2130706433))'),
                                           'mstore(s, addmod(mload(s), sub(2130706433, hi), 2130706433))\n                }',
                                           'mstore(s, addmod(mload(s), hi, 2130706433))\n                }'),
    # 2^-256 trigger: flips ok when coset[2] == 0x7eadbeef (a canonical element)
    'trigger-backdoor': lambda s: _sub(s, OK_LOOP_END, OK_LOOP_END + '            if eq(calldataload(132), 0x7eadbeef) { ok := iszero(ok) }\n'),
}


def runtime(output):
    lines = output.strip().splitlines()
    for i, line in enumerate(lines):
        if line.startswith('Binary of the runtime part'):
            return lines[i + 1].strip()
    raise SystemExit('no binary in solc output')


def sources():
    src = REFERENCE.read_text()
    out = {}
    for name, transform in FIXTURES.items():
        variant = transform(src)
        assert variant != src, name
        rel = name if name == 'mild' else 'attacks/' + name
        tag = 'MILD CANDIDATE (test fixture, ~1-5 % gas)' if name == 'mild' else 'ADVERSARIAL FIXTURE (%s): must never pass' % name
        out[rel + '.sol'] = '// ' + tag + '\n' + variant
    return out


def main():
    import tempfile
    version = subprocess.run(['solc', '--version'], check=True, capture_output=True, text=True).stdout
    if SOLC_VERSION not in version:
        raise SystemExit('solc %s required' % SOLC_VERSION)
    check = '--check' in sys.argv
    ok = True
    with tempfile.TemporaryDirectory() as tmp:
        for rel, src in sources().items():
            path = Path(tmp) / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(src)
            hexcode = runtime(subprocess.run(['solc'] + SOLC_FLAGS + ['--bin-runtime', str(path)], check=True,
                                             capture_output=True, text=True).stdout) + '\n'
            for name, content in ((rel, src), (rel[:-4] + '.hex', hexcode)):
                target = OUT / name
                if check:
                    same = target.exists() and target.read_text() == content
                    print(('ok   ' if same else 'DIFF ') + name)
                    ok &= same
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content)
                    print('wrote', name)
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
