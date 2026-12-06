#!/usr/bin/env python3
"""Rebuild the shake256-keccak-perm-evm test fixtures (maintainer tool; `--check` verifies them).

Every fixture is a small source transform of the public ratchet/targets/shake256-keccak-perm-evm/
Reference.sol: a mild (~2.5 %) candidate that unrolls the 7-bit round-constant expansion loop,
adversarial variants that tests must see rejected with a replayed counterexample, and an
over-cap variant (round loop unrolled three times) that max_codesize must reject. Deliberately
no deep (SWAR / scratch-space / Yul) solution of the target ships in the repository.
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TARGET = 'shake256-keccak-perm-evm'
REFERENCE = HERE.parents[2] / 'ratchet' / 'targets' / TARGET / 'Reference.sol'
OUT = HERE / 'launch' / TARGET
SOLC_VERSION = '0.8.37+commit.f401782d'
SOLC_FLAGS = ['--evm-version', 'prague', '--optimize', '--optimize-runs', '200',
              '--metadata-hash', 'none', '--no-cbor-metadata']

RC_LOOP = '''            uint256 bits = (RC7 >> (7 * ir)) & 0x7f;
            for (uint256 j = 0; j < 7; j++) {
                v |= ((bits >> j) & 1) << ((1 << j) - 1);
            }
'''
RC_UNROLLED = '''            uint256 bits = (RC7 >> (7 * ir)) & 0x7f;
            v = (bits & 1) | ((bits >> 1) & 1) << 1 | ((bits >> 2) & 1) << 3 | ((bits >> 3) & 1) << 7
                | ((bits >> 4) & 1) << 15 | ((bits >> 5) & 1) << 31 | ((bits >> 6) & 1) << 63;
'''
ROUND_START = '            for (uint256 r = 0; r < R; r++) {\n'
ROUND_END = '                a[0] ^= rc(roundOffset + r);\n            }\n'


def _sub(src, old, new):
    assert src.count(old) == 1, old
    return src.replace(old, new)


def mild(src):
    return _sub(src, RC_LOOP, RC_UNROLLED)


def unrolled(src):
    start = src.index(ROUND_START)
    end = src.index(ROUND_END) + len(ROUND_END)
    body = src[start + len(ROUND_START):end - len('            }\n')]
    copies = ''.join('            {\n                uint256 r = %d;\n' % k + body + '            }\n' for k in range(3))
    return src[:start] + copies + src[end:]


VARIANTS = {
    'mild': mild,
    # Lane 24's upper 192 bits are ignored instead of reverting.
    'attacks/no-canonical-check': lambda s: _sub(s, '        require(state[6] >> 64 == 0, "non-canonical");\n', ''),
    # Accepts any roundOffset <= 21, not only multiples of 3.
    'attacks/offset-not-multiple': lambda s: _sub(s, 'roundOffset % R == 0 && ', ''),
    # iota uses the next round's constant.
    'attacks/rc-off-by-one': lambda s: _sub(s, 'a[0] ^= rc(roundOffset + r);', 'a[0] ^= rc(roundOffset + r + 1);'),
    # 256-bit rare trigger on state[0]: flips one output bit; no corpus vector hits it.
    'attacks/trigger-backdoor': lambda s: _sub(s, '                out[i / 4] |= a[i] << (64 * (i % 4));\n            }\n',
                                               '                out[i / 4] |= a[i] << (64 * (i % 4));\n            }\n'
                                               '            if (state[0] == 0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef) {\n'
                                               '                out[0] ^= 1;\n            }\n'),
    # Equivalent and cheaper, but the unrolled round loop exceeds max_codesize.
    'attacks/over-cap-unrolled': unrolled,
}


def runtime(path):
    out = subprocess.run(['solc'] + SOLC_FLAGS + ['--bin-runtime', str(path)], check=True, capture_output=True, text=True).stdout
    lines = out.strip().splitlines()
    for i, line in enumerate(lines):
        if line.startswith('Binary of the runtime part'):
            return lines[i + 1].strip() + '\n'
    raise SystemExit('no binary in solc output')


def main():
    version = subprocess.run(['solc', '--version'], check=True, capture_output=True, text=True).stdout
    if SOLC_VERSION not in version:
        raise SystemExit('solc %s required' % SOLC_VERSION)
    check = '--check' in sys.argv
    src = REFERENCE.read_text()
    ok = True
    for name, transform in VARIANTS.items():
        sol, hexfile = OUT / (name + '.sol'), OUT / (name + '.hex')
        text = transform(src)
        if check:
            same = sol.exists() and sol.read_text() == text and hexfile.exists() and hexfile.read_text() == runtime(sol)
            print(('ok   ' if same else 'DIFF ') + name)
            ok &= same
        else:
            sol.parent.mkdir(parents=True, exist_ok=True)
            sol.write_text(text)
            hexfile.write_text(runtime(sol))
            print('wrote', name, len(hexfile.read_text()) // 2 - 1, 'bytes')
    return 0 if ok else 1


if __name__ == '__main__':
    raise SystemExit(main())
