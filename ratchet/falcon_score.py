"""Sufficient equality test for two Falcon core returns, from the actual BV terms.

All intermediate identities are checked over the symbolic expressions. No
candidate fingerprints, precomputed matrices, sample vectors or gas values.
Unknown shapes or bounds leave the ordinary miter in charge.
"""

from collections import Counter

import z3 as z

from . import symbolic_evm as S

Q, H, N = 12289, 6144, 512
WORD = 1 << 256
UNIT = (WORD - 1) // 65535
# These caps limit only this sufficient proof. Hitting any one of them
# declines the proof, without changing the limits of the regular miter.
MAX_CELLS = 13_000_000
MAX_PAIR_CELLS = 600_000
MAX_WORK = 48_000_000
MAX_TERMS = 8192
MAX_BITS = 2048
MAX_NODES = 300_000
MAX_BYTE_NODES = 100_000


# A polynomial is a dict from () / (atom,) / (atom,atom) to integers.
# Atoms denote canonical inputs or residues in [0,Q). Only a true carry
# bound permits moving from word-ring arithmetic to the integers.
class Unsupported(Exception):
    pass


def check(ok, why=None):
    if not ok:
        raise Unsupported(why)


def add(p, x, k=1):
    for i, v in x.items():
        p[i] = p.get(i, 0) + k * v
        if not p[i]:
            del p[i]


