"""Deterministic bit-level decision of bit-vector miters (shared by evm_miter and evm_staged_keccak).

Two exact steps and two independent deciders:

  * `mul_rewrite`: `x * CONST` with 0 < popcount(CONST) <= MUL_POPCOUNT becomes the sum of the
    constant left shifts `x << i` (exact modulo 2^w for every x; only the speed depends on x).
  * `CnfProblem`: Z3 `simplify (flat=false) -> bit-blast -> tseitin-cnf`, with every free
    bit-vector input replaced by named Boolean bits so a SAT model maps back to input values.
    The CNF is solved by CaDiCaL 1.9.5 (`pysat.solvers.Cadical195`) under an explicit conflict
    budget per query; budget exhaustion (`None`) is "not judged", never a pass.
  * `z3_decide`: Z3 `simplify (flat=false) -> bit-blast -> sat` (or QF_BV), deterministic rlimit.

Every query is an implication `assumptions -> Or(group)`: the caller asks for UNSAT ("no model
violates any obligation of the group"). SAT models are returned as {input name: int} and are
never trusted by callers: they are replayed concretely before anything is reported.
"""
import re

import z3

from .common import RatchetError, require

MUL_POPCOUNT = 8
_NAME = re.compile(r'[A-Za-z_][A-Za-z0-9_!.]*')


# ----------------------------------------------------------------------------- multiply rewrite


def mul_rewrite(formulas):
    """(rewritten formulas, number of multiplies rewritten). Exact: x * k == sum(x << i for set bits i)."""
    cache, count = {}, [0]

    def rw(e):
        stack = [e]
        while stack:
            x = stack[-1]
            key = x.get_id()
            if key in cache:
                stack.pop()
                continue
            kids = x.children()
            todo = [c for c in kids if c.get_id() not in cache]
            if todo:
                stack.extend(todo)
                continue
            stack.pop()
            new = [cache[c.get_id()][1] for c in kids]
            out = None
            if z3.is_app(x) and x.decl().kind() == z3.Z3_OP_BMUL and len(new) == 2 and any(z3.is_bv_value(c) for c in new):
                k, v = (new[0], new[1]) if z3.is_bv_value(new[0]) else (new[1], new[0])
                k = k.as_long()
                if 0 < bin(k).count('1') <= MUL_POPCOUNT:
                    terms = [v << i if i else v for i in range(x.size()) if (k >> i) & 1]
                    out = terms[0]
                    for t in terms[1:]:
                        out = out + t
                    count[0] += 1
            if out is None:
                out = x if not kids or all(a.eq(b) for a, b in zip(kids, new)) else x.decl()(*new)
            cache[key] = (x, out)       # keep x alive so its id is never reused within this call
        return cache[e.get_id()][1]

    return [rw(f) for f in formulas], count[0]


HARD_KINDS = (z3.Z3_OP_BUDIV, z3.Z3_OP_BUDIV_I, z3.Z3_OP_BUREM, z3.Z3_OP_BUREM_I, z3.Z3_OP_BSDIV, z3.Z3_OP_BSDIV_I,
              z3.Z3_OP_BSREM, z3.Z3_OP_BSREM_I, z3.Z3_OP_BSMOD, z3.Z3_OP_BSMOD_I)


def blastable(formulas):
    """False when bit-blasting would build a multiplier or divider circuit on two symbolic operands.

    Only a cost guard (it chooses whether the bit-level route is worth trying); it never decides.
    """
    seen, stack = set(), list(formulas)
    while stack:
        x = stack.pop()
        if x.get_id() in seen:
            continue
        seen.add(x.get_id())
        if z3.is_app(x):
            kind, kids = x.decl().kind(), x.children()
            if kind == z3.Z3_OP_BMUL and sum(1 for c in kids if not z3.is_bv_value(c)) > 1:
                return False
            if kind in HARD_KINDS and not z3.is_bv_value(kids[1]):
                return False
        stack.extend(x.children())
    return True


# ----------------------------------------------------------------------------- inputs


def free_inputs(formulas):
    """Sorted {name: const} of the uninterpreted bit-vector / Boolean constants of `formulas`."""
    out, stack, seen = {}, list(formulas), set()
    while stack:
        x = stack.pop()
        if x.get_id() in seen:
            continue
        seen.add(x.get_id())
        if z3.is_const(x) and x.decl().kind() == z3.Z3_OP_UNINTERPRETED:
            name = x.decl().name()
            require(_NAME.fullmatch(name) is not None, 'Unsupported solver input name ' + repr(name[:40]))
            prev = out.get(name)
            require(prev is None or prev.eq(x), 'Two distinct solver inputs share the name ' + name)
            out[name] = x
        else:
            stack.extend(x.children())
    return dict(sorted(out.items()))


def _bits_name(name, j):
    return 'in!%s!%d' % (name, j)


def booleanize(formulas, inputs):
    """Replace every bit-vector input by a Concat of named Booleans (a substitution of fresh variables)."""
    subs = []
    for name, v in inputs.items():
        if z3.is_bv(v):
            bits = [z3.If(z3.Bool(_bits_name(name, j)), z3.BitVecVal(1, 1), z3.BitVecVal(0, 1)) for j in range(v.size() - 1, -1, -1)]
            subs.append((v, z3.Concat(*bits) if len(bits) > 1 else bits[0]))
    return [z3.substitute(f, *subs) if subs else f for f in formulas]


