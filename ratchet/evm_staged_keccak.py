"""`evm-staged-keccak-v1`: compositional proof that EVM runtime code computes Keccak-f[1600], plus exact gas.

Theorem (whole call). For runtime code C (1..24,576 bytes, Prague, the static opcode gate of
evm_disasm, and no KECCAK256 opcode) and EVERY 800-byte calldata cd that encodes 25 clean
64-bit lanes u (cd[32i : 32i+32] == ZeroExt(192, u_i), the `f1600(uint256[25])` STATICCALL
interface of ZKNox ETHFALCON and Fireblocks evm-ml-dsa-verifier): executing C from pc 0 with
an empty stack, empty memory and value 0 never reverts or traps, RETURNs exactly 800 bytes equal
to clean800(Keccak-f[1600](u)), and consumes at most `metric_value` Prague frame gas.

Proof by cut-point induction over an artifact-declared chain of boundary invariants
I_0 .. I_S (`cuts`; stage s covers rounds R_s .. R_s + r_s - 1, sum r_s = 24, r_s <= 4):

  * a cut fixes the pc (and the visit count, so loop heads work), the exact stack height, the
    exact msize, and a symbolic description of some stack words and some 32-byte memory words:
    "any", an exact constant, or four 64-bit sublanes each "any" / constant / RotateLeft(lane, r) ^ k.
    Everything not described (other words and sublanes, every undeclared memory byte below
    msize, and from stage 0 on the whole calldata) is a FRESH unconstrained variable, so no stage
    can rely on a fact that the previous stage did not prove. Bytes at or above msize are zero, as
    in every real EVM state. Every cut must mention all 25 lanes.
  * Entry: from the initial state with calldata clean800(u), every feasible path reaches I_0
    with I_0(u) holding.  Stage s: from I_s(w, arbitrary), every feasible path reaches I_{s+1}
    with I_{s+1}(KeccakRounds(w, R_s, r_s)) holding.  Exit: from I_S(w, arbitrary), every feasible
    path RETURNs 800 bytes equal to clean800(w). Paths that halt elsewhere must be infeasible.
  * Each concrete EVM state at a cut is one assignment of the cut's symbolic state (the
    description is surjective onto the states it admits), and EVM execution is deterministic,
    so the segments compose into the whole-call theorem.

Every obligation is a bit-vector miter, proven UNSAT twice, independently: CaDiCaL 1.9.5 on a
Tseitin CNF (conflict budget per query) and Z3's own bit-blaster + SAT (rlimit per query), both
after the exact `x * CONST -> sum of shifts` rewrite. Any SAT model is replayed concretely
from the stage's start state through the interpreter; a real discrepancy is a Counterexample,
anything else fails closed. Budget exhaustion is "not judged", never a pass.

Gas: every segment path has an exact integer Prague gas cost (memory expansion is exact because
msize is pinned at every cut); metric_value = entry + sum(stage) + exit worst cases. revm (anvil)
must agree on 16 fixed clean-lane states: correct output, gas never above metric_value, and the
maximum measured gas equal to metric_value (so the metric is witnessed exactly on revm Prague).
"""
import ast
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import z3

from . import bitblast_sat as B
from . import evm_disasm as D
from . import evm_miter as E
from . import keccak_ref as K
from . import symbolic_evm as S
from .common import Counterexample, RatchetError, canonical, exact_keys, is_int, require, sha256_hex, strict_json

CHECKER = 'evm-staged-keccak-v1'
FORMAT = 'evm-staged-keccak-v1'
METRIC = 'exec_gas'
TARGETS = Path(__file__).resolve().parent / 'targets'
TARGET_ROOTS = [TARGETS]
MAX_ARTIFACT = 1024 * 1024
MAX_SOURCE = 65536
ROUNDS = 24
LANES = 25
CALLDATA_BYTES = 32 * LANES
MAX_STAGE_ROUNDS = 4
MAX_VISIT = 32
MAX_MSIZE = 65536
MAX_STACK_SPEC = 1024
CADICAL_BUDGET = 4_000_000
Z3_RLIMIT = 400_000_000
ANVIL_STATES = 16
SOURCE_LANGUAGES = ('Solidity', 'Yul', 'Python3')
PYTHON_TIMEOUT = 10
PYTHON_MAX_OUTPUT = 2 * D.MAX_CODE + 4096
TOOL_PINS = {'z3-solver': '5.5.0.0', 'python-sat': '1.9.dev25', 'cadical': '1.9.5',
             'foundry': E.TOOL_PINS['foundry'], 'hardfork': 'prague', 'solc': E.SOLC_PIN, 'python3': '3.12'}
HEX64 = re.compile(r'0x[0-9a-f]{1,16}')
HEX256 = re.compile(r'0x[0-9a-f]{1,64}')
MASK64 = (1 << 64) - 1


# ----------------------------------------------------------------------------- cut schema


def _hex(text, pattern, what):
    require(isinstance(text, str) and pattern.fullmatch(text) is not None, what + ' must be lowercase 0x-hex of bounded width')
    return int(text, 16)


def _int(value, lo, hi, what):
    require(is_int(value) and lo <= value <= hi, '%s must be an integer in %d..%d' % (what, lo, hi))
    return value


def parse_sublane(spec, where):
    """None ("any") | ('const', k) | ('lane', i, r, k)."""
    if spec == 'any':
        return None
    if spec == 'zero':
        return ('const', 0)
    require(isinstance(spec, dict), where + ': sublane must be "any", "zero", {"const"} or {"lane"}')
    if 'const' in spec:
        exact_keys(spec, {'const'})
        return ('const', _hex(spec['const'], HEX64, where + '.const'))
    exact_keys(spec, {'lane'}, {'rotl', 'xor'})
    return ('lane', _int(spec['lane'], 0, LANES - 1, where + '.lane'), _int(spec.get('rotl', 0), 0, 63, where + '.rotl'),
            _hex(spec.get('xor', '0x0'), HEX64, where + '.xor'))


