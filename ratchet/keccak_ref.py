"""Exact FIPS-202 Keccak-f[1600] reference and the Ethereum Keccak-256 sponge.

State convention (FIPS-202 §3.1.2): lane A[x, y] for 0 <= x, y < 5 holds bits
z = 0..63; flat bit index ``j = 64 * (x + 5 * y) + z``. A 1600-bit state is a
Python int whose bit ``j`` is that state bit, or a list of 25 64-bit lanes in
order ``x + 5 * y``.
"""
MASK64 = (1 << 64) - 1

# Round constants RC[0..23] (FIPS-202 §3.2.5, generated and checked by rc_lfsr()).
ROUND_CONSTANTS = (
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
    0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
)


def _rc_bit(t):
    # FIPS-202 Algorithm 5.
    if t % 255 == 0:
        return 1
    r = [1, 0, 0, 0, 0, 0, 0, 0]
    for _ in range(1, t % 255 + 1):
        r = [0] + r
        r[0] ^= r[8]; r[4] ^= r[8]; r[5] ^= r[8]; r[6] ^= r[8]
        r = r[:8]
    return r[0]


def rc_lfsr(ir):
    """Round constant derived from the FIPS-202 LFSR (Algorithm 6)."""
    value = 0
    for j in range(7):
        value |= _rc_bit(j + 7 * ir) << ((1 << j) - 1)
    return value


def _rho_offsets():
    # FIPS-202 Algorithm 2: offsets[(x, y)] in lane order x + 5 * y.
    offsets = [0] * 25
    x, y = 1, 0
    for t in range(24):
        offsets[x + 5 * y] = ((t + 1) * (t + 2) // 2) % 64
        x, y = y, (2 * x + 3 * y) % 5
    return tuple(offsets)


RHO_OFFSETS = _rho_offsets()


def rol(value, shift):
    shift %= 64
    return ((value << shift) | (value >> (64 - shift))) & MASK64 if shift else value


def theta(lanes):
    c = [lanes[x] ^ lanes[x + 5] ^ lanes[x + 10] ^ lanes[x + 15] ^ lanes[x + 20] for x in range(5)]
    d = [c[(x - 1) % 5] ^ rol(c[(x + 1) % 5], 1) for x in range(5)]
    return [lanes[i] ^ d[i % 5] for i in range(25)]


def rho(lanes):
    return [rol(lanes[i], RHO_OFFSETS[i]) for i in range(25)]


def pi(lanes):
    # A'[x, y] = A[(x + 3y) mod 5, x]
    return [lanes[((x + 3 * y) % 5) + 5 * x] for y in range(5) for x in range(5)]


def chi(lanes):
    out = [0] * 25
    for y in range(5):
        for x in range(5):
            out[x + 5 * y] = lanes[x + 5 * y] ^ ((lanes[(x + 1) % 5 + 5 * y] ^ MASK64) & lanes[(x + 2) % 5 + 5 * y])
    return out


def iota(lanes, ir):
    out = list(lanes)
    out[0] ^= ROUND_CONSTANTS[ir]
    return out


def keccak_round(lanes, ir):
    return iota(chi(pi(rho(theta(lanes)))), ir)


def keccak_rounds(lanes, first, count):
    for ir in range(first, first + count):
        lanes = keccak_round(lanes, ir)
    return lanes


def keccak_f1600(lanes):
    return keccak_rounds(list(lanes), 0, 24)


def lanes_to_int(lanes):
    value = 0
    for i, lane in enumerate(lanes):
        value |= (lane & MASK64) << (64 * i)
    return value


def int_to_lanes(value):
    return [(value >> (64 * i)) & MASK64 for i in range(25)]


def _sponge(message, rate, pad):
    lanes = [0] * 25
    data = bytearray(message)
    data.append(pad)
    while len(data) % rate:
        data.append(0)
    data[-1] |= 0x80
    for block in range(0, len(data), rate):
        for i in range(rate // 8):
            lanes[i] ^= int.from_bytes(data[block + 8 * i: block + 8 * i + 8], 'little')
        lanes = keccak_f1600(lanes)
    return b''.join(lane.to_bytes(8, 'little') for lane in lanes)[:32]


def keccak256(message):
    """Ethereum KECCAK256: original Keccak padding (domain byte 0x01), not SHA3-256 (0x06)."""
    return _sponge(bytes(message), 136, 0x01)


def sha3_256(message):
    """NIST SHA3-256 (domain byte 0x06). Used only to prove the 0x01/0x06 distinction."""
    return _sponge(bytes(message), 136, 0x06)


EMPTY_KECCAK256 = bytes.fromhex('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')


def self_test():
    """Fail closed if the reference ever diverges from FIPS-202 or Ethereum."""
    if any(rc_lfsr(i) != ROUND_CONSTANTS[i] for i in range(24)):
        raise ValueError('Keccak round constants disagree with the FIPS-202 LFSR')
    if keccak256(b'') != EMPTY_KECCAK256:
        raise ValueError('Keccak-256 reference self-test failed')
    if keccak_f1600([0] * 25)[0] != 0xF1258F7940E1DDE7:
        raise ValueError('Keccak-f[1600] zero-state self-test failed')


self_test()