def centered(x, m):
    return (x + m // 2) % m - m // 2


def split(p, bits):
    """Split p as low + high*2^bits. Require 0 <= low < 2^bits.

    Assign signed coefficients in the low block. A monomial of degree
    d belongs to [0,(Q-1)^d]. Its sign determines which endpoint to add.
    The constant supplies an unsigned offset. Check both ends separately.
    """
    m = 1 << bits
    low, high = {}, {}
    lo = hi = 0
    for key, v in p.items():
        r = centered(v, m) if key else v % m
        if r:
            low[key] = r
            a = r * (Q - 1) ** len(key)
            if not key or a < 0:
                lo += a
            if not key or a > 0:
                hi += a
        if v != r:
            high[key] = (v - r) // m
    check(0 <= lo and hi < m, ('carry', bits, len(p), lo, hi))
    return low, high


class Forms:
    """An exact word form and, at each UREM, its form over F_Q.

    An input has a unique index. Each atom produced by a remainder has
    a field form defined by earlier atoms. Intern a weighted row times
    a key variable as one symbol, factoring out its first nonzero weight.
    No linear independence assumption is required for equality.
    """

    def __init__(self, cd):
        # Keep all cached terms live: Z3 may recycle an AST ID after
        # the last reference to its expression has been dropped.
        self.keep = [cd.var(i) for i in range(4, 3076)]
        self.ctx = self.keep[0].ctx
        self.memo = {}
        self.pairs = {}
        self.bytes = {}
        # forms indexes raw residue atoms. Field labels >= 3*N belong
        # only to interned products, never used as indices into forms.
        self.pair_cells = 0
        self.forms = [{i: 1} for i in range(3 * N)]
        self.cells = self.work = 0
        # A set bit denotes one calldata byte in an XOR. Integer masks
        # keep the cost per byte bounded even for dense expressions.
        self.byte = {v.get_id(): 1 << i for i, v in enumerate(self.keep)}

    def charge(self, n):
        self.work += n
        check(self.work <= MAX_WORK, 'work')

    def mul(self, p, t):
        check(len(p) * len(t) <= 65536)
        self.charge(len(p) * len(t))
        out = {}
        for i, a in p.items():
            for j, b in t.items():
                check(len(i) + len(j) <= 2, 'degree')
                k = i + j if i <= j else j + i
                out[k] = out.get(k, 0) + a * b
        return {k: v for k, v in out.items() if v}

    def field(self, p):
        out, rows = {}, {}
        row_cells = 0
        check(len(p) <= MAX_TERMS)
        for key, v in p.items():
            v %= Q
            if not v:
                continue
            if not key:
                out[-1] = out.get(-1, 0) + v
            elif len(key) == 1:
                a = self.forms[key[0]]
                self.charge(len(a))
                add(out, a, v)
                check(len(out) <= MAX_TERMS)
            else:
                a, b = key
                if N <= b < 2 * N:
                    a, b = b, a
                check(N <= a < 2 * N, ('non-key product', key))
                row = rows.setdefault(a, {})
                self.charge(len(self.forms[b]))
                before = len(row)
                add(row, self.forms[b], v)
                row_cells += len(row) - before
                check(row_cells <= MAX_PAIR_CELLS, 'temporary row terms')
                check(len(row) <= MAX_TERMS)
        for key, row in rows.items():
            cs = sorted((i, v % Q) for i, v in row.items() if v % Q)
            if not cs:
                continue
            weight = cs[0][1]
            inv = pow(weight, -1, Q)
            norm = (key, tuple((i, v * inv % Q) for i, v in cs))
            if norm not in self.pairs:
                self.pair_cells += len(cs)
                check(self.pair_cells <= MAX_PAIR_CELLS, 'pair terms')
                self.pairs[norm] = 3 * N + len(self.pairs)
            label = self.pairs[norm]
            out[label] = out.get(label, 0) + weight
        return {k: v % Q for k, v in out.items() if v % Q}

    def remainder(self, p, m):
        scale, rem = divmod(m, Q)
        check(not rem and scale > 0, ('modulus', m))
        # Euclidean remainder of a multiple of scale is itself scaled.
        check(all(v % scale == 0 for v in p.values()), 'scale')
        f = self.field({k: v // scale for k, v in p.items()})
        self.cells += len(f)
        check(self.cells <= MAX_CELLS, 'cells')
        i = len(self.forms)
        self.forms.append(f)
        return {(i,): scale}

    def perm(self, x):
        """Little-endian byte XOR forms. Sparse multiply only copies a
        byte if every other copy is provably zero there (hence no carry).
        """

        def unpack(e):
            op = e.decl().kind()
            n = e.size() // 8
            check(n * 8 == e.size(), 'alignment')
            if e.get_id() in self.byte:
                return [self.byte[e.get_id()]]
            if z.is_bv_value(e):
                check(e.as_long() == 0, 'byte bias')
                return [0] * n
            check(e.num_args() <= MAX_TERMS)
            self.charge(e.num_args() * n)
            args = e.children()
            if op == z.Z3_OP_CONCAT:
                return [a for t in reversed(args) for a in self.perm(t)]
            if op == z.Z3_OP_BXOR:
                val = [0] * n
                for t in args:
                    val = [a ^ b for a, b in zip(val, self.perm(t), strict=True)]
                return val
            if op == z.Z3_OP_EXTRACT:
                h, low = e.params()
                check(low % 8 == 0)
                return self.perm(args[0])[low // 8 : (h + 1) // 8]
            if op == z.Z3_OP_BMUL and len(args) == 2 and z.is_bv_value(args[0]):
                self.charge(n * n)
                k = args[0].as_long()
                src = self.perm(args[1])
                val = [0] * n
                for i in range(n):
                    digit = (k >> (8 * i)) & 255
                    if not digit:
                        continue
                    check(digit == 1)
                    for j in range(n - i):
                        if src[j]:
                            check(not val[i + j])
                            val[i + j] = src[j]
                return val
            raise Unsupported(('perm', e.get_id(), e.decl().name()))

        check(z.is_bv(x) and x.ctx == self.ctx and x.size() <= 512)
        i = x.get_id()
        if i not in self.bytes:
            check(len(self.bytes) < MAX_BYTE_NODES)
            self.keep.append(x)
            self.bytes[i] = unpack(x)
            check(8 * len(self.bytes[i]) == x.size())
        return self.bytes[i]

    def digits(self, x):
        tags = self.perm(x)
        p = {}
        i = 0
        while i < len(tags):
            if not tags[i]:
                i += 1
                continue
            # Each low byte must have exactly one source at an odd
            # offset, immediately preceded in calldata by its high byte.
            mask = tags[i]
            check(mask.bit_count() == 1 and i + 1 < len(tags))
            offset = mask.bit_length() - 1
            check(offset % 2 == 1 and tags[i + 1] == mask >> 1, 'digit')
            add(p, {(offset // 2,): 1 << (8 * i)})
            i += 2
        return p

    def polynomial(self, e):
        """Return an integer polynomial congruent to e modulo 2^width."""
        check(z.is_bv(e) and e.ctx == self.ctx and e.size() <= 512, 'BV size')
        i = e.get_id()
        if i in self.memo:
            return self.memo[i]
        check(len(self.memo) < MAX_NODES and e.num_args() <= MAX_TERMS, 'node budget')
        op = e.decl().kind()
        if z.is_bv_value(e):
            v = e.as_long()
            return {(): v} if v else {}
        args = e.children()
        self.charge(len(args))
        if op == z.Z3_OP_CONCAT:
            if any(a.size() == 8 for a in args):
                p = self.digits(e)
            else:
                p = {}
                s = 0
                for a in reversed(args):
                    value = self.polynomial(a)
                    self.charge(len(value))
                    if s + a.size() < e.size():
                        value = split(value, a.size())[0]
                    add(p, value, 1 << s)
                    check(len(p) <= MAX_TERMS)
                    s += a.size()
        elif op == z.Z3_OP_BADD:
            p = {}
            for a in args:
                value = self.polynomial(a)
                self.charge(len(value))
                add(p, value)
                check(len(p) <= MAX_TERMS)
        elif op == z.Z3_OP_BMUL:
            p = {(): 1}
            for a in args:
                p = self.mul(p, self.polynomial(a))
                check(all(v.bit_length() <= MAX_BITS for v in p.values()))
        elif op == z.Z3_OP_EXTRACT:
            p = self.polynomial(args[0])
            _, low = e.params()
            if low:
                self.charge(len(p))
                p = split(p, low)[1]
        elif op in (z.Z3_OP_BUREM, z.Z3_OP_BUREM_I) and z.is_bv_value(args[1]):
            dividend = self.polynomial(args[0])
            self.charge(len(dividend))
            v = split(dividend, e.size())[0]
            p = self.remainder(v, args[1].as_long())
        else:
            raise Unsupported(('op', e.get_id(), e.decl().name()))
        self.charge(len(p))
        self.cells += len(p)
        check(self.cells <= MAX_CELLS, 'cells')
        check(
            len(p) <= MAX_TERMS and all(v.bit_length() <= MAX_BITS for v in p.values()), 'coefficient budget'
        )
        self.keep.append(e)
        self.memo[i] = p
        return p

    def row(self, e, bias):
        p = split(self.polynomial(e), e.size())[0]
        check(len(p) == 1 and () not in p, 'unreduced')
        (label,), weight = next(iter(p.items()))
        check(weight == 1, 'not canonical')
        f = self.forms[label].copy()
        add(f, {-1: -bias})
        return tuple(sorted((i, v % Q) for i, v in f.items() if v % Q))


def unsat(*clauses):
    s = z.SolverFor('QF_BV')
    s.set(rlimit=8000000, timeout=15000)
    s.add(*clauses)
    check(s.check() == z.unsat, 'BV check')


def at(root, *args):
    for i in args:
        check(i < root.num_args(), 'shape')
        root = root.arg(i)
    return root


def local_word(e, inputs):
    """The representative may be renamed only if it has no other inputs."""
    allowed = {t.get_id() for t in inputs}
    seen, todo = set(), [e]
    edges = 0
    while todo:
        t = todo.pop()
        if t.get_id() in seen:
            continue
        seen.add(t.get_id())
        check(len(seen) < 20000 and z.is_app(t))
        check(t.decl().kind() != z.Z3_OP_UNINTERPRETED or t.get_id() in allowed)
        edges += t.num_args()
        check(edges <= 65536)
        todo.extend(t.children())


def check_dots(dots, cd):
    """Show that the negative dot terms and N*H**2 give the signature norm."""
    check(len(dots) == N // 16)
    inputs = [cd.var(4 + i) for i in range(32)]
    raw = z.Concat(inputs)
    adj = raw + H * UNIT
    t = S.simp(adj - z.LShR((adj + 20479 * UNIT) & (32768 * UNIT), 15) * Q)
    ds = [z.Extract(16 * i + 15, 16 * i, raw) for i in reversed(range(16))]
    valid = z.And([z.ULT(d, Q) for d in ds])
    # On canonical digits, t_j = (d_j + H) mod Q. Each t_j and
    # Q-1-t_j is between 0 and Q-1 and hence fits in fourteen bits.
    expected = z.Concat([d + H - z.If(z.UGT(d, H), z.BitVecVal(Q, 16), z.BitVecVal(0, 16)) for d in ds])
    unsat(valid, t != expected)
    complement = (Q - 1) * UNIT - t

    # The 128-bit rotation uses a wide product modulo 2**256-1.
    # For a = lo + 2^128*hi, a*2^128 = hi*(2^256-1) + lo*2^128 + hi.
    # If the rotated word is the reversed complement it cannot be all ones.
    def pair(e):
        return at(e, 1, 1, 0)

    (first,) = [d for d in dots if at(pair(d), 0, 0, 1, 0).eq(t)]
    local_word(first, inputs)
    mod = at(pair(first), 0, 1, 1, 0)
    arg = S.simp(z.Extract(255, 0, at(mod, 0, 1)))
    check(z.is_bv(arg) and arg.size() == 256)
    wide = z.ZeroExt(256, arg)
    check(mod.eq(S.simp(z.URem(wide * (1 << 128), z.BitVecVal(WORD - 1, 512)))), 'rotate expression')
    rotated = z.Concat(z.Extract(127, 0, arg), z.Extract(255, 128, arg))
    reverse = z.Concat([z.Extract(32 * i + 31, 32 * i, complement) for i in range(8)])
    unsat(valid, rotated != reverse)

    def parity(x, p, width):
        return z.Concat(
            [
                z.ZeroExt(32 - width, z.Extract(16 * j + width - 1, 16 * j, x))
                for j in reversed(range(p, 16, 2))
            ]
        )

    def matches(width):
        total = sum(parity(t, p, width) * parity(mod, p, width) for p in (0, 1))
        return first.eq(S.simp(-z.ZeroExt(224, z.Extract(255, 224, total))))

    # In radix 2^32 the sum of these two products has at most sixteen
    # contributions to any coefficient. 16*(Q-1)^2 < 2^32, so there
    # is no carry. Discarding terms of degree >=8 is exact in the
    # 256-bit ring. Index 7 consists of the sixteen matched pairs.
    check(matches(16) or matches(14), 'dot product')
    words = {d.get_id(): d for d in dots}
    check(len(words) == len(dots))
    for j in range(N // 16):
        d = z.substitute(first, *[(v, cd.var(4 + i + 32 * j)) for i, v in enumerate(inputs)])
        check(d.get_id() in words and d.eq(words.pop(d.get_id())), 'dot coverage')
    check(not words)


def attempt(ref, cand, cd):
    ((wr, a),) = S.chunk_terms(ref.ret)
    ((wc, b),) = S.chunk_terms(cand.ret)
    check(z.is_bv(a) and z.is_bv(b) and wr == wc == a.size() == b.size() == 256)
    check(a.ctx == b.ctx == cd.var(4).ctx == S.ONE.ctx)
    # These positions only propose the two score subterms. Independently
    # check the surrounding returns under a conditional score equality.
    # The return proof treats the two scores as independent fresh
    # words on malformed signatures, even if one side does not revert.
    rs = at(a, 0, 0, 0, 1, 0, 0)
    cs = at(b, 0, 1, 0, 0)
    check(all(z.is_app_of(v, z.Z3_OP_BADD) and v.size() == 256 for v in (rs, cs)))
    check(rs.num_args() == 2 * N and cs.num_args() == 1 + N // 16 + N)

    def canonical(lo, hi):
        return z.And([z.ULT(z.Concat(cd.var(i), cd.var(i + 1)), Q) for i in range(lo, hi, 2)])

    unsat(*ref.path, z.Not(canonical(1028, 3076)))
    nr, nc = (z.FreshConst(z.BitVecSort(256)) for _ in range(2))
    ra = z.substitute(a, (rs, nr))
    ca = z.substitute(b, (cs, nc))
    unsat(z.Implies(canonical(4, 1028), nr == nc), ra != ca)

    # Z3 may reorder additions. Classify by operator and constant,
    # then check each expression in full, including every multiplicity.
    dots, squares, constants = [], [], []
    for term in cs.children():
        if z.is_bv_value(term):
            constants.append(term.as_long())
            continue
        check(z.is_app_of(term, z.Z3_OP_BMUL) and term.num_args() == 2)
        if z.is_bv_value(term.arg(0)):
            dots.append(term)
        else:
            squares.append(term)
    check(constants == [N * H * H] and len(squares) == N)
    check_dots(dots, cd)
    digits = [S.simp(z.ZeroExt(240, z.Concat(cd.var(i), cd.var(i + 1)))) for i in range(4, 1028, 2)]
    seen = {x.get_id(): x for x in digits}
    forms = Forms(cd)
    rows = Counter()
    for e in rs.children():
        check(z.is_app_of(e, z.Z3_OP_BMUL) and e.num_args() == 2 and e.arg(0).eq(e.arg(1)))
        x = at(e, 0, 0, 1, 0, 0)
        check(z.is_bv(x) and x.size() == 256)
        flag = z.If(z.UGT(x, H), S.ONE, S.ZERO)
        check(S.simp((Q - x) * flag + (1 - flag) * x).eq(e.arg(0)), 'scalar square')
        if x.get_id() in seen:
            check(seen.pop(x.get_id()).eq(x))
        else:
            rows[forms.row(x, 0)] += 1
    check(not seen, 'signature coverage')
    # For canonical x, y=(x+H)%Q, min(x,Q-x)^2 = (H-y)^2
    # = H^2-y*(2H-y). Compare full multisets including multiplicities.
    for e in squares:
        check(z.is_app_of(e, z.Z3_OP_BMUL) and e.num_args() == 2 and e.arg(0).eq(e.arg(1)))
        y = at(e, 0, 1, 1)
        check(z.is_bv(y) and y.size() == 256 and S.simp(H - y).eq(e.arg(0)))
        key = forms.row(y, H)
        check(rows[key] > 0, 'projection')
        rows[key] -= 1
    check(not any(rows.values()))
    return True


def prove_score_outputs(ref, cand, cd):
    """Unsupported terms and undecided subqueries fall back to the miter."""
    if not (ref.ok and cand.ok and len(ref.ret) == len(cand.ret) == 32):
        return False
    try:
        return attempt(ref, cand, cd)
    except (Unsupported, RecursionError, z.Z3Exception, ValueError, TypeError, AttributeError, IndexError):
        return False