def parse_word(spec, where):
    """('any',) | ('const', v) | ('sub', (q0, q1, q2, q3)), q0 = bits 0..63 (least significant)."""
    if spec == 'any':
        return ('any',)
    require(isinstance(spec, dict) and len(spec) == 1, where + ': word must be "any", {"const"}, {"sublanes"} or {"rep"}')
    if 'const' in spec:
        return ('const', _hex(spec['const'], HEX256, where + '.const'))
    if 'sublanes' in spec:
        subs = spec['sublanes']
        require(isinstance(subs, list) and len(subs) == 4, where + '.sublanes must list 4 sublanes (q0 = least significant)')
        return ('sub', tuple(parse_sublane(q, '%s.sublanes[%d]' % (where, k)) for k, q in enumerate(subs)))
    require('rep' in spec, where + ': unknown word form')
    rep = spec['rep']
    exact_keys(rep, {'lane'}, {'copies', 'rotl', 'xor'})
    copies = _int(rep.get('copies', 4), 1, 4, where + '.rep.copies')
    lane = parse_sublane({k: rep[k] for k in ('lane', 'rotl', 'xor') if k in rep}, where + '.rep')
    return ('sub', tuple(lane if q < copies else None for q in range(4)))


def word_lanes(word):
    return {q[1] for q in word[1] if q is not None and q[0] == 'lane'} if word[0] == 'sub' else set()


def parse_cut(raw, index, last, instr_pcs):
    where = 'cuts[%d]' % index
    exact_keys(raw, {'pc', 'msize', 'stack', 'mem'}, {'visit'} if last else {'visit', 'rounds'})
    cut = {'pc': _int(raw['pc'], 0, D.MAX_CODE - 1, where + '.pc'), 'visit': _int(raw.get('visit', 1), 1, MAX_VISIT, where + '.visit'),
           'msize': _int(raw['msize'], 0, MAX_MSIZE, where + '.msize')}
    require(cut['pc'] in instr_pcs, where + '.pc %d is not an instruction offset of the bytecode' % cut['pc'])
    require(cut['msize'] % 32 == 0, where + '.msize must be a multiple of 32')
    if not last:
        require('rounds' in raw, where + '.rounds is required on every cut but the last')
        cut['rounds'] = _int(raw['rounds'], 1, MAX_STAGE_ROUNDS, where + '.rounds')
    require(isinstance(raw['stack'], list) and len(raw['stack']) <= MAX_STACK_SPEC, where + '.stack must be a list of at most 1024 words')
    cut['stack'] = [parse_word(w, '%s.stack[%d]' % (where, k)) for k, w in enumerate(raw['stack'])]
    require(isinstance(raw['mem'], list), where + '.mem must be a list of {"off", "word"}')
    mem, end = [], 0
    for k, entry in enumerate(raw['mem']):
        exact_keys(entry, {'off', 'word'})
        off = _int(entry['off'], 0, MAX_MSIZE - 32, '%s.mem[%d].off' % (where, k))
        require(off >= end, '%s.mem[%d]: words must be sorted by offset and must not overlap' % (where, k))
        require(off + 32 <= cut['msize'], '%s.mem[%d]: word [%d, %d) lies beyond msize %d' % (where, k, off, off + 32, cut['msize']))
        mem.append((off, parse_word(entry['word'], '%s.mem[%d].word' % (where, k))))
        end = off + 32
    cut['mem'] = mem
    seen = set()
    for w in cut['stack'] + [w for _, w in mem]:
        seen |= word_lanes(w)
    missing = sorted(set(range(LANES)) - seen)
    require(not missing, '%s does not mention lane(s) %s: every cut must carry all 25 lanes' % (where, missing))
    return cut


def parse_cuts(raw, code):
    instrs, _ = D.disassemble(code)
    pcs = {pc for pc, _, _ in instrs}
    require(isinstance(raw, list) and 2 <= len(raw) <= ROUNDS + 1, 'cuts must list 2..25 boundary invariants (I_0 .. I_S)')
    cuts = [parse_cut(c, i, i == len(raw) - 1, pcs) for i, c in enumerate(raw)]
    total = sum(c['rounds'] for c in cuts[:-1])
    require(total == ROUNDS, 'Stage rounds must sum to 24 (got %d)' % total)
    return cuts


def stage_rounds(cuts):
    """[(first round, count)] per stage."""
    out, first = [], 0
    for c in cuts[:-1]:
        out.append((first, c['rounds']))
        first += c['rounds']
    return out


# ----------------------------------------------------------------------------- Keccak models


def z3_round(lanes, ir):
    c = [lanes[x] ^ lanes[x + 5] ^ lanes[x + 10] ^ lanes[x + 15] ^ lanes[x + 20] for x in range(5)]
    d = [c[(x - 1) % 5] ^ z3.RotateLeft(c[(x + 1) % 5], 1) for x in range(5)]
    a = [lanes[i] ^ d[i % 5] for i in range(LANES)]
    b = [z3.RotateLeft(a[i], K.RHO_OFFSETS[i]) if K.RHO_OFFSETS[i] else a[i] for i in range(LANES)]
    p = K.pi(b)
    out = [p[x + 5 * y] ^ (~p[(x + 1) % 5 + 5 * y] & p[(x + 2) % 5 + 5 * y]) for y in range(5) for x in range(5)]
    out[0] = out[0] ^ z3.BitVecVal(K.ROUND_CONSTANTS[ir], 64)
    return out


def z3_rounds(lanes, first, count):
    for ir in range(first, first + count):
        lanes = z3_round(lanes, ir)
    return lanes


def clean800(lanes):
    return b''.join((lane & MASK64).to_bytes(32, 'big') for lane in lanes)


