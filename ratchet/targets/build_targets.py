#!/usr/bin/env python3
"""Rebuild the golden reference bytecode of the enrolled evm-equivalence-v1 targets (maintainer tool).

The checker never compiles anything: it trusts only the committed reference.hex (bound
into reference_hash through target.json). This script documents and reproduces how those
bytes were produced; `--check` verifies the committed files are reproducible. Launch
targets ship only Reference.sol, reference.hex and target.json; candidate solutions and
adversarial fixtures live under tests/fixtures/ratchet/.
"""
import json
import shlex
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOLC_VERSION = '0.8.37+commit.f401782d'
SOLC_FLAGS = ['--evm-version', 'prague', '--optimize', '--optimize-runs', '200',
              '--metadata-hash', 'none', '--no-cbor-metadata']
# Every enrolled evm-equivalence-v1 target: Epoch 1 (Wave 4 / 4.1) and Epoch 2 upstream-pinned (require_source).
TARGETS = sorted(p.parent.name for p in HERE.glob('*/target.json') if json.loads(p.read_text())['checker'] == 'evm-equivalence-v1')
# evm-staged-keccak-v1 targets: reference.hex is the stdout of the verbatim upstream Python generator
# Reference.py, and reference_cuts.json is derived by instrumenting that generator (see zknox_cuts).
STAGED = sorted(p.parent.name for p in HERE.glob('*/target.json') if json.loads(p.read_text())['checker'] == 'evm-staged-keccak-v1')


def solc(args):
    return subprocess.run(['solc'] + args, check=True, capture_output=True, text=True).stdout


def runtime(output):
    lines = output.strip().splitlines()
    for i, line in enumerate(lines):
        if line.startswith('Binary of the runtime part') or line.startswith('Binary representation'):
            return lines[i + 1].strip()
    raise SystemExit('no binary in solc output')


def target_flags(folder):
    """solc flags from target.json `reference.compiler` (e.g. Epoch 2 targets pin --via-ir --optimize-runs 1000000)."""
    spec = json.loads((folder / 'target.json').read_text())
    words = shlex.split(spec['reference']['compiler'])
    if words[:2] != ['solc', SOLC_VERSION]:
        raise SystemExit('%s: reference.compiler must start with "solc %s"' % (folder.name, SOLC_VERSION))
    return words[2:]


def reference_hex(source, flags=None):
    return runtime(solc((SOLC_FLAGS if flags is None else flags) + ['--bin-runtime', str(source)])) + '\n'


def zknox_cuts(generator):
    """The 25 boundary invariants of ZKNox gen_keccak_helper.py (default flags): one cut at the start of every
    round and one after round 23, read off the emitter itself (pc = bytes emitted so far)."""
    import importlib.util
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('zknox_gen', generator)
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)
    marks, holder = {}, {}
    original_round, original_init = gen.keccak_round, gen.Emit.__init__

    def init(self):
        original_init(self)
        holder['e'] = self

    def keccak_round(e, rnd, src, dst, rerep):
        marks[rnd] = (len(e.code), src)
        original_round(e, rnd, src, dst, rerep)
        marks['end'] = (len(e.code), dst)

    gen.Emit.__init__, gen.keccak_round = init, keccak_round
    code, _ = gen.build()
    ret = holder['e'].labels['R3']

    def copies(r):
        # rho as shr(64, shl(r, X)) loses one valid replicated copy per round; every lane is
        # re-replicated (all 4 copies) after rounds 2, 5, ..., 20 and 23 (REREP = 3)
        if r == 0:
            return 4
        return 4 if ((r - 1) % 3 == 2 or r - 1 == 23) else 3 - ((r - 1) % 3)

    emitted = sorted(k for k in marks if k != 'end')
    marks[len(emitted)] = marks.pop('end')
    cuts = []
    for r in range(len(emitted) + 1):
        pc, buf = marks[r]
        mem = []
        for i in range(25):
            rep = {'lane': i, 'copies': copies(r)}
            if i in gen.LC_LANES:
                rep['xor'] = '0xffffffffffffffff'      # lane-complementing: stored as ~lane
            mem.append({'off': buf + 32 * i, 'word': {'rep': rep}})
        cut = {'pc': pc, 'msize': 1600 if r == 0 else 2432,
               'stack': [{'const': hex(ret)}, {'const': hex(gen.M64)}, {'const': hex(gen.REP4)}], 'mem': mem}
        if r < len(emitted):
            cut['rounds'] = 1
        cuts.append(cut)
    return code, cuts


def cuts_text(cuts):
    """reference_cuts.json layout: one memory word per line."""
    rows = []
    for cut in cuts:
        head = {k: v for k, v in cut.items() if k != 'mem'}
        body = json.dumps(head, separators=(', ', ': '))[:-1]
        mem = ',\n'.join('   ' + json.dumps(m, separators=(', ', ': ')) for m in cut['mem'])
        rows.append(' %s, "mem": [\n%s\n ]}' % (body, mem))
    return '[\n' + ',\n'.join(rows) + '\n]\n'


def staged(check):
    ok = True
    for target in STAGED:
        folder = HERE / target
        spec = json.loads((folder / 'target.json').read_text())['reference']
        built = subprocess.run([sys.executable, '-I', '-B', str(folder / spec['source'])], check=True, capture_output=True,
                               env={'LC_ALL': 'C', 'PYTHONHASHSEED': '0'}).stdout.decode().strip()
        code, cuts = zknox_cuts(folder / spec['source'])
        assert code.hex() == built
        for name, content in ((spec['file'], built), (spec['cuts'], cuts_text(cuts))):
            path = folder / name
            if check:
                same = path.exists() and path.read_text() == content
                print(('ok   ' if same else 'DIFF ') + str(path.relative_to(HERE)))
                ok &= same
            else:
                path.write_text(content)
                print('wrote', path.relative_to(HERE))
    return ok


def main(folders=None, root=HERE):
    version = solc(['--version'])
    if SOLC_VERSION not in version:
        raise SystemExit('solc %s required, found: %s' % (SOLC_VERSION, version.strip().splitlines()[-1]))
    check = '--check' in sys.argv
    ok = staged(check) if folders is None and root == HERE else True
    for target in folders or TARGETS:
        path = root / target / 'reference.hex'
        content = reference_hex(root / target / 'Reference.sol', target_flags(root / target))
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
