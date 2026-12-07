#!/usr/bin/env python3
"""Rebuild looped_artifact.json: Looped.yul compiled by solc 0.8.37 plus loop-head cut invariants (maintainer tool).

The cut pc is the outer `for` head, found concretely (the JUMPDEST reached exactly 25 times whose stack
holds the round index). Stage plan: 1 round, eleven 2-round stages (visit = 2), 1 round, so both the
`visit` counter and multi-round stages are exercised. `--check` verifies the committed file.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[3]))
sys.dont_write_bytecode = True
from ratchet import evm_miter as E, evm_staged_keccak as SK, symbolic_evm as S  # noqa: E402

COMPILER = {'language': 'Yul', 'optimize': True, 'optimize_runs': 200, 'via_ir': False}
PLAN = [1] + [2] * 11 + [1]


def arrivals(code, pc, lanes, count):
    """The concrete state at each of the first `count` arrivals at pc (None if fewer)."""
    out = []
    for k in range(1, count + 2):
        o = SK.run_segment(code, list(SK.clean800(lanes)), S.State(0, [], {}, 0, [], 0, 0), {'pc': pc, 'visit': k}, 'probe', symbolic=False)[0]
        if o.reason != 'cut':
            return out if len(out) == count else None
        out.append(o.state)
    return None


def build():
    source = (HERE / 'Looped.yul').read_text()
    code = E.compile_source(source, COMPILER)
    _, jumpdests = SK.D.disassemble(code)
    a, b = SK.test_states()[11], SK.test_states()[12]
    head = None
    for pc in sorted(jumpdests):
        sa = arrivals(code, pc, a, 25)
        if sa and all(k in [x for x in st.stack if isinstance(x, int)] for k, st in enumerate(sa)):
            head = pc
            break
    assert head is not None, 'outer loop head not found'
    sa, sb = arrivals(code, head, a, 25), arrivals(code, head, b, 25)
    cuts, arrival = [], 0
    for s, rounds in enumerate(PLAN + [None]):
        x, y = sa[arrival], sb[arrival]
        assert len(x.stack) == len(y.stack) and x.msize == y.msize
        stack = [{'const': hex(p)} if p == q else 'any' for p, q in zip(x.stack, y.stack)]
        mem = [{'off': 32 * i, 'word': {'sublanes': [{'lane': i}, 'zero', 'zero', 'zero']}} for i in range(25)]
        cut = {'pc': head, 'visit': 1 if s == 0 else PLAN[s - 1], 'msize': 32 * x.msize, 'stack': stack, 'mem': mem}
        if rounds is not None:
            cut['rounds'] = rounds
            arrival += rounds
        cuts.append(cut)
    return {'format': SK.FORMAT, 'target': 'keccak-f1600-24r-evm', 'bytecode': '0x' + code.hex(), 'source': source,
            'compiler': COMPILER, 'cuts': cuts}


def main():
    text = json.dumps(build(), indent=1) + '\n'
    path = HERE / 'looped_artifact.json'
    if '--check' in sys.argv:
        same = path.exists() and path.read_text() == text
        print(('ok   ' if same else 'DIFF ') + path.name)
        return 0 if same else 1
    path.write_text(text)
    print('wrote', path.name)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