def rotl64(v, r):
    return ((v << r) | (v >> (64 - r))) & MASK64 if r else v


def sublane_value(q, lanes):
    """Concrete value (int) or z3 64-bit term of a constrained sublane over `lanes` (ints or terms)."""
    if q[0] == 'const':
        return q[1]
    _, i, r, k = q
    lane = lanes[i]
    if isinstance(lane, int):
        return rotl64(lane, r) ^ k
    t = z3.RotateLeft(lane, r) if r else lane
    return t ^ z3.BitVecVal(k, 64) if k else t


# ----------------------------------------------------------------------------- segment machine


class FixedCalldata(S.Calldata):
    """Calldata of a fixed concrete length whose bytes are ints or 8-bit terms."""

    def __init__(self, entries):  # noqa: super().__init__ deliberately not called: no symbolic length
        self.concrete = True
        self.data = list(entries)
        self.size = len(self.data)
        self.bytes = {}

    def byte(self, i, known=0):
        return self.data[i] if i < self.size else 0


class StageMachine(S.Machine):
    def calldata_word(self, st, off):
        parts = [self.shared.calldata.byte(off + i) if off + i < S.U256 else 0 for i in range(32)]
        if all(isinstance(p, int) for p in parts):
            return int.from_bytes(bytes(parts), 'big')
        return S.simp(z3.Concat([z3.BitVecVal(p, 8) if isinstance(p, int) else p for p in parts]))


def word_at(mem, off):
    """The 256-bit word at memory offset `off` (int or term), exactly as MLOAD reads it."""
    entries = [mem.get(off + i, 0) for i in range(32)]
    if all(isinstance(e, int) for e in entries):
        return int.from_bytes(bytes(entries), 'big')
    first = entries[0]
    if isinstance(first, tuple) and first[1] == 0 and all(isinstance(e, tuple) and e[1] == i and e[0].eq(first[0]) for i, e in enumerate(entries)):
        return first[0]
    terms = [S.byte_term(e) for e in entries]
    return z3.Concat([z3.BitVecVal(t, 8) if isinstance(t, int) else t for t in terms])


def store_word(mem, off, value):
    if isinstance(value, int):
        for i, b in enumerate(value.to_bytes(32, 'big')):
            mem[off + i] = b
    else:
        for i in range(32):
            mem[off + i] = (value, i)


