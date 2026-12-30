"""Corpora for Epoch 3 upstream-pinned production targets (`require_source: true`, `enforce_spdx: true`, `max_codesize`).

Families:
  * Epoch 3A (`ZKNoxHQ/ETHFALCON@5d60fa17f98fc1ca5f1791d9145c5d81a18b6152`, n = 512, q = 12289):
      - ethfalcon-nttfw512-v1:     nttFw(uint256[32])     -- 32 compact words (16 x 16-bit lanes, all uint16 lanes valid)
      - ethfalcon-nttinv512-v1:    nttInv(uint256[32])    -- 32 compact words (every 16-bit lane < q, else revert)
      - ethfalcon-normalize512-v1: normalize(uint256[32],uint256[32],uint256[32]) -- (cs1 < q, s2 arbitrary, ch < q)
      - ethfalcon-core512-v1:      core(uint256[32],uint256[32],uint256[32]) -- (s2 arbitrary, ntth arbitrary, ch < q)
  * Epoch 3B (`ZKNoxHQ/ETHDILITHIUM@f9f4fe1d84e68304b425e054c273c276fe44ba11`, main, n = 256, q = 8380417):
      - ethdilithium-nttfw256-v1:  nttFw(uint256[32])   -- 32 compact words (8 x 32-bit lanes, every lane < q)
      - ethdilithium-nttinv256-v1: nttInv(uint256[32])  -- 32 compact words (8 x 32-bit lanes, every lane < q)
      - ethdilithium-bitunpack-v1: bitUnpack18(bytes32[18]) -- 576-byte ML-DSA-44 z polynomial slice -> uint256[32]
  * Epoch 3C (`leanEthereum/leanPCS@38432076ad4b8154f427f4e0eb851e8f799d8dc3`, eip-draft-mulfield.md, GF(2^128)):
      - leanpcs-gf128-coset8-v1: foldCoset8(uint256[8],uint256[3],uint256) -- canonical < 2^128 words, k = 3 WHIR fold

Adding these generators never alters any Epoch 1 or Epoch 2 target's corpus bytes or reference_hash.
"""
import hashlib

Q_FALCON = 12289
SIG_BOUND_FALCON = 34034726
Q_DILITHIUM = 8380417
G1_DILITHIUM = 1 << 17
M64 = (1 << 64) - 1
M128 = (1 << 128) - 1
K_MOD = (1 << 64) | 0x1B


def _stream(label, k, n):
    seed = hashlib.sha256(label.encode() + b'/' + k.to_bytes(4, 'big')).digest()
    out, i = b'', 0
    while len(out) < n:
        out += hashlib.sha256(seed + i.to_bytes(4, 'big')).digest()
        i += 1
    return out[:n]


def _enc_words(sel, words):
    return sel + b''.join(x.to_bytes(32, 'big') for x in words)


def _pack16(coeffs):
    assert len(coeffs) == 512
    return [sum((coeffs[16 * w + j] & 0xffff) << (16 * j) for j in range(16)) for w in range(32)]


def _pack32(coeffs):
    assert len(coeffs) == 256
    return [sum((coeffs[8 * w + j] & 0xffffffff) << (32 * j) for j in range(8)) for w in range(32)]


# ----------------------------------------------------------------------------- GF(2^128) reference model (eip-draft-mulfield.md)


def gf128_mul_k(a, b):
    a &= M64
    b &= M64
    r = 0
    for i in range(64):
        if (b >> i) & 1:
            r ^= a << i
    for i in range(126, 63, -1):
        if (r >> i) & 1:
            r ^= K_MOD << (i - 64)
    return r


def gf128_mul(x, y):
    a0, a1 = x & M64, (x >> 64) & M64
    b0, b1 = y & M64, (y >> 64) & M64
    t = gf128_mul_k(a1, b1)
    c0 = gf128_mul_k(a0, b0) ^ t
    c1 = gf128_mul_k(a0, b1) ^ gf128_mul_k(a1, b0) ^ gf128_mul_k(2, t)
    return c0 | (c1 << 64)


