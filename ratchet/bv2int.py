"""Exact translation of quantifier-free bit-vector formulas into integer arithmetic.

Every rule is an identity on the unsigned value [[x]] in [0, 2^w) of a width-w
term, so the translated conjunction is equisatisfiable with the original. It
lets Z3's nonlinear integer engine prove modular-arithmetic identities
(re-associated MULMOD/ADDMOD chains, lazy reductions) that bit-blasting cannot.

Interval reasoning keeps the encoding small: a wrap `t mod 2^w` is emitted only
when the proven interval of t is not inside [0, 2^w). Intervals come from
variable widths, operator semantics and *top-level conjunct facts* of the form
`x < c`, `x <= c`, `x >= c`, `x > c`, `x == c` (bit-vector x, constant c). A fact
that is a conjunct holds in every model of the conjunction, so every
simplification it justifies preserves satisfiability exactly.

Packed lanes (solc's `shl`/`shr`/mask idioms): constant shifts are multiplication /
floor division by 2^c, a contiguous constant mask is `(x div 2^b) mod 2^n * 2^b`, and an
or / xor / add whose operands are bit-disjoint by known-bit analysis (bitcanon.KnownBits,
assignment-independent) is the plain integer sum, which then needs no wrap.

Terms without an exact arithmetic rule are kept as `BV2Int(term)` (exact by
definition), with each bit-vector variable linked to its integer twin.
"""
import z3

from .bitcanon import KnownBits, disjoint
from .common import RatchetError


def _conjuncts(f, out):
    """Top-level conjuncts only: And, Not(Or), Not(Not). Never descends into Or/If."""
    stack = [f]
    while stack:
        cur = stack.pop()
        if z3.is_and(cur):
            stack.extend(reversed(cur.children()))
        elif z3.is_not(cur) and z3.is_or(cur.children()[0]):
            stack.extend(z3.Not(c) for c in reversed(cur.children()[0].children()))
        elif z3.is_not(cur) and z3.is_not(cur.children()[0]):
            stack.append(cur.children()[0].children()[0])
        else:
            out.append(cur)