class Frame:
    """The symbolic start state of a segment at cut I with lanes w and fresh `arb` variables."""

    def __init__(self, cut, lanes, tag):
        self.tag, self.vars = tag, []

        def fresh(name, width):
            v = z3.BitVec('%s_%s' % (tag, name), width)
            self.vars.append(v)
            return v

        def term(word, name):
            if word[0] == 'any':
                return fresh(name, 256)
            if word[0] == 'const':
                return word[1]
            parts = []
            for q, spec in enumerate(word[1]):
                if spec is None:
                    parts.append(fresh('%sq%d' % (name, q), 64))
                else:
                    v = sublane_value(spec, lanes)
                    parts.append(z3.BitVecVal(v, 64) if isinstance(v, int) else v)
            return z3.Concat(parts[3], parts[2], parts[1], parts[0])

        self.stack = [term(w, 'stk%d' % k) for k, w in enumerate(cut['stack'])]
        mem, declared = {}, set()
        for off, word in cut['mem']:
            store_word(mem, off, term(word, 'm%d' % off))
            declared.update(range(off, off + 32))
        for base in range(0, cut['msize'], 32):
            span = range(base, base + 32)
            if not declared.intersection(span):
                store_word(mem, base, fresh('w%d' % base, 256))
            else:
                for i in span:
                    if i not in declared:
                        mem[i] = fresh('b%d' % i, 8)
        self.mem = mem
        self.msize = cut['msize']
        self.calldata = [fresh('cd%d' % i, 8) for i in range(CALLDATA_BYTES)]

    def state(self):
        return S.State(0, list(self.stack), dict(self.mem), self.msize // 32, [], 0, 0)


def entry_calldata(lanes):
    out = []
    for lane in lanes:
        out += [0] * 24
        if isinstance(lane, int):
            out += list((lane & MASK64).to_bytes(8, 'big'))
        else:
            out += [z3.Extract(63 - 8 * j, 56 - 8 * j, lane) for j in range(8)]
    return out


def run_segment(code, calldata, start, cut, label, symbolic=True):
    """Outcomes of executing `code` from `start` until the cut (pc, visit) or a halt (cut None)."""
    S._VARS.clear()
    machine = StageMachine(code, S.Shared(FixedCalldata(calldata)), label)
    machine.cut = (cut['pc'], cut['visit']) if cut is not None else None
    if symbolic:
        with S.unflattened():
            return machine.run(start)
    return machine.run(start)


# ----------------------------------------------------------------------------- obligations


def word_diffs(actual, word, lanes):
    """Bool terms, each true iff one constrained part of `word` is violated by `actual`."""
    if word[0] == 'any':
        return []
    a = z3.BitVecVal(actual, 256) if isinstance(actual, int) else actual
    if word[0] == 'const':
        return [a != z3.BitVecVal(word[1], 256)]
    out = []
    for q, spec in enumerate(word[1]):
        if spec is None:
            continue
        v = sublane_value(spec, lanes)
        out.append(z3.Extract(64 * q + 63, 64 * q, a) != (z3.BitVecVal(v, 64) if isinstance(v, int) else v))
    return out


def cut_groups(st, cut, lanes, label):
    require(len(st.stack) == len(cut['stack']), '%s: stack height %d at the cut differs from the declared %d'
            % (label, len(st.stack), len(cut['stack'])))
    require(32 * st.msize == cut['msize'], '%s: msize %d at the cut differs from the declared %d' % (label, 32 * st.msize, cut['msize']))
    groups = []
    for k, word in enumerate(cut['stack']):
        diffs = word_diffs(st.stack[k], word, lanes)
        if diffs:
            groups.append(('stack[%d]' % k, diffs))
    for off, word in cut['mem']:
        diffs = word_diffs(word_at(st.mem, off), word, lanes)
        if diffs:
            groups.append(('mem[0x%x]' % off, diffs))
    return groups


def exit_groups(outcome, lanes, label):
    require(outcome.ok and outcome.reason == 'return', '%s: a feasible path ends in %s, not RETURN' % (label, outcome.reason))
    require(len(outcome.ret) == CALLDATA_BYTES, '%s: RETURN of %d bytes, expected 800' % (label, len(outcome.ret)))
    groups = []
    for i, (width, term) in enumerate(S.chunk_terms(outcome.ret)):
        require(width == 256, 'unexpected return chunking')
        a = z3.BitVecVal(term, 256) if isinstance(term, int) else term
        groups.append(('ret[%d]' % i, [a != z3.ZeroExt(192, lanes[i])]))
    return groups


def concrete_cut_mismatch(st, cut, lanes):
    """Human-readable violations of cut `cut` (with integer lanes) by the concrete state `st`."""
    out = []
    if len(st.stack) != len(cut['stack']):
        return ['stack height %d != %d' % (len(st.stack), len(cut['stack']))]
    if 32 * st.msize != cut['msize']:
        out.append('msize %d != %d' % (32 * st.msize, cut['msize']))

    def check(where, actual, word):
        if word[0] == 'const' and actual != word[1]:
            out.append('%s = 0x%x, declared 0x%x' % (where, actual, word[1]))
        elif word[0] == 'sub':
            for q, spec in enumerate(word[1]):
                if spec is not None:
                    got, want = (actual >> (64 * q)) & MASK64, sublane_value(spec, lanes)
                    if got != want:
                        out.append('%s sublane %d = 0x%016x, declared 0x%016x' % (where, q, got, want))

    for k, word in enumerate(cut['stack']):
        check('stack[%d]' % k, st.stack[k], word)
    for off, word in cut['mem']:
        check('mem[0x%x]' % off, word_at(st.mem, off), word)
    return out


# ----------------------------------------------------------------------------- deciding


class Segment:
    """One proof obligation set: path condition, obligation groups, and a concrete replay."""

    def __init__(self, label, path, groups, replay):
        self.label, self.path, self.groups, self.replay = label, list(path), groups, replay


def _replay_model(seg, values, how):
    seg.replay(values, how)       # raises Counterexample on a real discrepancy
    raise RatchetError('%s: %s reported a model that does not replay concretely; failing closed' % (seg.label, how))


def prove_segment(seg, budget=CADICAL_BUDGET, rlimit=Z3_RLIMIT):
    """UNSAT of every group by CaDiCaL and by Z3 (path conditions first dropped: a stronger claim)."""
    if not seg.groups:
        return {'groups': 0}
    flat = [d for _, ds in seg.groups for d in ds]
    rewritten, muls = B.mul_rewrite(seg.path + flat)
    path, rest = rewritten[:len(seg.path)], rewritten[len(seg.path):]
    groups, k = [], 0
    for label, ds in seg.groups:
        groups.append((label, rest[k:k + len(ds)]))
        k += len(ds)
    inputs = B.free_inputs(path + rest)
    t0 = time.monotonic()
    with B.CnfProblem([], [ds for _, ds in groups], budget, inputs) as cnf:
        for g, (label, ds) in enumerate(groups):
            result, values = cnf.check(g, '%s %s' % (seg.label, label))
            if result == 'sat':
                if path and not B.holds(path, inputs, values):
                    with B.CnfProblem(path, [ds], budget, inputs) as again:
                        result, values = again.check(0, '%s %s' % (seg.label, label))
                if result == 'sat':
                    _replay_model(seg, values, 'CaDiCaL (%s)' % label)
        stats = {'vars': cnf.nvars, 'clauses': len(cnf.clauses), 'conflicts': cnf.conflicts}
    t1 = time.monotonic()
    for label, ds in groups:
        miter = z3.Or(ds) if len(ds) > 1 else ds[0]
        result, values = B.z3_decide([miter], rlimit, inputs)
        if result == 'sat' and path and not B.holds(path, inputs, values):
            result, values = B.z3_decide(path + [miter], rlimit, inputs)
        if result == 'sat':
            _replay_model(seg, values, 'Z3 (%s)' % label)
        if result != 'unsat':
            raise RatchetError('%s %s: Z3 returned unknown within its deterministic rlimit; not judged' % (seg.label, label))
    t2 = time.monotonic()
    return {'groups': len(groups), 'mul_rewritten': muls, **stats, 'cadical_ms': int(1000 * (t1 - t0)), 'z3_ms': int(1000 * (t2 - t1))}


def _assign(term, values):
    """Concrete int of an int-or-term under input values (absent inputs are 0)."""
    if isinstance(term, int):
        return term
    subs = [(v, z3.BitVecVal(values.get(n, 0), v.size())) for n, v in B.free_inputs([term]).items()]
    out = z3.simplify(z3.substitute(term, *subs) if subs else term)
    require(z3.is_bv_value(out), 'Concrete replay could not evaluate a start-state term')
    return out.as_long()


def _concrete_frame(frame, lanes_terms, values):
    lanes = [_assign(t, values) for t in lanes_terms]
    stack = [_assign(t, values) for t in frame.stack]
    mem = {}
    for off, entry in frame.mem.items():
        mem[off] = entry if isinstance(entry, int) else (_assign(S.byte_term(entry), values) & 0xff)
    calldata = [_assign(t, values) for t in frame.calldata]
    return lanes, S.State(0, stack, mem, frame.msize // 32, [], 0, 0), calldata


# ----------------------------------------------------------------------------- the three segment kinds


def _single_cut(outcomes, label):
    """The paths that stopped at the cut; any other path must be infeasible."""
    stopped = []
    for o in outcomes:
        if o.reason == 'cut':
            stopped.append(o)
            continue
        result, _, _ = S.decide(list(o.path))
        require(result == z3.unsat, '%s: a feasible path ends in %s before reaching its cut' % (label, o.reason))
    require(stopped, '%s: no path reaches the cut' % label)
    return stopped


def entry_segments(code, cut0):
    label = 'entry'
    u = [z3.BitVec('u_%d' % i, 64) for i in range(LANES)]
    start = S.State(0, [], {}, 0, [], 0, 0)
    if cut0['pc'] == 0 and cut0['visit'] == 1:
        stopped = [S.Outcome([], True, [], 0, 'cut', 0, start)]
    else:
        stopped = _single_cut(run_segment(code, entry_calldata(u), start, cut0, label), label)

    def replay(values, how):
        lanes = [values.get('u_%d' % i, 0) for i in range(LANES)]
        cd = clean800(lanes)
        outs = run_segment(code, list(cd), S.State(0, [], {}, 0, [], 0, 0), cut0, label, symbolic=False)
        require(len(outs) == 1, 'Concrete replay forked')
        o = outs[0]
        bad = concrete_cut_mismatch(o.state, cut0, lanes) if o.reason == 'cut' else ['halts with ' + o.reason]
        if bad:
            raise Counterexample('entry NOT correct (%s, replayed concretely): calldata=0x%s reaches I_0 with %s'
                                 % (how, cd.hex(), '; '.join(bad[:4])), calldata=cd, segment='entry', violations=bad)

    segs = [Segment(label, o.path, cut_groups(o.state, cut0, u, label), replay) for o in stopped]
    return segs, max(o.gas for o in stopped), len(stopped)


def exit_segments(code, cut):
    label = 'exit'
    w = [z3.BitVec('wx_%d' % i, 64) for i in range(LANES)]
    frame = Frame(cut, w, 'ax')
    st0 = frame.state()
    st0.pc = cut['pc']
    outcomes = run_segment(code, frame.calldata, st0, None, label)
    returned = []
    for o in outcomes:
        if o.ok and o.reason == 'return':
            returned.append(o)
            continue
        result, _, _ = S.decide(list(o.path))
        require(result == z3.unsat, '%s: a feasible path ends in %s, not RETURN' % (label, o.reason))
    require(returned, '%s: no path returns' % label)

    def replay(values, how):
        lanes, st, cd = _concrete_frame(frame, w, values)
        st.pc = cut['pc']
        outs = run_segment(code, cd, st, None, label, symbolic=False)
        require(len(outs) == 1, 'Concrete replay forked')
        o = outs[0]
        data = bytes(S.byte_term(e) for e in o.ret) if o.ok else b''
        if not o.ok or data != clean800(lanes):
            raise Counterexample('exit NOT correct (%s, replayed concretely from a state satisfying I_S): returns %s'
                                 % (how, ('0x' + data.hex()[:128] + '...') if o.ok else o.reason), segment='exit', stage_lanes=lanes)

    segs = [Segment(label, o.path, exit_groups(o, w, label), replay) for o in returned]
    return segs, max(o.gas for o in returned), len(returned)


# ----------------------------------------------------------------------------- proof driver


def _stage_job(job):
    code, raw_cuts, s = job
    cuts = parse_cuts(raw_cuts, code)
    return _prove_stage(code, cuts, s)


def _prove_stage(code, cuts, s):
    t0 = time.monotonic()
    first, count = stage_rounds(cuts)[s]
    label = 'stage %d (rounds %d..%d)' % (s, first, first + count - 1)
    cut_in, cut_out = cuts[s], cuts[s + 1]
    w = [z3.BitVec('w%d_%d' % (s, i), 64) for i in range(LANES)]
    frame = Frame(cut_in, w, 'a%d' % s)
    st = frame.state()
    st.pc = cut_in['pc']
    v = z3_rounds(w, first, count)
    stopped = _single_cut(run_segment(code, frame.calldata, st, cut_out, label), label)

    def replay(values, how):
        lanes, cst, cd = _concrete_frame(frame, w, values)
        bad = concrete_cut_mismatch(cst, cut_in, lanes)
        require(not bad, '%s: replay start state violates its own cut (%s)' % (label, bad[:2]))
        cst.pc = cut_in['pc']
        outs = run_segment(code, cd, cst, cut_out, label, symbolic=False)
        require(len(outs) == 1, 'Concrete replay forked')
        o = outs[0]
        out_lanes = K.keccak_rounds(lanes, first, count)
        bad = concrete_cut_mismatch(o.state, cut_out, out_lanes) if o.reason == 'cut' else ['halts with ' + o.reason]
        if bad:
            raise Counterexample('%s NOT correct (%s, replayed concretely from a state satisfying I_%d): lanes=%s -> %s'
                                 % (label, how, s, ','.join('%016x' % x for x in lanes), '; '.join(bad[:4])),
                                 segment=label, stage=s, stage_lanes=lanes, violations=bad)

    t1 = time.monotonic()
    reports = [prove_segment(Segment(label, o.path, cut_groups(o.state, cut_out, v, label), replay)) for o in stopped]
    t2 = time.monotonic()
    return {'stage': s, 'rounds': [first, first + count - 1], 'paths': len(stopped), 'gas': max(o.gas for o in stopped),
            'explore_ms': int(1000 * (t1 - t0)), 'solve_ms': int(1000 * (t2 - t1)), 'proofs': reports}


def prove_staged(code, raw_cuts, workers=1, progress=None):
    """Prove the whole-call theorem for `code` under `raw_cuts`; returns gas and per-segment reports."""
    cuts = parse_cuts(raw_cuts, code)
    instrs, _ = D.disassemble(code)
    require(all(op != 0x20 for _, op, _ in instrs), 'KECCAK256 is not admitted: the target is the raw permutation')
    t0 = time.monotonic()
    segs, entry_gas, entry_paths = entry_segments(code, cuts[0])
    entry_reports = [prove_segment(seg) for seg in segs]
    t1 = time.monotonic()
    jobs = [(code, raw_cuts, s) for s in range(len(cuts) - 1)]
    if workers > 1 and len(jobs) > 1:
        from concurrent.futures import ProcessPoolExecutor
        import multiprocessing
        with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context('spawn')) as pool:
            futures = [pool.submit(_stage_job, job) for job in jobs]
            stages = [f.result() for f in futures]        # lowest failing stage surfaces first
    else:
        stages = []
        for job in jobs:
            stages.append(_prove_stage(job[0], cuts, job[2]))
            if progress:
                progress(stages[-1])
    t2 = time.monotonic()
    segs, exit_gas, exit_paths = exit_segments(code, cuts[-1])
    exit_reports = [prove_segment(seg) for seg in segs]
    t3 = time.monotonic()
    gas = entry_gas + sum(st['gas'] for st in stages) + exit_gas
    return {'symbolic_gas': gas, 'entry': {'gas': entry_gas, 'paths': entry_paths, 'proofs': entry_reports},
            'exit': {'gas': exit_gas, 'paths': exit_paths, 'proofs': exit_reports}, 'stages': stages,
            'stage_rounds': [c['rounds'] for c in cuts[:-1]], 'cuts': len(cuts),
            'entry_ms': int(1000 * (t1 - t0)), 'stages_ms': int(1000 * (t2 - t1)), 'exit_ms': int(1000 * (t3 - t2))}


# ----------------------------------------------------------------------------- concrete revm cross-check


def _stream(label, n):
    out, i = b'', 0
    while len(out) < n:
        out += hashlib.sha256(label.encode() + i.to_bytes(4, 'big')).digest()
        i += 1
    return out[:n]


def test_states():
    """16 fixed clean-lane input states (zero, all-ones, FIPS-202 chain, single hot bits, patterns, pseudorandom)."""
    states = [[0] * LANES, [MASK64] * LANES, K.keccak_f1600([0] * LANES)]
    for lane, bit in ((0, 0), (24, 63), (12, 31), (5, 1), (19, 62), (7, 32)):
        s = [0] * LANES
        s[lane] = 1 << bit
        states.append(s)
    states += [[0xaaaaaaaaaaaaaaaa] * LANES, [0x5555555555555555] * LANES]
    for k in range(ANVIL_STATES - len(states)):
        raw = _stream('keccak-f1600-24r-evm/state/%d' % k, 8 * LANES)
        states.append([int.from_bytes(raw[8 * i: 8 * i + 8], 'big') for i in range(LANES)])
    return states


def concrete_check(code, symbolic_gas, anvil):
    rows = []
    for lanes in test_states():
        cd = clean800(lanes)
        want = clean800(K.keccak_f1600(lanes))
        ok, ret, gas, reason = S.run_concrete(code, cd)
        require(ok and ret == want, 'Interpreter: the candidate does not return Keccak-f[1600] of a fixed test state (%s)' % reason)
        r_ok, r_ret, r_gas = anvil.measure(code, cd)
        if not (r_ok and r_ret == want):
            raise Counterexample('NOT Keccak-f[1600] on revm: calldata=0x%s returned ok=%s 0x%s' % (cd.hex(), r_ok, r_ret.hex()[:128]),
                                 calldata=cd)
        require(r_gas == gas, 'revm gas %d differs from the interpreter gas %d on a fixed test state' % (r_gas, gas))
        require(r_gas <= symbolic_gas, 'revm gas %d exceeds the proven symbolic bound %d' % (r_gas, symbolic_gas))
        rows.append(r_gas)
    require(max(rows) == symbolic_gas, 'The proven gas bound %d is not witnessed on revm (max measured %d); not judged'
            % (symbolic_gas, max(rows)))
    return {'states': len(rows), 'max_gas': max(rows), 'min_gas': min(rows)}


# ----------------------------------------------------------------------------- reproducible source

BANNED_NAMES = {'eval', 'exec', 'compile', 'open', '__import__', 'getattr', 'setattr', 'delattr', 'globals', 'locals', 'vars',
                'breakpoint', 'input', '__builtins__', '__loader__', '__spec__', 'memoryview', 'help', 'exit', 'quit'}
ALLOWED_IMPORTS = {'sys', 'os', 'math', 'functools', 'itertools', 'operator', 'collections', 'typing', 'struct', 'hashlib'}
BANNED_ATTR_PREFIXES = ('spawn', 'exec', 'fork', 'kill', 'popen', 'system')
BANNED_ATTRS = {'system', 'popen', 'remove', 'unlink', 'rmdir', 'removedirs', 'listdir', 'scandir', 'walk', 'open', 'fdopen',
                'modules', 'mkdir', 'makedirs', 'rename', 'renames', 'chmod', 'chown', 'chdir', 'chroot', 'symlink', 'link',
                'truncate', 'putenv', 'unsetenv', 'startfile', 'abort', '_exit', 'setrlimit', 'environb', 'mkfifo', 'mknod',
                'urandom', 'getrandom', 'getpid', 'times', 'cpu_count'}   # the last five: nondeterministic output


def check_python_source(source):
    """Static allowlist of a deterministic, side-effect-free bytecode generator (defence in depth)."""
    try:
        tree = ast.parse(source, '<generator>')
    except (SyntaxError, ValueError) as error:
        raise RatchetError('Python3 source does not parse: %s' % str(error)[:200]) from error
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                require(alias.name in ALLOWED_IMPORTS, 'Python3 source imports %r (allowed: %s)' % (alias.name, ', '.join(sorted(ALLOWED_IMPORTS))))
        elif isinstance(node, ast.ImportFrom):
            require(node.level == 0 and node.module in ALLOWED_IMPORTS, 'Python3 source imports from %r' % node.module)
            for alias in node.names:
                require(alias.name != '*', 'Python3 source uses a star import')
                require(alias.name not in BANNED_ATTRS and not alias.name.startswith(BANNED_ATTR_PREFIXES) and not alias.name.startswith('_'),
                        'Python3 source imports %s.%s' % (node.module, alias.name))
        elif isinstance(node, ast.Name):
            require(node.id not in BANNED_NAMES, 'Python3 source uses the forbidden name %r' % node.id)
        elif isinstance(node, ast.Attribute):
            attr = node.attr
            require(not (attr.startswith('__') and attr.endswith('__')), 'Python3 source accesses the dunder attribute %r' % attr)
            require(attr not in BANNED_ATTRS and not attr.startswith(BANNED_ATTR_PREFIXES), 'Python3 source accesses the forbidden attribute %r' % attr)
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            pass
    return tree


def _limits():
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (PYTHON_TIMEOUT, PYTHON_TIMEOUT))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
    try:
        resource.setrlimit(resource.RLIMIT_AS, (1 << 30, 1 << 30))
    except (ValueError, OSError):       # macOS does not support RLIMIT_AS
        pass
    os.setsid()


