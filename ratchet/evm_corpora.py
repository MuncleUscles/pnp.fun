"""Deterministic corpora and independent Python models for the launch EVM targets.

Corpus vectors are inputs only: the checker compares reference and candidate on
them (and cross-checks revm), so the models here never decide equivalence. They
make sure the "valid" vectors exercise accepting executions, and the tests use
them to check each Reference.sol against an independent implementation.
"""
import hashlib

from .keccak_ref import keccak256

# ----------------------------------------------------------------------------- shared


def stream(label, k, n):
    seed = hashlib.sha256(label.encode() + b'/' + k.to_bytes(4, 'big')).digest()
    out = b''
    i = 0
    while len(out) < n:
        out += hashlib.sha256(seed + i.to_bytes(4, 'big')).digest()
        i += 1
    return out[:n]


def ints(label, k, count, modulus):
    raw = stream(label, k, 8 * count)
    return [int.from_bytes(raw[8 * i: 8 * i + 8], 'big') % modulus for i in range(count)]


def word(x):
    return x.to_bytes(32, 'big')


def encode(selector, values):
    return bytes.fromhex(selector) + b''.join(v if isinstance(v, bytes) else word(v) for v in values)


def malformed(valid, size):
    """Short, trailing, selector-only, empty and wrong-selector calldata."""
    return [valid[:size - 1], valid + b'\x00' * 32, valid[:4], b'', b'\x12\x34\x56\x78' + valid[4:]]


# ----------------------------------------------------------------------------- FALCON / ETHFALCON n = 64

FALCON_Q = 12289
FALCON_N = 64
FALCON_BOUND = 34034726 * FALCON_N // 512


