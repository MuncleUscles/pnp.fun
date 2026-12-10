"""Known-bit analysis and an exact canonical form for bit ranges of bit-vector terms.

`known_bits(e)` returns masks (zero, one) of bits of e that are 0 / 1 in EVERY
assignment. Each rule over-approximates the set of possible values, so a bit is
reported known only when it truly is (sound; "unknown" is always allowed).

`Canon.bits(e, h, l)` returns a term equal to Extract(h, l, e) under every
assignment, in a normal form that does not depend on how the bits were built:

  * Extract / Concat / ZeroExt trees and constant shifts flatten to a Concat of
    maximal pieces (adjacent pieces of one term merge, adjacent constants fold);
  * bitwise and/or/xor/not push the range inside; ranges are split where any
    operand's known bits change, and operands that are all-0 / all-1 on a piece
    are dropped or absorb it (x & 0 = 0, x | 0 = x, x ^ 1..1 = ~x, ...);
  * bvadd whose operands are provably bit-disjoint below h+1 is the bitwise or
    there (no carry can reach the range), and is canonicalized as such;
  * other ring operations (add, mul, sub, neg) depend only on the operands' low
    h+1 bits: they are rebuilt at width h+1 over canonical truncations;
  * commutative operands are flattened, constant-folded and sorted by AST id
    (z3 hash-conses ASTs, so ids are stable inside one context);
  * anything else keeps its operator over canonicalized children.

Every rewrite is an identity, so `canon(e) == e` is valid. Budgets (nodes per
call, recursion depth) abort the canonicalization of a term, and the caller
then keeps the plain term (still exact, merely not normalized).
"""
import z3

MAX_DEPTH = 150          # recursion levels of Canon.bits (each uses a few Python frames)
MAX_NODES = 200_000


class Abort(Exception):
    pass


def _mask(w):
    return (1 << w) - 1


class KnownBits:
    """Memoized known-bit masks, computed bottom-up without recursion (order-independent)."""

    def __init__(self):
        self.memo = {}

    def __call__(self, e):
        hit = self.memo.get(e.get_id())
        if hit is not None:
            return hit[1]
        stack = [(e, False)]
        while stack:
            x, ready = stack.pop()
            if x.get_id() in self.memo:
                continue
            kids = [c for c in x.children() if z3.is_bv(c)] if z3.is_app(x) else []
            if not ready and any(c.get_id() not in self.memo for c in kids):
                stack.append((x, True))
                stack.extend((c, False) for c in kids if c.get_id() not in self.memo)
                continue
            self.memo[x.get_id()] = (x, self._kb(x))       # keep x alive so its id is not reused
        return self.memo[e.get_id()][1]

    def _get(self, c):
        return self.memo[c.get_id()][1]

    def _kb(self, e):
        w = e.size()
        m = _mask(w)
        if z3.is_bv_value(e):
            v = e.as_long()
            return m & ~v, v
        if not z3.is_app(e):
            return 0, 0
        k = e.decl().kind()
        ch = e.children()
        if k == z3.Z3_OP_CONCAT:
            z = o = 0
            for c in ch:
                cz, co = self._get(c)
                z, o = (z << c.size()) | cz, (o << c.size()) | co
            return z, o
        if k == z3.Z3_OP_EXTRACT:
            h, l = e.params()
            cz, co = self._get(ch[0])
            return (cz >> l) & m, (co >> l) & m
        if k == z3.Z3_OP_ZERO_EXT:
            cz, co = self._get(ch[0])
            iw = ch[0].size()
            return cz | (m ^ _mask(iw)), co
        if k == z3.Z3_OP_SIGN_EXT:
            cz, co = self._get(ch[0])
            iw = ch[0].size()
            high = m ^ _mask(iw)
            top = 1 << (iw - 1)
            return cz | (high if cz & top else 0), co | (high if co & top else 0)
        if k == z3.Z3_OP_BAND:
            z, o = 0, m
            for c in ch:
                cz, co = self._get(c)
                z, o = z | cz, o & co
            return z, o
        if k == z3.Z3_OP_BOR:
            z, o = m, 0
            for c in ch:
                cz, co = self._get(c)
                z, o = z & cz, o | co
            return z, o
        if k == z3.Z3_OP_BXOR:
            known, o = m, 0
            for c in ch:
                cz, co = self._get(c)
                known &= cz | co
                o ^= co
            o &= known
            return known & ~o & m, o
        if k == z3.Z3_OP_BNOT:
            cz, co = self._get(ch[0])
            return co, cz
        if k in (z3.Z3_OP_BSHL, z3.Z3_OP_BLSHR) and z3.is_bv_value(ch[1]):
            s = ch[1].as_long()
            if s >= w:
                return m, 0
            cz, co = self._get(ch[0])
            if k == z3.Z3_OP_BSHL:
                return ((cz << s) | _mask(s)) & m, (co << s) & m
            return (cz >> s) | (m ^ (m >> s)), co >> s
        if k == z3.Z3_OP_ITE:
            az, ao = self._get(ch[1])
            bz, bo = self._get(ch[2])
            return az & bz, ao & bo
        if k == z3.Z3_OP_BADD:
            kbs = [self._get(c) for c in ch]
            if disjoint([z for z, _ in kbs], m):
                z, o = m, 0
                for cz, co in kbs:
                    z, o = z & cz, o | co
                return z, o
            tz = min(_trailing(cz) for cz, _ in kbs)        # no operand has a one below tz: no carry
            top = sum(m & ~cz for cz, _ in kbs)             # largest possible exact sum
            high = m ^ _mask(top.bit_length()) if top <= m else 0   # no wrap: bits above it are zero
            return _mask(min(tz, w)) | high, 0
        if k == z3.Z3_OP_BMUL:
            tz = sum(_trailing(self._get(c)[0]) for c in ch)  # 2^a * 2^b divides the product
            top = 1
            for c in ch:
                top *= m & ~self._get(c)[0]                 # largest possible exact product
            high = m ^ _mask(top.bit_length()) if top <= m else 0
            return _mask(min(tz, w)) | high, 0
        if k in (z3.Z3_OP_BUREM, z3.Z3_OP_BUREM_I) and len(ch) == 2:
            # bvurem(x, y) <= x (bvurem(x, 0) == x in SMT-LIB), and < y for a constant y > 0:
            # every bit above the bound's top bit is zero (e.g. the 256-bit residue of ADDMOD/MULMOD).
            bound = m & ~self._get(ch[0])[0]
            if z3.is_bv_value(ch[1]) and ch[1].as_long() > 0:
                bound = min(bound, ch[1].as_long() - 1)
            return m ^ _mask(bound.bit_length()), 0
        if k in (z3.Z3_OP_BUDIV, z3.Z3_OP_BUDIV_I) and len(ch) == 2 and z3.is_bv_value(ch[1]) and ch[1].as_long() > 0:
            bound = (m & ~self._get(ch[0])[0]) // ch[1].as_long()     # constant non-zero divisor only
            return m ^ _mask(bound.bit_length()), 0
        return 0, 0