def run_python_generator(source, python=None):
    """Runtime bytecode printed (as hex) by a pure-Python generator, run isolated: -I -B, clean env, empty cwd."""
    require(isinstance(source, str) and source.strip() and len(source.encode('utf-8', 'surrogatepass')) <= MAX_SOURCE,
            'Non-empty bounded source text required')
    check_python_source(source)
    with tempfile.TemporaryDirectory(prefix='staged-gen-') as temp:
        script = Path(temp) / 'generator.py'
        script.write_text(source, encoding='utf-8')
        try:
            done = subprocess.run([python or sys.executable, '-I', '-B', str(script)], capture_output=True, timeout=PYTHON_TIMEOUT,
                                  check=False, cwd=temp, stdin=subprocess.DEVNULL,
                                  env={'LC_ALL': 'C', 'PYTHONHASHSEED': '0'}, preexec_fn=_limits)
        except (OSError, subprocess.SubprocessError) as error:
            raise RatchetError('Python3 generator could not run: %s' % type(error).__name__) from error
    require(done.returncode == 0, 'Python3 generator failed (exit %d): %s' % (done.returncode, done.stderr.decode('utf-8', 'replace')[-300:]))
    require(len(done.stdout) <= PYTHON_MAX_OUTPUT, 'Python3 generator output exceeds bound')
    text = done.stdout.decode('ascii', 'replace').strip()
    text = text[2:] if text.startswith('0x') else text
    require(re.fullmatch(r'(?:[0-9a-f]{2})+', text) is not None, 'Python3 generator must print lowercase hex runtime bytecode')
    return bytes.fromhex(text)


