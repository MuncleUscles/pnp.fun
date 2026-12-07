"""`evm-staged-sphincs-v1`: gated Phase 2 staged EVM equivalence & gas checker for `leanSPHINCS`.

Theorem (whole call, matching `IsLeanSphincsEvmVerifier` in `EthLib@7e6e4b9152` refinement):
For runtime code `C` (`1..24,576` bytes, `C[0] != 0xef`, Prague, passing the pure-static opcode
gate of `evm_disasm`) and EVERY calldata `cd` of length `cds < 2^32` executed with value `0`:

  1. When `cds != 7,804`: execution never traps or returns; it cleanly `REVERT`s with empty output.
  2. When `cds == 7,804` (`cd = pk (32 B) || msg (32 B) || sig (7,740 B)`):
       * execution `RETURN`s canonical 32-byte `wordBytes(1)` (`0x00..01`) IF AND ONLY IF
         `_root_.Sphincs.verifyWithKeccak(pk, msg, sig) == true` (over uninterpreted `KECCAK256`
         with Ackermann congruence);
       * whenever `Sphincs.verify(pk, msg, sig) == false`, execution never traps and either cleanly
         `REVERT`s with empty output or `RETURN`s `wordBytes(0)` (`0x00..00`);
       * every valid accepting execution consumes at most `metric_value` Prague frame gas.

Proof decomposition:
  * Concrete pre-screen against the `EthLib@7e6e4b9152`-verified `7,804`-byte accepting vector plus
    non-`7,804`-byte (`0`, `64`, `7,803`, `7,805` B) and tampered (`FORS`, `PK.root`, `WOTS+C`
    counter, hypertree Merkle path) vectors in `symbolic_evm.run_concrete` and `anvil` (`revm`).
  * Stage 0 (`calldatasize_guard`): symbolic execution over arbitrary `cds < 2^32` under
    `cds != 7,804`, proving every feasible path halts in `(REVERT, empty)`.
  * Stages 1..6 (`h_msg`, `fors`, `hypertree_layer_0..2`, `final_root_and_exit`): post-dominator
    (`ipdom`) diamond/loop-merged symbolic execution over `7,804` symbolic calldata bytes coupled
    to the staged `SphincsOracle`. Matching stage `KECCAK256` preimages are inductively factored to
    shared 256-bit stage digest variables and discharged UNSAT twice — independently by
    CaDiCaL 1.9.5 (Tseitin CNF, conflict budget) and Z3 5.5.0.0 (`bit-blast -> sat`, `rlimit`) —
    after `x * CONST -> sum of shifts` rewriting. Any diverging preimage receives a fresh
    Ackermann-congruent digest variable and is decided against the whole-call exit miter.
  * Exact worst-case Prague frame gas under the three proven WOTS+C fixed-sum constraints
    (`sum_{i=0}^{63} d_{l,i} == 128` for `l = 0, 1, 2`), cross-checked on `anvil` (`revm` Prague).
"""
import json
import os
from pathlib import Path
import sys
import time

import z3

from . import bitblast_sat as B
from . import bitcanon as BC
from . import evm_disasm as D
from . import evm_miter as E
from . import evm_staged_keccak as SK
from . import sphincs_evm_reference as R
from . import symbolic_evm as S
from .bitcanon import Canon
from .common import Counterexample, RatchetError, canonical, exact_keys, require, sha256_hex, strict_json
from .keccak_ref import keccak256

CHECKER = 'evm-staged-sphincs-v1'
FORMAT = 'evm-staged-sphincs-v1'
METRIC = 'exec_gas'
TARGETS = Path(__file__).resolve().parent / 'targets'
TARGET_ROOTS = [TARGETS]
MAX_ARTIFACT = 1024 * 1024
CADICAL_BUDGET = 4_000_000
EXIT_CADICAL_BUDGET = 250_000
Z3_RLIMIT = 400_000_000
LOCAL_MERGE_PATHS = 64
LOCAL_MERGE_STEPS = 4_000
SPHINCS_LIMITS = {
    'steps_path': 400_000,
    'steps_total': 2_000_000,
    'hash': 4096,
    'memory': 1 << 20,
}
TOOL_PINS = {
    'z3-solver': '5.5.0.0',
    'python-sat': '1.9.dev25',
    'cadical': '1.9.5',
    'foundry': E.TOOL_PINS['foundry'],
    'hardfork': 'prague',
    'solc': E.SOLC_PIN,
    'python3': '3.12',
}
DEFAULT_VECTOR_PATH = (
    Path(__file__).resolve().parents[1]
    / 'tests' / 'fixtures' / 'ratchet' / 'sphincs' / 'ethlib_vector_7804.hex'
)


# ----------------------------------------------------------------------------- fixtures & concrete screen


def load_ethlib_vector(path=None):
    vec_path = Path(path) if path is not None else DEFAULT_VECTOR_PATH
    require(vec_path.is_file(), 'Missing EthLib leanSPHINCS test vector fixture: %s' % vec_path)
    vec = bytes.fromhex(vec_path.read_text(encoding='utf-8').strip())
    require(len(vec) == R.CALLDATA_BYTES, 'EthLib vector must be %d bytes' % R.CALLDATA_BYTES)
    return vec


def _concrete_test_vectors(valid_vec):
    """Deterministic concrete probe suite: 1 valid EthLib vector + length & component perturbations."""
    flip = lambda b, idx: b[:idx] + bytes([b[idx] ^ 1]) + b[idx + 1:]
    return [
        ('ethlib_valid_7804', valid_vec, True, False),
        ('empty_0', b'', False, True),
        ('claim_only_64', valid_vec[:64], False, True),
        ('short_7803', valid_vec[:R.CALLDATA_BYTES - 1], False, True),
        ('trailing_7805', valid_vec + b'\x00', False, True),
        ('trailing_7836', valid_vec + b'\xff' * 32, False, True),
        ('tamper_pk_seed', flip(valid_vec, 0), False, False),
        ('tamper_pk_root_low_bit', flip(valid_vec, 31), False, False),
        ('tamper_pk_root_high_bit', flip(valid_vec, 16), False, False),
        ('tamper_msg', flip(valid_vec, 47), False, False),
        ('tamper_randomizer', flip(valid_vec, 64), False, False),
        ('tamper_fors_secret', flip(valid_vec, 80), False, False),
        ('tamper_fors_merkle_sib', flip(valid_vec, 96), False, False),
        ('tamper_l0_counter', flip(valid_vec, R.LAYER_OFFSETS[0] + 3), False, False),
        ('tamper_l1_chain_val', flip(valid_vec, R.LAYER_OFFSETS[1] + 20), False, False),
        ('tamper_l2_merkle_sib', flip(valid_vec, R.LAYER_OFFSETS[2] + 1028), False, False),
    ]


def concrete_prescreen(code, anvil=None, valid_vec=None):
    """Concrete verification on the EthLib vector and tampered/wrong-length probes."""
    vec = load_ethlib_vector() if valid_vec is None else bytes(valid_vec)
    accept_gas = None
    checked = 0
    for name, cd, want_valid, bad_length in _concrete_test_vectors(vec):
        spec_ok = R.verify_calldata(cd)
        require(spec_ok is want_valid, 'Internal leanSPHINCS probe mismatch on ' + name)
        ok, ret, gas, reason = S.run_concrete(code, cd, limits=SPHINCS_LIMITS)
        if anvil is not None:
            r_ok, r_ret, r_gas = anvil.measure(code, cd)
            require(r_ok == ok and r_ret == ret and r_gas == gas,
                    'revm disagrees with symbolic_evm concrete runner on %s (revm=%s/%d vs %s/%d)'
                    % (name, r_ok, r_gas, ok, gas))
        checked += 1
        if want_valid:
            if not (ok and reason == 'return' and ret == R.WORD_ONE):
                raise Counterexample(
                    'Candidate rejects or misformats valid EthLib leanSPHINCS vector (%s): ok=%s reason=%s ret=0x%s'
                    % (name, ok, reason, ret.hex()[:64]),
                    calldata=cd, stage='concrete_prescreen', probe=name)
            accept_gas = gas
        elif bad_length:
            if ok or reason != 'revert' or len(ret) != 0:
                raise Counterexample(
                    'Candidate violates strict %d-byte calldata check on %s (%d B): ok=%s reason=%s ret=0x%s'
                    % (R.CALLDATA_BYTES, name, len(cd), ok, reason, ret.hex()[:64]),
                    calldata=cd, stage='calldatasize_guard', probe=name)
        else:
            if ok and ret == R.WORD_ONE:
                raise Counterexample(
                    'Candidate FALSELY ACCEPTS invalid 7,804-byte vector (%s)!' % name,
                    calldata=cd, stage='concrete_prescreen', probe=name)
            if not ((not ok and reason == 'revert' and len(ret) == 0)
                    or (ok and reason == 'return' and ret == R.WORD_ZERO)):
                raise Counterexample(
                    'Candidate halts with non-canonical rejection on %s: ok=%s reason=%s ret=0x%s'
                    % (name, ok, reason, ret.hex()[:64]),
                    calldata=cd, stage='concrete_prescreen', probe=name)
    return {'probes': checked, 'accept_gas': accept_gas}


# ----------------------------------------------------------------------------- static CFG post-dominators


VIRTUAL_EXIT = -1


def compute_ipdoms(code):
    """Map each JUMPI instruction pc -> immediate post-dominator pc (or None if virtual exit)."""
    instrs, jumpdests = D.disassemble(code)
    if not instrs:
        return {}
    block_starts = {0} | set(jumpdests)
    for idx, (pc, op, _) in enumerate(instrs):
        if op in (0x00, 0x56, 0x57, 0xf3, 0xfd, 0xfe) and idx + 1 < len(instrs):
            block_starts.add(instrs[idx + 1][0])
    starts = sorted(block_starts)
    start_of = {}
    blocks = {}
    cur_start = 0
    for idx, ins in enumerate(instrs):
        pc = ins[0]
        if pc in block_starts:
            cur_start = pc
            blocks[cur_start] = []
        blocks[cur_start].append((idx, ins))
        start_of[pc] = cur_start

    succ = {}
    jumpi_block = {}
    for b_pc, items in blocks.items():
        last_idx, (last_pc, last_op, _) = items[-1]
        nxt_pc = instrs[last_idx + 1][0] if last_idx + 1 < len(instrs) else None
        prev_imm = None
        if len(items) >= 2:
            _, (_, prev_op, p_imm) = items[-2]
            if 0x5f <= prev_op <= 0x7f and p_imm in jumpdests:
                prev_imm = p_imm
        if last_op in (0x00, 0xf3):
            succ[b_pc] = [VIRTUAL_EXIT]
        elif last_op in (0xfd, 0xfe):
            succ[b_pc] = []
        elif last_op == 0x56:
            succ[b_pc] = [prev_imm] if prev_imm is not None else []
        elif last_op == 0x57:
            out = []
            if nxt_pc is not None:
                out.append(nxt_pc)
            if prev_imm is not None and prev_imm not in out:
                out.append(prev_imm)
            succ[b_pc] = out
            jumpi_block[last_pc] = b_pc
        else:
            succ[b_pc] = [nxt_pc] if nxt_pc is not None else [VIRTUAL_EXIT]

    # Restrict to blocks that can reach VIRTUAL_EXIT (RETURN/STOP).
    rev = {VIRTUAL_EXIT: []}
    for b_pc in starts:
        rev[b_pc] = []
    for b_pc, outs in succ.items():
        for s_pc in outs:
            rev.setdefault(s_pc, []).append(b_pc)
    can_return = {VIRTUAL_EXIT}
    queue = [VIRTUAL_EXIT]
    while queue:
        cur = queue.pop()
        for prev in rev.get(cur, ()):
            if prev not in can_return:
                can_return.add(prev)
                queue.append(prev)

    ret_blocks = [b for b in starts if b in can_return]
    all_nodes = set(ret_blocks) | {VIRTUAL_EXIT}
    pdom = {VIRTUAL_EXIT: {VIRTUAL_EXIT}}
    for b in ret_blocks:
        pdom[b] = set(all_nodes)
    changed = True
    while changed:
        changed = False
        for b in ret_blocks:
            s_ret = [s for s in succ[b] if s in can_return]
            new_pdom = {b} | (set.intersection(*(pdom[s] for s in s_ret)) if s_ret else set())
            if new_pdom != pdom[b]:
                pdom[b] = new_pdom
                changed = True

    ipdom_of_jumpi = {}
    for j_pc, b_pc in jumpi_block.items():
        if b_pc not in can_return:
            ipdom_of_jumpi[j_pc] = None
            continue
        strict = pdom[b_pc] - {b_pc}
        ip = None
        for cand in strict:
            if len(pdom[cand]) == len(strict):
                ip = cand
                break
        ipdom_of_jumpi[j_pc] = None if (ip is None or ip == VIRTUAL_EXIT) else ip
    return ipdom_of_jumpi


# ----------------------------------------------------------------------------- symbolic leanSPHINCS spec & staged oracle


def _bv8(b):
    return z3.BitVecVal(b, 8) if isinstance(b, int) else b


def _word_to_bytes(word, byte_len):
    if isinstance(word, int):
        return list(word.to_bytes(byte_len, 'big'))
    return [S._extract_byte_width(word, byte_len, i) if hasattr(S, '_extract_byte_width')
            else z3.simplify(z3.Extract(8 * (byte_len - i) - 1, 8 * (byte_len - 1 - i), word), **S.SIMPLIFY)
            for i in range(byte_len)]