def _flatten(kids, k):
    """Operands of nested applications of the associative operator k, left to right."""
    out, stack = [], list(reversed(kids))
    while stack:
        c = stack.pop()
        if z3.is_app_of(c, k):
            stack.extend(reversed(c.children()))
        else:
            out.append(c)
    return out


def _trailing(z):
    """Number of low bits known zero."""
    n = 0
    while z & 1:
        z >>= 1
        n += 1
    return n


def disjoint(zeros, m):
    """True iff, for the given known-zero masks, no bit (within m) may be one in two operands."""
    seen = 0
    for z in zeros:
        maybe = m & ~z
        if seen & maybe:
            return False
        seen |= maybe
    return True


COMMUTATIVE = (z3.Z3_OP_BAND, z3.Z3_OP_BOR, z3.Z3_OP_BXOR)
RING = (z3.Z3_OP_BADD, z3.Z3_OP_BMUL)


class Canon:
    def __init__(self, max_nodes=MAX_NODES):
        self.kb = KnownBits()
        self.memo = {}
        self.max_nodes = max_nodes
        self.nodes = 0

    # -- public
    def term(self, e, h=None, l=0):
        """Canonical form of Extract(h, l, e) (default: all of e), or None when over budget."""
        h = e.size() - 1 if h is None else h
        self.nodes = 0
        try:
            return self.bits(e, h, l, 0)
        except (Abort, RecursionError):
            return None

    # -- builders
    @staticmethod
    def const(v, w):
        return z3.BitVecVal(v & _mask(w), w)

    def concat(self, pieces):
        flat = []
        for p in pieces:
            if z3.is_app_of(p, z3.Z3_OP_CONCAT):
                flat.extend(p.children())
            else:
                flat.append(p)
        out = []
        for p in flat:
            if out:
                q = out[-1]
                if z3.is_bv_value(q) and z3.is_bv_value(p):
                    out[-1] = z3.BitVecVal((q.as_long() << p.size()) | p.as_long(), q.size() + p.size())
                    continue
                if z3.is_app_of(q, z3.Z3_OP_EXTRACT) and z3.is_app_of(p, z3.Z3_OP_EXTRACT) and q.arg(0).eq(p.arg(0)) \
                        and q.params()[1] == p.params()[0] + 1:
                    out[-1] = self.extract(q.params()[0], p.params()[1], q.arg(0))
                    continue
            out.append(p)
        return out[0] if len(out) == 1 else z3.Concat(out)

    @staticmethod
    def extract(h, l, t):
        if l == 0 and h == t.size() - 1:
            return t
        return z3.Extract(h, l, t)

    # -- core
    def bits(self, e, h, l, depth):
        if depth > MAX_DEPTH:
            raise Abort()
        key = (e.get_id(), h, l)
        hit = self.memo.get(key)
        if hit is not None:
            return hit[1]
        self.nodes += 1
        if self.nodes > self.max_nodes:
            raise Abort()
        rng = _mask(h - l + 1) << l
        z, o = self.kb(e)
        if (z | o) & rng == rng:
            out = self.const((o & rng) >> l, h - l + 1)
        else:
            out = self._bits(e, h, l, depth + 1)
        self.memo[key] = (e, out)
        return out

    def _bits(self, e, h, l, d):
        w = e.size()
        if not z3.is_app(e) or e.num_args() == 0:
            return self.extract(h, l, e)
        k = e.decl().kind()
        ch = e.children()
        if k == z3.Z3_OP_CONCAT:
            pieces, top = [], w
            for c in ch:
                lo_c = top - c.size()
                hh, ll = min(h, top - 1), max(l, lo_c)
                if hh >= ll:
                    pieces.append(self.bits(c, hh - lo_c, ll - lo_c, d))
                top = lo_c
            return self.concat(pieces)
        if k == z3.Z3_OP_EXTRACT:
            _, ll = e.params()
            return self.bits(ch[0], h + ll, l + ll, d)
        if k in (z3.Z3_OP_ZERO_EXT, z3.Z3_OP_SIGN_EXT):
            iw = ch[0].size()
            if h < iw:
                return self.bits(ch[0], h, l, d)
            if k == z3.Z3_OP_ZERO_EXT:
                low = [self.bits(ch[0], iw - 1, l, d)] if l < iw else []
                return self.concat([self.const(0, h - max(l, iw) + 1)] + low)
        if k in (z3.Z3_OP_BSHL, z3.Z3_OP_BLSHR) and z3.is_bv_value(ch[1]) and ch[1].as_long() < w:
            s = ch[1].as_long()
            x = ch[0]
            if k == z3.Z3_OP_BSHL:                      # bit i of x << s is bit i-s of x (0 below s)
                if l >= s:
                    return self.bits(x, h - s, l - s, d)
                if h < s:
                    return self.const(0, h - l + 1)
                return self.concat([self.bits(x, h - s, 0, d), self.const(0, s - l)])
            if h + s <= w - 1:                          # bit i of x >> s is bit i+s of x (0 above w-1-s)
                return self.bits(x, h + s, l + s, d)
            if l + s > w - 1:
                return self.const(0, h - l + 1)
            return self.concat([self.const(0, h + s - (w - 1)), self.bits(x, w - 1, l + s, d)])
        if k in COMMUTATIVE or k == z3.Z3_OP_BNOT:
            return self.bitwise(k, ch, h, l, d)
        if k == z3.Z3_OP_BADD:
            low = _mask(h + 1)
            if disjoint([self.kb(c)[0] for c in ch], low):
                return self.bitwise(z3.Z3_OP_BOR, ch, h, l, d)
        if k in RING or k in (z3.Z3_OP_BSUB, z3.Z3_OP_BNEG):
            r = self.ring(k, ch, h, d)
            return r if l == 0 else z3.Extract(h, l, r)
        if k == z3.Z3_OP_ITE:
            a, b = self.bits(ch[1], h, l, d), self.bits(ch[2], h, l, d)
            if a.eq(b):
                return a
            return z3.If(ch[0], a, b)
        # Opaque operator: same operator over canonical children, then the range.
        kids = [self.bits(c, c.size() - 1, 0, d) if z3.is_bv(c) else c for c in ch]
        if all(a.eq(b) for a, b in zip(kids, ch)):
            rebuilt = e
        else:
            rebuilt = e.decl()(*kids)
        return self.extract(h, l, rebuilt)

    def ring(self, k, ch, h, d):
        """The operation at width h+1 over canonical low-(h+1)-bit truncations (an identity mod 2^(h+1))."""
        n = h + 1
        kids = [self.bits(c, h, 0, d) for c in ch]
        minus_one = self.const(-1, n)
        if k == z3.Z3_OP_BSUB:                          # a - b == a + b * (2^n - 1)  (mod 2^n)
            return self.ring_build(z3.Z3_OP_BADD, [kids[0], self.ring_build(z3.Z3_OP_BMUL, [kids[1], minus_one], n)], n)
        if k == z3.Z3_OP_BNEG:
            return self.ring_build(z3.Z3_OP_BMUL, [kids[0], minus_one], n)
        return self.ring_build(k, kids, n)

    def ring_build(self, k, kids, n):
        m = _mask(n)
        add = k == z3.Z3_OP_BADD
        neutral = 0 if add else 1
        acc = neutral
        rest = []
        for c in _flatten(kids, k):
            if z3.is_bv_value(c):
                acc = (acc + c.as_long()) & m if add else (acc * c.as_long()) & m
            else:
                rest.append(c)
        if not add and acc == 0:
            return self.const(0, n)
        rest.sort(key=lambda t: t.get_id())
        if acc != neutral or not rest:
            rest.append(self.const(acc, n))
        out = rest[0]
        for c in rest[1:]:
            out = out + c if add else out * c
        return out

    def bitwise(self, k, ch, h, l, d):
        if k == z3.Z3_OP_BNOT:
            k, ch = z3.Z3_OP_BXOR, [ch[0], None]          # ~x == x ^ 1..1
        kbs = [(0, _mask(h + 1)) if c is None else self.kb(c) for c in ch]
        # Split [l, h] where any operand's known status (0 / 1 / unknown) changes.
        def status(i):
            return tuple(((z >> i) & 1, (o >> i) & 1) for z, o in kbs)
        cuts, prev = [], status(l)
        for i in range(l + 1, h + 1):
            cur = status(i)
            if cur != prev:
                cuts.append(i)
                prev = cur
        if cuts:
            bounds = [l] + cuts + [h + 1]
            return self.concat([self.bitwise_uniform(k, ch, kbs, bounds[j + 1] - 1, bounds[j], d)
                                for j in range(len(bounds) - 2, -1, -1)])
        return self.bitwise_uniform(k, ch, kbs, h, l, d)

    def bitwise_uniform(self, k, ch, kbs, h, l, d):
        n = h - l + 1
        ones = _mask(n)
        parity = 0
        kids = []
        for c, (z, o) in zip(ch, kbs):
            zero_here, one_here = (z >> l) & 1, (o >> l) & 1   # uniform on [l, h]
            if zero_here:
                if k == z3.Z3_OP_BAND:
                    return self.const(0, n)
                continue
            if one_here:
                if k == z3.Z3_OP_BOR:
                    return self.const(ones, n)
                if k == z3.Z3_OP_BXOR:
                    parity ^= 1
                continue
            kids.append(self.bits(c, h, l, d))
        flat = []
        for c in _flatten(kids, k):
            if k == z3.Z3_OP_BXOR and z3.is_app_of(c, z3.Z3_OP_BNOT):
                for x in _flatten([c.arg(0)], k):
                    flat.append(x)
                parity ^= 1
            else:
                flat.append(c)
        acc = ones if k == z3.Z3_OP_BAND else 0
        terms = {}
        for c in flat:
            if z3.is_bv_value(c):
                v = c.as_long()
                acc = acc & v if k == z3.Z3_OP_BAND else (acc | v if k == z3.Z3_OP_BOR else acc ^ v)
                continue
            if k == z3.Z3_OP_BXOR:
                if c.get_id() in terms:
                    del terms[c.get_id()]                     # x ^ x == 0
                else:
                    terms[c.get_id()] = c
            else:
                terms[c.get_id()] = c                         # x & x == x, x | x == x
        if k == z3.Z3_OP_BXOR and parity:
            acc ^= ones
        if k == z3.Z3_OP_BAND and acc == 0:
            return self.const(0, n)
        if k == z3.Z3_OP_BOR and acc == ones:
            return self.const(ones, n)
        rest = [terms[i] for i in sorted(terms)]
        neutral = ones if k == z3.Z3_OP_BAND else 0
        if k == z3.Z3_OP_BXOR and acc == ones and rest:
            out = self.combine(k, rest)
            return ~out
        if acc != neutral or not rest:
            rest.append(self.const(acc, n))
        return self.combine(k, rest)

    @staticmethod
    def combine(k, rest):
        if len(rest) == 1:
            return rest[0]
        out = rest[0]
        for c in rest[1:]:
            out = (out & c) if k == z3.Z3_OP_BAND else ((out | c) if k == z3.Z3_OP_BOR else (out ^ c))
        return out