def check_compiler(compiler):
    require(isinstance(compiler, dict) and compiler.get('language') in SOURCE_LANGUAGES, 'compiler.language must be Solidity, Yul or Python3')
    if compiler['language'] == 'Python3':
        exact_keys(compiler, {'language'})
    else:
        E.check_compiler(compiler)


def check_source(target, artifact, code, solc=None):
    if target.get('require_source') is not True:
        return None
    require(isinstance(artifact.get('source'), str) and artifact['source'].strip(), 'This target requires the candidate source (artifact.source)')
    require('compiler' in artifact, 'This target requires artifact.compiler ({"language": "Python3"} or a solc block)')
    compiler = artifact['compiler']
    check_compiler(compiler)
    if compiler['language'] == 'Python3':
        built, rule = run_python_generator(artifact['source']), 'python3 -I -B generator.py (clean env, empty cwd)'
    else:
        built, rule = E.compile_source(artifact['source'], compiler, solc), 'solc ' + ' '.join(E.solc_cli_flags(compiler))
    if built != code:
        raise RatchetError('Source does not reproduce the bytecode (built %d bytes sha256 %s, artifact %d bytes sha256 %s)'
                           % (len(built), sha256_hex(built)[:16], len(code), sha256_hex(code)[:16]))
    return {'language': compiler['language'], 'source_sha256': sha256_hex(artifact['source'].encode()), 'rule': rule}


