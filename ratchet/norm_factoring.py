"""Norm-identity polynomial fast path for ethfalcon-normalize512-evm.

The convolution candidate computes, per group of eight canonical lanes,
the middle coefficient ``sum y_i * (12288 - y_i)`` of a packed product,
where ``y_i`` is the biased lane ``m_i + 6144 - 12289 * [m_i > 6144]``
(``m_i`` the lane itself for s2, ``(h_i - s_i) mod 12289`` for the
difference).  A shared-reversal candidate instead reverses a whole
16-lane word once, complements it, and extracts the middle coefficient
of a sum of two packed products (the even and odd lanes), covering
sixteen lanes per summand with a single shift.  The reference computes
the centred square sum.  Per lane

    y * (12288 - y) + centred_square(m) == 6144**2

as a polynomial identity modulo indicator idempotence (``c**2 == c``),
so the two totals sum to ``128 * 8 * 6144**2`` whenever every lane is
canonical, and the two threshold flags are then equal exactly when the
range flag is good.  When the range flag is bad both return words are
0 regardless of the norm flags.

This module proves that identity by exact polynomial expansion over
lane/indicator atoms, plus bounded QF_BV queries (the pinned
30 s / 5,000,000 rlimit) for the facts polynomial algebra cannot see:
range-flag equality, lane canonicity under the path conditions and
range-good, and the packed reduce bits.  Every recognition step is
exact and fail-closed: any unrecognised shape, failed query, or
coefficient mismatch returns False and leaves the original formula
untouched for the existing decision path.
"""

import z3

from . import symbolic_evm as S
from .range_factoring import _flag_pair, _range_candidates, _range_gate

Q = 12289
HALF = 6144
LANE_MAX = Q - 1
# Calldata layout of normalize(uint256[32], uint256[32], uint256[32]):
# selector, then s1, s2, hashed, each 512 big-endian 16-bit lanes.
LANE_BASES = (4, 1028, 2052)
LANES_PER_ARRAY = 512
QUERY_TIMEOUT_MS = 30_000
QUERY_RLIMIT = 5_000_000
MAX_MONOMIALS = 20_000
# Biased-lane variant: factors are Y+BIAS_K and (12288-Y)+BIAS_K.
BIAS_K = 20479
M64_MASK = sum(0xFFFFFFFFFFFFFFFF << (128 * i) for i in range(2))
NM64_MASK = (1 << 256) - 1 - M64_MASK
PERM_K1 = (1 << 96) + (1 << 32)
PERM_K2 = (1 << 224) + (1 << 160)
MOD_2_256_1 = (1 << 256) - 1


# ---------------------------------------------------------------- polynomials
# A polynomial is {monomial: coefficient}; a monomial is a tuple of
# (atom, exponent) pairs sorted by atom.  Atoms are tuples such as
# ('lane', offset), ('ind', predicate), ('bit', term_id), ('Y', key).
# Indicator and bit atoms are idempotent: exponent is capped at 1.

def _monomial_mul(a, b):
    merged = dict(a)
    for atom, exp in b:
        if atom[0] in ('ind', 'bit'):
            merged[atom] = 1
        else:
            merged[atom] = merged.get(atom, 0) + exp
    return tuple(sorted(merged.items()))


def _clean(poly):
    return {m: c for m, c in poly.items() if c}


def padd(a, b):
    out = dict(a)
    for m, c in b.items():
        out[m] = out.get(m, 0) + c
    return _clean(out)


def pscale(a, k):
    if k == 0:
        return {}
    return {m: c * k for m, c in a.items()}


def psub(a, b):
    return padd(a, pscale(b, -1))


def pmul(a, b):
    if not a or not b:
        return {}
    if len(a) * len(b) > MAX_MONOMIALS * 4:
        return None
    out = {}
    for ma, ca in a.items():
        for mb, cb in b.items():
            m = _monomial_mul(ma, mb)
            out[m] = out.get(m, 0) + ca * cb
    out = _clean(out)
    return out if len(out) <= MAX_MONOMIALS else None


def pconst(k):
    return {(): k} if k else {}


def patom(atom):
    return {((atom, 1),): 1}


def atom_bound(atom):
    kind = atom[0]
    if kind == 'lane':
        return LANE_MAX
    if kind in ('ind', 'bit'):
        return 1
    if kind == 'byte':
        return 255
    if kind == 'Y':
        return LANE_MAX
    if kind == 'urem':
        return atom[2] - 1
    if kind == 'extract':
        return 2 ** atom[2] - 1
    return None


def pinterval(poly):
    """Exact interval bound, or None if an atom has no bound.

    All atoms are nonnegative, so a monomial lies in
    [0, product of atom bounds].
    """
    lo = hi = 0
    for monomial, coeff in poly.items():
        if not monomial:
            lo += coeff
            hi += coeff
            continue
        bound = 1
        for atom, exp in monomial:
            b = atom_bound(atom)
            if b is None:
                return None
            bound *= b ** exp
        if coeff >= 0:
            hi += coeff * bound
        else:
            lo += coeff * bound
    return lo, hi


def psubstitute(poly, atom, replacement):
    out = {}
    for monomial, coeff in poly.items():
        exp = dict(monomial).get(atom, 0)
        if not exp:
            out = padd(out, {monomial: coeff})
            continue
        rest = tuple((a, e) for a, e in monomial if a != atom)
        term = {rest: coeff}
        for _ in range(exp):
            term = pmul(term, replacement)
            if term is None:
                return None
        out = padd(out, term)
    return out


# ------------------------------------------------------------------ evaluator

