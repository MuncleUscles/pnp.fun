"""Sufficient proof tactic for full-size ML-DSA-44 unpackZ success outputs."""
import re
from collections import defaultdict
from functools import lru_cache

import z3 as z

from . import symbolic_evm as s

BLOCKS = 128
START = 4
BLOCK_BYTES = 18
MAX_AST = 150000
MAX_ATOMS = 2048
SOLVER_LIMIT = 16_000_000
MAX_QUERIES = 16
BYTE = re.compile(r'cd_(\d{1,4})\Z')


class Unsupported(ValueError):
    pass


def require(test):
    if not test:
        raise Unsupported()


def flatten(t, op):
    stack = [t]
    while stack:
        x = stack.pop()
        if x.decl().kind() == op:
            stack.extend(reversed(x.children()))
        else:
            yield x


def word_terms(path):
    terms = list(s.chunk_terms(path.ret))
    require(len(terms) == 257)
    require(all(w == 256 and z.is_bv(v) and v.size() == 256 for w, v in terms))
    return [v for _, v in terms]


def bad_atoms(flag):
    # Only decompose the literal shape If(And(Not(Or(...)), ...), 1, 0).
    require(z.is_app_of(flag, z.Z3_OP_ITE))
    require(z.is_bv_value(flag.arg(1)) and flag.arg(1).as_long() == 1)
    require(z.is_bv_value(flag.arg(2)) and flag.arg(2).as_long() == 0)
    for term in flatten(flag.arg(0), z.Z3_OP_AND):
        require(z.is_not(term))
        yield from flatten(term.arg(0), z.Z3_OP_OR)


def prove_partitioned_outputs(ref, cand):
    """True only on all-UNSAT per-block comparisons; False -> ordinary checker.

    No change to path exploration, revert handling, source verification, or
    measurement. Proof is stronger than needed: block outputs are equal without
    path predicates. All words and all flag atoms must be accounted for.
    """
    n = 0

    @lru_cache(maxsize=MAX_AST)
    def deps(t):
        nonlocal n
        n += 1
        require(n <= MAX_AST)
        if t.num_args() == 0:
            if t.decl().kind() != z.Z3_OP_UNINTERPRETED:
                return frozenset()
            name = BYTE.fullmatch(str(t.decl().name()))
            require(name and z.is_bv(t) and t.size() == 8)
            i = int(name.group(1)) - START
            require(0 <= i < BLOCKS * BLOCK_BYTES)
            return frozenset([i])
        require(t.decl().kind() != z.Z3_OP_UNINTERPRETED)
        return frozenset().union(*(deps(x) for x in t.children()))

    def collect(flag):
        out = defaultdict(list)
        for j, atom in enumerate(bad_atoms(flag)):
            require(j < MAX_ATOMS)
            blocks = {i // BLOCK_BYTES for i in deps(atom)}
            require(len(blocks) == 1)
            out[blocks.pop()].append(atom)
        require(set(out) == set(range(BLOCKS)))
        return out

    try:
        require(ref.ok and cand.ok)
        r, c = word_terms(ref), word_terms(cand)
        rb, cb = collect(r[-1]), collect(c[-1])
        proven = set()
        for b in range(BLOCKS):
            x, y = 2*b, 2*b+1
            counterexample = z.Or(r[x] != c[x], r[y] != c[y],
                                  z.Xor(z.Or(*rb[b]), z.Or(*cb[b])))
            ids = deps(counterexample)
            require(all(i // BLOCK_BYTES == b for i in ids))
            mapping = [(z.BitVec(f'cd_{i+START}', 8),
                        z.BitVec(f'__unpackz_chunk_byte_{i % BLOCK_BYTES}', 8))
                       for i in sorted(ids)]
            counterexample = z.substitute(counterexample, *mapping)
            key = counterexample.sexpr()
            if key not in proven:
                require(len(proven) < MAX_QUERIES)
                solver = z.SolverFor('QF_BV')
                solver.set(rlimit=SOLVER_LIMIT, timeout=2500)
                solver.add(counterexample)
                if solver.check() != z.unsat:
                    return False
                proven.add(key)
        return True
    except (Unsupported, RecursionError, z.Z3Exception):
        return False
    finally:
        deps.cache_clear()