# ----------------------------------------------------------------------------- targets


def load_target(target_id):
    folders = [root / target_id for root in TARGET_ROOTS if isinstance(target_id, str)
               and target_id in {p.name for p in root.iterdir() if (p / 'target.json').is_file()}]
    require(len(folders) == 1, 'Unknown evm-staged-keccak-v1 target')
    folder = folders[0]
    raw = (folder / 'target.json').read_bytes()
    target = strict_json(raw, 65536)
    exact_keys(target, {'id', 'checker', 'metric', 'direction', 'hardfork', 'interface', 'reference', 'baseline_value',
                        'min_step_delta', 'hard_bound', 'description'}, {'require_source', 'upstream'})
    require(target['id'] == target_id and target['checker'] == CHECKER and target['metric'] == METRIC
            and target['direction'] == 'minimize' and target['hardfork'] == TOOL_PINS['hardfork'], 'Target identity mismatch')
    E.check_epoch2_fields(target)
    ref = target['reference']
    exact_keys(ref, {'file', 'sha256', 'source', 'cuts', 'cuts_sha256', 'compiler'})
    code = D.parse_hex((folder / ref['file']).read_text().strip())
    require(sha256_hex(code) == ref['sha256'], 'Reference bytecode does not match its pin')
    cuts_raw = (folder / ref['cuts']).read_bytes()
    require(sha256_hex(cuts_raw) == ref['cuts_sha256'], 'Reference cuts do not match their pin')
    D.disassemble(code)
    return {'target': target, 'target_bytes': raw, 'reference': code, 'folder': folder,
            'reference_cuts': strict_json(cuts_raw, MAX_ARTIFACT)}


