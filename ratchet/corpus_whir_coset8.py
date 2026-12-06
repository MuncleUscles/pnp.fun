"""Corpus generator and independent Python model for `whir-johnson128-coset8-evm`.

(The module keeps its Wave 4.1 stub name; the target was scoped down from a 16-point
coset to k = 3, an 8-point coset, so that genuine optimizations stay provable.)

Inputs only: the checker compares reference and candidate on these vectors and
cross-checks revm; the model never decides equivalence.

foldCoset8(bytes32 transcript, bytes32 root, uint256[8] coset, uint256 sumcheckClaim)
returns (bytes32 nextState, uint256 folded, bool ok) over packed KoalaBear^5
(limb i at bits [32i, 32i + 32), top 96 bits zero, every limb < p).
"""
from .evm_corpora import KOALA_P, encode, ints, malformed, stream, word  # noqa: F401
from .keccak_ref import keccak256

COSET = 8
ROUNDS = 3
CALLDATA_SIZE = 4 + 32 * (2 + COSET + 1)


def pack(limbs):
    assert len(limbs) == 5 and all(0 <= x < (1 << 32) for x in limbs)
    return sum(x << (32 * i) for i, x in enumerate(limbs))


def unpack(w, p=KOALA_P):
    """The 5 limbs of a canonical packed word, else None."""
    if w >> 160:
        return None
    limbs = [(w >> (32 * i)) & 0xffffffff for i in range(5)]
    return limbs if all(x < p for x in limbs) else None


def ext5_mul(a, b, p=KOALA_P):
    """a * b in F_p[X] / (X^5 + X^2 - 1), reducing each degree d >= 5 term via X^d = X^(d-5) - X^(d-3)."""
    t = [0] * 9
    for i, x in enumerate(a):
        for j, y in enumerate(b):
            t[i + j] += x * y
    for d in range(8, 4, -1):
        t[d - 5] += t[d]
        t[d - 3] -= t[d]
        t[d] = 0
    return [x % p for x in t[:5]]


def challenges(transcript, root, p=KOALA_P):
    state = keccak256(transcript + root)
    alphas = []
    for r in range(ROUNDS):
        state = keccak256(state + word(r))
        h = int.from_bytes(state, 'big')
        alphas.append([((h >> (48 * k)) % (1 << 48)) % p for k in range(5)])
    return state, alphas


def whir_coset8(transcript, root, coset, claim, p=KOALA_P):
    """None when the call must revert, else (nextState bytes, folded word, ok)."""
    elems = [unpack(w) for w in coset]
    target = unpack(claim)
    if target is None or any(e is None for e in elems):
        return None
    total = [sum(e[k] for e in elems) % p for k in range(5)]
    ok = total == target
    state, alphas = challenges(transcript, root)
    layer = elems
    for alpha in alphas:
        nxt = []
        for e0, e1 in zip(layer[0::2], layer[1::2]):
            prod = ext5_mul(alpha, [(y - x) % p for x, y in zip(e0, e1)])
            nxt.append([(x + y) % p for x, y in zip(e0, prod)])
        layer = nxt
    folded = pack(layer[0])
    return keccak256(state + word(folded)), folded, ok


def expected_return(result):
    """ABI return data of a successful call."""
    state, folded, ok = result
    return state + word(folded) + word(int(ok))


def _limbs(label, k, count):
    return [x % KOALA_P for x in ints(label, k, count, 1 << 62)]


def corpus_whir_coset8(target):
    sel, p = target['selector'], KOALA_P
    label = target['id'] + '/corpus'
    head = lambda k: [stream(label + '/transcript', k, 32), stream(label + '/root', k, 32)]

    def elems(k):
        return [_limbs(label + '/coset', k, 5 * COSET)[5 * i: 5 * i + 5] for i in range(COSET)]

    def claim_of(es):
        return [sum(e[j] for e in es) % p for j in range(5)]

    def call(k, es, claim):
        return encode(sel, head(k) + [pack(e) for e in es] + [pack(claim)])

    worst = [[p - 1] * 5 for _ in range(COSET)]
    valid = [call(0, worst, [p - 1] * 5),                 # every limb p - 1 (ok = false)
             call(1, worst, claim_of(worst))]             # every coset limb p - 1, consistent claim (ok = true)
    for k in (2, 3):
        es = elems(k)
        valid.append(call(k, es, claim_of(es)))           # ok = true
    es = elems(4)
    bad = claim_of(es)
    bad[2] = (bad[2] + 1) % p
    valid.append(call(4, es, bad))                        # ok = false (one limb off)
    valid.append(call(5, [[0] * 5] * COSET, [0] * 5))     # zero element everywhere (ok = true)

    behavior = []
    base = elems(10)
    words = [pack(e) for e in base] + [pack(claim_of(base))]

    def edited(k, index, value):
        w = list(words)
        w[index] = value
        return encode(sel, head(k) + w)

    behavior.append(edited(10, 0, pack([p] + base[0][1:])))                   # limb == p (coset[0], limb 0)
    behavior.append(edited(11, 3, pack(base[3][:3] + [p + 1] + base[3][4:])))  # limb p + 1 (coset[3], limb 3)
    behavior.append(edited(12, 7, pack(base[7][:4] + [(1 << 32) - 1])))        # limb 2^32 - 1 (coset[7], limb 4)
    behavior.append(edited(13, 8, pack(claim_of(base)[:1] + [p] + claim_of(base)[2:])))   # claim limb == p
    behavior.append(edited(14, 5, words[5] | (1 << 160)))                      # coset[5] bit 160 set
    behavior.append(edited(15, 8, words[8] | (1 << 255)))                      # claim bit 255 set
    behavior.append(encode(sel, head(16) + [(1 << 256) - 1] * (COSET + 1)))    # all-ones words
    behavior += malformed(valid[2], CALLDATA_SIZE)
    return valid, behavior


def decode_call(calldata):
    """(transcript, root, coset words, claim word) of a well-formed call."""
    body = calldata[4:4 + 32 * (COSET + 3)]
    w = [int.from_bytes(body[32 * i: 32 * i + 32], 'big') for i in range(COSET + 3)]
    return body[:32], body[32:64], w[2:2 + COSET], w[2 + COSET]


GENERATORS = {'whir-coset8-v1': corpus_whir_coset8}