class Lifter:
    def __init__(self):
        self.cache = {}
        self.raw = {}
        self.bounds = {}          # term id -> (lo, hi) of its integer value
        self.facts = {}           # bit-vector term id -> (lo, hi) from top-level conjuncts
        self.ints = {}            # bv var name -> (bv var, int var)
        self.fallback = set()
        self.definitions = []
        self.parts_memo = {}      # term id -> byte leaves (see byte_parts)
        self.words = {}           # byte-leaf key -> (int name, lo, hi)
        self.word_facts = {}      # byte-leaf key -> (lo, hi) from top-level conjunct facts
        self.kb = KnownBits()     # assignment-independent known-zero/one bits (packed lanes)

    # -- facts
    def add_facts(self, formula):
        items = []
        _conjuncts(formula, items)
        for f in items:
            neg = False
            g = f
            if z3.is_not(g):
                neg, g = True, g.children()[0]
            if not z3.is_app(g) or g.num_args() != 2 or not all(z3.is_bv(c) for c in g.children()):
                continue
            k = g.decl().kind()
            a, b = g.children()
            # Normalise to (term, relation, constant) with relation in <, <=, >, >=, ==.
            if z3.is_bv_value(b) and not z3.is_bv_value(a):
                term, c, flip = a, b.as_long(), False
            elif z3.is_bv_value(a) and not z3.is_bv_value(b):
                term, c, flip = b, a.as_long(), True
            else:
                continue
            rel = {z3.Z3_OP_ULT: '<', z3.Z3_OP_ULEQ: '<=', z3.Z3_OP_UGT: '>', z3.Z3_OP_UGEQ: '>=', z3.Z3_OP_EQ: '=='}.get(k)
            if rel is None:
                continue
            if flip:
                rel = {'<': '>', '<=': '>=', '>': '<', '>=': '<=', '==': '=='}[rel]
            if neg:
                rel = {'<': '>=', '<=': '>', '>': '<=', '>=': '<', '==': None}[rel]
                if rel is None:
                    continue
            lo, hi = 0, (1 << term.size()) - 1
            if rel == '<':
                hi = c - 1
            elif rel == '<=':
                hi = c
            elif rel == '>':
                lo = c + 1
            elif rel == '>=':
                lo = c
            else:
                lo = hi = c
            old = self.facts.get(term.get_id(), (0, (1 << term.size()) - 1))
            self.facts[term.get_id()] = (max(old[0], lo), min(old[1], hi))
            parts = self.byte_parts(term) if z3.is_app(term) and term.decl().kind() in (
                z3.Z3_OP_CONCAT, z3.Z3_OP_EXTRACT, z3.Z3_OP_ZERO_EXT) else None
            if parts is not None and len(self._word_key(parts)[0]) > 1:
                wkey = self._word_key(parts)[1]
                old = self.word_facts.get(wkey, (0, (1 << term.size()) - 1))
                self.word_facts[wkey] = (max(old[0], lo), min(old[1], hi))

    # -- helpers
    def var(self, e):
        name = e.decl().name()
        if name not in self.ints:
            self.ints[name] = (e, z3.Int(name + '!int', e.ctx))
        bv, iv = self.ints[name]
        if not bv.eq(e):
            raise RatchetError('Ambiguous bit-vector variable name in lifting: ' + name)
        return iv

    def side_conditions(self):
        out = list(self.definitions)
        for name, (bv, iv) in sorted(self.ints.items()):
            out.append(z3.And(iv >= 0, iv <= (1 << bv.size()) - 1))
            if name in self.fallback:
                out.append(iv == z3.BV2Int(bv))
        return out

    def B(self, e):
        self.T(e)
        return self.bounds[e.get_id()]

    @staticmethod
    def wrap(t, lo, hi, w):
        mod = 1 << w
        if 0 <= lo and hi < mod:
            return t, lo, hi
        return t % mod, 0, mod - 1

    def _bool01(self, e):
        if z3.is_app_of(e, z3.Z3_OP_ITE):
            c, a, b = e.children()
            if z3.is_bv_value(a) and z3.is_bv_value(b):
                if a.as_long() == 1 and b.as_long() == 0:
                    return self.T(c)
                if a.as_long() == 0 and b.as_long() == 1:
                    return z3.Not(self.T(c))
        return None

    def _fallback(self, e):
        stack, seen = [e], set()
        while stack:
            x = stack.pop()
            if x.get_id() in seen:
                continue
            seen.add(x.get_id())
            if z3.is_const(x) and x.decl().kind() == z3.Z3_OP_UNINTERPRETED:
                self.var(x)
                self.fallback.add(x.decl().name())
            stack.extend(x.children())
        return z3.BV2Int(e), 0, (1 << e.size()) - 1

    # -- translation
    def R(self, e):
        """Congruent representative: (t, lo, hi) with t == [[e]] (mod 2^w) and lo <= t <= hi."""
        key = e.get_id()
        hit = self.raw.get(key)
        if hit is not None:
            return hit
        t, lo, hi = self._bv(e)
        mod = 1 << e.size()
        if 0 <= lo and hi < mod:          # t is the exact value: facts may tighten it
            flo, fhi = self.facts.get(key, (lo, hi))
            if max(lo, flo) <= min(hi, fhi):
                lo, hi = max(lo, flo), min(hi, fhi)
        self.raw[key] = (t, lo, hi)
        return t, lo, hi

    def T(self, e):
        """Exact integer value [[e]] of a bit-vector term, or the translated Boolean."""
        key = e.get_id()
        hit = self.cache.get(key)
        if hit is not None:
            return hit
        if z3.is_bool(e):
            out = self._bool(e)
        else:
            t, lo, hi = self.R(e)
            mod = 1 << e.size()
            if 0 <= lo and hi < mod:
                out, blo, bhi = t, lo, hi
            else:
                out, blo, bhi = t % mod, 0, mod - 1
                flo, fhi = self.facts.get(key, (blo, bhi))
                if max(blo, flo) <= min(bhi, fhi):
                    blo, bhi = max(blo, flo), min(bhi, fhi)
            self.bounds[key] = (blo, bhi)
        self.cache[key] = out
        return out

    def _bool(self, e):
        k = e.decl().kind()
        ch = e.children()
        if k == z3.Z3_OP_TRUE:
            return z3.BoolVal(True, e.ctx)
        if k == z3.Z3_OP_FALSE:
            return z3.BoolVal(False, e.ctx)
        if k == z3.Z3_OP_AND:
            return z3.And([self.T(c) for c in ch])
        if k == z3.Z3_OP_OR:
            return z3.Or([self.T(c) for c in ch])
        if k == z3.Z3_OP_NOT:
            return z3.Not(self.T(ch[0]))
        if k == z3.Z3_OP_XOR:
            return z3.Xor(self.T(ch[0]), self.T(ch[1]))
        if k == z3.Z3_OP_IMPLIES:
            return z3.Implies(self.T(ch[0]), self.T(ch[1]))
        if k == z3.Z3_OP_ITE:
            return z3.If(self.T(ch[0]), self.T(ch[1]), self.T(ch[2]))
        if k == z3.Z3_OP_EQ:
            return self.T(ch[0]) == self.T(ch[1])
        if k == z3.Z3_OP_DISTINCT:
            return z3.Distinct([self.T(c) for c in ch])
        if k in (z3.Z3_OP_ULEQ, z3.Z3_OP_ULT, z3.Z3_OP_UGEQ, z3.Z3_OP_UGT):
            a, b = self.T(ch[0]), self.T(ch[1])
            return {z3.Z3_OP_ULEQ: a <= b, z3.Z3_OP_ULT: a < b, z3.Z3_OP_UGEQ: a >= b, z3.Z3_OP_UGT: a > b}[k]
        if k in (z3.Z3_OP_SLEQ, z3.Z3_OP_SLT, z3.Z3_OP_SGEQ, z3.Z3_OP_SGT):
            w = ch[0].size()
            a, b = self._signed(self.T(ch[0]), w), self._signed(self.T(ch[1]), w)
            return {z3.Z3_OP_SLEQ: a <= b, z3.Z3_OP_SLT: a < b, z3.Z3_OP_SGEQ: a >= b, z3.Z3_OP_SGT: a > b}[k]
        raise RatchetError('Unsupported Boolean operator in lifting: ' + e.decl().name())

    def _bv(self, e):
        """Return (int term, lo, hi) with lo <= [[e]] <= hi in every model satisfying the facts."""
        if not z3.is_bv(e):
            raise RatchetError('Unsupported sort in lifting: ' + str(e.sort()))
        k = e.decl().kind()
        ch = e.children()
        w = e.size()
        mod = 1 << w
        if z3.is_bv_value(e):
            v = e.as_long()
            return z3.IntVal(v, e.ctx), v, v
        if z3.is_const(e) and k == z3.Z3_OP_UNINTERPRETED:
            return self.var(e), 0, mod - 1
        # Ring operations mod 2^w consume and produce congruent representatives; the
        # wrap is applied once, by T(), only where an exact value is needed.
        if k == z3.Z3_OP_BADD and not disjoint([self.kb(c)[0] for c in ch], mod - 1):
            parts = [self.R(c) for c in ch]
            acc = parts[0][0]
            for t, _, _ in parts[1:]:
                acc = acc + t
            return acc, sum(p[1] for p in parts), sum(p[2] for p in parts)
        if k == z3.Z3_OP_BMUL:
            def factor(c):
                if z3.is_bv_value(c):
                    v = c.as_long()
                    v = v - mod if v >= mod // 2 else v      # signed representative, same residue
                    return z3.IntVal(v, e.ctx), v, v
                return self.R(c)
            acc, lo, hi = factor(ch[0])
            for c in ch[1:]:
                t, clo, chi = factor(c)
                acc = acc * t
                corners = [lo * clo, lo * chi, hi * clo, hi * chi]
                lo, hi = min(corners), max(corners)
            return acc, lo, hi
        if k == z3.Z3_OP_BSUB:
            (a, alo, ahi), (b, blo, bhi) = self.R(ch[0]), self.R(ch[1])
            return a - b, alo - bhi, ahi - blo
        if k == z3.Z3_OP_BNEG:
            t, lo, hi = self.R(ch[0])
            return -t, -hi, -lo
        if k == z3.Z3_OP_BNOT:
            t = self.T(ch[0])
            lo, hi = self.B(ch[0])
            return (mod - 1) - t, mod - 1 - hi, mod - 1 - lo
        if k == z3.Z3_OP_BUDIV:
            a, b = self.T(ch[0]), self.T(ch[1])
            return z3.If(b == 0, mod - 1, a / b), 0, mod - 1
        if k == z3.Z3_OP_BUREM:
            a, b = self.T(ch[0]), self.T(ch[1])
            alo, ahi = self.B(ch[0])
            blo, bhi = self.B(ch[1])
            if blo > 0:
                return a % b, 0, min(ahi, bhi - 1)
            return z3.If(b == 0, a, a % b), 0, ahi
        if k in (z3.Z3_OP_BUDIV_I, z3.Z3_OP_BUREM_I) and z3.is_bv_value(ch[1]) and ch[1].as_long() != 0:
            a, b = self.T(ch[0]), ch[1].as_long()
            alo, ahi = self.B(ch[0])
            if k == z3.Z3_OP_BUDIV_I:
                return a / b, alo // b, ahi // b
            return a % b, 0, min(ahi, b - 1)
        if k in (z3.Z3_OP_CONCAT, z3.Z3_OP_EXTRACT, z3.Z3_OP_ZERO_EXT):
            parts = self.byte_parts(e)
            if parts is not None:
                return self.bytes_value(parts, e.ctx)
        if k == z3.Z3_OP_CONCAT and z3.is_bv_value(ch[0]) and ch[0].as_long() == 0:
            # Concat(0, x) == ZeroExt(x) (z3.simplify's form of a zero-extension): the value of
            # x itself, so modular structure inside x stays visible to normalize_mod.
            rest = ch[1:]
            inner = rest[0] if len(rest) == 1 else z3.Concat(*rest)
            return (self.T(inner),) + self.B(inner)
        if k == z3.Z3_OP_CONCAT:
            # Name the word: V = sum(parts * 2^k) is a linear definition, so products of
            # words stay products of atoms instead of expanding into byte polynomials.
            acc = self.T(ch[0])
            lo, hi = self.B(ch[0])
            for c in ch[1:]:
                acc = acc * (1 << c.size()) + self.T(c)
                clo, chi = self.B(c)
                lo, hi = lo * (1 << c.size()) + clo, hi * (1 << c.size()) + chi
            name = z3.Int('concat!%d' % e.get_id(), e.ctx)
            self.definitions.append(name == acc)
            return name, lo, hi
        if k == z3.Z3_OP_EXTRACT:
            high, low = e.params()
            if low == 0:                      # depends only on the operand mod 2^(high+1)
                t, lo, hi = self.R(ch[0])
                return self.wrap(t, lo, hi, high + 1)
            t = self.T(ch[0])
            lo, hi = self.B(ch[0])
            if low:
                t, lo, hi = t / (1 << low), lo // (1 << low), hi // (1 << low)
            return self.wrap(t, lo, hi, high - low + 1)
        if k == z3.Z3_OP_ZERO_EXT:
            t = self.T(ch[0])
            return (t,) + self.B(ch[0])
        if k == z3.Z3_OP_SIGN_EXT:
            inner = ch[0].size()
            x = self.T(ch[0])
            return z3.If(x >= (1 << (inner - 1)), x + (mod - (1 << inner)), x), 0, mod - 1
        if k == z3.Z3_OP_ITE:
            c, a, b = self.T(ch[0]), self.T(ch[1]), self.T(ch[2])
            (alo, ahi), (blo, bhi) = self.B(ch[1]), self.B(ch[2])
            return z3.If(c, a, b), min(alo, blo), max(ahi, bhi)
        if k == z3.Z3_OP_BSHL and z3.is_bv_value(ch[1]):
            s = ch[1].as_long()
            if s >= w:
                return z3.IntVal(0, e.ctx), 0, 0
            t = self.T(ch[0])
            lo, hi = self.B(ch[0])
            return self.wrap(t * (1 << s), lo << s, hi << s, w)
        if k == z3.Z3_OP_BLSHR and z3.is_bv_value(ch[1]):
            s = ch[1].as_long()
            if s >= w:
                return z3.IntVal(0, e.ctx), 0, 0
            t = self.T(ch[0])
            lo, hi = self.B(ch[0])
            return t / (1 << s), lo >> s, hi >> s
        if k == z3.Z3_OP_BAND and len(ch) == 2:
            for x, c in ((ch[0], ch[1]), (ch[1], ch[0])):
                if z3.is_bv_value(c):
                    m = c.as_long()
                    if m & (m + 1) == 0:                       # low mask 2^j - 1
                        t = self.T(x)
                        lo, hi = self.B(x)
                        if 0 <= lo and hi <= m:
                            return t, lo, hi
                        return t % (m + 1), 0, m
                    low = (mod - 1) ^ m
                    if low & (low + 1) == 0:                   # clears the low j bits
                        t = self.T(x)
                        return t - t % (low + 1), 0, self.B(x)[1]
                    if m:
                        b = (m & -m).bit_length() - 1          # lowest set bit
                        run = m >> b
                        if run & (run + 1) == 0:               # one contiguous run of ones, bits [b, b+n)
                            n = run.bit_length()
                            t = self.T(x)
                            return (t / (1 << b)) % (1 << n) * (1 << b), 0, m
        if k in (z3.Z3_OP_BAND, z3.Z3_OP_BOR, z3.Z3_OP_BXOR):
            flags = [self._bool01(c) for c in ch]
            if all(f is not None for f in flags):
                combine = {z3.Z3_OP_BAND: z3.And, z3.Z3_OP_BOR: z3.Or}.get(k)
                if combine is not None:
                    cond = combine(flags)
                else:
                    cond = flags[0]
                    for f in flags[1:]:
                        cond = z3.Xor(cond, f)
                return z3.If(cond, z3.IntVal(1, e.ctx), z3.IntVal(0, e.ctx)), 0, 1
        if k in (z3.Z3_OP_BOR, z3.Z3_OP_BXOR, z3.Z3_OP_BADD) and disjoint([self.kb(c)[0] for c in ch], mod - 1):
            # Packed lanes: no bit may be one in two operands, so or == xor == add, without carry
            # or wrap (the sum equals the bitwise or, which is below 2^w).
            acc, lo, hi = None, 0, 0
            for c in ch:
                t = self.T(c)
                clo, chi = self.B(c)
                acc = t if acc is None else acc + t
                lo, hi = lo + clo, hi + chi
            return acc, lo, min(hi, mod - 1)
        return self._fallback(e)

    def byte_parts(self, e):
        """The big-endian 8-bit leaves of a byte-aligned Concat/Extract/ZeroExt tree, or None.

        Different but equal shapes of one word (Concat(0, bytes) from a zero-extension,
        nested Concat, byte-aligned Extract of a Concat) flatten to the same leaf list, so
        each calldata word gets one integer name and keeps its interval facts.
        """
        key = e.get_id()
        if key in self.parts_memo:
            return self.parts_memo[key][1]
        out = None
        k = e.decl().kind() if z3.is_app(e) else None
        if z3.is_bv_value(e):
            if e.size() % 8 == 0:
                out = list(e.as_long().to_bytes(e.size() // 8, 'big'))
        elif k == z3.Z3_OP_CONCAT:
            out = []
            for c in e.children():
                sub = self.byte_parts(c)
                if sub is None:
                    out = None
                    break
                out += sub
        elif k == z3.Z3_OP_ZERO_EXT:
            sub = self.byte_parts(e.arg(0))
            if sub is not None and e.params()[0] % 8 == 0:
                out = [0] * (e.params()[0] // 8) + sub
        elif k == z3.Z3_OP_EXTRACT:
            high, low = e.params()
            sub = self.byte_parts(e.arg(0))
            if sub is not None and (high + 1) % 8 == 0 and low % 8 == 0:
                n = len(sub)
                out = sub[n - (high + 1) // 8: n - low // 8]
        elif z3.is_bv(e) and e.size() == 8:
            out = [e]                                  # an opaque byte leaf (variable, If, ...)
        self.parts_memo[key] = (e, out)                # keep e alive so its id is not reused
        return out

    @staticmethod
    def _word_key(parts):
        while parts and isinstance(parts[0], int) and parts[0] == 0:
            parts = parts[1:]
        return parts, tuple(('c', p) if isinstance(p, int) else ('s', p.get_id()) for p in parts)

    def bytes_value(self, parts, ctx):
        """(int term, lo, hi) for the big-endian byte list `parts` (ints or 8-bit terms)."""
        parts, key = self._word_key(parts)
        if not parts:
            return z3.IntVal(0, ctx), 0, 0
        if len(parts) == 1:
            p = parts[0]
            if isinstance(p, int):
                return z3.IntVal(p, ctx), p, p
            return (self.T(p),) + self.B(p)
        hit = self.words.get(key)
        if hit is not None:
            return hit
        acc, lo, hi = z3.IntVal(0, ctx), 0, 0
        for p in parts:
            if isinstance(p, int):
                acc, lo, hi = acc * 256 + p, lo * 256 + p, hi * 256 + p
            else:
                plo, phi = self.B(p)
                acc, lo, hi = acc * 256 + self.T(p), lo * 256 + plo, hi * 256 + phi
        flo, fhi = self.word_facts.get(key, (lo, hi))      # facts stated on any shape of this word
        lo, hi = max(lo, flo), min(hi, fhi)
        name = z3.Int('word!%d' % len(self.words), ctx)
        self.definitions.append(name == acc)
        self.words[key] = (name, lo, hi)
        return name, lo, hi

    @staticmethod
    def _signed(x, w):
        return z3.If(x >= (1 << (w - 1)), x - (1 << w), x)


MAX_MONOMIALS = 65536
MAX_DEGREE = 64            # per monomial: squaring chains would otherwise double it each step
MAX_POLY_DEPTH = 128       # safe Python recursion bound inside polynomial expansion


class _TooBig(Exception):
    pass


class ModNormalizer:
    """Canonical forms for integer `X mod q` terms, q a positive integer constant.

    For integers and q > 0 (Z3's `mod` is Euclidean, so `Y mod q` is in [0, q)):
        (Y mod q) == Y (mod q), and +, -, * respect congruence mod q.
    Hence inside the ring expression X of an outer `X mod q`, every sub-term
    `Y mod q` (the same q) may be replaced by Y, and every integer coefficient
    may be reduced mod q, without changing the value of `X mod q` in ANY model.
    The rewritten conjunction is therefore equivalent (same models), not merely
    equisatisfiable. X is expanded into a polynomial over atoms with monomials
    ordered by atom id, so ring-equal residues get the identical (hash-consed)
    AST: re-associated, lazily reduced or re-ordered modular arithmetic then
    compares syntactically. Atoms are any other sub-terms (variables, div, other
    moduli, If, BV2Int), themselves normalized recursively. Expansion beyond
    MAX_MONOMIALS monomials, MAX_DEGREE factors per monomial, or MAX_POLY_DEPTH
    nesting leaves the term in its original form (still exact).
    """

    def __init__(self):
        self.memo = {}
        self.polys = {}
        self.keep = []
        self._poly_depth = 0

    def norm(self, root):
        key = root.get_id()
        hit = self.memo.get(key)
        if hit is not None:
            return hit
        stack = [(root, False)]
        while stack:
            e, ready = stack.pop()
            ek = e.get_id()
            if ek in self.memo:
                continue
            if not z3.is_app(e) or e.num_args() == 0 or not (z3.is_int(e) or z3.is_bool(e)):
                self.memo[ek] = e
                self.keep.append(e)
                continue
            k = e.decl().kind()
            if not ready and k == z3.Z3_OP_MOD and z3.is_int_value(e.arg(1)) and e.arg(1).as_long() > 0:
                q = e.arg(1).as_long()
                try:
                    poly = self.poly(e.arg(0), q)
                except _TooBig:
                    pass
                else:
                    self.memo[ek] = self.build(poly, q, e.ctx) % q
                    self.keep.append(e)
                    continue
            ch = e.children()
            if not ready:
                todo = [c for c in ch if c.get_id() not in self.memo]
                if todo:
                    stack.append((e, True))
                    for c in reversed(todo):
                        stack.append((c, False))
                    continue
            kids = [self.memo[c.get_id()] for c in ch]
            if all(a.eq(b) for a, b in zip(kids, ch)):
                out = e
            elif k == z3.Z3_OP_ADD:
                out = z3.Sum(kids)
            elif k == z3.Z3_OP_MUL:
                out = z3.Product(kids)
            elif k == z3.Z3_OP_AND:
                out = z3.And(kids)
            elif k == z3.Z3_OP_OR:
                out = z3.Or(kids)
            elif k == z3.Z3_OP_DISTINCT:
                out = z3.Distinct(kids)
            else:
                out = e.decl()(*kids)
            self.memo[ek] = out
            self.keep.append(e)
        return self.memo[key]

    def atom(self, e):
        a = self.norm(e)
        self.keep.append(a)
        return {(a.get_id(),): 1}, a

    def poly(self, e, q):
        """Polynomial of e reduced mod q: {monomial (sorted atom ids): coefficient in [1, q)}."""
        key = (e.get_id(), q)
        hit = self.polys.get(key)
        if hit is not None:
            return hit[0]
        if self._poly_depth >= MAX_POLY_DEPTH:
            raise _TooBig()
        self._poly_depth += 1
        try:
            out = self._poly(e, q)
        finally:
            self._poly_depth -= 1
        if len(out) > MAX_MONOMIALS:
            raise _TooBig()
        self.polys[key] = (out, e)
        return out

    def _poly(self, e, q):
        if z3.is_int_value(e):
            v = e.as_long() % q
            return {(): v} if v else {}
        k = e.decl().kind() if z3.is_app(e) else None
        if k == z3.Z3_OP_ADD:
            acc = {}
            for c in e.children():
                for m, v in self.poly(c, q).items():
                    acc[m] = (acc.get(m, 0) + v) % q
            return {m: v for m, v in acc.items() if v}
        if k == z3.Z3_OP_SUB:
            acc = dict(self.poly(e.arg(0), q))
            for c in e.children()[1:]:
                for m, v in self.poly(c, q).items():
                    acc[m] = (acc.get(m, 0) - v) % q
            return {m: v for m, v in acc.items() if v}
        if k == z3.Z3_OP_UMINUS:
            return {m: (-v) % q for m, v in self.poly(e.arg(0), q).items()}
        if k == z3.Z3_OP_MUL:
            acc = {(): 1}
            for c in e.children():
                factor = self.poly(c, q)
                if len(acc) * len(factor) > MAX_MONOMIALS:
                    raise _TooBig()
                nxt = {}
                for m1, v1 in acc.items():
                    for m2, v2 in factor.items():
                        if len(m1) + len(m2) > MAX_DEGREE:
                            raise _TooBig()
                        m = tuple(sorted(m1 + m2))
                        nxt[m] = (nxt.get(m, 0) + v1 * v2) % q
                acc = {m: v for m, v in nxt.items() if v}
            return acc
        if k == z3.Z3_OP_MOD and z3.is_int_value(e.arg(1)) and e.arg(1).as_long() == q:
            return self.poly(e.arg(0), q)              # (Y mod q) == Y (mod q)
        p, a = self.atom(e)
        self.atoms[a.get_id()] = a
        return p

    atoms = None

    def build(self, poly, q, ctx):
        terms = []
        for m in sorted(poly):
            factors = [self.atoms[i] for i in m]
            v = z3.IntVal(poly[m], ctx)
            terms.append(v if not factors else (v * z3.Product(factors) if poly[m] != 1 else
                                                 (factors[0] if len(factors) == 1 else z3.Product(factors))))
        if not terms:
            return z3.IntVal(0, ctx)
        return terms[0] if len(terms) == 1 else z3.Sum(terms)


def normalize_mod(formulas):
    n = ModNormalizer()
    n.atoms = {}
    return [n.norm(f) for f in formulas]


def lift(formulas):
    lifter = Lifter()
    for f in formulas:
        lifter.add_facts(f)
    translated = [lifter.T(f) for f in formulas]
    # Definitions are exact conjuncts too.  Normalize them in the same shared
    # pass so packed outputs expose ring-equal residues to the solver.
    return normalize_mod(translated + lifter.side_conditions()), lifter