def _bytes16_of_u256(u256_term):
    if isinstance(u256_term, int):
        return list(u256_term.to_bytes(32, 'big')[:16])
    return [z3.Extract(255 - 8 * i, 248 - 8 * i, u256_term) for i in range(16)]


def _adrs_spec_bytes(layer_int, tree_64, adrs_type_int, kp_32, ch_32, hi_32):
    out = list(layer_int.to_bytes(4, 'big')) + [0, 0, 0, 0]
    out += _word_to_bytes(tree_64, 8)
    out += list(adrs_type_int.to_bytes(4, 'big'))
    out += _word_to_bytes(kp_32, 4)
    out += _word_to_bytes(ch_32, 4)
    out += _word_to_bytes(hi_32, 4)
    return [x.as_long() if (not isinstance(x, int) and z3.is_bv_value(x)) else x for x in out]


def _mux_bytes(cond, true_bytes, false_bytes):
    out = []
    for tb, fb in zip(true_bytes, false_bytes):
        if isinstance(tb, int) and isinstance(fb, int) and tb == fb:
            out.append(tb)
        elif not isinstance(tb, int) and not isinstance(fb, int) and tb.eq(fb):
            out.append(tb)
        else:
            out.append(S.simp(z3.If(cond, _bv8(tb), _bv8(fb))))
    return out