class Evaluator:
    """Exact polynomial expansion of bit-vector terms.

    The returned polynomial is congruent to the term's unsigned value
    modulo 2**size (signed representatives are used for constants, so
    e.g. -12289 * bitpack expands linearly).  Concatenation requires
    each child's polynomial to provably lie in its unsigned range, so
    the concatenation polynomial is exact.  Extraction is proved by
    coefficient splitting (lane_split) or falls back to an atom.
    """

    def __init__(self, proof):
        self.proof = proof
        self.memo = {}
        self.bit_terms = {}
        self.urem_terms = {}
        self.byte_terms = {}

    def lane_term(self, offset):
        hi = self.byte_terms.get(offset)
        lo = self.byte_terms.get(offset + 1)
        if hi is None or lo is None:
            return None
        return z3.Concat(z3.BitVecVal(0, 240), hi, lo)

    def _collect_bytes(self, term):
        stack, seen = [term], set()
        while stack:
            x = stack.pop()
            if x.get_id() in seen:
                continue
            seen.add(x.get_id())
            if z3.is_const(x) and x.decl().name().startswith('cd_'):
                try:
                    self.byte_terms[int(x.decl().name()[3:])] = x
                except ValueError:
                    pass
            stack.extend(x.children())

    def expand(self, term):
        key = term.get_id()
        if key in self.memo:
            return self.memo[key]
        self.memo[key] = None  # cycle guard; terms are DAGs
        result = self._expand(term)
        self.memo[key] = result
        return result

    def _slot_form_representative(self, poly, size):
        """Slot form of a polynomial congruent to a size-bit slot.

        The evaluator's polynomial is congruent to the term modulo
        2**size, so shifting the constant by a multiple of 2**size
        gives another representative of the same slot; the
        simplifier's arithmetic chunks can land one representative
        below the biased-lane form (e.g. F - 65536 for a 16-bit
        lane).  Try the neighbouring representatives and accept
        only a normalisation that lies in [0, 2**size).
        """
        for offset in (0, 2 ** size, -(2 ** size)):
            candidate = padd(poly, pconst(offset)) if offset else poly
            normalised = self.proof._slot_form(candidate)
            if normalised is None and size == 32:
                normalised = self.proof._slot32_form(candidate)
            if normalised is not None:
                interval = pinterval(normalised)
                if interval is not None and 0 <= interval[0] \
                        and interval[1] < 2 ** size:
                    return normalised
        return None

    def _lane_slots(self, poly):
        """Normalised 16-bit lane slots of a packed polynomial, or None.

        Every lane must normalise (via _slot_form) to a biased lane Y,
        its complement 12288-Y, or a constant in [0, 65536).  Anything
        else fails closed.  Raw biased-lane slots register their reduce
        bits for the per-group bounded query, exactly as in packed_slot;
        the normalised polynomial is only used after that query proves
        them (see _group_with_packed).
        """
        for signed_const in (False, True):
            slots = self.proof._decompose_slots(
                poly, width=16, count=16, signed_const=signed_const)
            if slots is None:
                continue
            out = []
            for slot in slots:
                if not slot:
                    out.append({})
                    continue
                normalised = self.proof._slot_form(slot)
                if normalised is None:
                    break
                interval = pinterval(normalised)
                if interval is None or interval[0] < 0 or interval[1] >= 2 ** 16:
                    break
                out.append(normalised)
            else:
                return out
        return None

    @staticmethod
    def _pack_lane_slots(slots):
        out = {}
        for i, slot in enumerate(slots):
            out = padd(out, pscale(slot, 2 ** (16 * i)))
        return out

    def _expand(self, term):
        if z3.is_bv_value(term):
            value = term.as_long()
            if value >= 2 ** (term.size() - 1):
                value -= 2 ** term.size()
            return pconst(value)
        if z3.is_const(term):
            name = term.decl().name()
            if name.startswith('cd_') and term.size() == 8:
                try:
                    index = int(name[3:])
                except ValueError:
                    return None
                self.byte_terms[index] = term
                return patom(('byte', index))
            return None
        kind = term.decl().kind()
        children = term.children()
        if kind == z3.Z3_OP_CONCAT:
            mulmod_piece = self._expand_mulmod_concat(term)
            if mulmod_piece is not None:
                return mulmod_piece
            lane = self._lane_concat(term)
            if lane is not None:
                return lane
            packed = self._byte_sequence_concat(term)
            if packed is not None:
                return packed
            out = {}
            shift = 0
            for child in reversed(children):
                poly = self.expand(child)
                if poly is None:
                    return None
                interval = pinterval(poly)
                if interval is None or interval[0] < 0 or interval[1] >= 2 ** child.size():
                    # A 32-bit slot (or a 16-bit lane, from the whole-word
                    # conditional subtract) whose box interval straddles
                    # zero may still normalise to a biased lane in range.
                    if child.size() in (16, 32):
                        poly = self._slot_form_representative(
                            poly, child.size())
                        interval = None if poly is None else pinterval(poly)
                    if interval is None and child.size() % 16 == 0 and child.size() > 32:
                        # A wider packed chunk (the symbolic simplifier
                        # rewrites whole-lane masks into concatenations
                        # of 64/128-bit chunks): normalise lane by lane.
                        # Exact when every lane normalises into
                        # [0, 65536), so no inter-lane carry exists.
                        count = child.size() // 16
                        normalised = None
                        for signed_const in (False, True):
                            slots = self.proof._decompose_slots(
                                poly, width=16, count=count,
                                signed_const=signed_const)
                            if slots is None:
                                continue
                            out_slots = []
                            for slot in slots:
                                if not slot:
                                    out_slots.append({})
                                    continue
                                form = self.proof._slot_form(slot)
                                if form is None:
                                    break
                                slot_interval = pinterval(form)
                                if (slot_interval is None or slot_interval[0] < 0
                                        or slot_interval[1] >= 2 ** 16):
                                    break
                                out_slots.append(form)
                            else:
                                normalised = {}
                                for i, form in enumerate(out_slots):
                                    normalised = padd(
                                        normalised, pscale(form, 2 ** (16 * i)))
                                break
                        poly = normalised
                        interval = None if poly is None else pinterval(poly)
                    if interval is None or interval[0] < 0 or interval[1] >= 2 ** child.size():
                        return None
                out = padd(out, pscale(poly, 2 ** shift))
                shift += child.size()
            return out
        if kind == z3.Z3_OP_EXTRACT:
            hi, lo = term.params()
            width = hi - lo + 1
            if width == 32 and lo % 32 == 0:
                packed = self.proof.packed_slot(term.arg(0), lo // 32)
                if packed is not None:
                    return packed
            child = self.expand(term.arg(0))
            if child is not None and width == 16 and lo % 16 == 0:
                # Validated lane decomposition (unsigned or balanced
                # constant digits): every lane normalises in range, so
                # no inter-lane carry can reach the extracted lane.
                lane_slots = self._lane_slots(child)
                if lane_slots is not None:
                    return lane_slots[lo // 16]
                slots = self.proof._decompose_slots(child, width=16, count=16)
                if slots is not None:
                    slot = slots[lo // 16]
                    interval = pinterval(slot)
                    if interval is not None and 0 <= interval[0] and interval[1] < 2 ** 16:
                        return slot
                    # A 16-bit lane whose box interval straddles zero may
                    # still normalise to a biased lane in range (the
                    # whole-word conditional subtract: the lane polynomial
                    # is e.g. x + 6144 - 12289*bit, interval [-6145, 18432],
                    # but the extracted field is the biased lane Y in
                    # [0, 12288] once the pending reduce bit is proved,
                    # exactly as for 32-bit slots in the concat case).
                    normalised = self._slot_form_representative(slot, 16)
                    if normalised is not None:
                        return normalised
            if child is not None and width % 16 == 0 and lo % 16 == 0 \
                    and lo + width <= 256:
                # Lane-aligned extraction over normalised lane slots:
                # the extracted field is exactly those lanes, packed
                # from lane 0, with no inter-lane carry.
                lane_slots = self._lane_slots(child)
                if lane_slots is not None:
                    return self._pack_lane_slots(
                        lane_slots[lo // 16:(lo + width) // 16])
            if child is not None and lo == 0:
                interval = pinterval(child)
                if interval is not None and 0 <= interval[0] and interval[1] < 2 ** width:
                    return child
            if child is not None:
                split = self._lane_split(child, lo, width)
                if split is not None:
                    return split
            if width == 1:
                self.bit_terms[term.get_id()] = term
                return patom(('bit', term.get_id()))
            return patom(('extract', term.get_id(), width))
        if kind == z3.Z3_OP_ITE:
            cond, then_word, else_word = children
            if z3.is_bv_value(then_word) and z3.is_bv_value(else_word):
                indicator = self._indicator(cond)
                if indicator is None:
                    return None
                then_v = self._signed(then_word)
                else_v = self._signed(else_word)
                return padd(pconst(else_v), pscale(indicator, then_v - else_v))
            return None
        if kind == z3.Z3_OP_BAND and len(children) == 2:
            # Whole-lane mask over normalised lane slots: selecting a
            # lane keeps its exact Y/complement/constant value, clearing
            # it gives zero.  Partial-lane masks fail closed.
            mask_child = next((c for c in children if z3.is_bv_value(c)), None)
            if mask_child is None or term.size() != 256:
                return None
            mask = mask_child.as_long()
            lanes = [(mask >> (16 * i)) & 0xFFFF for i in range(16)]
            if any(lane not in (0, 0xFFFF) for lane in lanes):
                return None
            other = children[1] if children[0] is mask_child else children[0]
            if mask in (M64_MASK, NM64_MASK):
                piece = self._expand_mulmod_band(other, mask)
                if piece is not None:
                    return piece
            if mask == NM64_MASK:
                piece = self._expand_mul_perm_piece(other)
                if piece is not None:
                    return piece
            poly = self.expand(other)
            slots = None if poly is None else self._lane_slots(poly)
            if slots is None:
                return None
            return self._pack_lane_slots(
                [slot if lanes[i] else {} for i, slot in enumerate(slots)])
        if kind == z3.Z3_OP_BOR and len(children) == 2 and term.size() == 256:
            # Lane-disjoint OR over normalised lane slots is exact lane
            # addition: at most one side may occupy each lane.
            slot_lists = []
            for child in children:
                poly = self.expand(child)
                slots = None if poly is None else self._lane_slots(poly)
                if slots is None:
                    return None
                slot_lists.append(slots)
            merged = []
            for left, right in zip(*slot_lists):
                if left and right:
                    return None
                merged.append(left or right)
            return self._pack_lane_slots(merged)
        if kind in (z3.Z3_OP_BADD, z3.Z3_OP_BSUB, z3.Z3_OP_BMUL):
            polys = [self.expand(child) for child in children]
            if any(p is None for p in polys):
                return None
            if kind == z3.Z3_OP_BADD:
                out = {}
                for poly in polys:
                    out = padd(out, poly)
                return out
            if kind == z3.Z3_OP_BSUB:
                return psub(polys[0], polys[1])
            out = pconst(1)
            for poly in polys:
                out = pmul(out, poly)
                if out is None:
                    return None
            return out
        if kind == z3.Z3_OP_BNEG:
            poly = self.expand(children[0])
            return None if poly is None else pscale(poly, -1)
        if kind == z3.Z3_OP_BNOT:
            poly = self.expand(children[0])
            return None if poly is None else padd(pconst(-1), pscale(poly, -1))
        if kind == z3.Z3_OP_ZERO_EXT:
            poly = self.expand(children[0])
            if poly is None:
                return None
            interval = pinterval(poly)
            if interval is None or interval[0] < 0 or interval[1] >= 2 ** children[0].size():
                return None
            return poly
        if kind in (z3.Z3_OP_BUREM, z3.Z3_OP_BUREM_I):
            modulus = children[1]
            if not z3.is_bv_value(modulus):
                return None
            self.urem_terms[term.get_id()] = term
            return patom(('urem', term.get_id(), modulus.as_long()))
        if kind == z3.Z3_OP_BSHL and z3.is_bv_value(children[1]):
            poly = self.expand(children[0])
            return None if poly is None else pscale(poly, 2 ** children[1].as_long())
        if kind == z3.Z3_OP_BLSHR and z3.is_bv_value(children[1]):
            poly = self.expand(children[0])
            if poly is None:
                return None
            shift = children[1].as_long()
            if shift % 16 == 0 and term.size() == 256:
                slots = self._lane_slots(poly)
                if slots is not None:
                    k = shift // 16
                    return self._pack_lane_slots(slots[k:] + [{}] * k)
            return self._lane_split(poly, shift, term.size() - shift)
        return None

    @staticmethod
    def _signed(value):
        result = value.as_long()
        if result >= 2 ** (value.size() - 1):
            result -= 2 ** value.size()
        return result

    @staticmethod
    def _const_value(term):
        """Constant value of a bit-vector term or its zero-extension."""
        if z3.is_bv_value(term):
            return term.as_long()
        if z3.is_app_of(term, z3.Z3_OP_ZERO_EXT) and term.num_args() == 1:
            child = term.children()[0]
            if z3.is_bv_value(child):
                return child.as_long()
        return None

    def _mulmod_perm_slots(self, slots, support, multiplier, dest_pairs):
        """Masked MULMOD rotation-sum as permuted lane slots, or None.

        slots are the normalised 16-bit lane slots of the masked
        source word (zero outside support), dest_pairs lists
        (output lane, lane of the modulo result) pairs to extract.
        The multiplier must be K = 2**a + 2**b with a, b multiples
        of 16, the two rotation supports
        {(i + a/16) mod 16 : i in support} and
        {(i + b/16) mod 16 : i in support} must be disjoint and
        cover every requested result lane, and every support slot
        must lie in [0, 32767].

        Soundness: the masked source is the sum of its support slots
        at their lane positions.  For any shift a, source * 2**a
        equals rot_a(source) plus a multiple of 2**256 - 1, so
        source * K is rot_a + rot_b modulo 2**256 - 1.  The rotation
        supports are disjoint, so at each lane at most one rotation
        is nonzero and that lane of the sum is exactly one source
        slot, at most 32767: no inter-lane carry, and the sum is
        below 2**256 - 1, so the modulo does not wrap.  Each
        requested result lane therefore holds the unique source slot
        the covering condition identifies.  Anything else fails
        closed.
        """
        if multiplier <= 0 or multiplier >= 2 ** 256:
            return None
        shifts = [i for i in range(256) if (multiplier >> i) & 1]
        if len(shifts) != 2 or any(shift % 16 for shift in shifts):
            return None
        rotations = []
        for shift in shifts:
            rotations.append({(i + shift // 16) % 16: i for i in support})
        if set(rotations[0]) & set(rotations[1]):
            return None
        source_of = {}
        for rotation in rotations:
            source_of.update(rotation)
        if any(result_lane not in source_of for _, result_lane in dest_pairs):
            return None
        if len({out_lane for out_lane, _ in dest_pairs}) != len(dest_pairs):
            return None
        for i in support:
            interval = pinterval(slots[i]) if slots[i] else (0, 0)
            if interval is None or interval[0] < 0 or interval[1] > 32767:
                return None
        out = [{} for _ in range(16)]
        for out_lane, result_lane in dest_pairs:
            out[out_lane] = slots[source_of[result_lane]]
        return self._pack_lane_slots(out)

    @staticmethod
    def _concat_chunks(term):
        """[(hi, lo, child)] covering term's bits top-down, or None."""
        if not z3.is_app_of(term, z3.Z3_OP_CONCAT):
            return None
        chunks = []
        hi = term.size() - 1
        for child in term.children():
            lo = hi - child.size() + 1
            if lo < 0:
                return None
            chunks.append((hi, lo, child))
            hi = lo - 1
        return chunks if hi == -1 else None

    def _masked_source_slots(self, masked, support, x=None):
        """Normalised lane slots of a masked source term, or None.

        The term's exact polynomial expansion must decompose into
        16-bit lane slots that normalise (biased lane, complement,
        or constant) and vanish outside support.  When the masked
        term is syntactically x & mask for a known x, expanding x
        and clearing the non-support slots is equivalent and avoids
        chunk-wise expansion of the masked term.
        """
        if x is not None:
            poly = self.expand(x)
            slots = None if poly is None else self._lane_slots(poly)
            if slots is not None:
                return [slot if i in support else {}
                        for i, slot in enumerate(slots)]
        poly = self.expand(masked)
        if poly is None:
            return None
        slots = self._lane_slots(poly)
        if slots is None:
            return None
        if any(slots[i] for i in range(16) if i not in support):
            return None
        return slots

    def _mulmod_urem(self, term):
        """(slots, support, K) for URem(masked * K, 2**256 - 1).

        Accepts the symbolic executor's encoding: a 512-bit URem of
        a product of a constant K with the zero-extension of a
        masked 256-bit word, where the simplifier may have rewritten
        the zero-extension and mask into a concatenation of zero
        chunks and lane-aligned chunks of the source word (extracts
        of it, or arithmetic expressions for individual chunks).
        The support is read off the chunk positions and then
        verified against the exact polynomial expansion of the
        masked term.  Exact shapes only; anything else is None.
        """
        if term.size() != 512 or term.decl().kind() not in (
                z3.Z3_OP_BUREM, z3.Z3_OP_BUREM_I) or term.num_args() != 2:
            return None
        product, modulus = term.children()
        if self._const_value(modulus) != MOD_2_256_1:
            return None
        if not z3.is_app_of(product, z3.Z3_OP_BMUL) or product.num_args() != 2:
            return None
        multiplier = None
        masked = None
        for factor in product.children():
            value = self._const_value(factor)
            if value is not None and multiplier is None:
                multiplier = value
            elif masked is None:
                masked = factor
            else:
                return None
        if multiplier is None or masked is None or masked.size() != 512:
            return None
        # Direct form: ZeroExt(256, x & mask_in).
        if z3.is_app_of(masked, z3.Z3_OP_ZERO_EXT):
            inner = masked.children()[0]
            if inner.size() != 256 or not z3.is_app_of(inner, z3.Z3_OP_BAND) \
                    or inner.num_args() != 2:
                return None
            operands = inner.children()
            mask_child = next((c for c in operands
                               if z3.is_bv_value(c)), None)
            if mask_child is None:
                return None
            mask_in = mask_child.as_long()
            lanes = [(mask_in >> (16 * i)) & 0xFFFF for i in range(16)]
            if any(lane not in (0, 0xFFFF) for lane in lanes):
                return None
            support = [i for i in range(16) if lanes[i]]
            x = (operands[1]
                 if operands[0].get_id() == mask_child.get_id()
                 else operands[0])
            slots = self._masked_source_slots(inner, support, x)
            if slots is None:
                return None
            return slots, support, multiplier
        # Simplified form: concat of zero chunks (bits >= 256 and
        # the masked-out lanes) and lane-aligned source chunks.
        chunks = self._concat_chunks(masked)
        if chunks is None:
            return None
        support = []
        x = None
        syntactic = True
        for hi, lo, child in chunks:
            if z3.is_bv_value(child) and child.as_long() == 0:
                continue
            if hi >= 256 or lo % 16 or (hi + 1) % 16:
                return None
            support.extend(range(lo // 16, hi // 16 + 1))
            if z3.is_app_of(child, z3.Z3_OP_EXTRACT) \
                    and child.params() == [hi, lo]:
                base = child.children()[0]
                if base.size() != 256:
                    syntactic = False
                elif x is None:
                    x = base
                elif base.get_id() != x.get_id():
                    syntactic = False
            else:
                syntactic = False
        if not support:
            return None
        slots = self._masked_source_slots(
            masked, support, x if syntactic else None)
        if slots is None:
            return None
        return slots, support, multiplier

    def _expand_mulmod_band(self, term, mask_out):
        """((x & mask_in) * K mod (2**256 - 1)) & mask_out, direct form."""
        # Strip the executor's If(modulus == 0, 0, Extract(255, 0, URem)).
        if z3.is_app_of(term, z3.Z3_OP_ITE) and term.num_args() == 3:
            cond, then_word, else_word = term.children()
            if not (z3.is_bv_value(then_word) and then_word.as_long() == 0):
                return None
            # The condition must be a provably false equality with 0
            # (the executor's modulus == 0 test with a nonzero modulus).
            if not z3.is_app_of(cond, z3.Z3_OP_EQ) or cond.num_args() != 2:
                return None
            values = [self._const_value(c) for c in cond.children()]
            if sorted(v for v in values if v is not None) != [0, MOD_2_256_1]:
                return None
            term = else_word
        if not z3.is_app_of(term, z3.Z3_OP_EXTRACT) \
                or term.params() != [255, 0]:
            return None
        parsed = self._mulmod_urem(term.children()[0])
        if parsed is None:
            return None
        slots, support, multiplier = parsed
        dest_pairs = [(i, i) for i in range(16)
                      if (mask_out >> (16 * i)) & 0xFFFF]
        return self._mulmod_perm_slots(slots, support, multiplier, dest_pairs)

    def _expand_mulmod_concat(self, term):
        """Masked MULMOD pieces after simplifier chunk rewriting.

        The simplifier rewrites (U & mask_out), for a whole-lane
        mask, into a concatenation of zero chunks and
        Extract(hi, lo, U) chunks at their own positions, U the
        512-bit URem term; a preceding shift (the odd-lane
        extraction) offsets the extract positions by a multiple of
        16 bits, and the OR of the two permutation pieces merges
        their chunks into one concatenation with chunks from both
        URem terms.  Group chunks by their URem term, reconstruct
        each piece's requested result lanes from its chunk
        positions and offsets, and recognise each piece exactly as
        in the direct form.  Chunk positions are disjoint, so the
        piece polynomials occupy disjoint lanes and add exactly.
        """
        if term.size() != 256:
            return None
        chunks = self._concat_chunks(term)
        if chunks is None:
            return None
        groups = {}
        for hi, lo, child in chunks:
            if z3.is_bv_value(child) and child.as_long() == 0:
                continue
            if lo % 16 or (hi + 1) % 16:
                return None
            if not z3.is_app_of(child, z3.Z3_OP_EXTRACT):
                return None
            extract_hi, extract_lo = child.params()
            offset = extract_lo - lo
            if offset < 0 or offset % 16 or extract_hi - hi != offset \
                    or extract_hi >= 512:
                return None
            base = child.children()[0]
            group = groups.setdefault(base.get_id(), [base, []])
            for lane in range(lo // 16, hi // 16 + 1):
                group[1].append((lane, lane + offset // 16))
        if not groups:
            return None
        out = {}
        for urem, dest_pairs in groups.values():
            if any(result_lane >= 16 for _, result_lane in dest_pairs):
                return None
            parsed = self._mulmod_urem(urem)
            if parsed is None:
                return None
            slots, support, multiplier = parsed
            piece = self._mulmod_perm_slots(
                slots, support, multiplier, dest_pairs)
            if piece is None:
                return None
            out = padd(out, piece)
        return out

    def _expand_mul_perm_piece(self, term):
        """((x & M64) * (2**96 + 2**32)) & ~M64 as permuted lane slots.

        The source mask keeps 32-bit blocks 0, 1, 4, 5.  Multiplying by
        2**32 + 2**96 shifts them to blocks 1, 2, 5, 6 and 3, 4, 7, 8
        (the last overflowing out of the word); masking with ~M64 keeps
        blocks 2, 3, 6, 7, which are exactly source blocks 1, 0, 5, 4:
        every other contribution to those blocks comes from a masked-out
        source block.  This is exact only if no product coefficient
        carries between 32-bit blocks: each coefficient is a sum of at
        most two source block values, and we require every source lane
        to lie in [0, 32767], so each block is at most
        32767 * 65537 = 2147450879 and two of them sum to at most
        4294901758 < 2**32.  Anything else fails closed.
        """
        if not z3.is_app_of(term, z3.Z3_OP_BMUL) or term.num_args() != 2:
            return None
        const_child = next((c for c in term.children()
                            if z3.is_bv_value(c) and c.as_long() == PERM_K1), None)
        if const_child is None:
            return None
        masked = term.children()[1] if term.children()[0] is const_child else term.children()[0]
        if not z3.is_app_of(masked, z3.Z3_OP_BAND) or masked.num_args() != 2:
            return None
        mask_child = next((c for c in masked.children()
                           if z3.is_bv_value(c) and c.as_long() == M64_MASK), None)
        if mask_child is None:
            return None
        x = masked.children()[1] if masked.children()[0] is mask_child else masked.children()[0]
        poly = self.expand(x)
        slots = None if poly is None else self._lane_slots(poly)
        if slots is None:
            return None
        for slot in slots:
            interval = pinterval(slot) if slot else (0, 0)
            if interval is None or interval[0] < 0 or interval[1] > 32767:
                return None
        out = [{} for _ in range(16)]
        for dst_block, src_block in ((2, 1), (3, 0), (6, 5), (7, 4)):
            for lane in range(2):
                out[2 * dst_block + lane] = slots[2 * src_block + lane]
        return self._pack_lane_slots(out)

    def _lane_concat(self, term):
        """Concat(cd_a, cd_b) / Concat(0, cd_a, cd_b) as a lane atom."""
        children = term.children()
        if len(children) == 3 and z3.is_bv_value(children[0]) and children[0].as_long() == 0:
            children = children[1:]
        if len(children) != 2:
            return None
        offsets = []
        for child in children:
            if not (z3.is_const(child) and child.size() == 8
                    and child.decl().name().startswith('cd_')):
                return None
            try:
                offsets.append(int(child.decl().name()[3:]))
            except ValueError:
                return None
            self.byte_terms[offsets[-1]] = child
        offset = offsets[0]
        if offsets[1] != offset + 1:
            return None
        for base in LANE_BASES:
            if base <= offset < base + 2 * LANES_PER_ARRAY and (offset - base) % 2 == 0:
                return patom(('lane', offset))
        return None

    def _byte_sequence_concat(self, term):
        """Concat(cd_a, ..., cd_b) over whole lanes as lane atoms."""
        children = term.children()
        if len(children) < 4 or len(children) % 2:
            return None
        offsets = []
        for child in children:
            if not (z3.is_const(child) and child.size() == 8
                    and child.decl().name().startswith('cd_')):
                return None
            try:
                offsets.append(int(child.decl().name()[3:]))
            except ValueError:
                return None
            self.byte_terms[offsets[-1]] = child
        if offsets != list(range(offsets[0], offsets[0] + len(offsets))):
            return None
        lanes = []
        for i in range(0, len(offsets), 2):
            offset = offsets[i]
            if not any(base <= offset < base + 2 * LANES_PER_ARRAY
                       and (offset - base) % 2 == 0 for base in LANE_BASES):
                return None
            lanes.append(offset)
        out = {}
        for i, offset in enumerate(lanes):
            shift = 16 * (len(lanes) - 1 - i)
            out = padd(out, pscale(patom(('lane', offset)), 2 ** shift))
        return out

    def _lane_split(self, poly, lo, width):
        """Extract bits [lo+width-1:lo] of a polynomial, exactly.

        Split every coefficient by 2**lo: poly = 2**lo * Q + R with
        R's coefficients in [0, 2**lo).  If R provably lies in
        [0, 2**lo) and the analogous remainder of Q by 2**width lies
        in [0, 2**width), the extracted field is that remainder.
        This holds for any integer representative congruent to the
        term modulo 2**(lo+width).
        """
        def split(p, bits):
            quotient, remainder = {}, {}
            for monomial, coeff in p.items():
                q, r = divmod(coeff, 2 ** bits)
                if q:
                    quotient[monomial] = quotient.get(monomial, 0) + q
                if r:
                    remainder[monomial] = remainder.get(monomial, 0) + r
            return _clean(quotient), _clean(remainder)

        quotient, remainder = split(poly, lo)
        interval = pinterval(remainder)
        if interval is None or interval[0] < 0 or interval[1] >= 2 ** lo:
            return None
        _, field = split(quotient, width)
        interval = pinterval(field)
        if interval is None or interval[0] < 0 or interval[1] >= 2 ** width:
            return None
        return field

    def _indicator(self, cond):
        """Polynomial for [cond] as an idempotent atom, or None."""
        kind = cond.decl().kind()
        children = cond.children()
        if kind in (z3.Z3_OP_UGT, z3.Z3_OP_ULEQ) and z3.is_app_of(children[0], z3.Z3_OP_EXTRACT):
            extract = children[0]
            if extract.params()[1] == 0 and extract.arg(0).decl().kind() in (
                    z3.Z3_OP_BUREM, z3.Z3_OP_BUREM_I):
                children = [extract.arg(0), children[1]]
        if kind in (z3.Z3_OP_UGT, z3.Z3_OP_ULEQ) and z3.is_bv_value(children[1]):
            predicate = ('gt', children[0].get_id(), children[1].as_long())
            lhs_poly = self.expand(children[0])
            if lhs_poly is not None and len(lhs_poly) == 1:
                (monomial, coeff), = lhs_poly.items()
                if coeff == 1 and len(monomial) == 1 and monomial[0][0][0] == 'lane':
                    predicate = ('gt_lane', monomial[0][0][1], children[1].as_long())
            atom = patom(('ind', predicate))
            if kind == z3.Z3_OP_UGT:
                return atom
            return padd(pconst(1), pscale(atom, -1))
        if kind == z3.Z3_OP_ULT:
            return patom(('ind', ('lt', children[0].get_id(), children[1].get_id())))
        if kind == z3.Z3_OP_UGEQ:
            atom = patom(('ind', ('lt', children[0].get_id(), children[1].get_id())))
            return padd(pconst(1), pscale(atom, -1))
        if kind == z3.Z3_OP_NOT:
            inner = self._indicator(children[0])
            return None if inner is None else padd(pconst(1), pscale(inner, -1))
        return None


# ---------------------------------------------------------------------- proof

class NormProof:
    def __init__(self, reference, candidate):
        self.reference = reference
        self.candidate = candidate
        self.evaluator = Evaluator(self)
        self.pending_bits = {}   # key -> spec, proved per candidate group
        self.proven_bits = set()
        self.y_definitions = {}  # Y atom -> definition polynomial
        self.ref_by_key = {}     # lane key -> reference summand polynomial
        self.ref_diff = {}       # (s_offset, h_offset) -> (m_term, c_atom, f_atom)
        self.packed_memo = {}

    # -- bounded queries -------------------------------------------------
    @staticmethod
    def _unsat(facts, negated):
        solver = z3.SolverFor('QF_BV')
        solver.set(timeout=QUERY_TIMEOUT_MS, rlimit=QUERY_RLIMIT)
        solver.add(*facts, negated)
        return solver.check() == z3.unsat

    def _lane_bounds_facts(self, offsets):
        facts = []
        for offset in offsets:
            term = self.evaluator.lane_term(offset)
            if term is None:
                return None
            facts.append(z3.ULE(term, z3.BitVecVal(LANE_MAX, 256)))
        return facts

    @staticmethod
    def _word_offsets(offset):
        for base in LANE_BASES:
            if base <= offset < base + 2 * LANES_PER_ARRAY:
                start = base + ((offset - base) // 32) * 32
                return [start + 2 * k for k in range(16)]
        return []

    # -- slot forms --------------------------------------------------------
    def _register_bit(self, spec):
        self.pending_bits[spec] = spec

    def _y_atom(self, key, definition):
        atom = ('Y', key)
        if atom in self.y_definitions and self.y_definitions[atom] != definition:
            return None
        self.y_definitions[atom] = definition
        return patom(atom)

    def _slot_form(self, slot):
        """Normalise one 32-bit slot polynomial.

        Returns a polynomial over a single Y atom (or a constant):
        either Y itself or 12288 - Y, where Y is the biased lane.
        Packed reduce bits appearing in the slot are registered for
        the per-group bounded query; the normalisation is only used
        after that query proves them.
        """
        const = slot.get((), 0)
        terms = {m: c for m, c in slot.items() if m}
        if not terms:
            return pconst(const) if 0 <= const < 2 ** 32 else None
        # Already a Y atom, optionally complemented.
        if len(terms) == 1:
            (monomial, coeff), = terms.items()
            if len(monomial) == 1 and monomial[0][0][0] == 'Y' and coeff in (1, -1):
                return slot
            return None
        lanes = {}
        bits = []
        for monomial, coeff in terms.items():
            if len(monomial) != 1 or monomial[0][1] != 1:
                return None
            atom = monomial[0][0]
            if atom[0] == 'lane':
                lanes[atom[1]] = coeff
            elif atom[0] == 'bit':
                bits.append((atom[1], coeff))
            else:
                return None
        # s2 slot: x + 6144 - 12289*bit, or its complement.
        if len(lanes) == 1 and len(bits) == 1:
            (offset, lane_coeff), = lanes.items()
            bit_id, bit_coeff = bits[0]
            if not (LANE_BASES[1] <= offset < LANE_BASES[1] + 2 * LANES_PER_ARRAY):
                return None
            x_term = self.evaluator.lane_term(offset)
            if x_term is None:
                return None
            c_atom = ('ind', ('gt_lane', offset, HALF))
            definition = padd(patom(('lane', offset)),
                              padd(pconst(HALF), pscale(patom(c_atom), -Q)))
            y = self._y_atom(('s2', offset), definition)
            if y is None:
                return None
            if lane_coeff == 1 and const == HALF and bit_coeff == -Q:
                self._register_bit(('s2', bit_id, offset))
                return y
            if lane_coeff == -1 and const == HALF and bit_coeff == Q:
                self._register_bit(('s2', bit_id, offset))
                return padd(pconst(LANE_MAX), pscale(y, -1))
            # Biased variant: x + 26623 - 12289*bit == Y + BIAS_K, and
            # its complement 26623 - x + 12289*bit == (12288-Y) + BIAS_K.
            if lane_coeff == 1 and const == HALF + BIAS_K and bit_coeff == -Q:
                self._register_bit(('s2', bit_id, offset))
                return padd(y, pconst(BIAS_K))
            if lane_coeff == -1 and const == HALF + BIAS_K and bit_coeff == Q:
                self._register_bit(('s2', bit_id, offset))
                return padd(pconst(LANE_MAX + BIAS_K), pscale(y, -1))
            return None
        # Difference slot: 18433 + h - s - 12289*(u+v), or complement.
        if len(lanes) == 2 and len(bits) == 2:
            s_offsets = [o for o in lanes if LANE_BASES[0] <= o < LANE_BASES[0] + 2 * LANES_PER_ARRAY]
            h_offsets = [o for o in lanes if LANE_BASES[2] <= o < LANE_BASES[2] + 2 * LANES_PER_ARRAY]
            if len(s_offsets) != 1 or len(h_offsets) != 1:
                return None
            s_offset, h_offset = s_offsets[0], h_offsets[0]
            info = self.ref_diff.get((s_offset, h_offset))
            if info is None:
                return None
            _, c_atom, f_atom = info
            definition = padd(patom(('lane', h_offset)),
                              padd(pscale(patom(('lane', s_offset)), -1),
                                   padd(pconst(HALF),
                                        padd(pscale(patom(f_atom), Q),
                                             pscale(patom(c_atom), -Q)))))
            y = self._y_atom(('diff', s_offset, h_offset), definition)
            if y is None:
                return None
            bit_ids = tuple(sorted(bit_id for bit_id, _ in bits))
            if (lanes[h_offset] == 1 and lanes[s_offset] == -1 and const == HALF + Q
                    and all(coeff == -Q for _, coeff in bits)):
                self._register_bit(('diff', bit_ids, s_offset, h_offset))
                return y
            if (lanes[h_offset] == -1 and lanes[s_offset] == 1 and const == -HALF - 1
                    and all(coeff == Q for _, coeff in bits)):
                self._register_bit(('diff', bit_ids, s_offset, h_offset))
                return padd(pconst(LANE_MAX), pscale(y, -1))
            # Biased variant: 38912 + h - s - 12289*(u+v) == Y + BIAS_K,
            # complement 14334 - h + s + 12289*(u+v) == (12288-Y) + BIAS_K.
            if (lanes[h_offset] == 1 and lanes[s_offset] == -1
                    and const == HALF + Q + BIAS_K
                    and all(coeff == -Q for _, coeff in bits)):
                self._register_bit(('diff', bit_ids, s_offset, h_offset))
                return padd(y, pconst(BIAS_K))
            if (lanes[h_offset] == -1 and lanes[s_offset] == 1
                    and const == -HALF - 1 + BIAS_K
                    and all(coeff == Q for _, coeff in bits)):
                self._register_bit(('diff', bit_ids, s_offset, h_offset))
                return padd(pconst(LANE_MAX + BIAS_K), pscale(y, -1))
            return None
        return None

    @staticmethod
    def _decompose_slots(poly, width=32, count=8, signed_const=False):
        """Split a packed polynomial into slot polynomials.

        Sound when every slot polynomial provably lies in
        [0, 2**width): the packed value is then the sum of its slots
        shifted by width bits, with no inter-slot carries.  Callers
        check the slot ranges (directly, or via _slot_form).
        """
        slots = [dict() for _ in range(count)]
        if signed_const:
            # Balanced constant digits: a whole-word complement such as
            # 12288*ONE - x (x a difference word with lane constant
            # 18433) has lane constant -6145, whose unsigned digits are
            # borrow digits 59391/59390.  Balanced digits recover the
            # exact lane constants; their sum is congruent to the
            # polynomial constant modulo 2**(width*count), which is the
            # evaluator's congruence invariant.  Callers still check
            # every normalised slot lies in range, so the reconstructed
            # packed value (in [0, 2**(width*count))) equals the term.
            base = 2 ** width
            const = poly.get((), 0)
            for i in range(count):
                digit = ((const + base // 2) % base) - base // 2
                if digit:
                    slots[i][()] = digit
                const = (const - digit) // base
            if const not in (-1, 0):
                return None
        else:
            const = poly.get((), 0) % 2 ** (width * count)
            for i in range(count):
                digit = (const >> (width * i)) & (2 ** width - 1)
                if digit:
                    slots[i][()] = digit
        for monomial, coeff in poly.items():
            if not monomial:
                continue
            placed = False
            for i in range(count - 1, -1, -1):
                if coeff % 2 ** (width * i):
                    continue
                quotient = coeff // 2 ** (width * i)
                if abs(quotient) <= 200_000:
                    slots[i][monomial] = slots[i].get(monomial, 0) + quotient
                    placed = True
                    break
            if not placed:
                return None
        return [_clean(slot) for slot in slots]

    def _slot32_form(self, slot):
        """Normalise a 32-bit slot polynomial.

        Either a single biased lane Y / complement (via _slot_form), or
        a pair of 16-bit lanes each normalising to Y / complement /
        constant in [0, 65536), reconstructed as low + (high << 16).
        The pair form arises when a whole-word permutation is extracted
        in 32-bit fields before its 16-bit lanes are separated.
        Fail-closed otherwise; reduce bits register as in _slot_form.
        """
        single = self._slot_form(slot)
        if single is not None:
            interval = pinterval(single)
            if interval is not None and 0 <= interval[0] and interval[1] < 2 ** 32:
                return single
            return None
        for signed_const in (False, True):
            lanes = self._decompose_slots(
                slot, width=16, count=2, signed_const=signed_const)
            if lanes is None:
                continue
            out = {}
            for i, lane in enumerate(lanes):
                if not lane:
                    continue
                normalised = self._slot_form(lane)
                if normalised is None:
                    break
                interval = pinterval(normalised)
                if interval is None or interval[0] < 0 or interval[1] >= 2 ** 16:
                    break
                out = padd(out, pscale(normalised, 2 ** (16 * i)))
            else:
                return out
        return None

    def packed_slot(self, term, index):
        """Extract(32*index+31, 32*index, term) as a Y polynomial.

        The packed term's polynomial decomposes into slot polynomials,
        each normalising to a biased lane Y in [0, 12288] (or a
        constant in range), so the term equals the sum of its slots
        shifted by 32 bits and the extracted field is that slot.
        """
        key = term.get_id()
        if key not in self.packed_memo:
            self.packed_memo[key] = None
            poly = self.evaluator.expand(term)
            slots = None if poly is None else self._decompose_slots(poly)
            normalised = None
            if slots is not None:
                normalised = [self._slot32_form(slot) for slot in slots]
                if any(slot is None for slot in normalised):
                    normalised = None
            self.packed_memo[key] = normalised
        normalised = self.packed_memo[key]
        return None if normalised is None else normalised[index]

    def _prove_pending_bits(self):
        """Prove registered reduce-bit relations in one bounded query.

        s2 bit: [x > 6144].  Difference bits: [h + 6144 >= s] and
        [h > s + 6144] in some order (both orientations are tried;
        the pair is what the slot algebra needs, since for
        d = h - s in [-12288, 12288] their sum is 1 - [h < s] +
        [(h - s) mod 12289 > 6144], checked by the interval cases
        d < -6144, -6144 <= d < 0, 0 <= d <= 6144, d > 6144).
        """
        pending = [spec for spec in self.pending_bits if spec not in self.proven_bits]
        if not pending:
            return True
        offsets = set()
        for spec in pending:
            if spec[0] == 's2':
                offsets.update(self._word_offsets(spec[2]))
            else:
                offsets.update(self._word_offsets(spec[2]))
                offsets.update(self._word_offsets(spec[3]))
        facts = self._lane_bounds_facts(sorted(offsets))
        if facts is None:
            return False
        one, zero = z3.BitVecVal(1, 1), z3.BitVecVal(0, 1)
        negated = []
        for spec in pending:
            if spec[0] == 's2':
                bit = self.evaluator.bit_terms.get(spec[1])
                x_term = self.evaluator.lane_term(spec[2])
                if bit is None or x_term is None:
                    return False
                expected = z3.If(z3.UGT(x_term, z3.BitVecVal(HALF, 256)), one, zero)
                negated.append(bit != expected)
            else:
                bit_ids, s_offset, h_offset = spec[1], spec[2], spec[3]
                bits = [self.evaluator.bit_terms.get(bit_id) for bit_id in bit_ids]
                h_term = self.evaluator.lane_term(h_offset)
                s_term = self.evaluator.lane_term(s_offset)
                if any(bit is None for bit in bits) or h_term is None or s_term is None:
                    return False
                expected = [
                    z3.If(z3.UGE(h_term + z3.BitVecVal(HALF, 256), s_term), one, zero),
                    z3.If(z3.UGT(h_term, s_term + z3.BitVecVal(HALF, 256)), one, zero),
                ]
                # The two reduce bits are an unordered pair in the
                # slot polynomial; prove they match the two expected
                # indicators in one of the two orders.
                negated.append(z3.And(
                    z3.Or(bits[0] != expected[0], bits[1] != expected[1]),
                    z3.Or(bits[0] != expected[1], bits[1] != expected[0])))
        if self._unsat(facts, z3.Or(negated)):
            self.proven_bits.update(pending)
            return True
        return False

    # -- reference summands --------------------------------------------------
    def _parse_reference(self, total):
        summands = _flatten_add(total)
        if summands is None:
            return False
        for summand in summands:
            poly = self.evaluator.expand(summand)
            if poly is None:
                return False
            lanes = {atom[1] for monomial in poly for atom, _ in monomial if atom[0] == 'lane'}
            urems = {atom for monomial in poly for atom, _ in monomial if atom[0] == 'urem'}
            if len(lanes) == 1 and not urems:
                offset = lanes.pop()
                if not (LANE_BASES[1] <= offset < LANE_BASES[1] + 2 * LANES_PER_ARRAY):
                    return False
                key = ('s2', offset)
                if key in self.ref_by_key:
                    return False
                self.ref_by_key[key] = poly
            elif len(urems) == 1 and not lanes:
                atom = urems.pop()
                if atom[2] != Q:
                    return False
                m_term = self.evaluator.urem_terms.get(atom[1])
                if m_term is None:
                    return False
                arg_poly = self.evaluator.expand(m_term.arg(0))
                if arg_poly is None:
                    return False
                # arg == h - s + 12289 for one hashed and one s1 lane.
                arg_lanes = {}
                for monomial, coeff in arg_poly.items():
                    if not monomial:
                        if coeff != Q:
                            return False
                    elif len(monomial) == 1 and monomial[0][0][0] == 'lane':
                        arg_lanes[monomial[0][0][1]] = coeff
                    else:
                        return False
                s_offsets = [o for o, c in arg_lanes.items()
                             if c == -1 and LANE_BASES[0] <= o < LANE_BASES[0] + 2 * LANES_PER_ARRAY]
                h_offsets = [o for o, c in arg_lanes.items()
                             if c == 1 and LANE_BASES[2] <= o < LANE_BASES[2] + 2 * LANES_PER_ARRAY]
                if len(arg_lanes) != 2 or len(s_offsets) != 1 or len(h_offsets) != 1:
                    return False
                s_offset, h_offset = s_offsets[0], h_offsets[0]
                h_term = self.evaluator.lane_term(h_offset)
                s_term = self.evaluator.lane_term(s_offset)
                if h_term is None or s_term is None:
                    return False
                f_atom = ('ind', ('lt', h_term.get_id(), s_term.get_id()))
                c_atom = ('ind', ('gt', m_term.get_id(), HALF))
                # (h - s + 12289) mod 12289 == h - s + 12289*[h < s]
                # for canonical lanes, by the two cases on h < s.
                m_definition = padd(patom(('lane', h_offset)),
                                    padd(pscale(patom(('lane', s_offset)), -1),
                                         pscale(patom(f_atom), Q)))
                poly = psubstitute(poly, atom, m_definition)
                if poly is None:
                    return False
                key = ('diff', s_offset, h_offset)
                if key in self.ref_by_key:
                    return False
                self.ref_by_key[key] = poly
                self.ref_diff[(s_offset, h_offset)] = (m_term, c_atom, f_atom)
            else:
                return False
        return len(self.ref_by_key) == 2 * LANES_PER_ARRAY

    # -- candidate groups ------------------------------------------------------
    def _candidate_group(self, summand):
        """Middle coefficient polynomial and lane keys for one group.

        A summand extracts the middle coefficient of one packed
        product (eight lanes) or of a sum of two to four packed
        products (the shared-reversal shape: even and odd lanes of a
        16-lane word under one extraction).  Every factor slot lies
        in [0, 12288] (checked in _group_with_packed), so each
        product's coefficient at any 32-bit position is at most
        8 * 12288**2 and a sum of at most four products has position-6
        coefficient below 4 * 7 * 12288**2 < 2**32 (see
        MAX_PRODUCTS_PER_SUMMAND).  No coefficient therefore carries
        into the extracted field, and the
        extracted field is exactly the sum of the products' middle
        coefficients, each recognised separately below.
        """
        products = _convolution_products(summand)
        if products is None:
            return None
        middle, keys, biases = {}, [], []
        for product in products:
            result = None
            for packed, complement in (product, product[::-1]):
                result = self._group_with_packed(packed, complement)
                if result is not None:
                    break
            if result is None:
                return None
            middle = padd(middle, result[0])
            keys.extend(result[1])
            biases.append(result[2])
        if any(bias != biases[0] for bias in biases):
            return None
        if biases[0]:
            # Biased extraction, exactly two products (even+odd) under
            # one shr(224).  Each factor lane is Y+K or (12288-Y)+K with
            # K = 20479, so a lane product lies in
            # [20479*32767, 26623**2] = [671035393, 708784129] and the
            # middle coefficient sum of the two products lies in
            # [16*671035393, 16*708784129] = [10736566288, 11340546064],
            # strictly between 2*2**32 and 3*2**32: the extracted field
            # wraps by exactly 2*2**32.  The carry into the field is
            # constantly 2: the position-6 coefficient of one product is
            # sum_i f(a_i, a_{i+1}) with f(a, b) = (a+K)(12288-b+K) and
            # a_i in [0, 12288]; the identity
            #   f(a, b) = K**2 + K*(a-b+12288) + a*(12288-b)
            # gives f >= K**2 + K*(a-b+12288), telescoping to
            # c6 >= 7*K**2 + 73728*K = 4445601799, and
            # f(a, b) <= 32767**2 - 32767*(12288-a+b) + (12288-a)*b
            # with (12288-a)*b <= 12288**2 gives
            # c6 <= 7*32767**2 - 73728*32767 + 7*12288**2 = 6156853255,
            # so the two-product c6 sum lies in [8891203598, 12313706510],
            # and lower positions contribute < 3 in total (position 5
            # sum <= 12*32767**2 < 3*2**32, lower positions a factor
            # 2**-32 each), hence floor((c6_sum + lower) / 2**32) == 2.
            # The extracted field is therefore exactly
            # middle + 2 - 2*2**32.  Any other product count with the
            # biased shape fails closed.
            if biases[0] != BIAS_K or len(products) != 2:
                return None
            middle = padd(middle, pconst(2 - 2 * 2 ** 32))
        return middle, keys

    def _group_with_packed(self, packed, complement):
        packed_poly = self.evaluator.expand(packed)
        if packed_poly is None:
            return None
        slots = self._decompose_slots(packed_poly)
        if slots is None:
            return None
        y_polys = [self._slot_form(slot) for slot in slots]
        if any(y is None for y in y_polys):
            return None
        # Slots are biased lanes Y, except possibly a constant slot
        # (the shifted even-lane groups carry a constant 6144 slot).
        keys = []
        bias = None
        for y in y_polys:
            atoms = [atom for monomial in y for atom, _ in monomial if atom[0] == 'Y']
            if atoms:
                if len(atoms) != 1:
                    return None
                slot_bias = y.get((), 0)
                if y != padd(patom(atoms[0]), pconst(slot_bias)):
                    return None
                if slot_bias not in (0, BIAS_K):
                    return None
                if bias is None:
                    bias = slot_bias
                elif bias != slot_bias:
                    return None
                keys.append(atoms[0][1])
            elif set(y) - {()} or not (0 <= y.get((), 0) <= LANE_MAX):
                return None
        if bias is None:
            return None
        if bias and len(keys) != 8:
            # The constant-carry bound needs all eight lanes biased;
            # a constant slot in a biased group fails closed.
            return None
        complement_poly = self.evaluator.expand(complement)
        if complement_poly is None:
            return None
        complement_slots = self._decompose_slots(complement_poly)
        if complement_slots is None:
            return None
        normalised = [self._slot_form(slot) for slot in complement_slots]
        if any(slot is None for slot in normalised):
            return None
        # Complement slot i must be 12288 - packed slot 7-i; each
        # slot lies in [0, 12288], so every convolution coefficient
        # of the packed product is at most 8 * 12288**2 < 2**32 and
        # the extracted middle coefficient is exactly the sum over i
        # of packed slot i times complement slot 7-i.
        for i, slot in enumerate(normalised):
            expected = padd(pconst(LANE_MAX + 2 * bias), pscale(y_polys[7 - i], -1))
            if slot != expected:
                return None
        if not self._prove_pending_bits():
            return None
        middle = {}
        for i, y in enumerate(y_polys):
            term = pmul(y, normalised[7 - i])
            if term is None:
                return None
            middle = padd(middle, term)
        return middle, keys, bias

    # -- main ------------------------------------------------------------------
    def prove(self):
        ref_word = _return_word(self.reference)
        cand_word = _return_word(self.candidate)
        if ref_word is None or cand_word is None:
            return False
        self.evaluator._collect_bytes(ref_word)
        self.evaluator._collect_bytes(cand_word)
        ref_pair = _flag_pair(ref_word)
        cand_pair = _flag_pair(cand_word)
        if ref_pair is None or cand_pair is None:
            return False
        ref_range = _range_gate(ref_word)
        if ref_range is None:
            return False
        ref_norm = ref_pair[0] if ref_pair[1].eq(ref_range) else ref_pair[1]
        ref_threshold = _threshold(ref_norm)
        if ref_threshold is None:
            return False
        ref_total, ref_bound, ref_is_upper = ref_threshold
        if not ref_is_upper:
            return False
        ordered = _range_candidates(cand_word, ref_range)
        orientations = [(flag, cand_pair[1] if flag.eq(cand_pair[0]) else cand_pair[0])
                        for flag in ordered]
        for cand_range, cand_norm in orientations:
            cand_threshold = _threshold(cand_norm)
            if cand_threshold is None:
                continue
            cand_total, cand_bound, cand_is_upper = cand_threshold
            if cand_is_upper:
                continue
            if not self._unsat([], cand_range != ref_range):
                continue
            # Range flag identified by proof; the other flag is the
            # norm flag.  Do not spend a second query on the swap.
            # Norm flags agree under range-good iff the totals sum to
            # bound + threshold; the identity below proves the sum.
            constant = ref_bound + cand_bound
            return self._prove_totals(ref_total, cand_total, ref_range, constant)
        return False

    def _prove_totals(self, ref_total, cand_total, ref_range, constant):
        # Fail fast on non-convolution candidates (the scalar family
        # is handled by range factoring plus the existing decision).
        summands = _flatten_add(cand_total)
        if summands is None or any(_convolution_products(s) is None for s in summands):
            return False
        # Lane canonicity under the path conditions and range-good.
        offsets = [base + 2 * k for base in LANE_BASES for k in range(LANES_PER_ARRAY)]
        facts = list(self.reference.path) + list(self.candidate.path)
        facts.append(ref_range == z3.BitVecVal(2 ** 256 - 2, 256))
        bad = []
        for offset in offsets:
            term = self.evaluator.lane_term(offset)
            if term is None:
                return False
            bad.append(z3.UGT(term, z3.BitVecVal(LANE_MAX, 256)))
        if not self._unsat(facts, z3.Or(bad)):
            return False
        if not self._parse_reference(ref_total):
            return False
        seen_keys = set()
        identity = pconst(-constant)
        for summand in summands:
            group = self._candidate_group(summand)
            if group is None:
                return False
            middle, keys = group
            # Expand Y atoms to their biased-lane definitions.
            expanded = middle
            for atom, definition in list(self.y_definitions.items()):
                if any(atom in dict(monomial) for monomial in expanded):
                    expanded = psubstitute(expanded, atom, definition)
                    if expanded is None:
                        return False
            identity = padd(identity, expanded)
            for key in keys:
                if key in seen_keys or key not in self.ref_by_key:
                    return False
                seen_keys.add(key)
                identity = padd(identity, self.ref_by_key[key])
        return seen_keys == set(self.ref_by_key) and not identity


def _return_word(outcome):
    chunks = S.chunk_terms(outcome.ret)
    if len(chunks) != 1 or chunks[0][0] != 256:
        return None
    return chunks[0][1]


def _threshold(flag):
    """Threshold flag as (total, bound, is_upper), or None.

    The flag word is -2 when the threshold condition holds and -1
    otherwise.  is_upper means the condition is total <= bound;
    otherwise it is total >= bound.  Both orientations of the
    comparison and of the If branches are accepted (the simplifier
    rewrites e.g. total > bound - 1 to If(total <= bound - 1, -1, -2));
    the returned bound is adjusted by one where the strictness
    requires it, so the stated condition is exact.
    """
    if not z3.is_app_of(flag, z3.Z3_OP_ITE):
        return None
    cond, then_word, else_word = flag.children()
    if not (z3.is_bv_value(then_word) and z3.is_bv_value(else_word)):
        return None
    then_v, else_v = then_word.as_long(), else_word.as_long()
    if (then_v, else_v) == (2 ** 256 - 2, 2 ** 256 - 1):
        negated = False
    elif (then_v, else_v) == (2 ** 256 - 1, 2 ** 256 - 2):
        negated = True
    else:
        return None
    kind = cond.decl().kind()
    if kind not in (z3.Z3_OP_ULEQ, z3.Z3_OP_UGT) or cond.num_args() != 2:
        return None
    # Normalise to "condition is left <= right" (possibly negated):
    # left > right is the negation of left <= right.
    if kind == z3.Z3_OP_UGT:
        negated = not negated
    left, right = cond.children()
    if z3.is_bv_value(right) and not z3.is_bv_value(left):
        # total <= bound, or its negation total >= bound + 1.
        if negated:
            return left, right.as_long() + 1, False
        return left, right.as_long(), True
    if z3.is_bv_value(left) and not z3.is_bv_value(right):
        # bound <= total, or its negation total <= bound - 1.
        if negated:
            return right, left.as_long() - 1, True
        return right, left.as_long(), False
    return None


def _flatten_add(term):
    if z3.is_app_of(term, z3.Z3_OP_BADD):
        out = []
        for child in term.children():
            flat = _flatten_add(child)
            if flat is None:
                return None
            out.extend(flat)
        return out
    return [term]


# A summand may sum at most this many packed products under one
# extraction.  The coefficient at 32-bit position k of one packed
# product has at most min(k+1, 15-k, 8) terms, each at most
# 12288**2; in particular the position-6 coefficient (the only one
# that can carry into the extracted position-7 field, lower positions
# contributing a factor 2**-32 each) has at most 7 terms.  Four
# products therefore carry at most
#   sum_{k<7} 4*(k+1)*12288**2 * 2**(32*k)  <  2**224
# into the extracted field (the k=6 term alone is
# 4*7*12288**2 = 4227858432 < 2**32), so the extracted field is
# exactly the sum of the middle coefficients.  Five products could
# carry (5*7*12288**2 >= 2**32) and are rejected.
MAX_PRODUCTS_PER_SUMMAND = 4


def _convolution_products(summand):
    """Concat(0, Extract(255, 224, F1*G1 + ... + Fk*Gk)) -> [(F, G)], or None.

    k is 1 for the original per-half shape and 2 for the
    shared-reversal shape (even and odd lanes summed before the
    single extraction); k above MAX_PRODUCTS_PER_SUMMAND is
    rejected because the no-carry coefficient bound would fail.
    Any non-product addend is rejected.
    """
    term = summand
    if z3.is_app_of(term, z3.Z3_OP_CONCAT):
        children = term.children()
        if len(children) != 2 or not z3.is_bv_value(children[0]) or children[0].as_long() != 0:
            return None
        term = children[1]
    elif z3.is_app_of(term, z3.Z3_OP_ZERO_EXT):
        term = term.arg(0)
    if not z3.is_app_of(term, z3.Z3_OP_EXTRACT) or term.params() != [255, 224]:
        return None
    body = term.arg(0)
    addends = _flatten_add(body)
    if not 1 <= len(addends) <= MAX_PRODUCTS_PER_SUMMAND:
        return None
    products = []
    for addend in addends:
        if not z3.is_app_of(addend, z3.Z3_OP_BMUL) or addend.num_args() != 2:
            return None
        products.append(tuple(addend.children()))
    return products


def prove_norm_identity(reference, candidate):
    """True only on a complete proof that the return words agree.

    Both programs must have the single-successful-path flag shape;
    the caller gates on target and path counts exactly as for range
    factoring.  Any failure returns False.
    """
    try:
        return NormProof(reference, candidate).prove()
    except Exception:
        return False