def reference_hash(loaded):
    t = loaded['target']
    descriptor = {'checker': CHECKER, 'target': t['id'], 'metric': METRIC, 'target_json_sha256': sha256_hex(loaded['target_bytes']),
                  'reference_bytecode_sha256': sha256_hex(loaded['reference']), 'tools': TOOL_PINS,
                  'theorem': 'every 800-byte clean-lane calldata, value 0: no revert, RETURN clean800(Keccak-f[1600](u)), gas <= metric',
                  'proof_rule': 'cut-point induction; entry, every stage (<= %d rounds) and exit UNSAT by CaDiCaL and by Z3' % MAX_STAGE_ROUNDS,
                  'metric_rule': 'sum of exact per-segment worst-case Prague gas, witnessed exactly on revm over %d fixed states' % ANVIL_STATES,
                  'budgets': {'cadical_conflicts': CADICAL_BUDGET, 'z3_rlimit': Z3_RLIMIT, 'steps_path': S.MAX_STEPS_PATH,
                              'steps_total': S.MAX_STEPS_TOTAL, 'paths': S.MAX_PATHS, 'memory': S.MAX_MEMORY, 'msize': MAX_MSIZE,
                              'mul_popcount': B.MUL_POPCOUNT}}
    if t.get('require_source') is True:
        descriptor['source_rule'] = 'bytecode == solc %s output of source, or stdout of the Python3 generator source' % E.SOLC_PIN
    return sha256_hex(canonical(descriptor))


def ratchet_config(target_id):
    loaded = load_target(target_id)
    t = loaded['target']
    return {'id': t['id'], 'metric': METRIC, 'direction': 'minimize', 'baseline_value': t['baseline_value'],
            'min_step_delta': t['min_step_delta'], 'hard_bound': t['hard_bound'], 'checker': CHECKER,
            'reference_hash': reference_hash(loaded)}


# ----------------------------------------------------------------------------- entry point


def parse_artifact(artifact):
    exact_keys(artifact, {'format', 'target', 'bytecode', 'cuts'}, {'source', 'compiler'})
    require(artifact['format'] == FORMAT, 'Unsupported staged artifact format')
    if 'source' in artifact:
        require(isinstance(artifact['source'], str) and len(artifact['source'].encode('utf-8', 'surrogatepass')) <= MAX_SOURCE,
                'Bounded source text required')
    if 'compiler' in artifact:
        check_compiler(artifact['compiler'])
    code = D.parse_hex(artifact['bytecode'])
    D.disassemble(code)
    parse_cuts(artifact['cuts'], code)
    return artifact['target'], code


def verify_artifact(artifact, anvil, workers=1, solc=None):
    target_id, code = parse_artifact(artifact)
    loaded = load_target(target_id)
    source_report = check_source(loaded['target'], artifact, code, solc)
    require(anvil is not None, 'revm (anvil) is required for the gas metric')
    # Cheap bug finding first: a wrong permutation on a fixed state is a counterexample before any proof.
    for lanes in test_states()[:4]:
        cd = clean800(lanes)
        r_ok, r_ret, _ = anvil.measure(code, cd)
        if not (r_ok and r_ret == clean800(K.keccak_f1600(lanes))):
            raise Counterexample('NOT Keccak-f[1600] on revm: calldata=0x%s returned ok=%s 0x%s' % (cd.hex(), r_ok, r_ret.hex()[:128]),
                                 calldata=cd)
    proof = prove_staged(code, artifact['cuts'], workers)
    concrete = concrete_check(code, proof['symbolic_gas'], anvil)
    gas = proof['symbolic_gas']
    stages = [{'rounds': s['rounds'], 'gas': s['gas'], 'paths': s['paths'], 'explore_ms': s['explore_ms'], 'solve_ms': s['solve_ms']}
              for s in proof['stages']]
    report = {'stage_rounds': proof['stage_rounds'], 'cuts': proof['cuts'], 'entry_gas': proof['entry']['gas'],
              'stage_gas': [s['gas'] for s in proof['stages']], 'exit_gas': proof['exit']['gas'], 'revm': concrete,
              'anvil': anvil.version, 'stages': stages, 'entry_ms': proof['entry_ms'], 'stages_ms': proof['stages_ms'],
              'exit_ms': proof['exit_ms'], **({'source': source_report} if source_report else {})}
    return {'checker': CHECKER, 'metric': METRIC, 'metric_value': gas, 'baseline_value': loaded['target']['baseline_value'],
            'reference_hash': reference_hash(loaded), 'target': target_id, 'bytecode_sha256': sha256_hex(code), 'report': report}


def verify_bytes(raw, anvil, workers=1):
    return verify_artifact(strict_json(raw, MAX_ARTIFACT), anvil, workers)


def reference_artifact(target_id):
    """The baseline artifact of an enrolled target: reference bytecode, cuts and (Python3) source."""
    loaded = load_target(target_id)
    ref = loaded['target']['reference']
    out = {'format': FORMAT, 'target': target_id, 'bytecode': '0x' + loaded['reference'].hex(),
           'cuts': loaded['reference_cuts']}
    out['source'] = (loaded['folder'] / ref['source']).read_text()
    out['compiler'] = ref['compiler']
    return out


if __name__ == '__main__':   # maintainer diagnostics: python3 -m ratchet.evm_staged_keccak ARTIFACT.json
    from . import evm_gas
    with evm_gas.Anvil(evm_gas.binary_path()) as _anvil:
        print(json.dumps(verify_bytes(Path(sys.argv[1]).read_bytes(), _anvil, int(os.environ.get('WORKERS', '1'))), indent=1))
