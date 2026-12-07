"""Reference Python model and clean EVM runtime bytecode generator for `leanSPHINCS`.

Matches `EthLib@7e6e4b9152` (`_root_.Sphincs.verifyWithKeccak` in `Statement/LeanSphincs.lean`
and `Statement/HashSignatures.lean`) and the packed `7,804`-byte wire layout of
`EthLib/Execution/Evm/ProtocolVerifiers.lean`:

  * `pk` (`32` B at `calldata[0..32]`): `PK.seed` (`16` B at `0..16`) || `PK.root` (`16` B at `16..32`)
  * `msg` (`32` B at `calldata[32..64]`)
  * `sig` (`7,740` B at `calldata[64..7804]`):
      - `16` B randomizer `R` (`64..80`)
      - `4,224` B FORS opening (`80..4304`: `24` trees x `176` B = `16` B secret + `10 x 16` B path)
      - `3,500` B hypertree (`4304..7804`: `3` layers of heights `(8, 8, 10)` with `4` B counter +
        `64 x 16` B WOTS+C chain values + `h_l x 16` B Merkle path = `1,156 + 1,156 + 1,188` B)

Accepting runs execute `491` `KECCAK256` calls (`515` `Keccak-f[1600]` permutations, `22,896`
intrinsic `KECCAK256` opcode gas) and `RETURN` canonical 32-byte `wordBytes(1)`. Any non-7,804 B
calldata or invalid signature cleanly `REVERT`s with empty output.
"""
from . import evm_asm as A
from .keccak_ref import keccak256

PK_BYTES = 32
MSG_BYTES = 32
CLAIM_BYTES = PK_BYTES + MSG_BYTES
SIG_BYTES = 7740
CALLDATA_BYTES = CLAIM_BYTES + SIG_BYTES  # 7,804

N_BYTES = 16
FORS_TREES = 24
FORS_HEIGHT = 10
FORS_OPENING_BYTES = 16 * (1 + FORS_HEIGHT)  # 176
FORS_TOTAL_BYTES = FORS_TREES * FORS_OPENING_BYTES  # 4,224

LAYERS = 3
LAYER_HEIGHTS = (8, 8, 10)
CHAINS = 64
CHAIN_LEN = 4
TARGET_SUM = 128
LAYER_BYTES = tuple(4 + 16 * (CHAINS + h) for h in LAYER_HEIGHTS)  # (1156, 1156, 1188)
LAYER_OFFSETS = (4304, 4304 + 1156, 4304 + 2312)  # (4304, 5460, 6616)

ADRS_WOTS_HASH = 0
ADRS_WOTS_PK = 1
ADRS_TREE = 2
ADRS_FORS_TREE = 3
ADRS_FORS_ROOTS = 4
ADRS_WOTS_PRF = 5
ADRS_FORS_PRF = 6
ADRS_WOTS_ENC = 7

ACCEPT_KECCAK_CALLS = 491
ACCEPT_INTRINSIC_KECCAK_GAS = 22896
ACCEPT_PERMUTATIONS = 515
WORD_ONE = (1).to_bytes(32, 'big')
WORD_ZERO = (0).to_bytes(32, 'big')


# ----------------------------------------------------------------------------- exact Python reference model


def pack_adrs_word(layer, tree, adrs_type, key_pair, chain_or_height, hash_or_index):
    """Pack FIPS 205 §4.2 32-byte ADRS fields into one big-endian 256-bit integer."""
    return (
        ((layer & 0xffffffff) << 224)
        | ((tree & 0xffffffffffffffff) << 128)
        | ((adrs_type & 0xffffffff) << 96)
        | ((key_pair & 0xffffffff) << 64)
        | ((chain_or_height & 0xffffffff) << 32)
        | (hash_or_index & 0xffffffff)
    )


def make_adrs(layer, tree, adrs_type, key_pair, chain_or_height, hash_or_index):
    return pack_adrs_word(layer, tree, adrs_type, key_pair, chain_or_height, hash_or_index).to_bytes(32, 'big')


def tree_of_index(layer, idx):
    beta = 8 * layer
    return idx >> (beta + LAYER_HEIGHTS[layer])


