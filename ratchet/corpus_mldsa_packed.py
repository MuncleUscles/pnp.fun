"""Corpora for the Epoch 2 upstream-pinned ZKNox ML-DSA-44 (n = 256) packed targets.

Layout (upstream ZKNoxHQ/ETHDILITHIUM@f85ca80c exp/packed-verifier): a polynomial is 64 words of four
64-bit lanes, coefficient 4w+j in lane j of word w.

  * mldsa-nttfw256-packed-v1: selector || 64 words; every lane must be < q with no bit outside the
    lanes' low 23 bits, else revert.
  * mldsa-nttinv256-packed-v1: selector || 64 words; every lane must be < 2^52, else revert.
  * mldsa-unpackz256-packed-v1: selector || the 2,304-byte ML-DSA-44 z encoding (FIPS 204 BitPack, 18
    bits per coefficient, field f = gamma1 - z). Every 2,304-byte input succeeds; out-of-range fields
    only clear the returned normOk word.

Gas of all three is input-independent (one successful symbolic path); `valid` covers values, not gas.
Adding these generators never changes any other target's corpus bytes, hence never its reference_hash.
"""
import hashlib

Q = 8380417
G1, BETA = 1 << 17, 78


def _stream(label, k, n):
    seed = hashlib.sha256(label.encode() + b'/' + k.to_bytes(4, 'big')).digest()
    out, i = b'', 0
    while len(out) < n:
        out += hashlib.sha256(seed + i.to_bytes(4, 'big')).digest()
        i += 1
    return out[:n]


def _pack(coeffs):
    return [sum(coeffs[4 * w + j] << (64 * j) for j in range(4)) for w in range(64)]


def _enc(sel, words):
    return sel + b''.join(x.to_bytes(32, 'big') for x in words)


def _ntt_corpus(target, label, bound, bad_lane_values):
    sel = bytes.fromhex(target['selector'])
    rnd = lambda k: [int.from_bytes(_stream(label, k, 2048)[8 * i: 8 * i + 8], 'big') % bound for i in range(256)]
    valid = [_enc(sel, _pack([bound - 1] * 256)),                    # every lane at the top of its domain
             _enc(sel, _pack([0] * 256)),
             _enc(sel, _pack([(bound - 1) if i % 2 else 0 for i in range(256)]))]
    valid += [_enc(sel, _pack(rnd(k))) for k in range(5)]
    behavior = []
    for k, v in enumerate(bad_lane_values):                           # one out-of-domain lane each, spread over words/lanes
        c = rnd(100 + k)
        c[(37 * k + 3) % 256] = v
        behavior.append(_enc(sel, _pack(c)))
    words = _pack(rnd(200))
    words[63] |= 1 << 255                                             # bit outside every lane (top of lane 3)
    behavior.append(_enc(sel, words))
    v1 = valid[3]
    # Trailing calldata is accepted by the solc dispatcher (ok, same output): behaviour, not a revert.
    behavior += [v1[:2051], v1 + b'\x00', v1 + b'\xff' * 32, v1[:4], b'', b'\x12\x34\x56\x78' + v1[4:]]
    return valid, behavior


def corpus_nttfw256(target):
    return _ntt_corpus(target, 'mldsa-nttfw256-packed-evm/corpus', Q, [Q, Q + 1, (1 << 23) - 1, 1 << 23, (1 << 64) - 1])


def corpus_nttinv256(target):
    return _ntt_corpus(target, 'mldsa-nttinv256-packed-evm/corpus', 1 << 52, [1 << 52, (1 << 53) - 1, 1 << 63, (1 << 64) - 1, (1 << 52) + Q])


def _fields(fs):
    acc = 0
    for i, f in enumerate(fs):
        acc |= f << (18 * i)
    return acc.to_bytes(2304, 'little')


def corpus_unpackz256(target):
    sel = bytes.fromhex(target['selector'])
    lo, hi = BETA + 1, 2 * G1 - BETA - 1                              # accepted field range [79, 262065]
    rnd = lambda k: [lo + int.from_bytes(_stream('mldsa-unpackz256-packed-evm/corpus', k, 4096)[4 * i: 4 * i + 4], 'big') % (hi - lo + 1)
                     for i in range(1024)]
    valid = [sel + _fields([lo] * 1024), sel + _fields([hi] * 1024), sel + _fields([G1] * 1024)]   # z = gamma1 - 79, -(gamma1 - 79), 0
    valid += [sel + _fields(rnd(k)) for k in range(4)]
    valid += [sel + bytes(2304), sel + b'\xff' * 2304]                                             # normOk = false, still ok
    for k, f in enumerate([lo - 1, hi + 1, 0, (1 << 18) - 1]):                                    # one bad field: normOk = false
        fs = rnd(10 + k)
        fs[(311 * k + 5) % 1024] = f
        valid.append(sel + _fields(fs))
    v = valid[3]
    behavior = [v[:2307], v + b'\x00', v[:4], b'', b'\x12\x34\x56\x78' + v[4:], v[:3]]
    return valid, behavior


GENERATORS = {'mldsa-nttfw256-packed-v1': corpus_nttfw256, 'mldsa-nttinv256-packed-v1': corpus_nttinv256,
              'mldsa-unpackz256-packed-v1': corpus_unpackz256}