def gf128_fold_coset8(coset, challenges, sumcheck_claim):
    if sumcheck_claim >> 128 or any(v >> 128 for v in coset) or any(c >> 128 for c in challenges):
        return None
    xor_sum = 0
    for v in coset:
        xor_sum ^= v
    ok = xor_sum == sumcheck_claim
    vals = list(coset)
    for ch in challenges:
        vals = [vals[2 * i + 1] ^ gf128_mul(ch, vals[2 * i]) for i in range(len(vals) // 2)]
    return vals[0], ok


# ----------------------------------------------------------------------------- Epoch 3A: ETHFALCON@main (n = 512)


def corpus_ethfalcon_nttfw512(target):
    sel = bytes.fromhex(target['selector'])
    rnd_q = lambda k: [int.from_bytes(_stream('ethfalcon-nttfw512-evm/q', k, 1024)[2 * i: 2 * i + 2], 'big') % Q_FALCON
                       for i in range(512)]
    rnd_u16 = lambda k: [int.from_bytes(_stream('ethfalcon-nttfw512-evm/u16', k, 1024)[2 * i: 2 * i + 2], 'big')
                         for i in range(512)]
    valid = [
        _enc_words(sel, _pack16([Q_FALCON - 1] * 512)),
        _enc_words(sel, _pack16([0] * 512)),
        _enc_words(sel, _pack16([0xffff] * 512)),                   # full uint16 lane range from _ZKNOX_NTT_Expand(s2)
        _enc_words(sel, _pack16([(Q_FALCON - 1) if i % 2 else 0 for i in range(512)])),
    ]
    valid += [_enc_words(sel, _pack16(rnd_q(k))) for k in range(3)]
    valid.append(_enc_words(sel, _pack16(rnd_u16(0))))
    v = valid[4]
    behavior = [v[:1027], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_ethfalcon_nttinv512(target):
    sel = bytes.fromhex(target['selector'])
    rnd_q = lambda k: [int.from_bytes(_stream('ethfalcon-nttinv512-evm/q', k, 1024)[2 * i: 2 * i + 2], 'big') % Q_FALCON
                       for i in range(512)]
    valid = [
        _enc_words(sel, _pack16([Q_FALCON - 1] * 512)),
        _enc_words(sel, _pack16([0] * 512)),
        _enc_words(sel, _pack16([(Q_FALCON - 1) if i % 2 else 0 for i in range(512)])),
    ]
    valid += [_enc_words(sel, _pack16(rnd_q(k))) for k in range(5)]
    behavior = []
    for k, bad in enumerate([Q_FALCON, Q_FALCON + 1, 0x3fff, 0x8000, 0xffff]):
        c = rnd_q(100 + k)
        c[(73 * k + 5) % 512] = bad
        behavior.append(_enc_words(sel, _pack16(c)))
    v = valid[3]
    behavior += [v[:1027], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_ethfalcon_normalize512(target):
    sel = bytes.fromhex(target['selector'])
    rnd_q = lambda tag, k: [int.from_bytes(_stream(tag, k, 1024)[2 * i: 2 * i + 2], 'big') % Q_FALCON for i in range(512)]
    enc3 = lambda s1, s2, h: _enc_words(sel, _pack16(s1) + _pack16(s2) + _pack16(h))

    # Exact L2 norm boundary: 512 * 182^2 + 4132^2 + 42^2 + 7^2 + 1^2 == 34,034,726 == sigBound
    s1_zero = [0] * 512
    h_bound = [182] * 512
    s2_bound = [4132, 42, 7, 1] + [0] * 508
    assert sum(x * x for x in h_bound) + sum(x * x for x in s2_bound) == SIG_BOUND_FALCON
    s2_over = [4132, 42, 7, 1, 1] + [0] * 507
    assert sum(x * x for x in h_bound) + sum(x * x for x in s2_over) == SIG_BOUND_FALCON + 1

    base_h = rnd_q('ethfalcon-normalize512-evm/h', 0)
    small_s1 = [(base_h[i] - (i % 41) + Q_FALCON) % Q_FALCON for i in range(512)]
    small_s2 = [Q_FALCON - 1 - (i % 37) if i % 2 else (i % 37) for i in range(512)]
    s2_oor_q = [0] * 512
    s2_oor_q[271] = Q_FALCON
    s2_oor_max = [0] * 512
    s2_oor_max[511] = 0xffff

    valid = [
        enc3(base_h, [0] * 512, base_h),                            # norm == 0 -> true
        enc3(small_s1, small_s2, base_h),                           # small centered norm -> true
        enc3(s1_zero, s2_bound, h_bound),                           # exact norm == sigBound -> true
        enc3(s1_zero, s2_over, h_bound),                            # exact norm == sigBound + 1 -> false
        enc3([0] * 512, [6144] * 512, [6144] * 512),                # max norm -> false
        enc3(base_h, s2_oor_q, base_h),                             # s2 lane == q -> false (not revert)
        enc3(base_h, s2_oor_max, base_h),                           # s2 lane == 0xffff -> false (not revert)
    ]
    for k in range(3):
        valid.append(enc3(rnd_q('ethfalcon-normalize512-evm/s1', k),
                          rnd_q('ethfalcon-normalize512-evm/s2', k),
                          rnd_q('ethfalcon-normalize512-evm/hh', k)))

    behavior = []
    for k, bad in enumerate([Q_FALCON, 0xffff]):
        bad_s1 = list(base_h)
        bad_s1[19 + 131 * k] = bad
        behavior.append(enc3(bad_s1, [0] * 512, base_h))
        bad_h = list(base_h)
        bad_h[47 + 157 * k] = bad
        behavior.append(enc3(base_h, [0] * 512, bad_h))
    v = valid[1]
    behavior += [v[:3075], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


_FALCON_PSI_FW_PACKED = [
    0x16e40c7b04bc29930e25261022510dd61fdb166802d22ae80fcb1be72a3a0001,
    0x5471c8f1970230116c4139f1e1216602549244324622dce2c4c25c00a4f1d2c,
    0x270b2bdb222012c50e8023c2254612ee2ad313de0bc623802ceb2c462b6f090f,
    0x2d2b1dfe28c42f752531299e1f622b68093e24161ce1246e2c191f212fb00c13,
    0x27d81c1d0cd40b410ca902d9232807dd06a00594014e097a19861218112404ec,
    0x18ea1ce720a525561a5b00910d830e351f7a260d2e9e0d36218629221bc62193,
    0x2624056522011fb01c841b2e10b629780220169f0153265d000903fe01e024e7,
    0x1b030b1500821eff095c116423210f6d1c360895007609ac1687033b215d2c48,
    0x2bec0b2b26501394164224a112fd01620ec22108030501862bd61c1401ba0961,
    0x2de0139b0e78258b1fd2126a00f206012a61214e2407001b1c2506601cec03f9,
    0x268b186a277625fb0bab17860e3e267c2c96213d29ba1c911f4513e0139303ea,
    0x77805622e4e1f10094d1abd200101ed0cb02b4a149d04901ddc2e6d085f2bd8,
    0x2910067f1dd32a6f0a9014ab134a0e3411552ffe0c4d2f611cca2f900f4b0876,
    0x5cc1ce22525144b0a550fd527001c4f1114087e1ec324e2233a0fd906990d24,
    0x2031273824bd2b800c72151f27b3065e0db614d40b3126bf2468207725832352,
    0x1dc0dcb13290f910608277f01a41a4a00f30bc8029f244923c11bba22b926a2,
    0x118d237f27f814f9150728ea015e05e818cb29d22a30263d05cb171b04ef0031,
    0x129207422e57230e0b6d015b2154284a02d300ae069d24400a5f199a1915254f,
    0x28f424bf27fe07a2267217fe02400f7b22380d6a00da0b5c28ce093910130bd6,
    0x50d1d801d5b15352e3c171401a20ebc14d5281216f408e9009c253220800f97,
    0x20302171048717662c4d2b872a850145249a214f0fed2051028c168617d30127,
    0x14b1181a0f7405502b511bc126061817063a28571c0f17490a842f5910ca0d01,
    0x2cbe1850220f1090052723b302c50fce081e045810e207a601b9039a2bdf2012,
    0x1b780efa18e21eb01a932413292e23ce263a247d169629e32fc10e4802ab099b,
    0x2800133005292f41228c12ac125a13c10313226703f21aa523ca1fb824991b88,
    0x27b2009724ea0f75171226382e52062b0c662fcd2533052b22f9185a190f02a5,
    0x10742c320d6e24e52bb0008e19d00d9518892c8c1c7007a42c160dcc2f102fc7,
    0x1df117bd0cbf21f117b40e1220112e5c2da408fe01f81f8c16fe12ae1a27242c,
    0x2be71e4915450f14258604a6211717e621342f6e1ab11161128d1a601d4c1e8e,
    0x2c0717252bf022471a3b07b526d92b0314c3201613341f1d2df70879234313d7,
    0x294101901808135421c61ada191b17f82fc90c7f14561a6807c306a60ded028e,
    0x2b1b03cd1ac62ab207820f27206328102e83013c206d01d417cd0e7e154614db,
]
_FALCON_PSI_INV_PACKED = [
    0x222b0db009f121dc066e2b452386191d05192d2f19991026141a203605c70001,
    0x12d525b20a4103b502330b9f0bbe0ab819a111ef1c62193d0d00169113722aba,
    0x23ee005110e003e80b9313200beb26c30499109f06630ad0008c073d120302d6,
    0x26f2049203bb03160c81243b1c23052e1d130abb0c3f21811d3c0de1042608f6,
    0x3b90ea42cc6197a26552f8b276c13cb20940ce01e9d26a511022f7f24ec14fe,
    0xb1a2e212c032ff809a42eae19622de106891f4b14d3137d10510e002a9c09dd,
    0xe6e143b06df0e7b22cb016309f4108721cc227e2f7015a60aab0f5c131a1717,
    0x2b151edd1de9167b26872eb32a6d296128240cd92d28235824c0232d13e40829,
    0x95f0d4814470c400bb82d6224392f0e15b72e5d088229f920701cd822362e25,
    0xcaf0a7e0f8a0b99094224d01b2d224b29a3084e1ae2238f04810b4408c90fd0,
    0x22dd296820280cc70b1f113e27831eed13b20901202c25ac1bb60adc131f2a35,
    0x278b20b60071133700a023b400031eac21cd1cb71b5625710592122e298206f1,
    0x42927a2019412252b711b6404b723512e141000154426b410f101b32a9f2889,
    0x2c171c6e1c2110bc137006470ec4036b098521c3187b24560a06088b17970976,
    0x2c08131529a113dc2fe60bfa0eb305a02a002f0f1d97102f0a7621891c660221,
    0x26a02e4713ed042b2e7b2cfc0ef9213f2e9f1d040b6019bf1c6d09b124d60415,
    0x1b261abb218318342e2d0f942ec5017e07f10f9e20da287f054f153b2c3404e6,
    0x2d732214295b283e15991bab23820038180916e615270e3b1cad17f92e7106c0,
    0x1c2a0cbe2788020a10e41ccd0feb1b3e04fe0928284c15c60dba041118dc03fa,
    0x117312b515a11d741ea0155000930ecd181b0eea2b5b0a7b20ed1abc11b8041a,
    0xbd515da1d53190310752e092703025d01a50ff021ef184d0e10234218441210,
    0x3a00f1223503eb285d139103751778226c16312f7304510b1c229303cf1f8d,
    0x2d5c16f217a70d082ad60ace0034239b29d601af09c918ef208c0b172f6a084f,
    0x14790b6810490c37155c2c0f0d9a2cee1c401da71d550d7500c02ad81cd10801,
    0x26662d5621b90040061e196b0b8409c70c3306d30bee156e1151171f21071489,
    0xfef04222c672e48285b1f1f2ba927e320332d3c0c4e2ada1f710df217b10343,
    0x23001f3700a8257d18b813f207aa29c717ea09fb144004b02ab1208d17e71b50,
    0x2eda182e197b2d750fb020140eb20b672ebc057c047a03b4189b2b7a0e900fd1,
    0x206a0f810acf2f652718190d07ef1b2c21452e5f18ed01c51acc12a612812af4,
    0x242b1fee26c8073324a52f2722970dc920862dc11803098f285f08030b42070d,
    0xab216ec166725a20bc129642f532d2e07b70ead2ea624940cf301aa28bf1d6f,
    0x2fd02b1218e62a3609c405d1062f17362a192ea307171afa1b0808090c821e74,
]


def _falcon_s1_from_compact(s2_coeffs, ntth_coeffs):
    def tw(tbl, idx):
        return (tbl[idx >> 4] >> ((idx & 0xf) << 4)) & 0xffff

    a = list(s2_coeffs)
    t, m = 512, 1
    while m < 512:
        t >>= 1
        for i in range(m):
            s = tw(_FALCON_PSI_FW_PACKED, m + i)
            base = 2 * i * t
            for j in range(t):
                u = a[base + j]
                v = (a[base + j + t] * s) % Q_FALCON
                a[base + j] = (u + v) % Q_FALCON
                a[base + j + t] = (u - v) % Q_FALCON
        m <<= 1
    a = [(a[k] * ntth_coeffs[k]) % Q_FALCON for k in range(512)]
    t, m = 1, 512
    while m > 1:
        h = m >> 1
        for i in range(h):
            s = tw(_FALCON_PSI_INV_PACKED, h + i)
            base = 2 * i * t
            for j in range(t):
                u = a[base + j]
                v = a[base + j + t]
                a[base + j] = (u + v) % Q_FALCON
                a[base + j + t] = ((u - v) * s) % Q_FALCON
        t <<= 1
        m >>= 1
    return [(x * 12265) % Q_FALCON for x in a]


def corpus_ethfalcon_core512(target):
    sel = bytes.fromhex(target['selector'])
    rnd_q = lambda tag, k: [int.from_bytes(_stream(tag, k, 1024)[2 * i: 2 * i + 2], 'big') % Q_FALCON for i in range(512)]
    enc3 = lambda s2, ntth, ch: _enc_words(sel, _pack16(s2) + _pack16(ntth) + _pack16(ch))

    # Exact L2 norm boundary with s1 = 0 (ntth = 0 -> s1 = 0):
    # 512 * 182^2 + 4132^2 + 42^2 + 7^2 + 1^2 == 34,034,726 == sigBound
    ntth_zero = [0] * 512
    ch_bound = [182] * 512
    s2_bound = [4132, 42, 7, 1] + [0] * 508
    s2_over = [4132, 42, 7, 1, 1] + [0] * 507

    # Genuine accepting signature with non-trivial (s2, ntth, ch) via exact Falcon NTT
    ntth_1 = rnd_q('ethfalcon-core512-evm/ntth', 0)
    raw_s2_small = _stream('ethfalcon-core512-evm/s2_small', 0, 512)
    s2_small = [(b % 41) if (i % 2 == 0) else (Q_FALCON - 1 - (b % 37)) for i, b in enumerate(raw_s2_small)]
    s1_1 = _falcon_s1_from_compact(s2_small, ntth_1)
    ch_1 = [(s1_1[i] + (i % 7) - 3) % Q_FALCON for i in range(512)]

    # Second pseudorandom accepting signature
    ntth_2 = rnd_q('ethfalcon-core512-evm/ntth', 1)
    raw_s2_2 = _stream('ethfalcon-core512-evm/s2_small', 1, 512)
    s2_small_2 = [(b % 31) for b in raw_s2_2]
    s1_2 = _falcon_s1_from_compact(s2_small_2, ntth_2)
    ch_2 = [(s1_2[i] + ((3 * i) % 11) - 5) % Q_FALCON for i in range(512)]

    s2_oor_q = [0] * 512
    s2_oor_q[271] = Q_FALCON
    s2_oor_max = [0] * 512
    s2_oor_max[511] = 0xffff
    ntth_1_oor_q = list(ntth_1)
    ntth_1_oor_q[17] += Q_FALCON
    ntth_oor_max = [0] * 512
    ntth_oor_max[510] = 0xffff

    valid = [
        enc3([0] * 512, ntth_zero, [0] * 512),                      # norm == 0 -> true
        enc3(s2_small, ntth_1, ch_1),                               # accepting nonzero sig -> true
        enc3(s2_small_2, ntth_2, ch_2),                             # accepting nonzero sig #2 -> true
        enc3(s2_bound, ntth_zero, ch_bound),                        # exact norm == sigBound -> true
        enc3(s2_over, ntth_zero, ch_bound),                         # exact norm == sigBound + 1 -> false
        enc3([6144] * 512, [1] * 512, [6144] * 512),                # max norm -> false
        enc3(s2_oor_q, ntth_zero, [0] * 512),                       # s2 lane == q (malleable mod q) -> false (not revert)
        enc3(s2_oor_max, ntth_1, ch_1),                             # s2 lane == 0xffff -> false (not revert)
        enc3(s2_small, ntth_1_oor_q, ch_1),                         # ntth lane += q (malleable mod q) -> false (not revert)
        enc3([0] * 512, ntth_oor_max, [0] * 512),                   # ntth lane == 0xffff (with s2=0, ch=0) -> false (not revert)
    ]

    behavior = []
    for pos, bad in [(0, Q_FALCON), (19, Q_FALCON), (150, 0xffff), (511, Q_FALCON + 1)]:
        bad_ch = list(ch_1)
        bad_ch[pos] = bad
        behavior.append(enc3(s2_small, ntth_1, bad_ch))
    v = valid[1]
    behavior += [v[:3075], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


# ----------------------------------------------------------------------------- Epoch 3B: ETHDILITHIUM@main (n = 256)


def _dilithium_ntt_corpus(target, label):
    sel = bytes.fromhex(target['selector'])
    rnd_q = lambda k: [int.from_bytes(_stream(label, k, 1024)[4 * i: 4 * i + 4], 'big') % Q_DILITHIUM
                       for i in range(256)]
    valid = [
        _enc_words(sel, _pack32([Q_DILITHIUM - 1] * 256)),
        _enc_words(sel, _pack32([0] * 256)),
        _enc_words(sel, _pack32([(Q_DILITHIUM - 1) if i % 2 else 0 for i in range(256)])),
        _enc_words(sel, _pack32(list(range(256)))),                 # upstream test/NTT_dilithium.t.sol vector
    ]
    valid += [_enc_words(sel, _pack32(rnd_q(k))) for k in range(4)]
    behavior = []
    for k, bad in enumerate([Q_DILITHIUM, Q_DILITHIUM + 1, (1 << 23) - 1, 1 << 23, 1 << 31, (1 << 32) - 1]):
        c = rnd_q(100 + k)
        c[(41 * k + 7) % 256] = bad
        behavior.append(_enc_words(sel, _pack32(c)))
    v = valid[4]
    behavior += [v[:1027], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_ethdilithium_nttfw256(target):
    return _dilithium_ntt_corpus(target, 'ethdilithium-nttfw256-evm/corpus')


def corpus_ethdilithium_nttinv256(target):
    return _dilithium_ntt_corpus(target, 'ethdilithium-nttinv256-evm/corpus')


def _pack_18bit(fields):
    assert len(fields) == 256
    acc = 0
    for i, f in enumerate(fields):
        acc |= (f & 0x3ffff) << (18 * i)
    return acc.to_bytes(576, 'little')


def corpus_ethdilithium_bitunpack(target):
    sel = bytes.fromhex(target['selector'])
    valid = [
        sel + bytes(576),
        sel + b'\xff' * 576,
        sel + (b'\xaa\x55' * 288),
        sel + _pack_18bit([G1_DILITHIUM] * 256),
    ]
    for k in range(4):
        valid.append(sel + _stream('ethdilithium-bitunpack-evm/corpus', k, 576))
    v = valid[4]
    behavior = [v[:579], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


# ----------------------------------------------------------------------------- Epoch 3C: leanPCS@main GF(2^128)


def corpus_leanpcs_gf128_coset8(target):
    sel = bytes.fromhex(target['selector'])
    enc = lambda coset, chs, claim: _enc_words(sel, list(coset) + list(chs) + [claim])
    xor_all = lambda vals: (0 if not vals else vals[0] ^ xor_all(vals[1:]))

    # Operands from eip-draft-mulfield.md Test Cases
    eip_coset = [
        0,
        1,
        1 << 63,
        1 << 64,
        1 << 127,
        0x0123456789ABCDEF1122334455667788,
        0xFEDCBA98765432108877665544332211,
        0x4E2D41E3694F04A51009195A7455A396,
    ]
    eip_chs = [(2 << 64) | 1, 0x6BFE016ED9BC44D6F9B43E74DDD05CD0, 0x80000000000000AFC00000000000005A]

    rnd128 = lambda tag, k, cnt: [int.from_bytes(_stream(tag, k, 16 * cnt)[16 * i: 16 * i + 16], 'big')
                                  for i in range(cnt)]

    valid = [
        enc(eip_coset, eip_chs, xor_all(eip_coset)),
        enc([M128] * 8, [M128] * 3, 0),
        enc([0] * 8, [0] * 3, 0),
        enc([(1 << 127) | (1 << 63) if i % 2 else (1 << 127) | 1 for i in range(8)],
            [1 << 127, 1 << 63, M128], 0 ^ (((1 << 127) | (1 << 63)) ^ ((1 << 127) | 1)) * 0),
    ]
    # Fix valid[3] sumcheckClaim explicitly to xor_all(coset) so ok == True
    c3 = [(1 << 127) | (1 << 63) if i % 2 else (1 << 127) | 1 for i in range(8)]
    valid[3] = enc(c3, [1 << 127, 1 << 63, M128], xor_all(c3))

    for k in range(3):
        vals = rnd128('leanpcs-gf128-coset8/ok', k, 11)
        valid.append(enc(vals[:8], vals[8:], xor_all(vals[:8])))
    for k, flip in enumerate([1, 1 << 64, 1 << 127]):
        vals = rnd128('leanpcs-gf128-coset8/bad-claim', k, 11)
        valid.append(enc(vals[:8], vals[8:], xor_all(vals[:8]) ^ flip))  # ok == False, must NOT revert

    base = rnd128('leanpcs-gf128-coset8/beh', 0, 11)
    base_claim = xor_all(base[:8])
    behavior = []
    # Nonzero top-128 bits must revert (eip-draft-mulfield.md canonical encoding rule)
    dirty_cases = [
        ([base[0] | (1 << 128)] + base[1:8], base[8:], base_claim),
        (base[:7] + [base[7] | (1 << 255)], base[8:], base_claim),
        (base[:8], [base[8] | (1 << 128), base[9], base[10]], base_claim),
        (base[:8], [base[8], base[9], base[10] | (1 << 200)], base_claim),
        (base[:8], base[8:], base_claim | (1 << 128)),
        ([0xDEADBEEFCAFEBABE0123456789ABCDEF << 128 | 3] + base[1:8], base[8:], base_claim),
    ]
    for cs, chs, clm in dirty_cases:
        behavior.append(enc(cs, chs, clm))
    v = valid[0]
    behavior += [v[:387], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior



# ----------------------------------------------------------------------------- Epoch 3D: leanPCS PIOP + 144-bit leanSPHINCS


def gf128_privacy_piop_sumcheck(pool_root, nullifier, pcs_comm, initial_claim, polys, final_eval):
    from . import keccak_ref as K
    b32 = lambda x: x.to_bytes(32, 'big')
    state = int.from_bytes(K.keccak256(pool_root + nullifier + pcs_comm + b32(initial_claim)), 'big')
    running = initial_claim
    ok = True
    alphas = []
    for r in range(6):
        c0, c1, c2 = polys[3 * r], polys[3 * r + 1], polys[3 * r + 2]
        if (c1 ^ c2) != running:
            ok = False
        state = int.from_bytes(K.keccak256(b32(state) + b32(c0) + b32(c1) + b32(c2)), 'big')
        alpha = state & M128
        alphas.append(alpha)
        running = c0 ^ gf128_mul(alpha, c1 ^ gf128_mul(alpha, c2))
    if running != final_eval:
        ok = False
    pcs_claim = K.keccak256(
        pcs_comm
        + b32((alphas[0] << 128) | alphas[1])
        + b32((alphas[2] << 128) | alphas[3])
        + b32((alphas[4] << 128) | alphas[5])
        + b32(final_eval)
    )
    return pcs_claim, ok


def corpus_leanpcs_privacy_piop_sumcheck(target):
    from . import keccak_ref as K
    sel = bytes.fromhex(target['selector'])
    b32 = lambda x: x.to_bytes(32, 'big')

    def enc(pr, nf, pc, init_c, polys, fin_e):
        return sel + pr + nf + pc + b32(init_c) + b''.join(b32(w) for w in polys) + b32(fin_e)

    def build_honest(tag, idx):
        raw = _stream(tag, idx, 96 + 16 * 13)
        pr, nf, pc = raw[0:32], raw[32:64], raw[64:96]
        words = [int.from_bytes(raw[96 + 16 * i: 112 + 16 * i], 'big') for i in range(13)]
        init_c = words[0]
        state = int.from_bytes(K.keccak256(pr + nf + pc + b32(init_c)), 'big')
        running = init_c
        polys = []
        for r in range(6):
            c0 = words[1 + 2 * r]
            c2 = words[2 + 2 * r]
            c1 = running ^ c2
            polys.extend([c0, c1, c2])
            state = int.from_bytes(K.keccak256(b32(state) + b32(c0) + b32(c1) + b32(c2)), 'big')
            alpha = state & M128
            running = c0 ^ gf128_mul(alpha, c1 ^ gf128_mul(alpha, c2))
        return pr, nf, pc, init_c, polys, running

    valid = []
    for k in range(5):
        valid.append(enc(*build_honest('leanpcs-piop/honest', k)))
    # Edge cases: all-zero polynomial transcript (ok == True)
    valid.append(enc(b'\x00' * 32, b'\x00' * 32, b'\x00' * 32, 0, [0] * 18, 0))
    # Bad round sumcheck claim (ok == False, must NOT revert)
    for k, bad_round in enumerate([0, 3, 5]):
        pr, nf, pc, ic, polys, fe = build_honest('leanpcs-piop/bad-round', k)
        polys = list(polys)
        polys[3 * bad_round + 1] ^= (1 << (40 * k))
        valid.append(enc(pr, nf, pc, ic, polys, fe))
    # Bad finalEval (ok == False, must NOT revert)
    pr, nf, pc, ic, polys, fe = build_honest('leanpcs-piop/bad-final', 0)
    valid.append(enc(pr, nf, pc, ic, polys, fe ^ 1))

    # Behavior: non-canonical (> 128-bit) words must revert, plus malformed calldata lengths/selectors
    pr0, nf0, pc0, ic0, p0, fe0 = build_honest('leanpcs-piop/beh', 0)
    behavior = [
        enc(pr0, nf0, pc0, ic0 | (1 << 128), p0, fe0),
        enc(pr0, nf0, pc0, ic0, p0, fe0 | (1 << 255)),
        enc(pr0, nf0, pc0, ic0, [p0[0] | (1 << 128)] + p0[1:], fe0),
        enc(pr0, nf0, pc0, ic0, p0[:9] + [p0[9] | (1 << 192)] + p0[10:], fe0),
        enc(pr0, nf0, pc0, ic0, p0[:17] + [p0[17] | (1 << 128)], fe0),
    ]
    v = valid[0]
    behavior += [v[:739], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def sphincs_144bit_wotsc_leaf(pub_seed32, base_adrs, msg_digest32, counter, chain_vals32):
    from . import keccak_ref as K
    seed18 = pub_seed32[:18]
    msg18 = msg_digest32[:18]
    b32 = lambda x: x.to_bytes(32, 'big')
    enc = int.from_bytes(
        K.keccak256(seed18 + b32(base_adrs | (7 << 96)) + msg18 + counter.to_bytes(4, 'big')),
        'big',
    )
    digit_sum = 0
    ends = []
    for i in range(16):
        d = (enc >> (254 - 2 * i)) & 3
        digit_sum += d
        y = chain_vals32[i][:18]
        for s in range(3):
            nxt = K.keccak256(seed18 + b32(base_adrs | (i << 32) | s) + y)[:18]
            if s >= d:
                y = nxt
        ends.append(y)
    leaf18 = K.keccak256(seed18 + b32(base_adrs | (1 << 96)) + b''.join(ends))[:18]
    return leaf18 + b'\x00' * 14, (digit_sum == 24)


def corpus_leansphincs_144bit_wotsc_leaf(target):
    from . import keccak_ref as K
    sel = bytes.fromhex(target['selector'])
    b32 = lambda x: x.to_bytes(32, 'big')
    pad18 = lambda b: b[:18] + b'\x00' * 14

    def enc(seed32, adrs, msg32, ctr, chains):
        return sel + seed32 + b32(adrs) + msg32 + b32(ctr) + b''.join(chains)

    def find_counter_for_sum(seed18, adrs, msg18, want_eq_24, start_ctr):
        ctr = start_ctr
        while True:
            digest = int.from_bytes(
                K.keccak256(seed18 + b32(adrs | (7 << 96)) + msg18 + ctr.to_bytes(4, 'big')),
                'big',
            )
            s = sum((digest >> (254 - 2 * i)) & 3 for i in range(16))
            if (s == 24) == want_eq_24:
                return ctr
            ctr += 1

    def sample_case(tag, idx, want_eq_24):
        raw = _stream(tag, idx, 18 + 16 + 18 + 16 * 18)
        seed32 = pad18(raw[0:18])
        layer = int.from_bytes(raw[18:22], 'big') & 0x7
        tree = int.from_bytes(raw[22:30], 'big')
        kp = int.from_bytes(raw[30:34], 'big')
        adrs = (layer << 224) | (tree << 128) | (kp << 64)
        msg32 = pad18(raw[34:52])
        chains = [pad18(raw[52 + 18 * i: 70 + 18 * i]) for i in range(16)]
        ctr = find_counter_for_sum(seed32[:18], adrs, msg32[:18], want_eq_24, 100 * idx)
        return seed32, adrs, msg32, ctr, chains

    valid = []
    for k in range(5):
        valid.append(enc(*sample_case('sphincs144/valid24', k, True)))
    for k in range(4):
        valid.append(enc(*sample_case('sphincs144/badsum', k, False)))
    # All-zero edge case (find valid counter or counter 0)
    valid.append(enc(b'\x00' * 32, 0, b'\x00' * 32, 0, [b'\x00' * 32] * 16))

    s0, a0, m0, c0, ch0 = sample_case('sphincs144/beh', 0, True)
    dirty_low = lambda b, bit: (int.from_bytes(b, 'big') | (1 << bit)).to_bytes(32, 'big')
    behavior = [
        enc(dirty_low(s0, 0), a0, m0, c0, ch0),
        enc(dirty_low(s0, 111), a0, m0, c0, ch0),
        enc(s0, a0, dirty_low(m0, 16), c0, ch0),
        enc(s0, a0 | (1 << 96), m0, c0, ch0),          # dirty ADRS type field
        enc(s0, a0 | (1 << 32), m0, c0, ch0),          # dirty ADRS chain field
        enc(s0, a0 | 1, m0, c0, ch0),                  # dirty ADRS step field
        enc(s0, a0, m0, c0 | (1 << 32), ch0),          # counter >= 2^32
        enc(s0, a0, m0, c0, [dirty_low(ch0[0], 0)] + ch0[1:]),
        enc(s0, a0, m0, c0, ch0[:15] + [dirty_low(ch0[15], 111)]),
    ]
    v = valid[0]
    behavior += [v[:643], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_quorum_precomputed_quotient(target):
    """glaux-eth/pq-stark-prover QuorumPrecomputed.quotient: 6-step F_p^3 Horner * (zn - 1) over Goldilocks."""
    sel = bytes.fromhex(target['selector'])
    b32 = lambda v: int(v).to_bytes(32, 'big')
    enc = lambda q, zn: sel + b''.join(b32(v) for v in q) + b32(zn)
    P = 0xffffffff00000001
    q1 = [
        0x000000000000000058ef93571ebc9c9f0ee4745dfba3a2821e6a4b954628a4f4,
        0x0000000000000000febabec46c0722c7d8df4b36f9f96619c0638638f78c455b,
        0x00000000000000009c55fc82ce87fd4ecebb09f8faf1eb78fc634d194ef330b4,
        0x000000000000000017334491388edc4d482a61c26a816fac7796c1e274c74d39,
        0x000000000000000013a0b064066bafde01dc37ab2c3940fe9a444cfdb0fd18cd,
        0x00000000000000008c1e292f759c7f88a19153e4632a6518c8b2f5b3b85eaace,
        0x0000000000000000b942a5dc7200f8e4eabe2962552ed0b02aa4e35f394b5a1c,
    ]
    zn1 = 0x00000000000000009fe0525d4ce9402d95065d85efff96a0318baecc2533fb85
    max_limb = 0x0000000000000000ffffffff00000000ffffffff00000000ffffffff00000000
    valid = [
        enc(q1, zn1),                    # real committed STARK L1b vector (controller-execute.bin, m = 4)
        enc([0] * 7, 0),                 # all-zero
        enc(q1, 1 << 128),               # vanishing identity (zn = 1)
        enc(q1, 0),                      # zero-point (zn = 0, Q(0) = -q[0] mod P)
        enc([max_limb] * 7, max_limb),   # max canonical limbs (P - 1)
    ]
    v = valid[0]
    behavior = [
        enc(q1, P << 128),                                    # zn lane a == P
        enc(q1, P << 64),                                     # zn lane b == P
        enc(q1, P),                                           # zn lane c == P
        enc(q1, zn1 | (1 << 192)),                            # zn nonzero top-64 bits
        enc([P] + q1[1:], zn1),                               # q[0] lane c == P
        enc(q1[:6] + [q1[6] | (1 << 192)], zn1),              # q[6] nonzero top-64 bits
        v[:259], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:],
    ]
    return valid, behavior


def corpus_fndsa512_product(target):
    """nconsigny/evm-pq-verifiers FNDSACore.product: 128 4x64-bit s2_ntt words + 896 bytes packed 14-bit h."""
    sel = bytes.fromhex(target['selector'])
    enc = lambda s, h: sel + s + h
    zero_s, zero_h = b'\x00' * 4096, b'\x00' * 896
    max_s = b''.join(((Q_FALCON - 1) * 0x0000000000000001000000000000000100000000000000010000000000000001).to_bytes(32, 'big') for _ in range(128))
    max_h = b'\xff' * 896
    rnd_s = lambda k: _stream('fndsa512-product/s', k, 4096)
    rnd_h = lambda k: _stream('fndsa512-product/h', k, 896)
    # Build one strictly canonical h (< Q_FALCON per 14-bit chunk)
    canon_h = bytearray()
    raw_c = _stream('fndsa512-product/canon', 0, 1024)
    for i in range(128):
        vals = [int.from_bytes(raw_c[8 * i + 2 * j: 8 * i + 2 * j + 2], 'big') % Q_FALCON for j in range(4)]
        y = vals[0] | (vals[1] << 14) | (vals[2] << 28) | (vals[3] << 42)
        canon_h += y.to_bytes(7, 'big')
    valid = [
        enc(zero_s, zero_h),
        enc(max_s, bytes(canon_h)),
        enc(max_s, max_h),
        enc(rnd_s(0), rnd_h(0)),
        enc(rnd_s(1), rnd_h(1)),
    ]
    v = valid[3]
    behavior = [v[:4995], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_mldsa65_unpackz(target):
    """nconsigny/evm-pq-verifiers MLDSA65Z.zfields/zlast + MLDSACore.readZ: 640-byte packed 20-bit z."""
    sel = bytes.fromhex(target['selector'])
    valid = [
        sel + b'\x00' * 640,
        sel + b'\xff' * 640,
        sel + _stream('mldsa65-unpackz/z', 0, 640),
        sel + _stream('mldsa65-unpackz/z', 1, 640),
        sel + (b'\x55\xaa' * 320),
    ]
    v = valid[2]
    behavior = [v[:643], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_keccak4y_round(target):
    """nconsigny/evm-pq-verifiers Keccak4y 1-round: 25 256-bit words (4x64-bit lanes) + 1 RC word."""
    sel = bytes.fromhex(target['selector'])
    rc0 = (0x0000000000000001 * 0x0000000000000001000000000000000100000000000000010000000000000001).to_bytes(32, 'big')
    rc1 = (0x800000008000808b * 0x0000000000000001000000000000000100000000000000010000000000000001).to_bytes(32, 'big')
    valid = [
        sel + b'\x00' * 800 + b'\x00' * 32,
        sel + b'\xff' * 800 + b'\xff' * 32,
        sel + _stream('keccak4y-round/st', 0, 800) + rc0,
        sel + _stream('keccak4y-round/st', 1, 800) + rc1,
        sel + _stream('keccak4y-round/st', 2, 800) + _stream('keccak4y-round/rc', 2, 32),
    ]
    v = valid[2]
    behavior = [v[:835], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


def corpus_p521_field_mul(target):
    """nconsigny/evm-pq-verifiers P521Field.p521Multiply: 5-limb (4x105b + 1x101b) multiplication mod 2^521 - 1."""
    sel = bytes.fromhex(target['selector'])
    M, M4 = (1 << 105) - 1, (1 << 101) - 1
    b32 = lambda v: int(v).to_bytes(32, 'big')
    enc = lambda a, b: sel + b''.join(b32(v) for v in a) + b''.join(b32(v) for v in b)

    def rnd_el(tag, k):
        raw = _stream(tag, k, 5 * 16)
        limbs = [int.from_bytes(raw[16 * i: 16 * i + 16], 'big') & M for i in range(4)]
        limbs.append(int.from_bytes(raw[64:80], 'big') & M4)
        return limbs

    a0, b0 = rnd_el('p521/a', 0), rnd_el('p521/b', 0)
    a1, b1 = rnd_el('p521/a', 1), rnd_el('p521/b', 1)
    max_el = [M, M, M, M, M4]
    valid = [
        enc([0] * 5, [0] * 5),
        enc([1, 0, 0, 0, 0], a0),
        enc(max_el, max_el),
        enc(a0, b0),
        enc(a1, b1),
    ]
    behavior = []
    for i in range(5):
        aa = list(a0)
        aa[i] = (M4 if i == 4 else M) + 1
        behavior.append(enc(aa, b0))
    for i in range(5):
        bb = list(b0)
        bb[i] = (M4 if i == 4 else M) + 1
        behavior.append(enc(a0, bb))
    v = valid[3]
    behavior += [v[:323], v + b'\x00', v + b'\xff' * 32, v[:4], b'', b'\x12\x34\x56\x78' + v[4:]]
    return valid, behavior


GENERATORS = {
    'ethfalcon-nttfw512-v1': corpus_ethfalcon_nttfw512,
    'ethfalcon-nttinv512-v1': corpus_ethfalcon_nttinv512,
    'ethfalcon-normalize512-v1': corpus_ethfalcon_normalize512,
    'ethfalcon-core512-v1': corpus_ethfalcon_core512,
    'ethdilithium-nttfw256-v1': corpus_ethdilithium_nttfw256,
    'ethdilithium-nttinv256-v1': corpus_ethdilithium_nttinv256,
    'ethdilithium-bitunpack-v1': corpus_ethdilithium_bitunpack,
    'leanpcs-gf128-coset8-v1': corpus_leanpcs_gf128_coset8,
    'leanpcs-privacy-piop-sumcheck-v1': corpus_leanpcs_privacy_piop_sumcheck,
    'leansphincs-144bit-wotsc-leaf-v1': corpus_leansphincs_144bit_wotsc_leaf,
    'quorum-precomputed-quotient-v1': corpus_quorum_precomputed_quotient,
    'fndsa512-product-v1': corpus_fndsa512_product,
    'mldsa65-unpackz-v1': corpus_mldsa65_unpackz,
    'keccak4y-round-v1': corpus_keccak4y_round,
    'p521-field-mul-v1': corpus_p521_field_mul,
}