def model_values(inputs, bit):
    """{name: int} from a per-Boolean oracle bit(name) -> 0/1 (missing variables are 0: unconstrained)."""
    out = {}
    for name, v in inputs.items():
        if z3.is_bv(v):
            out[name] = sum(bit(_bits_name(name, j)) << j for j in range(v.size()))
        else:
            out[name] = bit(name)
    return out


def holds(formulas, inputs, values):
    """True iff every formula evaluates to true under the input assignment `values` (exact, by substitution)."""
    subs = [(v, z3.BitVecVal(values.get(n, 0), v.size()) if z3.is_bv(v) else z3.BoolVal(bool(values.get(n, 0))))
            for n, v in inputs.items()]
    for f in formulas:
        r = z3.simplify(z3.substitute(f, *subs) if subs else f)
        if not z3.is_true(r):
            return False
    return True


# ----------------------------------------------------------------------------- CaDiCaL


def _tactic():
    return z3.Then(z3.With('simplify', flat=False), 'bit-blast', 'tseitin-cnf')


class CnfProblem:
    """`assumptions` blasted once; each group is `Implies(act_g, Or(group))` with its own activation literal.

    check(g) asks CaDiCaL whether assumptions & Or(group g) is satisfiable, under `conf_budget`
    conflicts: ('unsat', None) | ('sat', {input: value}); RatchetError when the budget runs out.
    """

    def __init__(self, assumptions, groups, conf_budget, inputs=None):
        self.conf_budget = conf_budget
        formulas = list(assumptions) + [g for grp in groups for g in grp]
        self.inputs = free_inputs(formulas) if inputs is None else inputs
        acts = [z3.Bool('act!%d' % i) for i in range(len(groups))]
        goal_formulas = list(assumptions) + [z3.Implies(a, z3.Or(grp) if len(grp) > 1 else grp[0]) for a, grp in zip(acts, groups)]
        goal = z3.Goal()
        goal.add(*booleanize(goal_formulas, self.inputs))
        sub = _tactic()(goal)
        require(len(sub) == 1, 'Bit-blasting produced %d subgoals' % len(sub))
        g = sub[0]
        self.inconsistent = g.inconsistent()
        self.names, self.clauses, self.nvars = {}, [], 0
        if not self.inconsistent and len(g):
            for line in g.dimacs(include_names=True).splitlines():
                if line.startswith('c '):
                    parts = line.split()
                    self.names[parts[2]] = int(parts[1])
                elif line.startswith('p '):
                    self.nvars = int(line.split()[2])
                elif line:
                    lits = [int(x) for x in line.split()]
                    require(lits and lits[-1] == 0, 'Malformed DIMACS clause')
                    self.clauses.append(lits[:-1])
        self.acts = ['act!%d' % i for i in range(len(groups))]
        self.solver = None
        self.conflicts = 0

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        if self.solver is not None:
            self.solver.delete()
            self.solver = None

    def _model(self, model):
        pos = set(x for x in model if x > 0)
        return model_values(self.inputs, lambda nm: 1 if self.names.get(nm, 0) in pos else 0)

    def check(self, index, label='query'):
        if self.inconsistent:
            return 'unsat', None
        if not self.clauses:                        # every constraint simplified away: any input is a model
            return 'sat', model_values(self.inputs, lambda nm: 0)
        if self.solver is None:
            from pysat.solvers import Cadical195
            self.solver = Cadical195(bootstrap_with=self.clauses)
        var = self.names.get(self.acts[index])
        assumptions = [var] if var else []          # an absent literal is unconstrained: the group is implied true
        self.solver.conf_budget(self.conf_budget)
        result = self.solver.solve_limited(assumptions=assumptions)
        stats = self.solver.accum_stats() or {}
        self.conflicts = stats.get('conflicts', self.conflicts)
        if result is None:
            raise RatchetError('%s: CaDiCaL exhausted its deterministic budget of %d conflicts; not judged' % (label, self.conf_budget))
        if not result:
            return 'unsat', None
        return 'sat', self._model(self.solver.get_model())


# ----------------------------------------------------------------------------- Z3


def z3_tactic_solver():
    return z3.Then(z3.With('simplify', flat=False), 'bit-blast', 'sat').solver()


def z3_decide(formulas, rlimit, inputs=None, logic='tactic'):
    """('unsat' | 'sat' | 'unknown', values or None) under a deterministic rlimit."""
    inputs = free_inputs(formulas) if inputs is None else inputs
    s = z3_tactic_solver() if logic == 'tactic' else z3.SolverFor('QF_BV')
    s.set('rlimit', rlimit)
    s.add(*formulas)
    r = s.check()
    if r == z3.unsat:
        return 'unsat', None
    if r != z3.sat:
        return 'unknown', None
    m = s.model()
    values = {}
    for name, v in inputs.items():
        val = m.eval(v, model_completion=True)
        values[name] = val.as_long() if z3.is_bv(v) else int(z3.is_true(val))
    return 'sat', values