def falcon_zetas(n=FALCON_N, q=FALCON_Q):
    g = next(g for g in range(2, q) if all(pow(g, (q - 1) // f, q) != 1 for f in (2, 3)))
    psi = pow(g, (q - 1) // (2 * n), q)
    logn = n.bit_length() - 1
    return [pow(psi, int(format(k, '0%db' % logn)[::-1], 2), q) for k in range(n)]


def falcon_ntt(a, zetas, q=FALCON_Q):
    a, n, k, length = list(a), len(a), 1, len(a) // 2
    while length:
        for start in range(0, n, 2 * length):
            z = zetas[k]
            k += 1
            for j in range(start, start + length):
                t = z * a[j + length] % q
                a[j + length] = (a[j] - t) % q
                a[j] = (a[j] + t) % q
        length >>= 1
    return a


def negacyclic(x, y, q=FALCON_Q):
    n = len(x)
    r = [0] * n
    for i in range(n):
        for j in range(n):
            if i + j < n:
                r[i + j] += x[i] * y[j]
            else:
                r[i + j - n] -= x[i] * y[j]
    return [v % q for v in r]


def falcon_verify(s1, s2, c, h_ntt):
    """None (revert) on a non-canonical input, else the bool result."""
    q = FALCON_Q
    if any(v >= q for v in s1 + s2 + c + h_ntt):
        return None
    z = falcon_zetas(len(s1))
    a = falcon_ntt([(x - y) % q for x, y in zip(s1, c)], z)
    b = falcon_ntt(s2, z)
    ring = all((x + y * w) % q == 0 for x, y, w in zip(a, b, h_ntt))
    norm = sum(min(v, q - v) ** 2 for v in s1 + s2)
    return ring and norm <= FALCON_BOUND


def falcon_instance(label, k, spread):
    """A signature (s1, s2) with coefficients in [-spread, spread] satisfying s1 + s2 h = c."""
    q, n = FALCON_Q, FALCON_N
    raw = ints(label, k, 3 * n, 1 << 62)
    s1 = [raw[i] % (2 * spread + 1) - spread for i in range(n)]
    s2 = [raw[n + i] % (2 * spread + 1) - spread for i in range(n)]
    h = [raw[2 * n + i] % q for i in range(n)]
    s1, s2 = [v % q for v in s1], [v % q for v in s2]
    c = [(x + y) % q for x, y in zip(s1, negacyclic(s2, h))]
    return s1, s2, c, falcon_ntt(h, falcon_zetas())


def corpus_falcon(target):
    sel, n, q = target['selector'], FALCON_N, FALCON_Q
    label = target['id'] + '/corpus'
    valid = []
    for k, spread in enumerate((180, 120)):                       # accepted signatures
        valid.append(encode(sel, sum(falcon_instance(label, k, spread), [])))
    s1, s2, c, h = falcon_instance(label, 2, 150)
    valid.append(encode(sel, s1 + s2 + [(c[0] + 1) % q] + c[1:] + h))  # ring equation fails
    s1, s2, c, h = falcon_instance(label, 3, 6144)
    valid.append(encode(sel, s1 + s2 + c + h))                    # norm bound fails
    behavior = []
    base = falcon_instance(label, 4, 100)
    for array in range(4):                                        # one non-canonical entry per array
        parts = [list(x) for x in base]
        parts[array][(17 * array + 5) % n] = q + array
        behavior.append(encode(sel, sum(parts, [])))
    behavior += malformed(valid[0], 4 + 4 * n * 32)
    return valid, behavior


# ----------------------------------------------------------------------------- SPHINCS+-style kernel

SPX = {'K': 10, 'A': 6, 'L': 16, 'W': 4, 'H': 8}
SPX_MASK = ((1 << 128) - 1) << 128


def spx_th(seed, adrs, message):
    return int.from_bytes(keccak256(seed + word(adrs) + message), 'big') & SPX_MASK


def spx_adrs(kind, a, b, c):
    return (kind << 192) | (a << 128) | (b << 64) | c


def spx_root(seed, md, leaf, fors, wots, auth):
    """The top hash the reference compares with pkRoot (None if it reverts)."""
    K, A, L, W, H = SPX['K'], SPX['A'], SPX['L'], SPX['W'], SPX['H']
    if leaf >= 2 ** H:
        return None
    roots = b''
    for i in range(K):
        idx = (md >> (A * i)) & (2 ** A - 1)
        node = spx_th(seed, spx_adrs(3, i, 0, idx), word(fors[i * (A + 1)]))
        for j in range(A):
            sib = fors[i * (A + 1) + 1 + j]
            left, right = (sib, node) if (idx >> j) & 1 else (node, sib)
            node = spx_th(seed, spx_adrs(3, i, j + 1, idx >> (j + 1)), word(left) + word(right))
        roots += word(node)
    fors_pk = spx_th(seed, spx_adrs(4, 0, 0, 0), roots)
    ends = b''
    for i in range(L):
        y = wots[i]
        for t in range((fors_pk >> (254 - 2 * i)) & (W - 1), W - 1):
            y = spx_th(seed, spx_adrs(0, leaf, i, t), word(y))
        ends += word(y)
    node = spx_th(seed, spx_adrs(1, leaf, 0, 0), ends)
    for j in range(H):
        sib = auth[j]
        left, right = (sib, node) if (leaf >> j) & 1 else (node, sib)
        node = spx_th(seed, spx_adrs(2, j + 1, leaf >> (j + 1), 0), word(left) + word(right))
    return spx_th(seed, spx_adrs(5, 0, 0, 0), word(node) + word(fors_pk))


def spx_instance(label, k):
    raw = stream(label, k, 32 * (3 + 70 + 16 + 8) + 1)
    w = [int.from_bytes(raw[32 * i: 32 * i + 32], 'big') for i in range(3 + 70 + 16 + 8)]
    seed, md, leaf = word(w[0]), w[1], raw[-1]
    return seed, md, leaf, w[3:73], w[73:89], w[89:97]


def corpus_sphincs(target):
    sel = target['selector']
    label = target['id'] + '/corpus'
    valid = []
    for k in range(3):
        seed, md, leaf, fors, wots, auth = spx_instance(label, k)
        root = spx_root(seed, md, leaf, fors, wots, auth)
        if k == 2:
            root ^= 1 << 200                                      # wrong public key: returns false
        valid.append(encode(sel, [seed, root, md, leaf] + fors + wots + auth))
    seed, md, leaf, fors, wots, auth = spx_instance(label, 3)
    behavior = [encode(sel, [seed, 0, md, 256 + leaf] + fors + wots + auth),
                encode(sel, [seed, 0, md, (1 << 256) - 1] + fors + wots + auth)]
    behavior += malformed(valid[0], 4 + 32 * (4 + 70 + 16 + 8))
    return valid, behavior


# ----------------------------------------------------------------------------- WHIR KoalaBear^5 fold

KOALA_P = 2130706433


def ext5_mul(a, b, p=KOALA_P):
    t = [0] * 9
    for i in range(5):
        for j in range(5):
            t[i + j] += a[i] * b[j]
    for k in range(8, 4, -1):                                     # X^5 = 1 - X^2
        t[k - 5] += t[k]
        t[k - 3] -= t[k]
    return [x % p for x in t[:5]]


def whir_fold(transcript, root, evals):
    """None on a non-canonical limb, else (state bytes, folded limbs)."""
    p = KOALA_P
    if any(x >= p for e in evals for x in e):
        return None
    state = keccak256(transcript + root)
    alphas = []
    for r in range(3):
        state = keccak256(state + word(r))
        h = int.from_bytes(state, 'big')
        alphas.append([((h >> (48 * k)) & (2 ** 48 - 1)) % p for k in range(5)])
    layer = [list(e) for e in evals]
    for alpha in alphas:
        layer = [[(x + y) % p for x, y in zip(layer[2 * i], ext5_mul(alpha, [(b - a) % p for a, b in zip(layer[2 * i], layer[2 * i + 1])]))]
                 for i in range(len(layer) // 2)]
    folded = layer[0]
    return keccak256(state + b''.join(word(x) for x in folded)), folded


def corpus_whir(target):
    sel, p = target['selector'], KOALA_P
    label = target['id'] + '/corpus'
    head = lambda k: [stream(label + '/transcript', k, 32), stream(label + '/root', k, 32)]
    valid = [encode(sel, head(0) + [p - 1] * 40)]
    for k in range(1, 4):
        valid.append(encode(sel, head(k) + [1 + x % (p - 1) for x in ints(label, k, 40, 1 << 62)]))
    behavior = []
    for k, pos in enumerate((0, 17, 39)):
        limbs = [1 + x % (p - 1) for x in ints(label + '/invalid', k, 40, 1 << 62)]
        limbs[pos] = p + k                                       # non-canonical limb must revert
        behavior.append(encode(sel, head(10 + k) + limbs))
    behavior.append(encode(sel, head(13) + [(1 << 256) - 1] * 40))
    behavior += malformed(valid[1], 4 + 32 * 42)
    return valid, behavior


# ----------------------------------------------------------------------------- ML-DSA (FIPS-204) n = 64

MLDSA_Q = 8380417                                                 # 2^23 - 2^13 + 1
MLDSA_N = 64
MLDSA_PSI = pow(1753, 4, MLDSA_Q)                                 # FIPS-204 zeta = 1753 is a primitive 512th root
MLDSA_NORM_BOUND = (1 << 17) - 78                                 # ML-DSA-44 gamma1 - beta = 130994
MLDSA_D_SCALE = 1 << 13


def mldsa_zetas(n=MLDSA_N, q=MLDSA_Q, psi=MLDSA_PSI):
    logn = n.bit_length() - 1
    return [pow(psi, int(format(k, '0%db' % logn)[::-1], 2), q) for k in range(n)]


def mldsa_ntt(a):
    return falcon_ntt(a, mldsa_zetas(len(a)), MLDSA_Q)


def mldsa_rhs(c_ntt, t1_ntt, w_ntt):
    q = MLDSA_Q
    return [(w + c * (t * MLDSA_D_SCALE % q)) % q for c, t, w in zip(c_ntt, t1_ntt, w_ntt)]


def mldsa_verify(z, c_ntt, t1_ntt, w_ntt):
    """None (revert) on a non-canonical input, else the bool result."""
    q, b = MLDSA_Q, MLDSA_NORM_BOUND
    if any(v >= q for v in z + c_ntt + t1_ntt + w_ntt):
        return None
    norm_ok = all(v < b or v > q - b for v in z)
    return norm_ok and mldsa_ntt(z) == mldsa_rhs(c_ntt, t1_ntt, w_ntt)


def mldsa_instance(label, k, spread, edits=()):
    """An accepted (z, c, t1, w'_approx) with z coefficients in [-spread, spread]; edits patch z first."""
    q, n = MLDSA_Q, MLDSA_N
    raw = ints(label, k, 3 * n, 1 << 62)
    z = [(raw[i] % (2 * spread + 1) - spread) % q for i in range(n)]
    for i, v in edits:
        z[i] = v
    c, t1 = [x % q for x in raw[n:2 * n]], [x % q for x in raw[2 * n:]]
    w = [(x - y) % q for x, y in zip(mldsa_ntt(z), mldsa_rhs(c, t1, [0] * n))]
    return z, c, t1, w


def corpus_mldsa(target):
    sel, n, q, b = target['selector'], MLDSA_N, MLDSA_Q, MLDSA_NORM_BOUND
    label = target['id'] + '/corpus'
    valid = [encode(sel, sum(mldsa_instance(label, 0, b - 1), [])),          # accepted, full-width z
             encode(sel, sum(mldsa_instance(label, 1, 4000, [(3, b - 1), (40, q - b + 1)]), []))]  # accepted at both norm edges
    z, c, t1, w = mldsa_instance(label, 2, 50000)
    valid.append(encode(sel, z + c + t1 + [(w[0] + 1) % q] + w[1:]))          # ring equation fails
    valid.append(encode(sel, sum(mldsa_instance(label, 3, 4000, [(9, b)]), [])))       # ||z||_inf == bound fails
    valid.append(encode(sel, sum(mldsa_instance(label, 4, 4000, [(63, q - b)]), [])))  # centered -bound fails
    behavior = []
    base = mldsa_instance(label, 5, 1000)
    for array in range(4):                                        # one non-canonical entry per array
        parts = [list(x) for x in base]
        parts[array][(17 * array + 5) % n] = q + array
        behavior.append(encode(sel, sum(parts, [])))
    behavior += malformed(valid[0], 4 + 4 * n * 32)
    return valid, behavior


GENERATORS = {'ethfalcon-ntt64-v1': corpus_falcon, 'sphincs-fors-wots-v1': corpus_sphincs, 'whir-koalabear5-fold-v1': corpus_whir,
              'mldsa-ntt64-v1': corpus_mldsa}


# ----------------------------------------------------------------------------- Wave 4.1 targets
# Each max_codesize-capped Wave 4.1 target keeps its generator and model in its own module
# (imported last: they reuse the helpers above). Adding generators never changes a launch
# target's corpus bytes, hence never its reference_hash.

from . import corpus_keccak_perm, corpus_merkle_multiproof, corpus_poseidon2, corpus_whir_coset16  # noqa: E402

for _module in (corpus_poseidon2, corpus_whir_coset16, corpus_merkle_multiproof, corpus_keccak_perm):
    for _name, _generator in _module.GENERATORS.items():
        assert _name not in GENERATORS, _name
        GENERATORS[_name] = _generator
