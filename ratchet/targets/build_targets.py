#!/usr/bin/env python3
"""Rebuild the golden reference bytecode of the enrolled evm-equivalence-v1 targets (maintainer tool).

The checker never compiles anything: it trusts only the committed reference.hex (bound
into reference_hash through target.json). This script documents and reproduces how those
bytes were produced; `--check` verifies the committed files are reproducible. Launch
targets ship only Reference.sol, reference.hex and target.json; candidate solutions and
adversarial fixtures live under tests/fixtures/ratchet/.
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOLC_VERSION = '0.8.37+commit.f401782d'
SOLC_FLAGS = ['--evm-version', 'prague', '--optimize', '--optimize-runs', '200',
              '--metadata-hash', 'none', '--no-cbor-metadata']
TARGETS = ['ethfalcon-ntt64-norm-evm', 'mldsa-ntt64-norm-evm', 'sphincs-fors-wots-evm', 'whir-pcs-fold-evm']


def solc(args):
    return subprocess.run(['solc'] + args, check=True, capture_output=True, text=True).stdout


def runtime(output):
    lines = output.strip().splitlines()
    for i, line in enumerate(lines):
        if line.startswith('Binary of the runtime part') or line.startswith('Binary representation'):
            return lines[i + 1].strip()
    raise SystemExit('no binary in solc output')


def reference_hex(source):
    return runtime(solc(SOLC_FLAGS + ['--bin-runtime', str(source)])) + '\n'


def main(folders=None, root=HERE):
    version = solc(['--version'])
    if SOLC_VERSION not in version:
        raise SystemExit('solc %s required, found: %s' % (SOLC_VERSION, version.strip().splitlines()[-1]))
    check = '--check' in sys.argv
    ok = True
    for target in folders or TARGETS:
        path = root / target / 'reference.hex'
        content = reference_hex(root / target / 'Reference.sol')
        if check:
            same = path.exists() and path.read_text() == content
            print(('ok   ' if same else 'DIFF ') + str(path.relative_to(root)))
            ok &= same
        else:
            path.write_text(content)
            print('wrote', path.relative_to(root), len(content) // 2 - 1, 'bytes')
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