def leaf_of_index(layer, idx):
    beta = 8 * layer
    return (idx >> beta) & ((1 << LAYER_HEIGHTS[layer]) - 1)


def base4_digits_16b(digest16):
    """FIPS 205 `base_2b` (w = 2, v = 64) over a 16-byte digest, MSB-first per byte."""
    word128 = int.from_bytes(digest16, 'big')
    return tuple((word128 >> (126 - 2 * i)) & 3 for i in range(CHAINS))


def verify_trace(calldata):
    """Execute `_root_.Sphincs.verifyWithKeccak` with exact call/gas/permutation accounting."""
    cd = bytes(calldata)
    if len(cd) != CALLDATA_BYTES:
        return {'valid': False, 'reason': 'bad_length', 'keccak_calls': 0,
                'intrinsic_keccak_gas': 0, 'permutations': 0}

    pk_seed = cd[0:16]
    pk_root = cd[16:32]
    msg = cd[32:64]
    rand_r = cd[64:80]

    calls = 0
    k_gas = 0
    perms = 0

    def khash(preimage):
        nonlocal calls, k_gas, perms
        r = len(preimage)
        calls += 1
        k_gas += 30 + 6 * ((r + 31) // 32)
        perms += (r // 136) + 1
        return keccak256(preimage)

    def thash(adrs_bytes, payload):
        return khash(pk_seed + adrs_bytes + payload)[:16]

    # 1. H_msg (2 x 84 B)
    prefix = rand_r + pk_seed + pk_root + msg
    d0_bytes = khash(prefix + (0).to_bytes(4, 'big'))
    d1_bytes = khash(prefix + (1).to_bytes(4, 'big'))
    d0 = int.from_bytes(d0_bytes, 'big')
    d1 = int.from_bytes(d1_bytes, 'big')
    idx = ((d0 & 0x3ff) << 16) | (d1 >> 240)
    fors_leaves = tuple((d0 >> (246 - 10 * k)) & 0x3ff for k in range(FORS_TREES))

    # 2. FORS (24 trees x (1 leaf + 10 Merkle nodes) + 1 T_k)
    ht0_tree = idx >> 8
    ht0_leaf = idx & 0xff
    fors_roots = []
    for k in range(FORS_TREES):
        s = fors_leaves[k]
        t0 = (k << FORS_HEIGHT) + s
        base_off = 80 + FORS_OPENING_BYTES * k
        secret = cd[base_off:base_off + 16]
        cur = thash(make_adrs(0, ht0_tree, ADRS_FORS_TREE, ht0_leaf, 0, t0), secret)
        for z in range(FORS_HEIGHT):
            sib = cd[base_off + 16 + 16 * z:base_off + 32 + 16 * z]
            children = (sib + cur) if ((s >> z) & 1) else (cur + sib)
            cur = thash(make_adrs(0, ht0_tree, ADRS_FORS_TREE, ht0_leaf, z + 1, t0 >> (z + 1)), children)
        fors_roots.append(cur)
    fors_pk = thash(make_adrs(0, ht0_tree, ADRS_FORS_ROOTS, ht0_leaf, 0, 0), b''.join(fors_roots))

    # 3. Hypertree (3 layers: heights 8, 8, 10)
    cur_msg = fors_pk
    layer_reports = []
    for l in range(LAYERS):
        h_l = LAYER_HEIGHTS[l]
        off = LAYER_OFFSETS[l]
        tree = tree_of_index(l, idx)
        leaf = leaf_of_index(l, idx)
        counter_bytes = cd[off:off + 4]
        enc_dig = thash(make_adrs(l, tree, ADRS_WOTS_ENC, leaf, 0, 0), cur_msg + counter_bytes)
        digits = base4_digits_16b(enc_dig)
        d_sum = sum(digits)
        if d_sum != TARGET_SUM:
            return {'valid': False, 'reason': 'bad_wotsc_sum_layer_%d' % l, 'idx': idx,
                    'fors_leaves': fors_leaves, 'fors_pk': fors_pk, 'layer': l, 'digit_sum': d_sum,
                    'keccak_calls': calls, 'intrinsic_keccak_gas': k_gas, 'permutations': perms}
        endpoints = []
        for i in range(CHAINS):
            d = digits[i]
            v = cd[off + 4 + 16 * i:off + 20 + 16 * i]
            for step in range(d, CHAIN_LEN - 1):
                v = thash(make_adrs(l, tree, ADRS_WOTS_HASH, leaf, i, step), v)
            endpoints.append(v)
        ots_leaf = thash(make_adrs(l, tree, ADRS_WOTS_PK, leaf, 0, 0), b''.join(endpoints))
        cur = ots_leaf
        path_off = off + 4 + 16 * CHAINS
        for z in range(h_l):
            sib = cd[path_off + 16 * z:path_off + 16 * (z + 1)]
            children = (sib + cur) if ((leaf >> z) & 1) else (cur + sib)
            cur = thash(make_adrs(l, tree, ADRS_TREE, 0, z + 1, leaf >> (z + 1)), children)
        layer_reports.append({'layer': l, 'digits': digits, 'digit_sum': d_sum,
                              'ots_leaf': ots_leaf, 'root': cur})
        cur_msg = cur

    valid = (cur_msg == pk_root)
    return {
        'valid': valid,
        'reason': 'ok' if valid else 'root_mismatch',
        'd0': d0,
        'd1': d1,
        'idx': idx,
        'fors_leaves': fors_leaves,
        'fors_roots': tuple(fors_roots),
        'fors_pk': fors_pk,
        'layers': tuple(layer_reports),
        'top_root': cur_msg,
        'pk_root': pk_root,
        'keccak_calls': calls,
        'intrinsic_keccak_gas': k_gas,
        'permutations': perms,
    }


def verify_calldata(calldata):
    """Exact boolean specification matching `_root_.Sphincs.verifyWithKeccak` on 7,804 B calldata."""
    return verify_trace(calldata)['valid']


# ----------------------------------------------------------------------------- EVM bytecode generator & mutants


MUTANT_SPECS = {
    None: {},
    # Class 1: Swapped Merkle left/right child order
    'class1_fors_merkle_swap': {'invert_fors_merkle_bit': True},
    'class1_ht_merkle_swap': {'invert_ht_merkle_bit_layer': 1},
    # Class 2: Off-by-one WOTS+C chain / skipped sum check
    'class2a_skip_wotsc_sum': {'skip_wotsc_sum_layer': 0},
    'class2a_relax_wotsc_sum': {'relax_wotsc_sum_layer': 2},
    'class2b_wotsc_step_start_off_by_one': {'wotsc_step_start_delta_layer': (0, 1)},
    'class2b_wotsc_step_limit_off_by_one': {'wotsc_step_limit_layer': (1, 2)},
    # Class 3: Mutated 32-byte ADRS field
    'class3_fors_adrs_type': {'fors_tree_adrs_type': 2},
    'class3_ht_adrs_keypair_leak': {'ht_node_keep_keypair_layer': 0},
    'class3_wotsc_chain_adrs_offset': {'wotsc_chain_adrs_step_xor_layer': (2, 1)},
    # Class 4: Wrong PK.seed / PK.root slice or skipped/weakened final root check
    'class4a_pk_seed_wrong_slice': {'pk_seed_offset': 16},
    'class4a_pk_root_wrong_slice': {'pk_root_offset': 1},
    'class4b_weak_64bit_root_check': {'root_check_bits': 64},
    'class4b_skip_final_root_check': {'always_accept_root': True},
    # Class 5: Missing 7,740 B signature / 7,804 B calldata length check
    'class5_missing_calldatasize_check': {'calldatasize_mode': 'none'},
    'class5_trailing_bytes_allowed': {'calldatasize_mode': 'at_least'},
}


def build_reference_assembly(mutant=None, **overrides):
    """Emit clean EVM assembly for the `leanSPHINCS` verifier (or a single-bug Gate A mutant)."""
    if mutant not in MUTANT_SPECS:
        raise ValueError('Unknown leanSPHINCS mutant %r' % (mutant,))
    cfg = {
        'calldatasize_mode': 'exact',          # 'exact' | 'none' | 'at_least'
        'pk_seed_offset': 0,
        'pk_root_offset': 16,
        'fors_tree_adrs_type': ADRS_FORS_TREE,
        'invert_fors_merkle_bit': False,
        'invert_ht_merkle_bit_layer': None,
        'skip_wotsc_sum_layer': None,
        'relax_wotsc_sum_layer': None,
        'wotsc_step_start_delta_layer': None,  # (layer, delta)
        'wotsc_step_limit_layer': None,        # (layer, limit)
        'ht_node_keep_keypair_layer': None,
        'wotsc_chain_adrs_step_xor_layer': None,
        'root_check_bits': 128,
        'always_accept_root': False,
    }
    cfg.update(MUTANT_SPECS[mutant])
    cfg.update(overrides)

    lines = []
    add = lines.append

    # 0. Strict 7,804-byte calldata length guard
    if cfg['calldatasize_mode'] == 'exact':
        add('%d CALLDATASIZE EQ @cds_ok JUMPI PUSH0 PUSH0 REVERT cds_ok: JUMPDEST' % CALLDATA_BYTES)
    elif cfg['calldatasize_mode'] == 'at_least':
        add('%d CALLDATASIZE LT ISZERO @cds_ok JUMPI PUSH0 PUSH0 REVERT cds_ok: JUMPDEST' % CALLDATA_BYTES)
    elif cfg['calldatasize_mode'] != 'none':
        raise ValueError('Invalid calldatasize_mode')

    # 1. Store PK.seed (16 B) at SBUF (0x100) and LBUF (0x200)
    add('%d CALLDATALOAD DUP1 0x100 MSTORE 0x200 MSTORE' % cfg['pk_seed_offset'])

    # 2. H_msg: 0x00..0x10 = R (cd[64..80]), 0x10..0x50 = pk || msg (cd[0..64]), 0x50..0x54 = BE_32(i)
    add('16 64 PUSH0 CALLDATACOPY')
    add('64 PUSH0 0x10 CALLDATACOPY')
    add('PUSH0 0x50 MSTORE')
    add('84 PUSH0 KECCAK256')
    add('1 0x53 MSTORE8')
    add('84 PUSH0 KECCAK256')
    add('240 SHR DUP2 0x3ff AND 16 SHL OR 0x80 MSTORE 0x60 MSTORE')

    # 3. FORS: 24 trees of height 10 + 432 B T_k root compression
    add('0x80 MLOAD DUP1 8 SHR 128 SHL SWAP1 0xff AND 64 SHL OR')
    add('DUP1 0x%x OR 0xa0 MSTORE' % (cfg['fors_tree_adrs_type'] << 96))
    add('0x%x OR 0x210 MSTORE' % (ADRS_FORS_ROOTS << 96))

    add('PUSH0')
    add('fors_tree_loop: JUMPDEST')
    add('0x60 MLOAD DUP2 10 MUL 246 SUB SHR 0x3ff AND')
    add('DUP2 10 SHL DUP2 OR')
    add('DUP3 176 MUL 80 ADD')
    add('0xa0 MLOAD DUP3 OR 0x110 MSTORE')
    add('DUP1 CALLDATALOAD 0x130 MSTORE')
    add('64 0x100 KECCAK256 PUSH0 NOT 128 SHL AND')

    add('PUSH0')
    add('fors_merkle_loop: JUMPDEST')
    add('DUP1 4 SHL 16 ADD DUP4 ADD CALLDATALOAD PUSH0 NOT 128 SHL AND')
    add('DUP6 DUP3 SHR 1 AND')
    if cfg['invert_fors_merkle_bit']:
        add('ISZERO')
    add('PUSH0 SUB DUP4 DUP3 XOR AND DUP4 DUP2 XOR SWAP2 XOR 128 SHR OR 0x130 MSTORE')
    add('DUP1 1 ADD DUP5 DUP2 SHR DUP2 32 SHL OR 0xa0 MLOAD OR 0x110 MSTORE SWAP1 POP')
    add('80 0x100 KECCAK256 PUSH0 NOT 128 SHL AND SWAP2 POP')
    add('10 DUP2 LT @fors_merkle_loop JUMPI')
    add('POP DUP5 4 SHL 0x230 ADD MSTORE POP POP POP 1 ADD')
    add('24 DUP2 LT @fors_tree_loop JUMPI')
    add('POP')
    add('432 0x200 KECCAK256 PUSH0 NOT 128 SHL AND 0xc0 MSTORE')

    # 4. Hypertree layers l = 0, 1, 2
    m2 = '0x33333333333333333333333333333333'
    m4 = '0x0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f'
    m8 = '0x00ff00ff00ff00ff00ff00ff00ff00ff'
    m16 = '0x0000ffff0000ffff0000ffff0000ffff'
    m32 = '0x00000000ffffffff00000000ffffffff'
    m64 = '0x0000000000000000ffffffffffffffff'
    for l in range(LAYERS):
        h_l = LAYER_HEIGHTS[l]
        beta = 8 * l
        off = LAYER_OFFSETS[l]
        leaf_mask = (1 << h_l) - 1

        # Compute layerTreeBase -> mem[0x60], layerBase -> mem[0xa0], T_l ADRS -> mem[0x210]
        if l == 2:
            # treeOfIndex(2, idx) == idx >> 26 == 0 since idx < 2^26
            add('0x%x DUP1 0x60 MSTORE' % (l << 224))
        else:
            add('0x80 MLOAD %d SHR 128 SHL 0x%x OR DUP1 0x60 MSTORE' % (beta + h_l, l << 224))
        if beta == 0:
            add('0x80 MLOAD 0x%x AND 64 SHL OR' % leaf_mask)
        else:
            add('0x80 MLOAD %d SHR 0x%x AND 64 SHL OR' % (beta, leaf_mask))
        add('DUP1 0xa0 MSTORE 0x%x OR 0x210 MSTORE' % (ADRS_WOTS_PK << 96))

        # WOTS+C counter encoding (68 B)
        add('0xa0 MLOAD 0x%x OR 0x110 MSTORE' % (ADRS_WOTS_ENC << 96))
        add('0xc0 MLOAD %d CALLDATALOAD 224 SHR 96 SHL OR 0x130 MSTORE' % off)
        add('68 0x100 KECCAK256 DUP1 0xe0 MSTORE')

        # Masked binary-tree SWAR digit sum check (64 base-4 digits in high 128 bits must sum to 128)
        add('128 SHR')
        add('DUP1 2 SHR %s AND SWAP1 %s AND ADD' % (m2, m2))
        add('DUP1 4 SHR %s AND SWAP1 %s AND ADD' % (m4, m4))
        add('DUP1 8 SHR %s AND SWAP1 %s AND ADD' % (m8, m8))
        add('DUP1 16 SHR %s AND SWAP1 %s AND ADD' % (m16, m16))
        add('DUP1 32 SHR %s AND SWAP1 %s AND ADD' % (m32, m32))
        add('DUP1 64 SHR %s AND SWAP1 %s AND ADD' % (m64, m64))
        if cfg['skip_wotsc_sum_layer'] == l:
            add('POP')
        elif cfg['relax_wotsc_sum_layer'] == l:
            # Weak check: accepts digitSum in {127, 128} instead of strictly == 128
            add('127 SUB 2 LT @l%d_sum_ok JUMPI PUSH0 PUSH0 REVERT l%d_sum_ok: JUMPDEST' % (l, l))
        else:
            add('%d EQ @l%d_sum_ok JUMPI PUSH0 PUSH0 REVERT l%d_sum_ok: JUMPDEST' % (TARGET_SUM, l, l))

        # 64 WOTS+C chains
        step_limit = 3
        if cfg['wotsc_step_limit_layer'] is not None and cfg['wotsc_step_limit_layer'][0] == l:
            step_limit = cfg['wotsc_step_limit_layer'][1]

        add('PUSH0')
        add('l%d_chain_loop: JUMPDEST' % l)
        add('0xe0 MLOAD DUP2 1 SHL 254 SUB SHR 3 AND')
        if cfg['wotsc_step_start_delta_layer'] is not None and cfg['wotsc_step_start_delta_layer'][0] == l:
            add('%d ADD' % cfg['wotsc_step_start_delta_layer'][1])
        add('DUP2 4 SHL %d ADD CALLDATALOAD PUSH0 NOT 128 SHL AND' % (off + 4))

        add('l%d_step_loop: JUMPDEST' % l)
        add('%d DUP3 LT ISZERO @l%d_step_done JUMPI' % (step_limit, l))
        if cfg['wotsc_chain_adrs_step_xor_layer'] is not None and cfg['wotsc_chain_adrs_step_xor_layer'][0] == l:
            add('0xa0 MLOAD DUP4 32 SHL OR DUP3 %d XOR OR 0x110 MSTORE' % cfg['wotsc_chain_adrs_step_xor_layer'][1])
        else:
            add('0xa0 MLOAD DUP4 32 SHL OR DUP3 OR 0x110 MSTORE')
        add('0x130 MSTORE')
        add('64 0x100 KECCAK256 PUSH0 NOT 128 SHL AND')
        add('SWAP1 1 ADD SWAP1 @l%d_step_loop JUMP' % l)

        add('l%d_step_done: JUMPDEST' % l)
        add('DUP3 4 SHL 0x230 ADD MSTORE POP 1 ADD')
        add('64 DUP2 LT @l%d_chain_loop JUMPI' % l)
        add('POP')

        # 1,072 B T_l leaf hash + h_l Merkle path fold
        add('1072 0x200 KECCAK256 PUSH0 NOT 128 SHL AND')
        add('0xa0 MLOAD 64 SHR 0xffffffff AND SWAP1 PUSH0')
        add('l%d_ht_loop: JUMPDEST' % l)
        add('DUP1 4 SHL %d ADD CALLDATALOAD PUSH0 NOT 128 SHL AND' % (off + 1028))
        add('DUP4 DUP3 SHR 1 AND')
        if cfg['invert_ht_merkle_bit_layer'] == l:
            add('ISZERO')
        add('PUSH0 SUB DUP4 DUP3 XOR AND DUP4 DUP2 XOR SWAP2 XOR 128 SHR OR 0x130 MSTORE')
        ht_base_slot = 0xa0 if cfg['ht_node_keep_keypair_layer'] == l else 0x60
        add('DUP1 1 ADD DUP4 DUP2 SHR DUP2 32 SHL OR 0x%x OR 0x%x MLOAD OR 0x110 MSTORE SWAP1 POP'
            % (ADRS_TREE << 96, ht_base_slot))
        add('80 0x100 KECCAK256 PUSH0 NOT 128 SHL AND SWAP2 POP')
        add('%d DUP2 LT @l%d_ht_loop JUMPI' % (h_l, l))
        add('POP SWAP1 POP 0xc0 MSTORE')

    # 5. Final 16-byte root == PK.root comparison
    if cfg['always_accept_root']:
        add('1 PUSH0 MSTORE 32 PUSH0 RETURN')
    else:
        mask_shift = 256 - cfg['root_check_bits']
        if mask_shift == 128:
            add('0xc0 MLOAD %d CALLDATALOAD PUSH0 NOT 128 SHL AND' % cfg['pk_root_offset'])
        else:
            add('0xc0 MLOAD PUSH0 NOT %d SHL AND %d CALLDATALOAD PUSH0 NOT %d SHL AND'
                % (mask_shift, cfg['pk_root_offset'], mask_shift))
        add('EQ @valid_sig JUMPI PUSH0 PUSH0 REVERT')
        add('valid_sig: JUMPDEST 1 PUSH0 MSTORE 32 PUSH0 RETURN')

    return '\n'.join(lines)


def build_reference_bytecode(mutant=None, **overrides):
    """Assemble runtime bytecode for the `leanSPHINCS` EVM verifier (or a single-bug mutant)."""
    return A.assemble(build_reference_assembly(mutant=mutant, **overrides))