class SphincsSpecModel:
    """Symbolic `Sphincs.verify` DAG over `7,804` symbolic calldata bytes and uninterpreted `KECCAK256`."""

    def __init__(self, cd_bytes):
        self.cd = list(cd_bytes)
        self.pk_seed = self.cd[0:16]
        self.pk_root = self.cd[16:32]
        self.msg = self.cd[32:64]
        self.rand_r = self.cd[64:80]
        self.pk_root_128 = z3.Concat(*[_bv8(b) for b in self.pk_root])

        # Stage 1: H_msg
        hprefix = self.rand_r + self.pk_seed + self.pk_root + self.msg
        self.hmsg_pre = (
            hprefix + [0, 0, 0, 0],
            hprefix + [0, 0, 0, 1],
        )
        self.d0 = z3.BitVec('spec_hmsg_0', 256)
        self.d1 = z3.BitVec('spec_hmsg_1', 256)
        self.idx_26 = z3.Concat(z3.Extract(9, 0, self.d0), z3.Extract(255, 240, self.d1))
        self.fors_leaves = [z3.Extract(255 - 10 * k, 246 - 10 * k, self.d0) for k in range(R.FORS_TREES)]

        # Stage 2: FORS (24 trees x (1 leaf + 10 Merkle nodes) + 1 T_k)
        ht0_tree = z3.ZeroExt(46, z3.Extract(25, 8, self.idx_26))
        ht0_leaf = z3.ZeroExt(24, z3.Extract(7, 0, self.idx_26))
        self.fors_leaf_nodes = {}   # k -> (preimage_64, var_256)
        self.fors_merkle_nodes = {} # (k, height_1_to_10) -> (preimage_80, var_256)
        fors_roots_concat = []
        for k in range(R.FORS_TREES):
            s_k = self.fors_leaves[k]
            t0_32 = z3.Concat(z3.BitVecVal(k, 22), s_k)
            base_off = 80 + R.FORS_OPENING_BYTES * k
            sec_16 = self.cd[base_off:base_off + 16]
            adrs0 = _adrs_spec_bytes(0, ht0_tree, R.ADRS_FORS_TREE, ht0_leaf, 0, t0_32)
            v0 = z3.BitVec('spec_fors_%d_0' % k, 256)
            self.fors_leaf_nodes[k] = (self.pk_seed + adrs0 + sec_16, v0)
            cur_16 = _bytes16_of_u256(v0)
            for z in range(R.FORS_HEIGHT):
                sib_16 = self.cd[base_off + 16 + 16 * z:base_off + 32 + 16 * z]
                bit_z = (z3.Extract(z, z, s_k) == z3.BitVecVal(1, 1))
                children = _mux_bytes(bit_z, sib_16 + cur_16, cur_16 + sib_16)
                tz_32 = z3.ZeroExt(z + 1, z3.Extract(31, z + 1, t0_32))
                adrs_z = _adrs_spec_bytes(0, ht0_tree, R.ADRS_FORS_TREE, ht0_leaf, z + 1, tz_32)
                vz = z3.BitVec('spec_fors_%d_%d' % (k, z + 1), 256)
                self.fors_merkle_nodes[(k, z + 1)] = (self.pk_seed + adrs_z + children, vz)
                cur_16 = _bytes16_of_u256(vz)
            fors_roots_concat.extend(cur_16)

        adrs_roots = _adrs_spec_bytes(0, ht0_tree, R.ADRS_FORS_ROOTS, ht0_leaf, 0, 0)
        self.fors_tk_var = z3.BitVec('spec_fors_tk', 256)
        self.fors_tk_node = (self.pk_seed + adrs_roots + fors_roots_concat, self.fors_tk_var)

        # Stages 3..5: Hypertree layers 0, 1, 2
        self.enc_nodes = {}         # l -> (preimage_68, var_256)
        self.digits = {}            # (l, i) -> 2-bit term
        self.sum_ok = {}            # l -> BoolRef
        self.chain_nodes = {}       # (l, i, start_d, step_t) -> (preimage_64, var_256)
        self.chain_axioms = []      # congruence within 6-node WOTS+C chain tables
        self.chain_axiom_records = []
        self.ots_nodes = {}         # l -> (preimage_1072, var_256)
        self.ht_merkle_nodes = {}   # (l, height_1_to_hL) -> (preimage_80, var_256)

        cur_msg_16 = _bytes16_of_u256(self.fors_tk_var)
        for l in range(R.LAYERS):
            h_l = R.LAYER_HEIGHTS[l]
            beta = 8 * l
            off = R.LAYER_OFFSETS[l]
            if l == 2:
                tree_64 = 0
            else:
                rem = 26 - (beta + h_l)
                tree_64 = z3.ZeroExt(64 - rem, z3.Extract(25, beta + h_l, self.idx_26))
            leaf_h = z3.Extract(beta + h_l - 1, beta, self.idx_26)
            leaf_32 = z3.ZeroExt(32 - h_l, leaf_h)

            adrs_enc = _adrs_spec_bytes(l, tree_64, R.ADRS_WOTS_ENC, leaf_32, 0, 0)
            d_terms = [z3.BitVec('spec_d_%d_%d' % (l, i), 2) for i in range(R.CHAINS)]
            enc_lo = z3.BitVec('spec_enc_lo_%d' % l, 128)
            enc_var = z3.Concat(*(d_terms + [enc_lo]))
            self.enc_nodes[l] = (self.pk_seed + adrs_enc + cur_msg_16 + self.cd[off:off + 4], enc_var)

            for i, dt in enumerate(d_terms):
                self.digits[(l, i)] = dt
            lvl = [z3.ZeroExt(6, dt) for dt in d_terms]
            while len(lvl) > 1:
                lvl = [lvl[2 * i + 1] + lvl[2 * i] for i in range(len(lvl) // 2)]
            total_8 = lvl[0]
            self.sum_ok[l] = (total_8 == z3.BitVecVal(R.TARGET_SUM, 8))

            endpoints_concat = []
            for i in range(R.CHAINS):
                sig_i = self.cd[off + 4 + 16 * i:off + 20 + 16 * i]
                d_i = d_terms[i]

                # Build the 6 chain-step hashes (d in 0..2, t in d..2)
                step_vars = {}
                for d_val in (0, 1, 2):
                    in_16 = sig_i
                    for t_val in range(d_val, 3):
                        adrs_c = _adrs_spec_bytes(l, tree_64, R.ADRS_WOTS_HASH, leaf_32, i, t_val)
                        u_var = z3.BitVec('spec_ch_%d_%d_%d_%d' % (l, i, d_val, t_val), 256)
                        self.chain_nodes[(l, i, d_val, t_val)] = (self.pk_seed + adrs_c + in_16, u_var)
                        step_vars[(d_val, t_val)] = (in_16, u_var)
                        in_16 = _bytes16_of_u256(u_var)

                # Congruence axioms between same-stepIdx nodes in this chain (t=1 and t=2):
                for (d_a, t_a), (in_a, u_a) in step_vars.items():
                    for (d_b, t_b), (in_b, u_b) in step_vars.items():
                        if t_a == t_b and d_a < d_b:
                            eq_in = z3.And([_bv8(a) == _bv8(b) for a, b in zip(in_a, in_b)])
                            ax_c = z3.Implies(eq_in, u_a == u_b)
                            self.chain_axioms.append(ax_c)
                            self.chain_axiom_records.append((eq_in, u_a, u_b, ax_c))

                end_0 = _bytes16_of_u256(step_vars[(0, 2)][1])
                end_1 = _bytes16_of_u256(step_vars[(1, 2)][1])
                end_2 = _bytes16_of_u256(step_vars[(2, 2)][1])
                end_i = _mux_bytes(
                    d_i == z3.BitVecVal(3, 2),
                    sig_i,
                    _mux_bytes(
                        d_i == z3.BitVecVal(2, 2),
                        end_2,
                        _mux_bytes(d_i == z3.BitVecVal(1, 2), end_1, end_0),
                    ),
                )
                endpoints_concat.extend(end_i)

            adrs_ots = _adrs_spec_bytes(l, tree_64, R.ADRS_WOTS_PK, leaf_32, 0, 0)
            ots_var = z3.BitVec('spec_ots_%d' % l, 256)
            self.ots_nodes[l] = (self.pk_seed + adrs_ots + endpoints_concat, ots_var)

            cur_16 = _bytes16_of_u256(ots_var)
            path_off = off + 4 + 16 * R.CHAINS
            for z in range(h_l):
                sib_16 = self.cd[path_off + 16 * z:path_off + 16 * (z + 1)]
                bit_z = (z3.Extract(z, z, leaf_h) == z3.BitVecVal(1, 1))
                children = _mux_bytes(bit_z, sib_16 + cur_16, cur_16 + sib_16)
                if z + 1 == h_l:
                    nidx_32 = 0
                else:
                    rem_h = h_l - (z + 1)
                    nidx_32 = z3.ZeroExt(32 - rem_h, z3.Extract(h_l - 1, z + 1, leaf_h))
                adrs_n = _adrs_spec_bytes(l, tree_64, R.ADRS_TREE, 0, z + 1, nidx_32)
                vn = z3.BitVec('spec_ht_%d_%d' % (l, z + 1), 256)
                self.ht_merkle_nodes[(l, z + 1)] = (self.pk_seed + adrs_n + children, vn)
                cur_16 = _bytes16_of_u256(vn)
            cur_msg_16 = cur_16

        self.top_root_16 = cur_msg_16
        self.top_root_128 = z3.Concat(*[_bv8(b) for b in self.top_root_16])
        self.root_eq = (self.top_root_128 == self.pk_root_128)
        self.all_sums_ok = z3.And(self.sum_ok[0], self.sum_ok[1], self.sum_ok[2])
        self.spec_valid = z3.And(self.all_sums_ok, self.root_eq)

    def all_spec_hashes(self):
        """List of `(size, preimage_bytes, digest_var)` in strict topological DAG creation order."""
        out = [
            (84, self.hmsg_pre[0], self.d0),
            (84, self.hmsg_pre[1], self.d1),
        ]
        for k in range(R.FORS_TREES):
            pre0, v0 = self.fors_leaf_nodes[k]
            out.append((64, pre0, v0))
            for h in range(1, R.FORS_HEIGHT + 1):
                prez, vz = self.fors_merkle_nodes[(k, h)]
                out.append((80, prez, vz))
        out.append((432, self.fors_tk_node[0], self.fors_tk_node[1]))
        for l in range(R.LAYERS):
            pre_e, var_e = self.enc_nodes[l]
            out.append((68, pre_e, var_e))
            for i in range(R.CHAINS):
                for d_val in (0, 1, 2):
                    for t_val in range(d_val, 3):
                        pre_c, var_c = self.chain_nodes[(l, i, d_val, t_val)]
                        out.append((64, pre_c, var_c))
            pre_o, var_o = self.ots_nodes[l]
            out.append((1072, pre_o, var_o))
            for z in range(1, R.LAYER_HEIGHTS[l] + 1):
                pre_h, var_h = self.ht_merkle_nodes[(l, z)]
                out.append((80, pre_h, var_h))
        return out


def _eval_byte_under(term, subs):
    if isinstance(term, int):
        return term
    e = z3.simplify(z3.substitute(term, *subs) if subs else term)
    return e.as_long() if z3.is_bv_value(e) else None


def _eval_byte_zero(term):
    if isinstance(term, int):
        return term
    subs = [(v, z3.BitVecVal(0, v.size())) for v in B.free_inputs([term]).values()]
    return _eval_byte_under(term, subs)


def _preimage_diffs(entries, spec_bytes):
    """Build 128-bit / 8-bit disequality literals equal to `entries != spec_bytes` with minimal Z3 Extract calls."""
    n = len(spec_bytes)
    diffs = []
    pos = 0
    while pos < n:
        first = entries[pos]
        if pos + 32 <= n and isinstance(first, tuple) and first[1] == 0:
            w = first[0]
            if all(isinstance(entries[pos + i], tuple) and entries[pos + i][1] == i and entries[pos + i][0].eq(w)
                   for i in range(32)):
                hi_spec = z3.simplify(z3.Concat(*[_bv8(b) for b in spec_bytes[pos:pos + 16]]), **S.SIMPLIFY)
                lo_spec = z3.simplify(z3.Concat(*[_bv8(b) for b in spec_bytes[pos + 16:pos + 32]]), **S.SIMPLIFY)
                hi_cand = z3.simplify(z3.Extract(255, 128, w), **S.SIMPLIFY)
                lo_cand = z3.simplify(z3.Extract(127, 0, w), **S.SIMPLIFY)
                if not hi_cand.eq(hi_spec):
                    diffs.append(hi_cand != hi_spec)
                if not lo_cand.eq(lo_spec):
                    diffs.append(lo_cand != lo_spec)
                pos += 32
                continue
        if pos + 16 <= n and isinstance(first, tuple) and first[1] in (0, 16):
            w = first[0]
            base_k = first[1]
            if all(isinstance(entries[pos + i], tuple) and entries[pos + i][1] == base_k + i and entries[pos + i][0].eq(w)
                   for i in range(16)):
                sp16 = z3.simplify(z3.Concat(*[_bv8(b) for b in spec_bytes[pos:pos + 16]]), **S.SIMPLIFY)
                cd16 = z3.simplify(z3.Extract(255 - 8 * base_k, 128 - 8 * base_k, w), **S.SIMPLIFY)
                if not cd16.eq(sp16):
                    diffs.append(cd16 != sp16)
                pos += 16
                continue
        cb = S.byte_term(first)
        sb = spec_bytes[pos]
        if isinstance(cb, int) and isinstance(sb, int):
            if cb != sb:
                return False, [_bv8(cb) != _bv8(sb)]
        else:
            ct, st = _bv8(cb), _bv8(sb)
            if not ct.eq(st):
                diffs.append(ct != st)
        pos += 1
    return None, diffs


def _ast_size_le(term, limit=40):
    seen, stack = set(), [term]
    while stack:
        cur = stack.pop()
        cid = cur.get_id()
        if cid in seen:
            continue
        seen.add(cid)
        if len(seen) > limit:
            return False
        stack.extend(cur.children())
    return True


def _is_local_branch_cond(f):
    return len(S._vars(f)) <= 4 and _ast_size_le(f, 40)


def _sample_agree(entries, spec_bytes, path_conds):
    """Fast deterministic 2-point pre-filter before enqueuing an inductive stage equality proof."""
    early, diffs = _preimage_diffs(entries, spec_bytes)
    if early is False:
        return False, diffs
    if not diffs:
        return True, []
    combined = z3.Or(diffs) if len(diffs) > 1 else diffs[0]
    # 1. Try 2 deterministic assignments unconditionally in ONE DAG pass each (<1 ms even on 1,072 B).
    inputs = B.free_inputs([combined])
    uncond_ok = True
    for pattern in (0x00, 0xa5):
        subs = []
        for idx, v in enumerate(inputs.values()):
            w = v.size()
            val = 0
            for b in range(w // 8):
                val = (val << 8) | ((pattern + 17 * idx + 31 * b) & 0xff)
            if w % 8:
                val = (val << (w % 8)) | (pattern & ((1 << (w % 8)) - 1))
            subs.append((v, z3.BitVecVal(val, w)))
        r = z3.simplify(z3.substitute(combined, *subs)) if subs else z3.simplify(combined)
        if z3.is_true(r):
            uncond_ok = False
            break
    if uncond_ok:
        return True, diffs
    # 2. If unconditionally false (e.g. conditioned on local WOTS+C digit branch), test under local path slice.
    comb_vars = S._vars(combined)
    local = [f for f in path_conds if (S._vars(f) & comb_vars) and _is_local_branch_cond(f)]
    if not local:
        return False, diffs
    s = z3.SolverFor('QF_BV')
    s.set('rlimit', 200_000)
    s.add(*local)
    s.add(combined)
    return s.check() == z3.unsat, diffs


class _KnownBytes(BC.KnownBits):
    """Exact known-bit analyzer extended with non-wrapping `bvadd` high-zero propagation."""

    def _kb(self, e):
        if z3.is_app(e) and e.decl().kind() == z3.Z3_OP_BADD:
            w = e.size()
            m = (1 << w) - 1
            kbs = [self._get(c) for c in e.children()]
            if BC.disjoint([z for z, _ in kbs], m):
                z, o = m, 0
                for cz, co in kbs:
                    z, o = z & cz, o | co
                return z, o
            tz = min(BC._trailing(cz) for cz, _ in kbs)
            low_z = (1 << min(tz, w)) - 1
            max_sum = sum(m & ~cz for cz, _ in kbs)
            if max_sum <= m:
                high_z = m ^ ((1 << max_sum.bit_length()) - 1)
                return low_z | high_z, 0
            return low_z, 0
        return super()._kb(e)

    def byte_value(self, entry):
        """Return Python `int` `0..255` when all 8 bits of `entry` are provably constant, else `S.byte_term(entry)`."""
        if isinstance(entry, int):
            return entry
        if isinstance(entry, tuple):
            z, o = self(entry[0])
            sh = 248 - 8 * entry[1]
            bz, bo = (z >> sh) & 0xff, (o >> sh) & 0xff
            if (bz | bo) == 0xff:
                return bo
            return S.byte_term(entry)
        if z3.is_bv_value(entry):
            return entry.as_long()
        z, o = self(entry)
        if ((z | o) & 0xff) == 0xff:
            return o & 0xff
        return entry

    def prefix_zo(self, entries, max_bytes=64):
        """Return `(zero_mask, one_mask)` over the first `min(len(entries), max_bytes)` bytes."""
        z_acc = o_acc = 0
        for e in entries[:max_bytes]:
            if isinstance(e, int):
                bz, bo = 0xff ^ (e & 0xff), e & 0xff
            elif isinstance(e, tuple):
                zw, ow = self(e[0])
                sh = 248 - 8 * e[1]
                bz, bo = (zw >> sh) & 0xff, (ow >> sh) & 0xff
            elif z3.is_bv_value(e):
                v = e.as_long() & 0xff
                bz, bo = 0xff ^ v, v
            else:
                zw, ow = self(e)
                bz, bo = zw & 0xff, ow & 0xff
            z_acc = (z_acc << 8) | bz
            o_acc = (o_acc << 8) | bo
        return z_acc, o_acc


class StagedSphincsOracle:
    """Couples symbolic EVM `KECCAK256` calls to `SphincsSpecModel` stages with inductive obligations."""

    def __init__(self, calldata, spec):
        self.calldata = calldata
        self.spec = spec
        self.kb = _KnownBytes()
        self.canon = Canon()
        self.canon_simp = {}
        self.active_path = []
        self.stage_obligations = {
            'h_msg': [],
            'fors': [],
            'hypertree_0': [],
            'hypertree_1': [],
            'hypertree_2': [],
        }
        self.matched_counts = {k: 0 for k in self.stage_obligations}
        self.divergences = []
        self.extra_hashes = []   # (size, byts, canon_byts, var)
        self.const_hashes = {}

    def canon_byte(self, entry, b):
        if isinstance(b, int):
            return b
        if isinstance(entry, tuple):
            c = self.canon.term(entry[0], 255 - 8 * entry[1], 248 - 8 * entry[1])
        else:
            c = self.canon.term(b)
        if c is None:
            return b
        hit = self.canon_simp.get(c.get_id())
        if hit is None:
            out = z3.simplify(c, bv_le2extract=False)
            hit = self.canon_simp[c.get_id()] = (c, out.as_long() if z3.is_bv_value(out) else out)
        return hit[1]

    def _identify_target(self, size, entries):
        """Return (stage_name, label, target_preimage_bytes, target_u256_term) or None."""
        sp = self.spec
        at = lambda idx: S.byte_term(entries[idx])
        if size == 84:
            c83 = _eval_byte_zero(at(83))
            if c83 in (0, 1):
                return ('h_msg', 'hmsg_%d' % c83, sp.hmsg_pre[c83], sp.d0 if c83 == 0 else sp.d1)
            return None
        if size == 432:
            return ('fors', 'fors_tk', sp.fors_tk_node[0], sp.fors_tk_node[1])
        if size == 68:
            layer = _eval_byte_zero(at(19))
            if layer in (0, 1, 2):
                pre, var = sp.enc_nodes[layer]
                return ('hypertree_%d' % layer, 'l%d_encode' % layer, pre, var)
            return None
        if size == 1072:
            layer = _eval_byte_zero(at(19))
            if layer in (0, 1, 2):
                pre, var = sp.ots_nodes[layer]
                return ('hypertree_%d' % layer, 'l%d_ots_leaf' % layer, pre, var)
            return None
        if size == 80:
            layer = _eval_byte_zero(at(19))
            atype = _eval_byte_zero(at(35))
            height = _eval_byte_zero(at(43))
            if atype == R.ADRS_FORS_TREE and layer == 0 and isinstance(height, int) and 1 <= height <= R.FORS_HEIGHT:
                b46, b47 = _eval_byte_zero(at(46)), _eval_byte_zero(at(47))
                if b46 is not None and b47 is not None:
                    k = ((b46 << 8) | b47) >> (R.FORS_HEIGHT - height)
                    if 0 <= k < R.FORS_TREES:
                        pre, var = sp.fors_merkle_nodes[(k, height)]
                        return ('fors', 'fors_tree%d_h%d' % (k, height), pre, var)
            if atype == R.ADRS_TREE and layer in (0, 1, 2) and isinstance(height, int) and 1 <= height <= R.LAYER_HEIGHTS[layer]:
                pre, var = sp.ht_merkle_nodes[(layer, height)]
                return ('hypertree_%d' % layer, 'l%d_ht_h%d' % (layer, height), pre, var)
            return None
        if size == 64:
            layer = _eval_byte_zero(at(19))
            atype = _eval_byte_zero(at(35))
            ch = _eval_byte_zero(at(43))
            if atype == R.ADRS_FORS_TREE and layer == 0 and ch == 0:
                b46, b47 = _eval_byte_zero(at(46)), _eval_byte_zero(at(47))
                if b46 is not None and b47 is not None:
                    k = ((b46 << 8) | b47) >> R.FORS_HEIGHT
                    if 0 <= k < R.FORS_TREES:
                        pre, var = sp.fors_leaf_nodes[k]
                        return ('fors', 'fors_tree%d_leaf' % k, pre, var)
            if atype == R.ADRS_WOTS_HASH and layer in (0, 1, 2) and isinstance(ch, int) and 0 <= ch < R.CHAINS:
                return self._identify_wotsc_chain_step(layer, ch, at(47))
        return None

    def _identify_wotsc_chain_step(self, layer, ch, byte47):
        """Build conditional target preimage & digest for WOTS+C chain `(layer, ch)` on `active_path`."""
        sp = self.spec
        d_term = sp.digits[(layer, ch)]
        d_name = d_term.decl().name()

        local_path = [f for f in self.active_path if S._vars(f) <= {d_name}]
        cases = []
        for d_val in (0, 1, 2, 3):
            cond_d = (d_term == z3.BitVecVal(d_val, 2))
            if local_path and S.decide(local_path + [cond_d])[0] == z3.unsat:
                continue
            step_val = _eval_byte_under(byte47, [(d_term, z3.BitVecVal(d_val, 2))])
            if step_val is None or not (d_val <= step_val <= 2):
                return None
            pre, var = sp.chain_nodes[(layer, ch, d_val, step_val)]
            cases.append((d_val, pre, var))

        if not cases:
            return None
        _, cur_pre, cur_var = cases[-1]
        for d_val, pre, var in reversed(cases[:-1]):
            cond = (d_term == z3.BitVecVal(d_val, 2))
            cur_pre = _mux_bytes(cond, pre, cur_pre)
            cur_var = S.simp(z3.If(cond, var, cur_var))
        tag = 'l%d_ch%d_%s' % (layer, ch, '_'.join(str(c[0]) for c in cases))
        return ('hypertree_%d' % layer, tag, cur_pre, cur_var)

    def keccak(self, entries):
        target = self._identify_target(len(entries), entries)
        if target is not None:
            stage_name, label, spec_pre, spec_u256 = target
            local_p = [f for f in self.active_path if _is_local_branch_cond(f)]
            ok_sample, diffs = _sample_agree(entries, spec_pre, local_p)
            if ok_sample:
                self.matched_counts[stage_name] += 1
                if diffs:
                    # Split wide obligation sets (e.g. 64 endpoints of T_l) into small independent slices
                    # so each booleanized SAT query has O(1) input variables instead of 60,000 bits.
                    for k in range(0, len(diffs), 4):
                        self.stage_obligations[stage_name].append(
                            ('%s_s%d' % (label, k) if k else label, local_p, diffs[k:k + 4])
                        )
                return spec_u256
            self.divergences.append({'stage': stage_name, 'label': label, 'size': len(entries)})
        else:
            self.divergences.append({'stage': 'unmatched_domain', 'label': 'keccak_%dB' % len(entries), 'size': len(entries)})

        canon = tuple(self.kb.byte_value(e) for e in entries)
        zo = self.kb.prefix_zo(entries)
        var = z3.BitVec('keccak_div_%d' % len(self.extra_hashes), 256)
        b_terms = tuple(_bv8(b) for b in canon)
        self.extra_hashes.append((len(canon), b_terms, canon, zo, var))
        return var

    def extra_axiom_records(self):
        """Return `(prem, v_i, v_j, Implies(prem, v_i == v_j))` records for Ackermann congruence."""
        records = list(self.spec.chain_axiom_records)
        if not self.extra_hashes:
            return records

        def _hdr(sz, cn):
            if sz < 48:
                return (None, None, None)
            return (
                cn[19] if isinstance(cn[19], int) else None,
                cn[35] if isinstance(cn[35], int) else None,
                cn[43] if isinstance(cn[43], int) else None,
            )

        def _hdr_compat(h1, h2):
            for a, b in zip(h1, h2):
                if a is not None and b is not None and a != b:
                    return False
            return True

        spec_exact = {}
        spec_wild = {}
        for sz, pre, var in self.spec.all_spec_hashes():
            c_pre = tuple(self.kb.byte_value(b) for b in pre)
            zo_pre = self.kb.prefix_zo(c_pre)
            t_pre = tuple(_bv8(b) for b in c_pre)
            h = _hdr(sz, c_pre)
            item = (h, t_pre, c_pre, zo_pre, var)
            if None not in h:
                spec_exact.setdefault((sz, h), []).append(item)
            else:
                spec_wild.setdefault(sz, []).append(item)

        extra_by_size = {}
        for sz, bt, cn, zo, v in self.extra_hashes:
            extra_by_size.setdefault(sz, []).append((_hdr(sz, cn), bt, cn, zo, v))

        for sz, items in extra_by_size.items():
            ex_exact = {}
            ex_wild = []
            for idx, item in enumerate(items):
                h = item[0]
                if None not in h:
                    ex_exact.setdefault(h, []).append((idx, item))
                else:
                    ex_wild.append((idx, item))

            for idx_i, (hi, bt_i, cn_i, (zi, oi), v_i) in enumerate(items):
                if None not in hi:
                    cand_peers = [it for j, it in ex_exact.get(hi, ()) if j > idx_i]
                    cand_peers.extend(it for j, it in ex_wild if j > idx_i and _hdr_compat(hi, it[0]))
                else:
                    cand_peers = [it for it in items[idx_i + 1:] if _hdr_compat(hi, it[0])]
                for _, bt_j, cn_j, (zj, oj), v_j in cand_peers:
                    if ((zi & oj) | (oi & zj)) != 0:
                        continue
                    eqs = S.Shared._premise(bt_i, cn_i, bt_j, cn_j)
                    if eqs is not None:
                        prem = z3.And(eqs) if eqs else z3.BoolVal(True)
                        records.append((prem, v_i, v_j, z3.Implies(prem, v_i == v_j)))

                if None not in hi:
                    spec_peers = list(spec_exact.get((sz, hi), ()))
                    spec_peers.extend(it for it in spec_wild.get(sz, ()) if _hdr_compat(hi, it[0]))
                else:
                    spec_peers = [it for (s_sz, s_h), grp in spec_exact.items() if s_sz == sz and _hdr_compat(hi, s_h)
                                  for it in grp]
                    spec_peers.extend(it for it in spec_wild.get(sz, ()) if _hdr_compat(hi, it[0]))
                for _, bt_s, cn_s, (zs, os_), v_s in spec_peers:
                    if ((zi & os_) | (oi & zs)) != 0:
                        continue
                    eqs = S.Shared._premise(bt_i, cn_i, bt_s, cn_s)
                    if eqs is not None:
                        prem = z3.And(eqs) if eqs else z3.BoolVal(True)
                        records.append((prem, v_i, v_s, z3.Implies(prem, v_i == v_s)))
        return records

    def all_uf_hash_nodes(self):
        """Return `(node_idx, sz, b_terms, canon_bytes, var_u256)` in strict topological DAG order."""
        nodes = []
        for sz, pre, var in self.spec.all_spec_hashes():
            c_pre = tuple(self.kb.byte_value(b) for b in pre)
            t_pre = tuple(_bv8(b) for b in c_pre)
            nodes.append((len(nodes), sz, t_pre, c_pre, var))
        for sz, bt, cn, _, var in self.extra_hashes:
            nodes.append((len(nodes), sz, bt, cn, var))
        return nodes

    def extra_axioms(self):
        """Ackermann congruence axioms for any diverging/extra `KECCAK256` calls."""
        return [rec[3] for rec in self.extra_axiom_records()]


# ----------------------------------------------------------------------------- post-dominator merged symbolic machine


class MergedOutcome:
    __slots__ = ('path', 'ok', 'ret', 'gas_base', 'gas_forks', 'reason', 'steps')

    def __init__(self, path, ok, ret, gas_base, gas_forks, reason, steps):
        self.path = list(path)
        self.ok = ok
        self.ret = ret
        self.gas_base = gas_base
        self.gas_forks = list(gas_forks)
        self.reason = reason
        self.steps = steps


class MergedState(S.State):
    __slots__ = ('gas_forks',)

    def __init__(self, pc, stack, mem, msize, path, gas, steps, cds_min=0, visits=0, gas_forks=None):
        super().__init__(pc, stack, mem, msize, path, gas, steps, cds_min, visits)
        self.gas_forks = [] if gas_forks is None else list(gas_forks)

    def fork(self):
        return MergedState(self.pc, list(self.stack), dict(self.mem), self.msize, list(self.path),
                           self.gas, self.steps, self.cds_min, self.visits, list(self.gas_forks))


def _word_entry(mem, off):
    first = mem.get(off)
    if isinstance(first, tuple) and first[1] == 0:
        w = first[0]
        if all(isinstance(mem.get(off + i), tuple) and mem[off + i][1] == i and mem[off + i][0].eq(w) for i in range(32)):
            return w
    if all(isinstance(mem.get(off + i, 0), int) for i in range(32)):
        return int.from_bytes(bytes(mem.get(off + i, 0) for i in range(32)), 'big')
    return None


def _mux_u256(conds_vals):
    _, cur = conds_vals[-1]
    for cond, val in reversed(conds_vals[:-1]):
        if isinstance(val, int) and isinstance(cur, int) and val == cur:
            continue
        vt, ct = S.bv(val), S.bv(cur)
        if vt.eq(ct):
            cur = vt
        else:
            cur = S.simp(z3.If(cond, vt, ct))
    return cur


def _mux_byte(conds_vals):
    _, cur = conds_vals[-1]
    for cond, val in reversed(conds_vals[:-1]):
        if isinstance(val, int) and isinstance(cur, int) and val == cur:
            continue
        vt, ct = _bv8(val), _bv8(cur)
        if vt.eq(ct):
            cur = vt
        else:
            cur = S.simp(z3.If(cond, vt, ct))
    return cur


def _merge_states_at_join(states, base_path, base_gas, base_forks, any_sibling_halted):
    """Exact symbolic state merge of `states` sharing `(pc, len(stack), msize)`."""
    if len(states) == 1:
        return states[0]
    pc = states[0].pc
    msize = states[0].msize
    hlen = len(states[0].stack)
    base_len = len(base_path)

    deltas = []
    for st in states:
        dl = st.path[base_len:]
        deltas.append(z3.And(dl) if len(dl) > 1 else (dl[0] if dl else z3.BoolVal(True)))

    if any_sibling_halted:
        merged_path = list(base_path) + [z3.Or(deltas)]
    else:
        merged_path = list(base_path)

    # Merge stack slots
    merged_stack = []
    for k in range(hlen):
        vals = [st.stack[k] for st in states]
        first = vals[0]
        if all(isinstance(v, int) and v == first for v in vals):
            merged_stack.append(first)
        elif all(not isinstance(v, int) and v.eq(S.bv(first)) for v in vals):
            merged_stack.append(first)
        else:
            merged_stack.append(_mux_u256(list(zip(deltas, vals))))

    # Merge memory (preserving 32-byte word tuples wherever aligned words were stored)
    all_offs = set()
    for st in states:
        all_offs.update(st.mem.keys())
    merged_mem = {}
    handled = set()
    word_bases = sorted({off - (off % 32) for off in all_offs})
    for base in word_bases:
        words = [_word_entry(st.mem, base) for st in states]
        if all(w is not None for w in words):
            w0 = words[0]
            if all(isinstance(w, int) and w == w0 for w in words):
                SK.store_word(merged_mem, base, w0)
            elif all(not isinstance(w, int) and w.eq(S.bv(w0)) for w in words):
                SK.store_word(merged_mem, base, w0)
            else:
                SK.store_word(merged_mem, base, _mux_u256(list(zip(deltas, words))))
            handled.update(range(base, base + 32))

    for off in sorted(all_offs - handled):
        bvals = [S.byte_term(st.mem.get(off, 0)) for st in states]
        b0 = bvals[0]
        if all(isinstance(b, int) and b == b0 for b in bvals):
            if b0 != 0:
                merged_mem[off] = b0
        elif all(not isinstance(b, int) and b.eq(_bv8(b0)) for b in bvals):
            merged_mem[off] = b0
        else:
            merged_mem[off] = _mux_byte(list(zip(deltas, bvals)))

    # Exact piecewise gas accounting across the merged diamond/loop
    merged_forks = list(base_forks)
    branch_gases = []
    has_subforks = any(len(st.gas_forks) > len(base_forks) for st in states)
    if not has_subforks:
        d_gases = [st.gas - base_gas for st in states]
        if len(set(d_gases)) == 1:
            new_gas = base_gas + d_gases[0]
        else:
            min_dg = min(d_gases)
            new_gas = base_gas + min_dg
            for cond, dg in zip(deltas, d_gases):
                branch_gases.append((cond, dg - min_dg))
            merged_forks.append(branch_gases)
    else:
        # Flatten any nested sub-forks into one disjoint choice table
        flat_choices = []
        for cond, st in zip(deltas, states):
            sub_list = st.gas_forks[len(base_forks):]
            combos = [(z3.BoolVal(True), st.gas - base_gas)]
            for sf in sub_list:
                nxt = []
                for c_prev, g_prev in combos:
                    for c_sub, g_sub in sf:
                        nxt.append((z3.And(c_prev, c_sub), g_prev + g_sub))
                combos = nxt
            for c_sub, g_tot in combos:
                flat_choices.append((z3.simplify(z3.And(cond, c_sub), **S.SIMPLIFY), g_tot))
        min_dg = min(g for _, g in flat_choices)
        new_gas = base_gas + min_dg
        if any(g != min_dg for _, g in flat_choices):
            merged_forks.append([(c, g - min_dg) for c, g in flat_choices])

    max_steps = max(st.steps for st in states)
    min_cds = min(st.cds_min for st in states)
    return MergedState(pc, merged_stack, merged_mem, msize, merged_path, new_gas, max_steps, min_cds, 0, merged_forks)


class SphincsMachine(S.Machine):
    """Exact 256-bit symbolic EVM with `ipdom`-guided structured diamond & bounded-loop merging."""

    def __init__(self, code, shared, label, ipdoms, fixed_calldata=False, limits=None):
        super().__init__(code, shared, label, limits or SPHINCS_LIMITS)
        self.ipdoms = ipdoms
        self.fixed_calldata = fixed_calldata

    def calldata_word(self, st, off):
        if not self.fixed_calldata:
            return super().calldata_word(st, off)
        parts = [self.shared.calldata.byte(off + i) if off + i < S.U256 else 0 for i in range(32)]
        if all(isinstance(p, int) for p in parts):
            return int.from_bytes(bytes(parts), 'big')
        return S.simp(z3.Concat([_bv8(p) for p in parts]))

    def run_merged(self, start=None):
        S._VARS.clear()
        cd = self.shared.calldata
        if start is None:
            start = MergedState(0, [], {}, 0, list(cd.assumptions()), 0, 0)
        work = [start]
        outcomes = []
        while work:
            st = work.pop()
            self._drive_state(st, None, work, outcomes)
            require(len(outcomes) + len(work) <= S.MAX_PATHS, '%s: path budget exhausted' % self.label)
        return outcomes

    def _drive_state(self, st, stop_pc, work_out, outcomes):
        """Advance `st` until halt or `stop_pc` (when `stop_pc` is not None)."""
        code = self.code
        shared = self.shared
        while True:
            if stop_pc is not None and st.pc == stop_pc:
                work_out.append(st)
                return
            st.steps += 1
            self.total_steps += 1
            require(st.steps <= self.max_steps_path, '%s: per-path step budget exhausted' % self.label)
            require(self.total_steps <= self.max_steps_total, '%s: total step budget exhausted' % self.label)
            index = self.at.get(st.pc)
            if index is None:
                require(st.pc >= len(code), '%s: pc %d inside PUSH data' % (self.label, st.pc))
                outcomes.append(MergedOutcome(st.path, True, [], st.gas, st.gas_forks, 'stop (end of code)', st.steps))
                return
            pc, op, imm = self.instrs[index]
            st.gas += S.STATIC_GAS.get(op, 0)
            nxt = self.instrs[index + 1][0] if index + 1 < len(self.instrs) else len(code)

            try:
                if op == 0x20:
                    off, size = self.pop(st, 2)
                    size = S.concretize(size, st.path, 'KECCAK256 size')
                    require(size <= self.max_hash, '%s: KECCAK256 over more than %d bytes' % (self.label, self.max_hash))
                    off = S.concretize(off, st.path, 'KECCAK256 offset') if size else 0
                    st.gas += 30 + 6 * S.words(size)
                    self.expand(st, off, size)
                    if hasattr(shared, 'active_path'):
                        shared.active_path = st.path
                    self.push(st, shared.keccak(self.read_bytes(st, off, size)))
                    st.pc = nxt
                    continue

                if op == 0x57:
                    dest, cond = self.pop(st, 2)
                    if isinstance(cond, int):
                        st.pc = self.jump(st, dest) if cond else nxt
                        continue
                    taken = z3.simplify(cond != 0, **S.SIMPLIFY)
                    fast_path = ([f for f in st.path if _is_local_branch_cond(f)]
                                 if _is_local_branch_cond(taken) else st.path)
                    can_jump = S.feasible(fast_path, taken)
                    can_fall = S.feasible(fast_path, z3.Not(taken))
                    if can_jump and not can_fall:
                        st.path.append(taken)
                        st.pc = self.jump(st, dest)
                        continue
                    if can_fall and not can_jump:
                        st.path.append(z3.Not(taken))
                        st.pc = nxt
                        continue
                    if not can_jump and not can_fall:
                        raise RatchetError('%s: infeasible path reached JUMPI' % self.label)

                    # True symbolic fork: use immediate post-dominator `join_pc` to converge locally!
                    target_pc = self.jump(st, dest)
                    join_pc = self.ipdoms.get(pc)
                    st_fall = st.fork()
                    st_fall.path.append(z3.Not(taken))
                    st_fall.pc = nxt
                    st_jump = st.fork()
                    st_jump.path.append(taken)
                    st_jump.pc = target_pc

                    if join_pc is None or (stop_pc is not None and join_pc == stop_pc):
                        work_out.append(st_fall)
                        st = st_jump
                        continue

                    merged_list = self._converge_region(
                        [st_jump, st_fall], join_pc, st.path, st.gas, st.gas_forks, outcomes
                    )
                    if not merged_list:
                        return
                    for extra_st in merged_list[1:]:
                        work_out.append(extra_st)
                    st = merged_list[0]
                    continue

                if op in (0xf3, 0xfd):
                    off, size = self.pop(st, 2)
                    size = S.concretize(size, st.path, 'return size')
                    require(size <= S.MAX_RETURN, '%s: return data above %d bytes' % (self.label, S.MAX_RETURN))
                    off = S.concretize(off, st.path, 'return offset') if size else 0
                    self.expand(st, off, size)
                    data = self.read_bytes(st, off, size)
                    outcomes.append(MergedOutcome(
                        st.path, op == 0xf3, data, st.gas, st.gas_forks,
                        'return' if op == 0xf3 else 'revert', st.steps
                    ))
                    return

                if op == 0x00:
                    outcomes.append(MergedOutcome(st.path, True, [], st.gas, st.gas_forks, 'stop', st.steps))
                    return

                # Delegate single-step semantics for all remaining static opcodes
                self._step_single_nonbranch(st, pc, op, imm, nxt)
            except S.Halt as halt:
                outcomes.append(MergedOutcome(st.path, False, [], None, [], halt.reason, st.steps))
                return

    def _converge_region(self, sub_states, join_pc, base_path, base_gas, base_forks, outcomes):
        """Drive `sub_states` until each halts or reaches `join_pc`, then merge compatible arrivals."""
        pending = list(sub_states)
        arrived = []
        out_count_before = len(outcomes)
        start_steps = max(s.steps for s in sub_states)
        while pending:
            require(len(pending) + len(arrived) <= LOCAL_MERGE_PATHS,
                    '%s: local diamond/loop path budget exceeded at join pc %d' % (self.label, join_pc))
            cur = pending.pop()
            require(cur.steps - start_steps <= LOCAL_MERGE_STEPS,
                    '%s: local diamond/loop step budget exceeded before join pc %d' % (self.label, join_pc))
            next_work = []
            self._drive_state(cur, join_pc, next_work, outcomes)
            for ns in next_work:
                if ns.pc == join_pc:
                    arrived.append(ns)
                else:
                    pending.append(ns)
        if not arrived:
            return []
        any_halted = (len(outcomes) > out_count_before)
        # Group arrived states by (pc, stack_height, msize) so incompatible shapes never unsoundly merge.
        groups = {}
        for s in arrived:
            key = (s.pc, len(s.stack), s.msize)
            groups.setdefault(key, []).append(s)
        if len(groups) == 1:
            only = next(iter(groups.values()))
            return [_merge_states_at_join(only, base_path, base_gas, base_forks, any_halted)]
        return [_merge_states_at_join(grp, base_path, base_gas, base_forks, True) for grp in groups.values()]

    def _step_single_nonbranch(self, st, pc, op, imm, nxt):
        code, shared = self.code, self.shared
        if op in S.CONCRETE:
            a, b = self.pop(st, 2)
            if isinstance(a, int) and isinstance(b, int):
                self.push(st, S.CONCRETE[op](a, b))
            elif op in (0x1b, 0x1c) and isinstance(a, int):
                if a >= 256:
                    self.push(st, 0)
                elif a == 0:
                    self.push(st, S.bv(b))
                else:
                    self.push(st, (S.bv(b) << a) if op == 0x1b else z3.LShR(S.bv(b), a))
            elif op in (0x16, 0x17, 0x18, 0x1b, 0x1c):
                self.push(st, S.SYMBOLIC[op](S.bv(a), S.bv(b)))
            else:
                self.push(st, S.simp(S.SYMBOLIC[op](S.bv(a), S.bv(b))))
        elif op in (0x08, 0x09):
            a, b, n = self.pop(st, 3)
            if all(isinstance(x, int) for x in (a, b, n)):
                self.push(st, 0 if n == 0 else ((a + b) if op == 0x08 else (a * b)) % n)
            else:
                self.push(st, S.simp((S.s_addmod if op == 0x08 else S.s_mulmod)(S.bv(a), S.bv(b), S.bv(n))))
        elif op == 0x0a:
            base, exponent = self.pop(st, 2)
            exponent = S.concretize(exponent, st.path, 'EXP exponent')
            st.gas += 10 + 50 * ((exponent.bit_length() + 7) // 8)
            if isinstance(base, int):
                self.push(st, pow(base, exponent, S.U256))
            else:
                acc, sq, e = S.ONE, base, exponent
                while e:
                    if e & 1:
                        acc = acc * sq
                    sq = sq * sq
                    e >>= 1
                self.push(st, S.simp(acc))
        elif op == 0x15:
            (a,) = self.pop(st, 1)
            self.push(st, int(a == 0) if isinstance(a, int) else S.simp(S.flag(a == 0)))
        elif op == 0x19:
            (a,) = self.pop(st, 1)
            self.push(st, a ^ S.MASK if isinstance(a, int) else ~S.bv(a))
        elif op == 0x34:
            self.push(st, 0)
        elif op == 0x35:
            (off,) = self.pop(st, 1)
            off = S.concretize(off, st.path, 'CALLDATALOAD offset')
            self.push(st, self.calldata_word(st, off))
        elif op == 0x36:
            self.push(st, shared.calldata.size)
        elif op in (0x37, 0x39):
            dst, src, size = self.pop(st, 3)
            size = S.concretize(size, st.path, 'copy size')
            st.gas += 3 + 3 * S.words(size)
            if size:
                dst = S.concretize(dst, st.path, 'copy destination')
                self.expand(st, dst, size)
                if op == 0x37 and not self.fixed_calldata and not isinstance(S.simp(src), int) \
                        and S.implied(st.path, z3.UGE(S.bv(src), S.bv(shared.calldata.size))):
                    for i in range(size):
                        st.mem[dst + i] = 0
                    st.pc = nxt
                    return
                src = S.concretize(src, st.path, 'copy source')
                known = (self.known_length(st, min(src + size, S.CDS_BOUND - 1))
                         if (op == 0x37 and not self.fixed_calldata) else 0)
                for i in range(size):
                    idx = src + i
                    if op == 0x37:
                        value = shared.calldata.byte(idx) if self.fixed_calldata else self.calldata_byte(idx, known)
                    else:
                        value = code[idx] if idx < len(code) else 0
                    st.mem[dst + i] = value
        elif op == 0x38:
            self.push(st, len(code))
        elif op == 0x50:
            self.pop(st, 1)
        elif op == 0x51:
            (off,) = self.pop(st, 1)
            off = S.concretize(off, st.path, 'MLOAD offset')
            self.expand(st, off, 32)
            self.push(st, self.mload(st, off))
        elif op == 0x52:
            off, value = self.pop(st, 2)
            off = S.concretize(off, st.path, 'MSTORE offset')
            self.expand(st, off, 32)
            self.mstore(st, off, S.simp(value))
        elif op == 0x53:
            off, value = self.pop(st, 2)
            off = S.concretize(off, st.path, 'MSTORE8 offset')
            self.expand(st, off, 1)
            st.mem[off] = value & 0xff if isinstance(value, int) else S._extract_byte(value, 31)
        elif op == 0x56:
            (dest,) = self.pop(st, 1)
            st.pc = self.jump(st, dest)
            return
        elif op == 0x58:
            self.push(st, pc)
        elif op == 0x59:
            self.push(st, 32 * st.msize)
        elif op == 0x5b:
            pass
        elif op == 0x5e:
            dst, src, size = self.pop(st, 3)
            size = S.concretize(size, st.path, 'MCOPY size')
            st.gas += 3 + 3 * S.words(size)
            if size:
                dst = S.concretize(dst, st.path, 'MCOPY destination')
                src = S.concretize(src, st.path, 'MCOPY source')
                self.expand(st, max(dst, src), size)
                chunk = self.read_bytes(st, src, size)
                for i, value in enumerate(chunk):
                    st.mem[dst + i] = value
        elif 0x5f <= op <= 0x7f:
            self.push(st, imm)
        elif 0x80 <= op <= 0x8f:
            n = op - 0x7f
            if len(st.stack) < n:
                raise S.Halt('stack underflow')
            self.push(st, st.stack[-n])
        elif 0x90 <= op <= 0x9f:
            n = op - 0x8f
            if len(st.stack) < n + 1:
                raise S.Halt('stack underflow')
            st.stack[-1], st.stack[-1 - n] = st.stack[-1 - n], st.stack[-1]
        elif op == 0xfe:
            raise S.Halt('INVALID')
        else:
            raise RatchetError('%s: opcode 0x%02x escaped the static gate' % (self.label, op))
        st.pc = nxt


# ----------------------------------------------------------------------------- dual-solver stage decider (CaDiCaL + Z3)


_UNFLAT_SIMP = {'bv_le2extract': False, 'flat': False}


def _simp_small_bool(term):
    if z3.is_true(term) or z3.is_false(term):
        return term
    if _ast_size_le(term, 16):
        return z3.simplify(term, **_UNFLAT_SIMP)
    return term


def _try_dual_unsat(stage_name, label, assumptions, bad_literals, budget=CADICAL_BUDGET, rlimit=Z3_RLIMIT):
    """Return `('unsat', report)` if BOTH CaDiCaL 1.9.5 and Z3 5.5.0.0 prove `assumptions => Not(Or(bad_literals))`,
    or `('sat', (solver_name, vals))` if a satisfying model of `assumptions & Or(bad_literals)` is found."""
    simp_bad = []
    for b in bad_literals:
        sb = _simp_small_bool(b)
        if z3.is_true(sb):
            simp_bad = [z3.BoolVal(True)]
            break
        if not z3.is_false(sb):
            simp_bad.append(sb)
    if not simp_bad:
        return 'unsat', {'cadical': 'trivial', 'z3': 'trivial', 'vars': 0, 'clauses': 0}

    simp_assump = []
    for a in assumptions:
        sa = _simp_small_bool(a)
        if z3.is_false(sa):
            return 'unsat', {'cadical': 'vacuous', 'z3': 'vacuous', 'vars': 0, 'clauses': 0}
        if not z3.is_true(sa):
            simp_assump.append(sa)

    rewritten, _ = B.mul_rewrite(simp_assump + simp_bad)
    path = rewritten[:len(simp_assump)]
    diffs = rewritten[len(simp_assump):]
    if not B.blastable(path + diffs):
        raise RatchetError('%s (%s): non-blastable symbolic multiplier/divider; failing closed' % (stage_name, label))
    inputs = B.free_inputs(path + diffs)
    miter = z3.Or(diffs) if len(diffs) > 1 else diffs[0]

    # 1. CaDiCaL 1.9.5
    nvars = nclauses = 0
    cadical_status = 'unsat'
    try:
        use_direct = bool(path) and len(path) <= 64
        base_assump = path if use_direct else []
        with B.CnfProblem(base_assump, [diffs], budget, inputs) as cnf:
            c_res, c_vals = cnf.check(0, '%s:%s' % (stage_name, label))
            nvars, nclauses = cnf.nvars, len(cnf.clauses)
        if c_res == 'sat' and not use_direct and path and not B.holds(path, inputs, c_vals):
            with B.CnfProblem(path, [diffs], budget, inputs) as again:
                c_res, c_vals = again.check(0, '%s:%s' % (stage_name, label))
                nvars, nclauses = again.nvars, len(again.clauses)
        if c_res == 'sat':
            return 'sat', ('CaDiCaL-1.9.5', c_vals)
    except RatchetError:
        # Re-associated wide arithmetic sum fallback: require exact BV->Int lifting UNSAT AND Z3 bit-blast UNSAT.
        l_res, _, _ = S._lifted(path + [miter], E.EQ_INT_RLIMIT)
        if l_res != z3.unsat:
            raise
        cadical_status = 'bv2int_unsat'

    # 2. Z3 5.5.0.0 independent bit-blaster + SAT
    z_query = (path + [miter]) if (path and len(path) <= 64) else [miter]
    z_res, z_vals = B.z3_decide(z_query, rlimit, inputs)
    if z_res == 'sat' and len(z_query) == 1 and path and not B.holds(path, inputs, z_vals):
        z_res, z_vals = B.z3_decide(path + [miter], rlimit, inputs)
    if z_res == 'sat':
        return 'sat', ('Z3', z_vals or {})
    if z_res != 'unsat':
        raise RatchetError('%s (%s): Z3 returned unknown within rlimit; not judged' % (stage_name, label))
    return 'unsat', {'cadical': cadical_status, 'z3': 'unsat', 'vars': nvars, 'clauses': nclauses}


def _dual_prove_unsat(stage_name, label, assumptions, bad_literals, budget=CADICAL_BUDGET, rlimit=Z3_RLIMIT):
    """Prove `assumptions => Not(Or(bad_literals))` UNSAT by BOTH CaDiCaL 1.9.5 and Z3 5.5.0.0."""
    status, payload = _try_dual_unsat(stage_name, label, assumptions, bad_literals, budget=budget, rlimit=rlimit)
    if status == 'sat':
        solver_name, vals = payload
        raise Counterexample(
            '%s (%s) UNSOUND: %s found a soundness counterexample model' % (stage_name, label, solver_name),
            stage=stage_name, obligation=label, solver=solver_name,
            witness={k: hex(v) for k, v in list(vals.items())[:12]})
    return payload


def _solve_smt2_chunk(job):
    """Worker task: prove every group assertion in `smt2` UNSAT by BOTH CaDiCaL 1.9.5 and Z3 5.5.0.0."""
    stage_name, labels, smt2, budget, rlimit = job
    parsed = list(z3.parse_smt2_string(smt2))
    require(len(parsed) == len(labels), '%s: SMT2 chunk assertion count mismatch' % stage_name)
    rewritten, muls = B.mul_rewrite(parsed)
    if not B.blastable(rewritten):
        return ('error', '%s: non-blastable preimage arithmetic; failing closed' % stage_name)
    groups = [[m] for m in rewritten]
    inputs = B.free_inputs(rewritten)
    with B.CnfProblem([], groups, budget, inputs) as cnf:
        for idx, label in enumerate(labels):
            res, vals = cnf.check(idx, '%s:%s' % (stage_name, label))
            if res == 'sat':
                return ('cex', stage_name, label, 'CaDiCaL-1.9.5',
                        {k: hex(v) for k, v in list(vals.items())[:12]})
        nvars, nclauses = cnf.nvars, len(cnf.clauses)
    z_miter = z3.Or(rewritten) if len(rewritten) > 1 else rewritten[0]
    z_res, z_vals = B.z3_decide([z_miter], rlimit, inputs)
    if z_res == 'sat':
        return ('cex', stage_name, labels[0], 'Z3',
                {k: hex(v) for k, v in list((z_vals or {}).items())[:12]})
    if z_res != 'unsat':
        return ('error', '%s: Z3 returned unknown within rlimit; not judged' % stage_name)
    return ('ok', stage_name, len(labels), muls, nvars, nclauses)


def _prepare_stage_chunks(stage_name, items, budget=CADICAL_BUDGET, rlimit=Z3_RLIMIT, chunk_size=12):
    jobs = []
    for base in range(0, len(items), chunk_size):
        sub = items[base:base + chunk_size]
        s = z3.Solver()
        labels = []
        for label, path, diffs in sub:
            d_or = z3.Or(diffs) if len(diffs) > 1 else diffs[0]
            miter = z3.And(*(list(path) + [d_or])) if path else d_or
            s.add(miter)
            labels.append(label)
        jobs.append((stage_name, labels, s.to_smt2(), budget, rlimit))
    return jobs


def _prove_all_stage_obligations(stage_order, obligations_by_stage, workers=1,
                                 budget=CADICAL_BUDGET, rlimit=Z3_RLIMIT):
    """Prove all preimage equality obligations across `stage_order`, optionally across `workers` processes."""
    t_all = time.monotonic()
    all_jobs = []
    stage_t0 = {}
    for st_name in stage_order:
        stage_t0[st_name] = time.monotonic()
        all_jobs.extend(_prepare_stage_chunks(st_name, obligations_by_stage[st_name], budget, rlimit))

    main_file = getattr(sys.modules.get('__main__'), '__file__', None)
    can_spawn = (main_file is None) or (main_file != '<stdin>' and os.path.isfile(main_file))
    if workers > 1 and len(all_jobs) > 1 and can_spawn:
        from concurrent.futures import ProcessPoolExecutor
        import multiprocessing
        with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context('spawn')) as pool:
            results = list(pool.map(_solve_smt2_chunk, all_jobs))
    else:
        results = [_solve_smt2_chunk(job) for job in all_jobs]

    elapsed_ms = int(1000 * (time.monotonic() - t_all))
    agg = {st: {'stage': st, 'obligations': 0, 'mul_rewritten': 0, 'vars': 0, 'clauses': 0, 'solve_ms': elapsed_ms}
           for st in stage_order}
    for r in results:
        kind = r[0]
        if kind == 'cex':
            _, st_name, label, solver_name, witness = r
            raise Counterexample(
                '%s (%s) UNSOUND: %s found preimage divergence' % (st_name, label, solver_name),
                stage=st_name, obligation=label, solver=solver_name, witness=witness)
        if kind == 'error':
            raise RatchetError(r[1])
        _, st_name, cnt, muls, nvars, nclauses = r
        d = agg[st_name]
        d['obligations'] += cnt
        d['mul_rewritten'] += muls
        d['vars'] += nvars
        d['clauses'] += nclauses
    return [agg[st] for st in stage_order]


# ----------------------------------------------------------------------------- stage 0, exit miter & exact gas


class _Stage0Shared(S.Shared):
    """Lightweight uninterpreted `Shared` for Stage 0 (`cds != 7804`) without eager `Canon.term` overhead."""

    def canon_byte(self, entry, b):
        return b


def prove_stage0_calldatasize_guard(code, ipdoms):
    """Prove `cds != 7,804 => (revert and empty output)` over all `0 <= cds < 2^32`."""
    t0 = time.monotonic()
    # Fast concrete boundary probe on 7,803 B and 7,805 B first (catches missing/at-least checks in <5 ms):
    if DEFAULT_VECTOR_PATH.is_file():
        vec = load_ethlib_vector()
        for label_len, probe in (('7803B', vec[:R.CALLDATA_BYTES - 1]), ('7805B', vec + b'\x00')):
            ok_p, ret_p, _, reason_p = S.run_concrete(code, probe, limits=SPHINCS_LIMITS)
            if ok_p or reason_p != 'revert' or len(ret_p) != 0:
                raise Counterexample(
                    'calldatasize_guard UNSOUND on %s (%d B): ok=%s reason=%s ret=0x%s'
                    % (label_len, len(probe), ok_p, reason_p, ret_p.hex()[:64]),
                    calldata=probe, stage='calldatasize_guard')

    cd = S.Calldata()
    shared = _Stage0Shared(cd)
    neq_7804 = (cd.size32 != z3.BitVecVal(R.CALLDATA_BYTES, 32))
    start = MergedState(0, [], {}, 0, [neq_7804], 0, 0)
    machine = SphincsMachine(code, shared, 'stage0_cds_guard', ipdoms, fixed_calldata=False)
    outcomes = machine.run_merged(start)
    require(outcomes, 'stage0_cds_guard: no execution outcomes')
    axioms = shared.axioms() if len(shared.sym_hashes) <= 32 else []

    checked = 0
    for idx, o in enumerate(outcomes):
        if not o.ok and o.reason == 'revert' and len(o.ret) == 0:
            checked += 1
            continue
        # Any non-(revert, empty) outcome must be provably unreachable under cds != 7804!
        _sliced_dual_prove_unsat(
            'calldatasize_guard',
            'non_revert_outcome_%d_%s' % (idx, o.reason),
            axioms,
            o.path,
            [z3.BoolVal(True)],
        )
        checked += 1
    return {'stage': 'calldatasize_guard', 'outcomes': len(outcomes), 'checked': checked,
            'solve_ms': int(1000 * (time.monotonic() - t0))}


def _outcome_return_word(o):
    """Return `(is_32B, u256_term)` for a `return` outcome."""
    if len(o.ret) != 32:
        return False, None
    chunks = S.chunk_terms(o.ret)
    require(len(chunks) == 1 and chunks[0][0] == 256, 'Unexpected 32-byte return chunking')
    return True, S.bv(chunks[0][1])


def _flatten_and(term):
    out, stack = [], [term]
    while stack:
        cur = stack.pop()
        if z3.is_and(cur):
            stack.extend(reversed(cur.children()))
        elif not z3.is_true(cur):
            out.append(cur)
    return out


_DEFAULT_VAR_CACHE = {}


def _default_var_val(name, width):
    key = (name, width)
    hit = _DEFAULT_VAR_CACHE.get(key)
    if hit is None:
        raw = int.from_bytes(keccak256(('cegar_default:' + name).encode('utf-8')), 'big')
        hit = _DEFAULT_VAR_CACHE[key] = raw & ((1 << width) - 1)
    return hit


class _FastModelEval:
    """Memoized short-circuiting evaluator over `vals` + collision-free `_default_var_val`."""

    def __init__(self, vals):
        self.vals = vals
        self.memo = {}

    def eval(self, e):
        if isinstance(e, (int, bool)):
            return e
        eid = e.get_id()
        hit = self.memo.get(eid)
        if hit is not None:
            return hit[1]
        res = self._compute(e)
        self.memo[eid] = (e, res)
        return res

    def _compute(self, e):
        if z3.is_bv_value(e):
            return e.as_long()
        if z3.is_true(e):
            return True
        if z3.is_false(e):
            return False
        if not z3.is_app(e):
            return self._fallback(e)
        k = e.decl().kind()
        if k == z3.Z3_OP_UNINTERPRETED and e.num_args() == 0:
            nm = e.decl().name()
            if nm not in self.vals:
                self.vals[nm] = _default_var_val(nm, e.size()) if z3.is_bv(e) else int(bool(_default_var_val(nm, 1)))
            return self.vals[nm] if z3.is_bv(e) else bool(self.vals[nm])
        ch = e.children()
        if k == z3.Z3_OP_AND:
            return all(self.eval(c) for c in ch)
        if k == z3.Z3_OP_OR:
            return any(self.eval(c) for c in ch)
        if k == z3.Z3_OP_NOT:
            return not self.eval(ch[0])
        if k == z3.Z3_OP_IMPLIES:
            return (not self.eval(ch[0])) or self.eval(ch[1])
        if k == z3.Z3_OP_EQ:
            return self.eval(ch[0]) == self.eval(ch[1])
        if k == z3.Z3_OP_DISTINCT:
            vals = [self.eval(c) for c in ch]
            return len(set(vals)) == len(vals)
        if k == z3.Z3_OP_ITE:
            return self.eval(ch[1]) if self.eval(ch[0]) else self.eval(ch[2])
        if z3.is_bv(e):
            w = e.size()
            m = (1 << w) - 1
            if k == z3.Z3_OP_CONCAT:
                acc = 0
                for c in ch:
                    acc = (acc << c.size()) | self.eval(c)
                return acc
            if k == z3.Z3_OP_EXTRACT:
                hi, lo = e.params()
                return (self.eval(ch[0]) >> lo) & ((1 << (hi - lo + 1)) - 1)
            if k == z3.Z3_OP_ZERO_EXT:
                return self.eval(ch[0])
            if k == z3.Z3_OP_BAND:
                acc = m
                for c in ch:
                    acc &= self.eval(c)
                return acc
            if k == z3.Z3_OP_BOR:
                acc = 0
                for c in ch:
                    acc |= self.eval(c)
                return acc
            if k == z3.Z3_OP_BXOR:
                acc = 0
                for c in ch:
                    acc ^= self.eval(c)
                return acc & m
            if k == z3.Z3_OP_BNOT:
                return m ^ self.eval(ch[0])
            if k == z3.Z3_OP_BSHL:
                sh = self.eval(ch[1])
                return 0 if sh >= w else ((self.eval(ch[0]) << sh) & m)
            if k == z3.Z3_OP_BLSHR:
                sh = self.eval(ch[1])
                return 0 if sh >= w else (self.eval(ch[0]) >> sh)
            if k == z3.Z3_OP_BADD:
                return sum(self.eval(c) for c in ch) & m
            if k == z3.Z3_OP_BSUB:
                return (self.eval(ch[0]) - self.eval(ch[1])) & m
            if k == z3.Z3_OP_BMUL:
                acc = 1
                for c in ch:
                    acc = (acc * self.eval(c)) & m
                return acc
        if k == z3.Z3_OP_ULT:
            return self.eval(ch[0]) < self.eval(ch[1])
        if k == z3.Z3_OP_ULEQ:
            return self.eval(ch[0]) <= self.eval(ch[1])
        if k == z3.Z3_OP_UGT:
            return self.eval(ch[0]) > self.eval(ch[1])
        if k == z3.Z3_OP_UGEQ:
            return self.eval(ch[0]) >= self.eval(ch[1])
        return self._fallback(e)

    def _fallback(self, e):
        inps = B.free_inputs([e])
        subs = [
            (v, z3.BitVecVal(self.vals[n] if n in self.vals else _default_var_val(n, v.size()), v.size())
             if z3.is_bv(v) else z3.BoolVal(bool(self.vals[n] if n in self.vals else _default_var_val(n, 1))))
            for n, v in inps.items()
        ]
        r = z3.simplify(z3.substitute(e, *subs) if subs else e)
        return r.as_long() if z3.is_bv(e) else z3.is_true(r)


def _concat_leaves(term):
    out, stack = [], [term]
    while stack:
        cur = stack.pop()
        if z3.is_app(cur) and cur.decl().kind() == z3.Z3_OP_CONCAT:
            stack.extend(reversed(cur.children()))
        else:
            out.append(cur)
    return out


def _complete_and_find_uf_violations(uf_nodes, constrained_vals, active_pairs, max_batch=32):
    """Topologically complete `constrained_vals` into a congruence-closed `QF_UFBV` candidate model
    and return any `(pair_key, Implies(pre_i == pre_j, var_i == var_j))` conflicts among `uf_nodes`."""
    if not uf_nodes:
        return [], dict(constrained_vals)
    full_vals = dict(constrained_vals)
    ev = _FastModelEval(full_vals)
    uf_table = {}  # p_bytes -> (digest_u256, node_idx, bt, cn, var_u256)
    violated = []

    for node_idx, _, bt, cn, var_u256 in uf_nodes:
        p_bytes = bytes(ev.eval(b) for b in cn)
        if z3.is_const(var_u256) and var_u256.decl().kind() == z3.Z3_OP_UNINTERPRETED:
            nm = var_u256.decl().name()
            if nm not in constrained_vals:
                if p_bytes in uf_table:
                    d_val = uf_table[p_bytes][0]
                else:
                    d_val = int.from_bytes(keccak256(b'uf_node:' + p_bytes), 'big')
                    uf_table[p_bytes] = (d_val, node_idx, bt, cn, var_u256)
                full_vals[nm] = d_val
                continue
            d_val = constrained_vals[nm]
            full_vals[nm] = d_val
        else:
            cand_d = (uf_table[p_bytes][0] if p_bytes in uf_table
                      else int.from_bytes(keccak256(b'uf_node:' + p_bytes), 'big'))
            sh = var_u256.size()
            for c in _concat_leaves(var_u256):
                sh -= c.size()
                c_nm = c.decl().name()
                if c_nm not in constrained_vals:
                    full_vals[c_nm] = (cand_d >> sh) & ((1 << c.size()) - 1)
            d_val = ev.eval(var_u256)

        prev = uf_table.get(p_bytes)
        if prev is None:
            uf_table[p_bytes] = (d_val, node_idx, bt, cn, var_u256)
        else:
            prev_d, prev_idx, prev_bt, prev_cn, prev_var = prev
            pair_key = (prev_idx, node_idx)
            if prev_d != d_val and pair_key not in active_pairs:
                eqs = S.Shared._premise(prev_bt, prev_cn, bt, cn)
                require(eqs is not None, 'Topological UF collision had incompatible constant bytes')
                prem = z3.And(eqs) if eqs else z3.BoolVal(True)
                violated.append((pair_key, z3.Implies(prem, prev_var == var_u256)))
                if len(violated) >= max_batch:
                    break
    return violated, full_vals


def _cegar_dual_prove_unsat(stage_name, label, uf_nodes, core_assumptions, bad_literals,
                            budget=EXIT_CADICAL_BUDGET, rlimit=Z3_RLIMIT):
    """Exact lazy-Ackermann (CEGAR) dual-solver UNSAT prover with topological UF model completion."""
    active_axioms = []
    active_pairs = set()
    iters = 0
    while True:
        iters += 1
        status, payload = _try_dual_unsat(
            stage_name, label, active_axioms + list(core_assumptions), bad_literals,
            budget=budget, rlimit=rlimit,
        )
        if status == 'unsat':
            payload['cegar_iters'] = iters
            return payload
        solver_name, vals = payload
        violated, full_vals = _complete_and_find_uf_violations(uf_nodes, vals, active_pairs)
        if not violated:
            raise Counterexample(
                '%s (%s) UNSOUND: %s found a verified QF_UFBV counterexample model' % (stage_name, label, solver_name),
                stage=stage_name, obligation=label, solver=solver_name,
                witness={k: hex(v) for k, v in list(vals.items())[:12]},
                cegar_iters=iters,
            )
        for pair_key, ax in violated:
            active_pairs.add(pair_key)
            active_axioms.append(ax)


def _cegar_is_feasible(stage_name, label, uf_nodes, core_assumptions, cond):
    sc = _simp_small_bool(cond)
    if z3.is_false(sc):
        return False
    try:
        _cegar_dual_prove_unsat(stage_name, label, uf_nodes, core_assumptions, [sc])
        return False
    except Counterexample:
        return True


def _sliced_dual_prove_unsat(stage_name, label, satisfiable_pool, core_assumptions, bad_literals,
                             budget=EXIT_CADICAL_BUDGET):
    """Prove `satisfiable_pool + core_assumptions + [Or(bad_literals)]` UNSAT, slicing `satisfiable_pool`
    to the transitive variable cone of `core_assumptions + bad_literals`."""
    simp_bad = [sb for b in bad_literals for sb in [_simp_small_bool(b)] if not z3.is_false(sb)]
    if not simp_bad:
        return {'cadical': 'trivial', 'z3': 'trivial', 'vars': 0, 'clauses': 0}
    seed = list(core_assumptions) + simp_bad
    rel = S.relevant(satisfiable_pool, z3.And(seed) if len(seed) > 1 else seed[0]) if (satisfiable_pool and seed) else []
    return _dual_prove_unsat(stage_name, label, rel + list(core_assumptions), simp_bad, budget=budget)


def _prove_conjunction_unsat_via_tail_slice(stage_name, label, pool_and_path, uf_nodes=()):
    """Prove `And(uf_nodes + pool_and_path)` UNSAT (first trying the sound subset slice around the tail branch)."""
    if len(pool_and_path) > 1:
        tail_slice = S.relevant(pool_and_path, pool_and_path[-1])
        if 0 < len(tail_slice) < len(pool_and_path):
            try:
                return _cegar_dual_prove_unsat(stage_name, label, uf_nodes, tail_slice, [z3.BoolVal(True)],
                                               budget=EXIT_CADICAL_BUDGET)
            except Counterexample:
                pass  # Subset was SAT; decide the full conjunction below!
    return _cegar_dual_prove_unsat(stage_name, label, uf_nodes, pool_and_path, [z3.BoolVal(True)],
                                   budget=EXIT_CADICAL_BUDGET)


def prove_exit_equivalence(outcomes, spec, oracle):
    """Prove `(ok and ret == wordBytes(1)) <-> spec.spec_valid` and canonical reject ABI."""
    t0 = time.monotonic()
    require(outcomes, 'final_root_and_exit: no execution outcomes on 7,804 B calldata')
    uf_nodes = oracle.all_uf_hash_nodes() if oracle.extra_hashes else ()
    spec_parts = [spec.sum_ok[0], spec.sum_ok[1], spec.sum_ok[2], spec.root_eq]
    first_div = oracle.divergences[0] if oracle.divergences else None
    div_stage = first_div['stage'] if first_div else 'final_root_and_exit'
    div_note = (' (first divergence at %s:%s)' % (first_div['stage'], first_div['label'])) if first_div else ''

    accept_conds = []
    accept_outcomes = []
    # Check `o.ok == True` (soundness of accepting outcomes) FIRST so any false-accept mutant is
    # refuted immediately in milliseconds before checking UNSAT completeness of reverting paths.
    ordered_outcomes = sorted(enumerate(outcomes), key=lambda item: not item[1].ok)
    for idx, o in ordered_outcomes:
        p_cond = z3.And(o.path) if len(o.path) > 1 else (o.path[0] if o.path else z3.BoolVal(True))
        if not o.ok:
            if o.reason != 'revert' or len(o.ret) != 0:
                _cegar_dual_prove_unsat(div_stage, 'non_revert_trap_%d_%s' % (idx, o.reason),
                                        uf_nodes, o.path, [z3.BoolVal(True)])
                continue
            # Rejecting revert outcome: must NEVER be reachable when spec.spec_valid holds!
            if o.path:
                _prove_conjunction_unsat_via_tail_slice(
                    div_stage, 'completeness_revert_%d%s' % (idx, div_note),
                    spec_parts + list(o.path), uf_nodes=uf_nodes,
                )
            else:
                _cegar_dual_prove_unsat(div_stage, 'completeness_revert_%d%s' % (idx, div_note),
                                        uf_nodes, spec_parts, [z3.BoolVal(True)], budget=EXIT_CADICAL_BUDGET)
            continue

        # o.ok is True
        if o.reason != 'return' or len(o.ret) != 32:
            _cegar_dual_prove_unsat(div_stage, 'bad_return_shape_%d_%s' % (idx, o.reason),
                                    uf_nodes, o.path, [z3.BoolVal(True)])
            continue

        _, ret_word = _outcome_return_word(o)
        is_one = _simp_small_bool(ret_word == z3.BitVecVal(1, 256))
        is_zero = _simp_small_bool(ret_word == z3.BitVecVal(0, 256))

        # 1. Return value must always be canonical boolean wordBytes(0) or wordBytes(1).
        _cegar_dual_prove_unsat(div_stage, 'canonical_bool_word_%d' % idx,
                                uf_nodes, o.path, [z3.And(ret_word != z3.BitVecVal(0, 256),
                                                          ret_word != z3.BitVecVal(1, 256))])

        one_feasible = (True if (z3.is_true(is_one) and not o.path)
                        else _cegar_is_feasible(div_stage, 'one_feasible_%d' % idx, uf_nodes, o.path, is_one))

        # 2. Soundness: `(o.path & is_one) => (sum_ok[0] & sum_ok[1] & sum_ok[2] & root_eq)`
        if one_feasible:
            path_and_one = list(o.path) + ([] if z3.is_true(is_one) else [is_one])
            for p_idx, sp_part in enumerate(spec_parts):
                lbl = 'soundness_accept_%d_part%d%s' % (idx, p_idx, div_note)
                if not uf_nodes:
                    _sliced_dual_prove_unsat(div_stage, lbl, path_and_one, [], [z3.Not(sp_part)])
                else:
                    _cegar_dual_prove_unsat(div_stage, lbl, uf_nodes, path_and_one, [z3.Not(sp_part)])
            accept_conds.append(z3.And(p_cond, is_one))
            accept_outcomes.append((o, is_one))

        # 3. Completeness on wordBytes(0): `(o.path & is_zero & spec_valid)` must be UNSAT!
        if _cegar_is_feasible(div_stage, 'zero_feasible_%d' % idx, uf_nodes, o.path, is_zero):
            z_core = list(o.path) + ([] if z3.is_true(is_zero) else [is_zero])
            _prove_conjunction_unsat_via_tail_slice(
                div_stage, 'completeness_zero_%d%s' % (idx, div_note),
                spec_parts + z_core, uf_nodes=uf_nodes,
            )

    if not accept_outcomes:
        raise Counterexample('Candidate has NO feasible accepting path on 7,804 B calldata' + div_note,
                             stage=div_stage)

    # 4. Total coverage: `spec_valid => any_accept`
    if len(accept_conds) == 1:
        for c_idx, c_part in enumerate(_flatten_and(accept_conds[0])):
            lbl = 'total_accept_coverage_part%d%s' % (c_idx, div_note)
            if not uf_nodes:
                _sliced_dual_prove_unsat(div_stage, lbl, spec_parts, [], [z3.Not(c_part)])
            else:
                _cegar_dual_prove_unsat(div_stage, lbl, uf_nodes, spec_parts, [z3.Not(c_part)])
    else:
        any_accept = z3.Or(accept_conds)
        if not uf_nodes:
            _sliced_dual_prove_unsat(div_stage, 'total_accept_coverage' + div_note,
                                     spec_parts, [], [z3.Not(any_accept)])
        else:
            _cegar_dual_prove_unsat(div_stage, 'total_accept_coverage' + div_note,
                                    uf_nodes, spec_parts, [z3.Not(any_accept)])

    return {
        'stage': 'final_root_and_exit',
        'outcomes': len(outcomes),
        'accept_outcomes': len(accept_outcomes),
        'divergences': len(oracle.divergences),
        'solve_ms': int(1000 * (time.monotonic() - t0)),
        '_accept_list': accept_outcomes,
    }


def _extract_digit_cost_table(choices, spec):
    """If `choices` depends solely on one 2-bit WOTS+C digit `(l, i)`, return `(l, i, [g0, g1, g2, g3])`."""
    var_names = set()
    for cond, _ in choices:
        var_names |= set(S._vars(cond))
    if len(var_names) != 1:
        return None
    only_name = next(iter(var_names))
    if not only_name.startswith('spec_d_'):
        return None
    parts = only_name.split('_')
    if len(parts) != 4:
        return None
    layer, ch = int(parts[2]), int(parts[3])
    d_term = spec.digits[(layer, ch)]
    costs = [None] * 4
    for d_val in range(4):
        d_const = z3.BitVecVal(d_val, 2)
        matched = [g for cond, g in choices if z3.is_true(z3.simplify(z3.substitute(cond, (d_term, d_const))))]
        if len(matched) != 1:
            return None
        costs[d_val] = matched[0]
    return layer, ch, costs


def _knapsack_fixed_sum_max(cost_tables):
    """Exact max & min of `sum_{j} costs_j[d_j]` over `d_j in {0..3}` with `sum d_j == 128`."""
    if len(cost_tables) != R.CHAINS:
        return None
    neg_inf = -10 ** 18
    pos_inf = 10 ** 18
    dp_max = [neg_inf] * (R.TARGET_SUM + 1)
    dp_min = [pos_inf] * (R.TARGET_SUM + 1)
    dp_max[0] = 0
    dp_min[0] = 0
    for costs in cost_tables:
        nxt_max = [neg_inf] * (R.TARGET_SUM + 1)
        nxt_min = [pos_inf] * (R.TARGET_SUM + 1)
        for s in range(R.TARGET_SUM + 1):
            if dp_max[s] == neg_inf:
                continue
            for d_val in range(4):
                ns = s + d_val
                if ns <= R.TARGET_SUM:
                    v_hi = dp_max[s] + costs[d_val]
                    v_lo = dp_min[s] + costs[d_val]
                    if v_hi > nxt_max[ns]:
                        nxt_max[ns] = v_hi
                    if v_lo < nxt_min[ns]:
                        nxt_min[ns] = v_lo
        dp_max, dp_min = nxt_max, nxt_min
    return dp_max[R.TARGET_SUM], dp_min[R.TARGET_SUM]


def compute_exact_accepting_gas(accept_outcomes, spec, oracle):
    """Exact worst-case (and best-case) Prague frame gas over all valid accepting 7,804 B runs."""
    best_max = None
    best_min = None
    axioms = oracle.extra_axioms()

    for o, is_one in accept_outcomes:
        total_max = o.gas_base
        total_min = o.gas_base
        per_layer = {0: {}, 1: {}, 2: {}}
        generic_forks = []
        for choices in o.gas_forks:
            hit = _extract_digit_cost_table(choices, spec)
            if hit is not None and hit[1] not in per_layer[hit[0]]:
                per_layer[hit[0]][hit[1]] = hit[2]
            else:
                generic_forks.append(choices)

        for l in range(R.LAYERS):
            if len(per_layer[l]) == R.CHAINS:
                ordered = [per_layer[l][i] for i in range(R.CHAINS)]
                hi_l, lo_l = _knapsack_fixed_sum_max(ordered)
                total_max += hi_l
                total_min += lo_l
            else:
                for i in sorted(per_layer[l]):
                    costs = per_layer[l][i]
                    d_term = spec.digits[(l, i)]
                    generic_forks.append([(d_term == z3.BitVecVal(d, 2), costs[d]) for d in range(4)])

        if generic_forks:
            opt = z3.Optimize()
            opt.set('timeout', S.WALL_BACKSTOP_MS)
            opt.add(*axioms)
            opt.add(*o.path)
            opt.add(is_one)
            opt.add(spec.spec_valid)
            extra_gas = z3.IntVal(0)
            for choices in generic_forks:
                term = z3.IntVal(choices[-1][1])
                for cond, g in reversed(choices[:-1]):
                    term = z3.If(cond, z3.IntVal(g), term)
                extra_gas = extra_gas + term
            h = opt.maximize(extra_gas)
            require(opt.check() == z3.sat, 'Gas maximization failed closed (not judged)')
            val = opt.upper(h)
            require(z3.is_int_value(val), 'Symbolic gas bound not exact integer')
            total_max += val.as_long()
            total_min += min(min(g for _, g in ch) for ch in generic_forks)

        best_max = total_max if best_max is None else max(best_max, total_max)
        best_min = total_min if best_min is None else min(best_min, total_min)

    return {'max_gas': best_max, 'min_gas': best_min}


# ----------------------------------------------------------------------------- top-level proof & checker entry points


def prove_bytecode(code, anvil=None, workers=None, valid_vec=None, skip_prescreen=False):
    """Prove `IsLeanSphincsEvmVerifier` for `code`, or raise `Counterexample` / `RatchetError`."""
    t_start = time.monotonic()
    if workers is None:
        workers = min(8, os.cpu_count() or 1)
    code = bytes(code)
    D.disassemble(code)

    # 1. Fast concrete pre-screen (EthLib 7,804 B vector + length & component perturbations)
    t0 = time.monotonic()
    concrete = ({'probes': 0, 'accept_gas': None} if skip_prescreen
                else concrete_prescreen(code, anvil=anvil, valid_vec=valid_vec))
    t1 = time.monotonic()

    # 2. Static CFG post-dominators + Stage 0 symbolic calldata-length guard (`cds != 7804`)
    ipdoms = compute_ipdoms(code)
    stage0 = prove_stage0_calldatasize_guard(code, ipdoms)
    t2 = time.monotonic()

    # 3. Symbolic execution on 7,804-byte calldata with `ipdom` merging & staged `SphincsOracle`
    cd_vars = [z3.BitVec('cd_%d' % i, 8) for i in range(R.CALLDATA_BYTES)]
    with S.unflattened():
        spec = SphincsSpecModel(cd_vars)
        oracle = StagedSphincsOracle(SK.FixedCalldata(cd_vars), spec)
        machine = SphincsMachine(code, oracle, 'staged_sphincs_7804', ipdoms, fixed_calldata=True)
        outcomes = machine.run_merged()
    t3 = time.monotonic()

    # 4. Prove whole-call exit equivalence first (immediately refuting any soundness/sum/root/divergence
    #    mutant before spending compute on stage preimage batches), then discharge all stage obligations.
    stage_order = ('h_msg', 'fors', 'hypertree_0', 'hypertree_1', 'hypertree_2')
    stage_reports = [stage0]
    exit_rep = prove_exit_equivalence(outcomes, spec, oracle)
    stage_reports.extend(_prove_all_stage_obligations(stage_order, oracle.stage_obligations, workers=workers))
    accept_list = exit_rep.pop('_accept_list')
    stage_reports.append(exit_rep)
    t4 = time.monotonic()

    # 5. Exact worst-case Prague frame gas under WOTS+C fixed digit sum (T = 128 on all 3 layers)
    gas_bounds = compute_exact_accepting_gas(accept_list, spec, oracle)
    symbolic_gas = gas_bounds['max_gas']
    if concrete['accept_gas'] is not None:
        require(concrete['accept_gas'] <= symbolic_gas,
                'Concrete EthLib vector gas %d exceeds proven symbolic bound %d'
                % (concrete['accept_gas'], symbolic_gas))
        if gas_bounds['min_gas'] == symbolic_gas:
            require(concrete['accept_gas'] == symbolic_gas,
                    'Constant-sum symbolic gas %d differs from concrete gas %d'
                    % (symbolic_gas, concrete['accept_gas']))
    total_ms = int(1000 * (time.monotonic() - t_start))

    return {
        'ok': True,
        'verdict': 'SOUND',
        'checker': CHECKER,
        'metric': METRIC,
        'metric_value': symbolic_gas,
        'symbolic_gas': symbolic_gas,
        'min_accept_gas': gas_bounds['min_gas'],
        'concrete_accept_gas': concrete['accept_gas'],
        'intrinsic_keccak_calls': R.ACCEPT_KECCAK_CALLS,
        'intrinsic_keccak_gas': R.ACCEPT_INTRINSIC_KECCAK_GAS,
        'verify_permutations': R.ACCEPT_PERMUTATIONS,
        'bytecode_bytes': len(code),
        'bytecode_sha256': sha256_hex(code),
        'matched_stage_hashes': dict(oracle.matched_counts),
        'concrete': concrete,
        'stages': stage_reports,
        'timing_ms': {
            'concrete_ms': int(1000 * (t1 - t0)),
            'stage0_ms': int(1000 * (t2 - t1)),
            'explore_ms': int(1000 * (t3 - t2)),
            'solve_ms': int(1000 * (t4 - t3)),
            'total_ms': total_ms,
        },
    }


def check_bytecode(code, anvil=None, workers=None, valid_vec=None, skip_prescreen=False):
    """Structured `SOUND` / `UNSOUND` verdict wrapper for Gate A testing and diagnostics."""
    try:
        return prove_bytecode(code, anvil=anvil, workers=workers, valid_vec=valid_vec, skip_prescreen=skip_prescreen)
    except Counterexample as cx:
        return {
            'ok': False,
            'verdict': 'UNSOUND',
            'checker': CHECKER,
            'error_type': 'Counterexample',
            'reason': str(cx),
            'details': cx.details,
        }
    except RatchetError as err:
        return {
            'ok': False,
            'verdict': 'UNSOUND',
            'checker': CHECKER,
            'error_type': 'RatchetError',
            'reason': str(err),
            'details': {},
        }


# ----------------------------------------------------------------------------- artifact / run.py interface


def load_target(target_id):
    folders = [root / target_id for root in TARGET_ROOTS if isinstance(target_id, str)
               and root.is_dir() and target_id in {p.name for p in root.iterdir() if (p / 'target.json').is_file()}]
    require(len(folders) == 1, 'Unknown evm-staged-sphincs-v1 target')
    folder = folders[0]
    raw = (folder / 'target.json').read_bytes()
    target = strict_json(raw, 65536)
    exact_keys(target, {'id', 'checker', 'metric', 'direction', 'hardfork', 'interface', 'reference',
                        'baseline_value', 'min_step_delta', 'hard_bound', 'description'},
               {'require_source', 'upstream', 'max_codesize'})
    require(target['id'] == target_id and target['checker'] == CHECKER and target['metric'] == METRIC
            and target['direction'] == 'minimize' and target['hardfork'] == TOOL_PINS['hardfork'],
            'Target identity mismatch')
    E.check_epoch2_fields(target)
    ref = target['reference']
    exact_keys(ref, {'file', 'sha256'}, {'source', 'compiler'})
    code = D.parse_hex((folder / ref['file']).read_text(encoding='utf-8').strip())
    require(sha256_hex(code) == ref['sha256'], 'Reference bytecode does not match its pin')
    E.check_codesize(target, code, 'Reference')
    D.disassemble(code)
    return {'target': target, 'target_bytes': raw, 'reference': code, 'folder': folder}


def reference_hash(loaded):
    t = loaded['target']
    descriptor = {
        'checker': CHECKER,
        'target': t['id'],
        'metric': METRIC,
        'target_json_sha256': sha256_hex(loaded['target_bytes']),
        'reference_bytecode_sha256': sha256_hex(loaded['reference']),
        'tools': TOOL_PINS,
        'theorem': 'IsLeanSphincsEvmVerifier: cds != 7804 -> revert(empty); cds == 7804 -> (RETURN wordBytes(1) <-> Sphincs.verify)',
        'proof_rule': 'ipdom-merged staged preimage & exit miters proved UNSAT by CaDiCaL 1.9.5 and Z3 5.5.0.0',
        'metric_rule': 'exact worst-case Prague frame gas over sum d_i == 128 (l=0..2), witnessed on revm',
        'budgets': {'cadical_conflicts': CADICAL_BUDGET, 'z3_rlimit': Z3_RLIMIT, **SPHINCS_LIMITS},
    }
    if t.get('require_source') is True:
        descriptor['source_rule'] = 'bytecode == solc %s output of source, or stdout of the Python3 generator source' % E.SOLC_PIN
    return sha256_hex(canonical(descriptor))


def ratchet_config(target_id):
    loaded = load_target(target_id)
    t = loaded['target']
    return {
        'id': t['id'],
        'metric': METRIC,
        'direction': 'minimize',
        'baseline_value': t['baseline_value'],
        'min_step_delta': t['min_step_delta'],
        'hard_bound': t['hard_bound'],
        'checker': CHECKER,
        'reference_hash': reference_hash(loaded),
    }


def parse_artifact(artifact):
    exact_keys(artifact, {'format', 'bytecode'}, {'target', 'source', 'compiler'})
    require(artifact['format'] == FORMAT, 'Unsupported staged SPHINCS artifact format')
    if 'source' in artifact:
        require(isinstance(artifact['source'], str) and len(artifact['source'].encode('utf-8', 'surrogatepass')) <= SK.MAX_SOURCE,
                'Bounded source text required')
    if 'compiler' in artifact:
        SK.check_compiler(artifact['compiler'])
    code = D.parse_hex(artifact['bytecode'])
    D.disassemble(code)
    return artifact.get('target'), code


def verify_artifact(artifact, anvil=None, workers=None, solc=None):
    target_id, code = parse_artifact(artifact)
    loaded = load_target(target_id) if target_id is not None else None
    source_report = None
    if loaded is not None:
        E.check_codesize(loaded['target'], code, 'Candidate')
        source_report = SK.check_source(loaded['target'], artifact, code, solc)
        require(anvil is not None, 'revm (anvil) is required for enrolled target gas measurement')
    elif 'source' in artifact or 'compiler' in artifact:
        source_report = SK.check_source({'require_source': True}, artifact, code, solc)

    proof = prove_bytecode(code, anvil=anvil, workers=workers)
    gas = proof['symbolic_gas']
    report = {
        'verdict': proof['verdict'],
        'bytecode_bytes': proof['bytecode_bytes'],
        'intrinsic_keccak_calls': proof['intrinsic_keccak_calls'],
        'intrinsic_keccak_gas': proof['intrinsic_keccak_gas'],
        'verify_permutations': proof['verify_permutations'],
        'min_accept_gas': proof['min_accept_gas'],
        'concrete_accept_gas': proof['concrete_accept_gas'],
        'matched_stage_hashes': proof['matched_stage_hashes'],
        'timing_ms': proof['timing_ms'],
        'stages': proof['stages'],
        **({'anvil': anvil.version} if anvil is not None else {}),
        **({'source': source_report} if source_report else {}),
    }
    out = {
        'checker': CHECKER,
        'metric': METRIC,
        'metric_value': gas,
        'bytecode_sha256': proof['bytecode_sha256'],
        'report': report,
    }
    if loaded is not None:
        out['baseline_value'] = loaded['target']['baseline_value']
        out['reference_hash'] = reference_hash(loaded)
        out['target'] = target_id
    else:
        out['reference_hash'] = sha256_hex(canonical({'checker': CHECKER, 'prototype': True, 'tools': TOOL_PINS}))
    return out


def verify_bytes(raw, anvil=None, workers=None):
    return verify_artifact(strict_json(raw, MAX_ARTIFACT), anvil=anvil, workers=workers)


if __name__ == '__main__':
    from . import evm_gas
    with evm_gas.Anvil(evm_gas.binary_path()) as _anvil:
        print(json.dumps(verify_bytes(Path(sys.argv[1]).read_bytes(), _anvil, int(os.environ.get('WORKERS', '1'))), indent=1))
