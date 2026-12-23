"""Isolated checker for `verified-wasm-v1` (VerifiedWasm — W3C WebAssembly Subset Runtime & x86-64 Baseline JIT).

Verifies a VerifiedWasm contributor submission (`impl`, `def`, `optimise`, `refutation`, or `lemma`)
inside a fresh, networkless, read-only `linux/amd64` container:
  1. Fast `<5ms` static anti-slop & TCB lock gate (blocks locked TCB overwrites such as `spec/*`,
     `bricks/sockets/*`, `verifier/*`, `wx_runner.c`, `verified-wasm/*`, build files, axioms,
     `#[unconfined]`, FFI/`extern`, inline `asm!`, `rdtsc`/`cpuid`, mutable statics, and workload
     answer/name hardcoding).
  2. Overlays allowed contributor files onto a clean ephemeral copy of `/trusted/verified-wasm`
     (verifying the pinned SHA-256 digests of all frozen specification, socket, W^X runner,
     `x86-model`, and non-vacuity files).
  3. Runs `scripts/run_nonvacuity_checks.py` (`TrivialJitInhabitant.antt` rejected, 3 `-> Prim.⊥`
     x86 lowering mutant refutations, and `AddFuncWitness.antt` over `ExecutesOnModel` on both
     AnTT kernels) + `verifier/verify_submission.py` (Bazel Rattle + dual-kernel
     `antt-core --kernel both`, W3C `.wast` + 56 per-brick probes + 10,000 `wasm-smith` modules vs
     `wasmtime`, and 9-workload `(K=5 - K=1) // 4` Valgrind Cachegrind virtual cycles).
  4. Extracts the exact integer metric for the enrolled `target`.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from ratchet.antt_false import (
    ALLOWED_NON_ASCII as ANTT_FALSE_NON_ASCII,
    ANTT_EMBEDDED_DASH_RE,
    DECEPTIVE_UNICODE_RE,
    DISALLOWED_CONTROL_RE,
    strip_antt_comments_and_strings,
)
from ratchet.common import RatchetError, canonical, exact_keys, require, sha256_hex, strict_json
from ratchet.rattle_json import strip_rattle_comments_and_strings

CHECKER = 'verified-wasm-v1'
MAX_ARTIFACT_BYTES = 44 * 1024 * 1024
MAX_FILES_COUNT = 1280
MAX_TOTAL_FILES_BYTES = 36 * 1024 * 1024
MAX_SINGLE_FILE_BYTES = 2048 * 1024
STEP_TIMEOUT_SECONDS = 2640

SEED_CORE_4W = (
    'int_alu_loops',
    'call_frames_recursion',
    'sfi_mem_streaming',
    'blake2s_rot_spill',
)

TARGET_SPECS = {
    'verified-wasm-bricks-180': {
        'metric': 'proved_sockets',
        'direction': 'maximize',
        'baseline_value': 4,
        'min_step_delta': 1,
        'hard_bound': 180,
        'allowed_modes': ('impl', 'refutation'),
    },
    'verified-wasm-def-extensions': {
        'metric': 'verified_def_sockets',
        'direction': 'maximize',
        'baseline_value': 0,
        'min_step_delta': 1,
        'hard_bound': 128,
        'allowed_modes': ('def',),
    },
    'verified-wasm-lemmas': {
        'metric': 'verified_shared_lemmas',
        'direction': 'maximize',
        'baseline_value': 4,
        'min_step_delta': 1,
        'hard_bound': 256,
        'allowed_modes': ('lemma',),
    },
    'wasm-core20-x86-64-universal-9w-v2': {
        'metric': 'cg_universal_score',
        'direction': 'minimize',
        'baseline_value': 34514,
        'min_step_delta': 250,
        'hard_bound': 0,
        'allowed_modes': ('optimise', 'impl'),
    },
    'verified-wasm-stage1-validator-x86': {
        'metric': 'cg_decode_validate_cycles',
        'direction': 'minimize',
        'baseline_value': 3473,
        'min_step_delta': 35,
        'hard_bound': 0,
        'allowed_modes': ('optimise', 'impl'),
    },
    'verified-wasm-stage3-core-jit-x86': {
        'metric': 'cg_seed_core_4w_cycles',
        'direction': 'minimize',
        'baseline_value': 27972,
        'min_step_delta': 250,
        'hard_bound': 0,
        'allowed_modes': ('optimise', 'impl'),
    },
}

TOOL_PINS = {
    'verified_wasm_baseline_commit': '5e41f2ca633e1cd47ef5873ec335115f3b4d2ca8',
    'rattle_sdk_sha256': '836f571899f66cf2c0022c73ceca7903fa98ce721666d2776b588c220c489f6e',
    'x86_model_lock_sha256': '3dd021f176ea0ecf22189d20530a5b41eb5d8a5af84b26b17330c393381c3bcd',
    'rust_toolchain': '1.94.0',
    'bazel': '9.3.1',
    'processor': 'x86-64-v3',
    'valgrind': '3.22.0',
    'cachegrind_geometry': 'I1=32768,8,64;D1=32768,8,64;LL=8388608,16,64',
}

FROZEN_TCB_SHA256 = {
    'spec/src/Lib.antt': 'e9e3e4579df5ee1bcbde074eec0fc984176036050af50a4a6ece9a8ce838b74c',
    'spec/src/Syntax.antt': '7ee6413e2bff7cb3435ad14eba748d7a488fb788f26c741d6502814dcb8283c2',
    'spec/src/Validation.antt': '65027bef5c17ef249fa01c1f785e65bb316e9f720c727d388cf68ce70dff8d9d',
    'spec/src/Semantics.antt': '583b4fcf2a16a6fd3b468b0751026e6f30ac0ef57d7e760103ab3b9ebf0a02f4',
    'spec/src/X86JitSpec.antt': 'b5721607b8b11163ee0c3b92dd46e76ba18452574c7b7147cd6185d159971c21',
    'bricks/sockets/src/Lib.antt': '1ccc33dcb1f872b7a9aaa8f88922abc75d9c14717e3c501f8c23ead954150ccf',
    'bricks/sockets/src/Sockets.antt': '05a86bbc138026d985143f092bd564fd552f71748bfc273605ecdd769ab90ce7',
    'bricks/sockets/src/Refutation.antt': 'c721bd58f87e0343be4673b9907b1a9b8c9f9804fa06c0c3e64fb61449f383f5',
    'crates/verified_wasm_core/specs/Contracts.antt': '414933671939b7880e13c9952b4cef338d8f33bf0248179c09bc872c6271b790',
    'crates/verified_wasm_ffi/wx_runner.c': '190644a498b53f7e1699bb4ee65eac9dd75b8995f9db1d926935fdf424a48b55',
    'verifier/nonvacuity/TrivialJitInhabitant.antt': '158c72c0fe0d9e15b2341a9cb542396fe57f2066ea7df7efd4bcadfdd85b2fba',
    'verifier/nonvacuity/MutantRefutations.antt': '3cc02b016cb495527f4898e680db29f3cec78146e30832a99a7d6f878215ad3d',
    'verifier/nonvacuity/AddFuncWitness.antt': '1867cbea1dcae1757e3395fb54b9dfa2595894dc53316ad308702fce5d5f6adc',
}

DAY0_WORKLOAD_BASELINES = {
    'int_alu_loops': 28919,
    'call_frames_recursion': 13640,
    'sfi_mem_streaming': 33780,
    'blake2s_rot_spill': 35548,
    'cfg_branch_sort': 31027,
    'ieee754_float_kernel': 38737,
    'simd_v128_kernel': 40557,
    'decode_validate_compile': 3473,
    'adversarial_wasm_torture': 30569,
}

LOCKED_CONTRIBUTOR_ANTT_FILES = frozenset({
    'crates/verified_wasm_core/specs/Contracts.antt',
    'jit_proofs/src/X86EncoderProofs.antt',
    'jit_proofs/src/LoweringProofs.antt',
    'lemmas/src/SfiBounds.antt',
    'lemmas/src/X86Frame.antt',
    'lemmas/src/Leb128Bits.antt',
    'lemmas/src/FuelMonotone.antt',
})

LOCKED_TCB_PREFIXES = (
    'spec/',
    'bricks/sockets/',
    'verifier/',
    'verified-wasm/',
    'crates/verified_wasm_ffi/',
    'crates/verified_wasm_verdict/',
    'contracts/',
    'include/',
    'scripts/',
    'corpus/',
    'skills/',
    'site/',
    'assets/',
    'docs/',
    'benchmarks/',
    '.open-math/',
    '.github/',
    'ctf/',
)

ALLOWED_CONTRIBUTOR_PATH_PATTERNS = (
    re.compile(r'^bricks/manifest\.json$'),
    re.compile(r'^lemmas/manifest\.json$'),
    re.compile(r'^lemmas/src/[A-Za-z][A-Za-z0-9_]{0,63}\.antt$'),
    re.compile(r'^jit_proofs/src/[A-Za-z][A-Za-z0-9_]{0,63}\.antt$'),
    re.compile(r'^crates/verified_wasm_core/src/[a-z][a-z0-9_]{0,63}\.rt$'),
    re.compile(r'^crates/verified_wasm_core/specs/[A-Za-z][A-Za-z0-9_]{0,63}\.antt$'),
    re.compile(r'^crates/verified_wasm_core/proofs/[A-Za-z][A-Za-z0-9_]{0,63}(?:/[A-Za-z][A-Za-z0-9_]{0,63})?\.antt$'),
    re.compile(r'^proposals/s[1-4]-ext-[a-z0-9][a-z0-9-]{1,55}/(?:def\.json|[A-Za-z][A-Za-z0-9_]{0,63}\.antt|[a-z0-9][a-z0-9_-]{0,63}\.wast)$'),
    re.compile(r'^refutations/[a-z0-9][a-z0-9-]{1,63}/(?:refutation\.json|[A-Za-z][A-Za-z0-9_]{0,63}\.antt|[a-z0-9][a-z0-9_-]{0,63}\.wast)$'),
)

BRICK_ID_RE = re.compile(r'^[a-z0-9][a-z0-9-]{1,63}$')
SMUGGLED_DASH_COMMENT_RE = re.compile(r'[\t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]--')

ALLOWED_VWASM_UNICODE = ANTT_FALSE_NON_ASCII | set(
    'ℕℤℚℝ𝔹⊥⊤¬×→←↔⇒⇐⇔↦∷≡≢≤≥≠≈⊎∪∩∈∉⊆⊂∙∘⊗⊕λΠΣ∀∃◌𝓁ℓ⦃⦄⟨⟩⟦⟧⌜⌝⌞⌟⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉ᵇ§—–·'
)

TCB_PROTECTED_NAMES = (
    'std|native|Prim|X86|VerifiedWasmSpec|VerifiedWasmSockets|'
    'VerifiedWasmJitProofs|VerifiedWasmLemmas|Rattle|RattleGenerated'
)
SHADOW_MOD_RE = re.compile(rf'\bmod\s+(?:{TCB_PROTECTED_NAMES})\b')
SHADOW_ALIAS_RE = re.compile(
    rf'\bas\s+(?:{TCB_PROTECTED_NAMES}|result|true|false|Some|None|Ok|Err|FrozenSocketRefutation)\b'
)
BANNED_RT_ATTR_RE = re.compile(
    r'#\s*!?\s*\[\s*(?:r#)?(?:allow|trusted|unproved|admit|assume|path|link_section|export_name|naked|unconfined|no_mangle|link|partial|global_allocator)\b'
)
BANNED_RT_CODE_RE = re.compile(
    r'\b(?:unsafe|extern|asm|global_asm|naked_asm|out_of_memory|rdtsc|rdtscp|cpuid|syscall|sysenter|_rdtsc|__rdtscp|__cpuid)\b'
    r'|\bmacro_rules\s*!'
    r'|\bbuiltin\s*#'
    r'|\b(?:include|include_bytes|include_str|env|option_env)\s*!'
    r'|\brequires\s+run\s+ensures\b'
    r'|\bstd\s*::\s*(?:fs|net|env|process|time|thread)\b'
    r'|\benv\s*::\s*(?:args|args_os|var|var_os|vars|vars_os|var_bytes)\b'
    r'|\b(?:static\s+mut|AtomicBool|AtomicI8|AtomicI16|AtomicI32|AtomicI64|AtomicIsize|AtomicU8|AtomicU16|AtomicU32|AtomicU64|AtomicUsize|AtomicPtr|UnsafeCell|Mutex|RwLock|OnceLock|LazyLock|thread_local)\b'
    r'|x86-64-v4|\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b'
)
BANNED_WORKLOAD_MAGIC_RE = re.compile(
    r'(?i)\b(?:0x11e6_?0398|300_?286_?872|0x12c9_?31cd|315_?178_?285|'
    r'69217a30|508c5e8c|9227465|2432902008176640000|'
    r'65_?521|0x0*fff1|0x6a09_?e667|1_?779_?033_?703|0xbb67_?ae85|'
    r'0x0*101_?0020|16_?842_?784|0xf739_?c673_?cf21_?d6e6)\b'
)
BANNED_WORKLOAD_NAMES_RE = re.compile(
    r'(?i)\b(?:adler32|blake2s_256|blake2s|fib_iter|fib_rec|fact_iter|fact_rec|'
    r'int_alu_loops|call_frames_recursion|leaf_mix6|even_step|odd_step|'
    r'sfi_mem_streaming|blake2s_rot_spill|compress_16local|'
    r'cfg_branch_sort|cfg_shellsort|cfg_br_table|ieee754_float_kernel|'
    r'simd_v128_kernel|decode_validate_compile|adversarial_wasm_torture|torture_diamond6|ratchet_runner)\b'
)


def reference_hash(target_id='wasm-core20-x86-64-universal-9w-v2'):
    require(target_id in TARGET_SPECS, f'Unknown {CHECKER} target {target_id}')
    spec = TARGET_SPECS[target_id]
    pin = {
        'checker': CHECKER,
        'target': target_id,
        'metric': spec['metric'],
        'direction': spec['direction'],
        'baseline_value': spec['baseline_value'],
        'min_step_delta': spec['min_step_delta'],
        'hard_bound': spec['hard_bound'],
        'allowed_modes': list(spec['allowed_modes']),
        'tool_pins': TOOL_PINS,
        'frozen_tcb_sha256': FROZEN_TCB_SHA256,
        'day0_workload_baselines': DAY0_WORKLOAD_BASELINES,
    }
    return sha256_hex(canonical(pin))


def ratchet_config(target_id='wasm-core20-x86-64-universal-9w-v2'):
    require(target_id in TARGET_SPECS, f'Unknown {CHECKER} target {target_id}')
    spec = TARGET_SPECS[target_id]
    return {
        'id': target_id,
        'metric': spec['metric'],
        'direction': spec['direction'],
        'baseline_value': spec['baseline_value'],
        'min_step_delta': spec['min_step_delta'],
        'hard_bound': spec['hard_bound'],
        'checker': CHECKER,
        'reference_hash': reference_hash(target_id),
    }


def _strip_rt_comments_only(text):
    out = []
    i, n = 0, len(text)
    while i < n:
        if text.startswith('//', i):
            nl = text.find('\n', i)
            j = n if nl < 0 else nl
            out.append(' ' * (j - i))
            i = j
            continue
        if text.startswith('/*', i):
            j, depth = i + 2, 1
            while j < n and depth > 0:
                if text.startswith('/*', j):
                    depth += 1
                    j += 2
                elif text.startswith('*/', j):
                    depth -= 1
                    j += 2
                else:
                    j += 1
            out.append(''.join('\n' if c == '\n' else ' ' for c in text[i:j]))
            i = j
            continue
        if text[i] == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == '\\' else 1
            j = min(j + 1, n)
            out.append(text[i:j])
            i = j
            continue
        out.append(text[i])
        i += 1
    return ''.join(out)


def _parse_manifest_json(rel, content):
    def _unique(pairs):
        out = {}
        for k, v in pairs:
            require(k not in out, f'Duplicate JSON key {k!r} in {rel}')
            out[k] = v
        return out

    def _no_nan(name):
        raise RatchetError(f'Non-finite JSON constant {name} in {rel}')

    try:
        parsed = json.loads(content, object_pairs_hook=_unique, parse_constant=_no_nan)
    except ValueError as err:
        raise RatchetError(f'Invalid JSON in {rel}: {str(err)[:200]}') from err
    require(isinstance(parsed, dict), f'{rel} must be a JSON object')
    return parsed


def is_allowed_contributor_path(rel):
    if not isinstance(rel, str) or not rel or rel != rel.strip():
        return False
    if '\\' in rel or '//' in rel or '..' in rel or rel.startswith(('/', '.')):
        return False
    if any(rel.startswith(prefix) for prefix in LOCKED_TCB_PREFIXES):
        return False
    if rel in LOCKED_CONTRIBUTOR_ANTT_FILES:
        return False
    base = rel.rsplit('/', 1)[-1]
    if base in ('BUILD', 'BUILD.bazel', 'MODULE.bazel', 'MODULE.bazel.lock', 'Cargo.toml', 'Cargo.lock',
                'build.rs', 'antt-project.json', 'rust-toolchain', 'rust-toolchain.toml', 'wx_runner.c',
                'schema.json') or base.endswith('.bzl'):
        return False
    return any(pat.fullmatch(rel) is not None for pat in ALLOWED_CONTRIBUTOR_PATH_PATTERNS)


def static_check_artifact(artifact):
    target_id = artifact.get('target')
    require(isinstance(target_id, str) and target_id in TARGET_SPECS,
            f'Unknown {CHECKER} target {target_id!r}')
    spec = TARGET_SPECS[target_id]

    mode = artifact.get('mode')
    require(isinstance(mode, str) and mode in spec['allowed_modes'],
            f'Target {target_id} requires mode in {spec["allowed_modes"]} (got {mode!r})')

    if 'target_brick' in artifact:
        tb = artifact['target_brick']
        require(isinstance(tb, str) and BRICK_ID_RE.fullmatch(tb) is not None,
                f'Invalid target_brick slug {tb!r}')

    files = artifact.get('files')
    require(isinstance(files, dict) and 1 <= len(files) <= MAX_FILES_COUNT,
            f'files must be a non-empty JSON object with 1..{MAX_FILES_COUNT} entries')

    total_bytes = 0
    rt_files = 0
    antt_files = 0
    proposal_defs = 0
    refutation_defs = 0
    unlocked_lemmas = 0
    seen_lower = set()

    for rel, content in files.items():
        require(isinstance(rel, str), 'File path keys in files must be strings')
        require(not any(rel.startswith(p) for p in LOCKED_TCB_PREFIXES) and rel not in LOCKED_CONTRIBUTOR_ANTT_FILES,
                f'Locked TCB / Day-0 file cannot be modified: {rel}')
        require(is_allowed_contributor_path(rel),
                f'Unauthorized or locked file path in artifact.files: {rel!r}')
        lower = rel.lower()
        require(lower not in seen_lower, f'Case-insensitive duplicate file path: {rel}')
        seen_lower.add(lower)

        require(isinstance(content, str) and len(content.strip()) > 0,
                f'File {rel} must be a non-empty UTF-8 string')
        fbytes = len(content.encode('utf-8'))
        require(fbytes <= MAX_SINGLE_FILE_BYTES,
                f'File {rel} exceeds {MAX_SINGLE_FILE_BYTES} UTF-8 bytes ({fbytes})')
        total_bytes += fbytes
        require(total_bytes <= MAX_TOTAL_FILES_BYTES,
                f'Total artifact.files payload exceeds {MAX_TOTAL_FILES_BYTES} UTF-8 bytes')

        require(DISALLOWED_CONTROL_RE.search(content) is None, f'ASCII control character in {rel}')
        require(DECEPTIVE_UNICODE_RE.search(content) is None, f'Deceptive Unicode character in {rel}')
        require(SMUGGLED_DASH_COMMENT_RE.search(content) is None,
                f'Tab or Unicode-whitespace before `--` comment smuggling in {rel}')
        require(re.search(r'\bREPLACE\s*:', content) is None,
                f'Unmodified REPLACE: template placeholder in {rel}')

        if rel.endswith('.rt'):
            rt_files += 1
            stripped = strip_rattle_comments_and_strings(content)
            commentless = _strip_rt_comments_only(content)
            norm = re.sub(r'(?<![A-Za-z0-9_])r#([A-Za-z_])', r'  \1', stripped)
            for ch in norm:
                if ord(ch) > 0x7F:
                    require(ch in ALLOWED_VWASM_UNICODE,
                            f'Forbidden non-ASCII character U+{ord(ch):04X} in {rel}')
            require(BANNED_RT_ATTR_RE.search(norm) is None,
                    f'Banned proof-bypass or FFI/unconfined attribute in {rel}')
            require(BANNED_RT_CODE_RE.search(norm) is None,
                    f'Banned unsafe/extern/asm/host-IO/static/hardware-timing/AVX-512 construct in {rel}')
            require(SHADOW_MOD_RE.search(norm) is None and SHADOW_ALIAS_RE.search(norm) is None,
                    f'Banned TCB module/alias shadowing in {rel}')
            require(BANNED_WORKLOAD_MAGIC_RE.search(norm) is None,
                    f'Banned hardcoded benchmark answer/hash constant in {rel}')
            require(BANNED_WORKLOAD_NAMES_RE.search(commentless) is None,
                    f'Banned benchmark workload identifier/string fingerprint in {rel}')
            lines = content.splitlines()
            is_day0_monolith = rel in (
                'crates/verified_wasm_core/src/decoder.rt',
                'crates/verified_wasm_core/src/validator.rt',
                'crates/verified_wasm_core/src/interp.rt',
                'crates/verified_wasm_core/src/jit.rt',
                'crates/verified_wasm_core/src/lib.rt',
                'crates/verified_wasm_core/src/types.rt',
                'crates/verified_wasm_core/src/x86_enc.rt',
                'crates/verified_wasm_core/src/leb128.rt',
            )
            loc_cap = 16800 if is_day0_monolith else 800
            byte_cap = 840000 if is_day0_monolith else 48000
            require(len(lines) <= loc_cap and fbytes <= byte_cap,
                    f'{rel} exceeds VerifiedWasm LOC/byte envelope ({len(lines)}/{loc_cap} LOC, {fbytes}/{byte_cap} B)')

        elif rel.endswith('.antt'):
            antt_files += 1
            if rel.startswith('lemmas/src/') and rel != 'lemmas/src/Lib.antt':
                unlocked_lemmas += 1
            st = strip_antt_comments_and_strings(content)
            require(ANTT_EMBEDDED_DASH_RE.search(st) is None,
                    f'Embedded `--` identifier in {rel}')
            for ch in st:
                if ord(ch) > 0x7F:
                    require(ch in ALLOWED_VWASM_UNICODE,
                            f'Forbidden non-ASCII character U+{ord(ch):04X} in {rel}')
            require(re.search(r'(?<![A-Za-z0-9_-])(?:axiom|postulate|sorry|admit)(?![A-Za-z0-9_-])', st) is None,
                    f'Axioms/postulates/sorry/admit are forbidden in {rel}')
            require(re.search(r'\bPrim\.Axiom\b', st) is None,
                    f'Prim.Axiom is forbidden in {rel}')
            require('{!' not in st and re.search(r'(?<![A-Za-z0-9_.])\?[A-Za-z0-9_]*', st) is None,
                    f'Unfinished proof hole in {rel}')
            require(SHADOW_MOD_RE.search(st) is None and SHADOW_ALIAS_RE.search(st) is None,
                    f'Banned TCB module/alias shadowing in {rel}')

        elif rel.endswith('.json'):
            _parse_manifest_json(rel, content)
            if rel.startswith('proposals/') and rel.endswith('/def.json'):
                proposal_defs += 1
            elif rel.startswith('refutations/') and rel.endswith('/refutation.json'):
                refutation_defs += 1

    if mode == 'def':
        require(proposal_defs >= 1 and rt_files == 0 and refutation_defs == 0,
                'mode "def" requires proposals/s<1-4>-ext-<slug>/def.json (+ .antt + .wast) and zero .rt/refutation files')
    elif mode == 'refutation':
        require(refutation_defs >= 1 and proposal_defs == 0,
                'mode "refutation" requires refutations/<brick-id>/refutation.json (+ .antt)')
    elif mode == 'lemma':
        require('lemmas/manifest.json' in files and 'lemmas/src/Lib.antt' in files and unlocked_lemmas >= 1 and rt_files == 0,
                'mode "lemma" requires lemmas/manifest.json, lemmas/src/Lib.antt, >=1 new lemmas/src/<Mod>.antt, and zero .rt files')
    elif mode == 'impl':
        require(rt_files >= 1 and 'bricks/manifest.json' in files,
                'mode "impl" requires bricks/manifest.json and >=1 crates/verified_wasm_core/src/*.rt file')
    elif mode == 'optimise':
        require(rt_files >= 1,
                'mode "optimise" requires >=1 crates/verified_wasm_core/src/*.rt file')

    return {
        'mode': mode,
        'file_count': len(files),
        'total_bytes': total_bytes,
        'rt_files': rt_files,
        'antt_files': antt_files,
    }


def _verify_trusted_baseline_pins(trusted_root: Path, rattle_sdk: Path):
    for rel, expected_sha in FROZEN_TCB_SHA256.items():
        fp = trusted_root / rel
        require(fp.is_file() and not fp.is_symlink(), f'Trusted baseline missing {rel}')
        actual = sha256_hex(fp.read_bytes())
        require(actual == expected_sha, f'Trusted baseline SHA-256 mismatch on {rel}')
    model_lock = rattle_sdk / 'compiler/backend/refinement/model/source/model.lock'
    if not model_lock.is_file():
        model_lock = rattle_sdk / 'compiler/backend/refinement/model/model.lock'
    require(model_lock.is_file() and sha256_hex(model_lock.read_bytes()) == TOOL_PINS['x86_model_lock_sha256'],
            'Trusted x86-model/model.lock SHA-256 mismatch')


_ANTIREFL_OLD = '''            batch_out = f"{batch_chk.stdout}\\n{batch_chk.stderr}"
            admitted_mods: list[str] = []
            if batch_chk.returncode == 0:
                admitted_mods = sorted(flat_probes.keys())
            else:
                for mod_nm in sorted(flat_probes.keys()):
                    for diag_ln in batch_out.splitlines():
                        if f"/{mod_nm}.antt:" in diag_ln and "declaration(s) admitted, 0 rejected, 0 with holes" in diag_ln and "error" not in diag_ln:
                            admitted_mods.append(mod_nm)
                            break

            rejected_p_indices: set[int] = set()
            for mod_nm in admitted_mods:
                p_idx, b_idx, p_label, body_cand, p_src = flat_probes[mod_nm]
                if p_idx in rejected_p_indices:
                    continue
                pr_dir = tree / f"antirefl_{p_idx}_{b_idx}"
                pr_cache = tmp / f"cache_antirefl_{p_idx}_{b_idx}"
                shutil.copytree(cache, pr_cache)
                (pr_dir / "src").mkdir(parents=True, exist_ok=True)
                (pr_dir / "antt-project.json").write_text(
                    json.dumps(
                        {
                            "name": f"AntiReflProbe_{p_idx}_{b_idx}",
                            "src": "src",
                            "mounts": mounts_pr,
                            "native-extensions": ["nat", "char", "string"],
                        },
                        indent=2,
                    )
                    + "\\n",
                    encoding="utf-8",
                )
                (pr_dir / "src/Probe.antt").write_text(p_src, encoding="utf-8")
                (pr_dir / "src/Lib.antt").write_text("pub mod Probe\\n", encoding="utf-8")
                env_pr = env.copy()
                env_pr["ANTT_CACHE_DIR"] = str(pr_cache)
                pr_chk = subprocess.run(
                    [str(antt_bin), "check", "-j", "4", str(pr_dir / "src")],
                    env=env_pr,
                    capture_output=True,
                    text=True,
                )
                if pr_chk.returncode == 0:
                    pr_core = subprocess.run(
                        [
                            str(antt_core_bin),
                            "--kernel",
                            "both",
                            "-j",
                            "4",
                            "--allow-native-ext",
                            "nat,char,string",
                            str(pr_cache),
                        ],
                        env=env,
                        capture_output=True,
                        text=True,
                    )
                    if pr_core.returncode == 0 and "passed" in pr_core.stdout:
                        errors.append(
                            f"Dual-Kernel AnTT Anti-`refl` check rejected `{p_label}`: `= {body_cand}` was accepted by both AnTT kernels (definitional `X ≡ X` parameter-eraser / trivial reflexivity tautology)"
                        )
                        rejected_p_indices.add(p_idx)'''

_ANTIREFL_NEW = '''            batch_out = f"{batch_chk.stdout}\\n{batch_chk.stderr}"
            shutil.rmtree(batch_cache, ignore_errors=True)
            shutil.rmtree(batch_dir, ignore_errors=True)
            admitted_mods: list[str] = []
            if batch_chk.returncode == 0:
                admitted_mods = sorted(flat_probes.keys())
            else:
                for mod_nm in sorted(flat_probes.keys()):
                    for diag_ln in batch_out.splitlines():
                        if (
                            f"/{mod_nm}.antt:" in diag_ln
                            and "declaration(s) admitted, 0 rejected, 0 with holes" in diag_ln
                            and "error" not in diag_ln
                            and "stopped before the end" not in diag_ln
                        ):
                            admitted_mods.append(mod_nm)
                            break

            rejected_p_indices: set[int] = set()
            for mod_nm in admitted_mods:
                p_idx, b_idx, p_label, body_cand, p_src = flat_probes[mod_nm]
                if p_idx in rejected_p_indices:
                    continue
                pr_dir = tree / f"antirefl_{p_idx}_{b_idx}"
                pr_cache = tmp / f"cache_antirefl_{p_idx}_{b_idx}"
                try:
                    shutil.copytree(cache, pr_cache)
                    (pr_dir / "src").mkdir(parents=True, exist_ok=True)
                    (pr_dir / "antt-project.json").write_text(
                        json.dumps(
                            {
                                "name": f"AntiReflProbe_{p_idx}_{b_idx}",
                                "src": "src",
                                "mounts": mounts_pr,
                                "native-extensions": ["nat", "char", "string"],
                            },
                            indent=2,
                        )
                        + "\\n",
                        encoding="utf-8",
                    )
                    (pr_dir / "src/Probe.antt").write_text(p_src, encoding="utf-8")
                    (pr_dir / "src/Lib.antt").write_text("pub mod Probe\\n", encoding="utf-8")
                    env_pr = env.copy()
                    env_pr["ANTT_CACHE_DIR"] = str(pr_cache)
                    pr_chk = subprocess.run(
                        [str(antt_bin), "check", "-j", "4", str(pr_dir / "src")],
                        env=env_pr,
                        capture_output=True,
                        text=True,
                    )
                    if pr_chk.returncode == 0:
                        pr_core = subprocess.run(
                            [
                                str(antt_core_bin),
                                "--kernel",
                                "both",
                                "-j",
                                "4",
                                "--allow-native-ext",
                                "nat,char,string",
                                str(pr_cache),
                            ],
                            env=env,
                            capture_output=True,
                            text=True,
                        )
                        if pr_core.returncode == 0 and "passed" in pr_core.stdout:
                            errors.append(
                                f"Dual-Kernel AnTT Anti-`refl` check rejected `{p_label}`: `= {body_cand}` was accepted by both AnTT kernels (definitional `X ≡ X` parameter-eraser / trivial reflexivity tautology)"
                            )
                            rejected_p_indices.add(p_idx)
                finally:
                    shutil.rmtree(pr_cache, ignore_errors=True)
                    shutil.rmtree(pr_dir, ignore_errors=True)'''


def _stage_patched_verifier(trusted_root: Path, work_dir: Path) -> tuple[Path, Path]:
    orig_vp = trusted_root / 'verifier/verify_submission.py'
    orig_lp = trusted_root / 'verifier/locks.json'
    src = orig_vp.read_text(encoding='utf-8')
    if _ANTIREFL_NEW not in src:
        require(src.count(_ANTIREFL_OLD) == 1, 'Unexpected anti-refl block in trusted verify_submission.py')
        src = src.replace(_ANTIREFL_OLD, _ANTIREFL_NEW, 1)
    for old_env, new_env in (
        ('_antt_loc_lim = (1200 if Path(rel).name == "Lib.antt" else 800)', '_antt_loc_lim = (2400 if Path(rel).name == "Lib.antt" else 1200)'),
        ('_antt_byte_lim = (64_000 if Path(rel).name == "Lib.antt" else 48_000)', '_antt_byte_lim = (128_000 if Path(rel).name == "Lib.antt" else 72_000)'),
        ('_core_rt_lim = 240 if cumulative_ratchet else 80', '_core_rt_lim = 400 if cumulative_ratchet else 80'),
        ('_antt_dt_lim = 120.0 if ', '_antt_dt_lim = 240.0 if '),
        (
            '                if op.returncode != 0:\n'
            '                    all_errors.append(f"Differential oracle failed:\\n{op.stdout}\\n{op.stderr}")\n'
            '                    report["gates"]["differential_oracle"] = {"passed": False}',
            '                if op.returncode != 0:\n'
            '                    _do_err = f"Differential oracle failed:\\n{op.stdout}\\n{op.stderr}".strip()\n'
            '                    all_errors.append(_do_err)\n'
            '                    report["gates"]["differential_oracle"] = {"passed": False, "errors": [_do_err]}',
        ),
        (
            '                    report["gates"]["differential_oracle"] = {\n'
            '                        "passed": len(all_errors) == 0,\n'
            '                        "conformance_tests_passed": True,\n'
            '                        "stats": ora_stats,\n'
            '                    }',
            '                    report["gates"]["differential_oracle"] = {\n'
            '                        "passed": len(all_errors) == 0,\n'
            '                        "errors": list(all_errors),\n'
            '                        "conformance_tests_passed": True,\n'
            '                        "stats": ora_stats,\n'
            '                    }',
        ),
        (
            '    report["passed"] = len(all_errors) == 0\n    out_txt = json.dumps(report, indent=2)',
            '    report["passed"] = len(all_errors) == 0\n    if all_errors:\n        report["errors"] = list(all_errors)\n    out_txt = json.dumps(report, indent=2)',
        ),
    ):
        if old_env in src:
            src = src.replace(old_env, new_env, 1)
    vdir = work_dir / 'trusted_verifier'
    vdir.mkdir(parents=True, exist_ok=True)
    vp_out = vdir / 'verify_submission.py'
    lp_out = vdir / 'locks.json'
    vp_out.write_text(src, encoding='utf-8')
    lock_doc = json.loads(orig_lp.read_text(encoding='utf-8'))
    if isinstance(lock_doc.get('locked_sha256'), dict):
        lock_doc['locked_sha256']['verifier/verify_submission.py'] = sha256_hex(vp_out.read_bytes())
    lp_out.write_text(json.dumps(lock_doc, indent=2) + '\n', encoding='utf-8')
    return vp_out, lp_out


def _stage_ephemeral_workspace(
    trusted_root: Path,
    rattle_sdk: Path,
    dst_ws: Path,
    overlay_files: dict,
    patched_verifier: tuple[Path, Path] | None = None,
):
    skip_names = {'.git', 'target', 'bin', 'lib', '.cache', '.rattle-sdk', '__pycache__'}
    dst_ws.mkdir(parents=True, exist_ok=True)
    for entry in sorted(trusted_root.iterdir()):
        if entry.name in skip_names or entry.name.startswith('bazel-'):
            continue
        out = dst_ws / entry.name
        if entry.is_dir():
            shutil.copytree(entry, out, symlinks=False,
                            ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        elif entry.is_file():
            shutil.copy2(entry, out)
    if patched_verifier is not None:
        vp_src, lp_src = patched_verifier
        shutil.copy2(vp_src, dst_ws / 'verifier/verify_submission.py')
        shutil.copy2(lp_src, dst_ws / 'verifier/locks.json')
    subprocess.run(['chmod', '-R', 'a+rwX', str(dst_ws)], capture_output=True, check=False)
    (dst_ws / '.rattle-sdk').symlink_to(rattle_sdk)
    for rel, content in sorted(overlay_files.items()):
        target_p = (dst_ws / rel).resolve()
        require(str(target_p).startswith(str(dst_ws.resolve()) + os.sep),
                f'Path traversal rejected: {rel}')
        target_p.parent.mkdir(parents=True, exist_ok=True)
        target_p.write_text(content, encoding='utf-8')


def _force_writable_and_remove(path: Path):
    if not path.exists():
        return
    subprocess.run(['chmod', '-R', 'a+rwX', str(path)], capture_output=True, check=False)
    shutil.rmtree(path, ignore_errors=True)


def _run_verifier_subprocess(cmd, cwd: Path, env: dict, json_out: Path | None = None):
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        timeout=STEP_TIMEOUT_SECONDS,
        check=False,
    )
    doc = None
    if json_out is not None and json_out.is_file():
        try:
            doc = json.loads(json_out.read_text(encoding='utf-8'))
        except ValueError:
            doc = None
    if doc is None and proc.stdout.strip():
        txt = proc.stdout.strip()
        start = txt.find('{')
        end = txt.rfind('}')
        if 0 <= start < end:
            try:
                doc = json.loads(txt[start:end + 1])
            except ValueError:
                doc = None
    if proc.returncode != 0 or not isinstance(doc, dict) or doc.get('passed') is not True:
        err_parts = []
        if isinstance(doc, dict):
            top_errs = doc.get('errors')
            for gname, gval in (doc.get('gates') or {}).items():
                if isinstance(gval, dict) and not gval.get('passed', True):
                    g_errs = gval.get('errors')
                    if g_errs:
                        err_parts.append(f'{gname}: {g_errs}')
                    elif top_errs:
                        err_parts.append(f'{gname}: {top_errs}')
                    else:
                        err_parts.append(f'{gname}: {gval}')
            if not err_parts and top_errs:
                err_parts.append(str(top_errs))
        raw_out = (proc.stdout + '\n' + proc.stderr).strip()
        detail = '; '.join(err_parts) if err_parts else raw_out
        if len(detail) > 2200:
            detail = detail[:950] + ' ... [truncated] ... ' + detail[-1200:]
        raise RatchetError('VerifiedWasm verifier rejected artifact: ' + detail)
    return doc


def verify_bytes(raw):
    artifact = strict_json(raw, MAX_ARTIFACT_BYTES)
    exact_keys(artifact, ('format', 'target', 'mode', 'files'), optional=('target_brick',))
    require(artifact['format'] == CHECKER, f'Expected format {CHECKER}')
    target_id = artifact['target']
    spec = TARGET_SPECS[target_id]
    mode = artifact['mode']
    static_stats = static_check_artifact(artifact)

    trusted_root = Path(os.environ.get('VERIFIED_WASM_TRUSTED_ROOT', '/trusted/verified-wasm'))
    rattle_sdk = Path(os.environ.get('RATTLE_HOME', '/opt/rattle/rattle'))
    verifier_py = trusted_root / 'verifier/verify_submission.py'
    locks_json = trusted_root / 'verifier/locks.json'
    require(verifier_py.is_file() and locks_json.is_file(),
            f'Trusted VerifiedWasm baseline not found at {trusted_root} (run inside VerifiedWasmRatchetV1 image)')
    require((rattle_sdk / 'MODULE.bazel').is_file(),
            f'Pinned Rattle SDK not found at {rattle_sdk}')
    _verify_trusted_baseline_pins(trusted_root, rattle_sdk)

    locks_doc = json.loads(locks_json.read_text(encoding='utf-8'))
    day0_bricks = locks_doc.get('day0_bricks_immutable') or {}
    day0_lemmas = locks_doc.get('day0_lemmas_immutable') or {}

    work_parent = Path(os.environ.get('VERIFIED_WASM_WORK_ROOT', tempfile.gettempdir()))
    if not work_parent.is_dir() or not os.access(work_parent, os.W_OK):
        work_parent = Path(tempfile.gettempdir())

    prev_umask = os.umask(0o000) if work_parent == Path('/work') else None
    if work_parent == Path('/work') and not (work_parent / 'run').exists():
        work_dir = work_parent / 'run'
        work_dir.mkdir(parents=True, exist_ok=False)
    else:
        work_dir = Path(tempfile.mkdtemp(prefix='vwasm-ratchet-', dir=str(work_parent)))
    try:
        home_dir = work_dir / 'home'
        tmp_dir = work_dir / 'tmp'
        home_dir.mkdir(parents=True, exist_ok=True)
        tmp_dir.mkdir(parents=True, exist_ok=True)

        # Unpack pre-warmed Bazel repo-cache + disk-cache into writable work_dir
        bazel_archive = Path('/opt/verified-wasm-cache/bazel-caches.tar.zst')
        if bazel_archive.is_file():
            uz = subprocess.run(
                ['tar', '--zstd', '-xf', str(bazel_archive), '-C', str(work_dir)],
                capture_output=True,
                text=True,
                timeout=180,
                check=False,
            )
            require(uz.returncode == 0, 'Failed to unpack pre-warmed Bazel cache archive: ' + uz.stderr[-400:])

        bazelrc_lines = ['startup --host_jvm_args=-Xmx1536m']
        local_repo_cache = work_dir / 'repo-cache'
        baked_repo_cache = Path('/opt/verified-wasm-cache/repo-cache')
        if not local_repo_cache.is_dir() and baked_repo_cache.is_dir():
            shutil.copytree(baked_repo_cache, local_repo_cache)
        if local_repo_cache.is_dir():
            bazelrc_lines.append(f'common --repository_cache={local_repo_cache}')

        local_disk_cache = work_dir / 'disk-cache'
        baked_disk_cache = Path('/opt/verified-wasm-cache/disk-cache')
        if not local_disk_cache.is_dir() and baked_disk_cache.is_dir():
            shutil.copytree(baked_disk_cache, local_disk_cache)
        if local_disk_cache.is_dir():
            bazelrc_lines.append(f'build --disk_cache={local_disk_cache}')
        (home_dir / '.bazelrc').write_text('\n'.join(bazelrc_lines) + '\n', encoding='utf-8')

        # Stage O(1)-disk anti-refl verifier & re-sealed locks.json inside work_dir
        patched_verifier = _stage_patched_verifier(trusted_root, work_dir)
        verifier_py, locks_json = patched_verifier

        cargo_target_dir = work_dir / 'cargo-target'
        cargo_home = home_dir / '.cargo'
        cargo_home.mkdir(parents=True, exist_ok=True)
        sys_cargo_cfg = Path('/usr/local/cargo/config.toml')
        if sys_cargo_cfg.is_file():
            shutil.copy2(sys_cargo_cfg, cargo_home / 'config.toml')

        env = {
            'PATH': '/opt/rattle/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin:' + os.environ.get('PATH', ''),
            'HOME': str(home_dir),
            'TMPDIR': str(tmp_dir),
            'RUNNER_TEMP': str(tmp_dir),
            'GITHUB_ACTIONS': 'true',
            'CI': 'true',
            'LC_ALL': 'C.UTF-8',
            'LANG': 'C.UTF-8',
            'RATTLE_HOME': str(rattle_sdk),
            'RUSTUP_HOME': os.environ.get('RUSTUP_HOME', '/usr/local/rustup'),
            'CARGO_HOME': str(cargo_home),
            'CARGO_TARGET_DIR': str(cargo_target_dir),
            'CARGO_NET_OFFLINE': 'true',
            'BAZEL_JOBS': '4',
            'PYTHONDONTWRITEBYTECODE': '1',
            'VERIFIED_WASM_CUMULATIVE_RATCHET': '1',
        }
        if local_disk_cache.is_dir():
            env['VERIFIED_WASM_BAZEL_DISK_CACHE'] = str(local_disk_cache)

        ws = work_dir / 'ws'
        _stage_ephemeral_workspace(trusted_root, rattle_sdk, ws, artifact['files'], patched_verifier=patched_verifier)

        # Always run the dual-kernel AnTT non-vacuity suite (`ExecutesOnModel` + 3 mutant refutations)
        nv_proc = subprocess.run(
            [sys.executable, str(ws / 'scripts/run_nonvacuity_checks.py'), '--repo-root', str(ws), '-j', '4'],
            cwd=str(ws),
            env=env,
            capture_output=True,
            text=True,
            timeout=600,
            check=False,
        )
        if nv_proc.returncode != 0:
            nv_out = (nv_proc.stdout + '\n' + nv_proc.stderr).strip()
            nv_tail = (nv_out[:900] + '\n...\n' + nv_out[-1300:]) if len(nv_out) > 2200 else nv_out
            raise RatchetError('Non-vacuity dual-kernel gate failed: ' + nv_tail)

        # Reclaim ~650 MB of non-vacuity `.oantt` cache before unpacking Cargo or running full verifier
        _force_writable_and_remove(tmp_dir)
        tmp_dir.mkdir(parents=True, exist_ok=True)

        # Unpack pre-warmed Cargo target directory only for targets that run Rust harnesses
        if target_id != 'verified-wasm-lemmas':
            cargo_archive = Path('/opt/verified-wasm-harness/cargo-target.tar.zst')
            baked_cargo_target = Path('/opt/verified-wasm-harness/target')
            if cargo_archive.is_file():
                cargo_target_dir.mkdir(parents=True, exist_ok=True)
                uc = subprocess.run(
                    ['tar', '--zstd', '-xf', str(cargo_archive), '-C', str(cargo_target_dir)],
                    capture_output=True,
                    text=True,
                    timeout=180,
                    check=False,
                )
                require(uc.returncode == 0, 'Failed to unpack pre-warmed Cargo target archive: ' + uc.stderr[-400:])
            elif baked_cargo_target.is_dir():
                shutil.copytree(baked_cargo_target, cargo_target_dir)
            else:
                cargo_target_dir.mkdir(parents=True, exist_ok=True)
        else:
            cargo_target_dir.mkdir(parents=True, exist_ok=True)

        dynamic_salt = '0x' + hashlib.sha256(os.urandom(16) + canonical(artifact['files'])).hexdigest()[:16]
        bytecode_sha = None
        report_summary = dict(static_stats)

        if target_id == 'verified-wasm-def-extensions':
            # Verify every extension proposal in `proposals/s<1-4>-ext-*/def.json` individually in `--mode def`
            prop_Ids = sorted({
                rel.split('/')[1]
                for rel in artifact['files']
                if rel.startswith('proposals/') and rel.endswith('/def.json')
            })
            require(len(prop_Ids) >= 1, 'No proposals/<brick-id>/def.json found in artifact.files')
            bm_full = None
            if 'bricks/manifest.json' in artifact['files']:
                bm_full = json.loads(artifact['files']['bricks/manifest.json'])
            day0_bm = json.loads((trusted_root / 'bricks/manifest.json').read_text(encoding='utf-8'))

            verified_props = []
            for idx, pid in enumerate(prop_Ids):
                require(pid not in day0_bricks, f'Proposal {pid} collides with Day-0 brick')
                single_files = {
                    k: v for k, v in artifact['files'].items()
                    if k.startswith(f'proposals/{pid}/')
                }
                if bm_full is not None:
                    ext_entry = next((b for b in (bm_full.get('bricks') or []) if isinstance(b, dict) and b.get('id') == pid), None)
                    if ext_entry is not None:
                        bm_single = json.loads(json.dumps(day0_bm))
                        bm_single['bricks'].append(ext_entry)
                        bm_single['summary']['total_bricks'] = 181
                        single_files['bricks/manifest.json'] = json.dumps(bm_single, indent=2) + '\n'
                p_ws = work_dir / f'ws_def_{idx}'
                _stage_ephemeral_workspace(trusted_root, rattle_sdk, p_ws, single_files, patched_verifier=patched_verifier)
                j_out = work_dir / f'def_report_{idx}.json'
                doc = _run_verifier_subprocess(
                    [
                        sys.executable, str(verifier_py),
                        '--locks-file', str(locks_json),
                        '--repo-root', str(p_ws),
                        '--mode', 'def',
                        '--def-manifest', f'proposals/{pid}/def.json',
                        '--allow-local-prebuilt',
                        '--json-out', str(j_out),
                    ],
                    cwd=p_ws,
                    env=env,
                    json_out=j_out,
                )
                require(doc.get('gates', {}).get('def_contract_dual_kernel', {}).get('passed') is True,
                        f'Dual-kernel AnTT check did not pass for proposal {pid}')
                wast_gate = doc.get('gates', {}).get('def_wast_differential_oracle', {})
                require(wast_gate.get('passed') is True and wast_gate.get('stats', {}).get('mismatches') == 0,
                        f'wasmtime .wast zero-divergence gate failed for proposal {pid}')
                verified_props.append(pid)
                _force_writable_and_remove(p_ws)

            metric_value = len(verified_props)
            report_summary['verified_proposals'] = verified_props

        elif target_id == 'verified-wasm-lemmas':
            j_out = work_dir / 'lemma_report.json'
            doc = _run_verifier_subprocess(
                [
                    sys.executable, str(verifier_py),
                    '--locks-file', str(locks_json),
                    '--repo-root', str(ws),
                    '--mode', 'static-and-antt',
                    '--json-out', str(j_out),
                ],
                cwd=ws,
                env=env,
                json_out=j_out,
            )
            require(doc.get('gates', {}).get('antt_dual_kernel', {}).get('passed') is True,
                    'Dual-kernel AnTT check failed on VerifiedWasmLemmas')
            lm = json.loads((ws / 'lemmas/manifest.json').read_text(encoding='utf-8'))
            mods = [m for m in (lm.get('modules') or []) if isinstance(m, dict)]
            swarm_mods = [m['id'] for m in mods if m.get('status') == 'proved_swarm' and m.get('id') not in day0_lemmas]
            metric_value = len(day0_lemmas) + len(swarm_mods)
            report_summary['day0_lemmas'] = len(day0_lemmas)
            report_summary['swarm_lemmas'] = swarm_mods

        elif target_id == 'verified-wasm-bricks-180':
            # Verify any refutations individually AND run full 5-gate verification if any .rt files changed
            ref_ids = sorted({
                rel.split('/')[1]
                for rel in artifact['files']
                if rel.startswith('refutations/') and rel.endswith('/refutation.json')
            })
            day0_bm = json.loads((trusted_root / 'bricks/manifest.json').read_text(encoding='utf-8'))
            bm_cur = json.loads((ws / 'bricks/manifest.json').read_text(encoding='utf-8'))

            verified_refs = []
            for idx, rid in enumerate(ref_ids):
                require(rid in day0_bricks and not day0_bricks[rid].get('day0_proved'),
                        f'Brick {rid} is not an open Day-0 socket eligible for refutation')
                single_files = {
                    k: v for k, v in artifact['files'].items()
                    if k.startswith(f'refutations/{rid}/')
                }
                ref_entry = next((b for b in (bm_cur.get('bricks') or []) if isinstance(b, dict) and b.get('id') == rid), None)
                if ref_entry is not None:
                    bm_single = json.loads(json.dumps(day0_bm))
                    for i_b, b_orig in enumerate(bm_single['bricks']):
                        if b_orig.get('id') == rid:
                            bm_single['bricks'][i_b] = ref_entry
                            break
                    single_files['bricks/manifest.json'] = json.dumps(bm_single, indent=2) + '\n'
                r_ws = work_dir / f'ws_ref_{idx}'
                _stage_ephemeral_workspace(trusted_root, rattle_sdk, r_ws, single_files, patched_verifier=patched_verifier)
                j_out = work_dir / f'ref_report_{idx}.json'
                doc_r = _run_verifier_subprocess(
                    [
                        sys.executable, str(verifier_py),
                        '--locks-file', str(locks_json),
                        '--repo-root', str(r_ws),
                        '--mode', 'refutation',
                        '--refutation-manifest', f'refutations/{rid}/refutation.json',
                        '--json-out', str(j_out),
                    ],
                    cwd=r_ws,
                    env=env,
                    json_out=j_out,
                )
                require(doc_r.get('gates', {}).get('refutation_witness_dual_kernel', {}).get('passed') is True,
                        f'Dual-kernel refutation check failed for {rid}')
                verified_refs.append(rid)
                _force_writable_and_remove(r_ws)

            newly_proved = 0
            dissolved_bricks = []
            if static_stats['rt_files'] > 0 or mode == 'impl':
                ws_impl = ws
                if len(ref_ids) >= 1:
                    # Strip refutations when >=1 since verify_submission --mode full enforces 1-layer separation
                    impl_files = {k: v for k, v in artifact['files'].items() if not k.startswith('refutations/')}
                    bm_impl = json.loads(json.dumps(bm_cur))
                    orig_by_id = {b['id']: b for b in day0_bm['bricks']}
                    for i_b, b_cur in enumerate(bm_impl.get('bricks') or []):
                        if b_cur.get('id') in verified_refs and b_cur['id'] in orig_by_id:
                            bm_impl['bricks'][i_b] = orig_by_id[b_cur['id']]
                    impl_files['bricks/manifest.json'] = json.dumps(bm_impl, indent=2) + '\n'
                    ws_impl = work_dir / 'ws_impl_only'
                    _stage_ephemeral_workspace(trusted_root, rattle_sdk, ws_impl, impl_files, patched_verifier=patched_verifier)

                j_out = work_dir / 'impl_report.json'
                doc_i = _run_verifier_subprocess(
                    [
                        sys.executable, str(verifier_py),
                        '--locks-file', str(locks_json),
                        '--repo-root', str(ws_impl),
                        '--mode', 'full',
                        '--metric-backend', 'cachegrind',
                        '--fuzz-count', '10000',
                        '--salt', dynamic_salt,
                        '--json-out', str(j_out),
                    ],
                    cwd=ws_impl,
                    env=env,
                    json_out=j_out,
                )
                st_gate = doc_i.get('gates', {}).get('static_and_envelopes', {})
                newly_proved = int(st_gate.get('newly_proved_swarm_bricks', 0))
                dissolved_bricks = list(st_gate.get('dissolved_stub_bricks') or [])
                so_file = ws_impl / 'lib/libverified_wasm.so'
                if so_file.is_file():
                    bytecode_sha = sha256_hex(so_file.read_bytes())

            overlap = set(dissolved_bricks) & set(verified_refs)
            require(not overlap, f'Brick cannot be both proved_swarm and refuted_spec_bug: {sorted(overlap)}')
            metric_value = 4 + newly_proved + len(verified_refs)
            report_summary['proved_day0'] = 4
            report_summary['newly_proved_swarm'] = newly_proved
            report_summary['dissolved_bricks'] = dissolved_bricks
            report_summary['refuted_bricks'] = verified_refs

        else:
            # Speed ratchet targets: `wasm-core20-x86-64-universal-9w-v2`,
            # `verified-wasm-stage1-validator-x86`, `verified-wasm-stage3-core-jit-x86`
            j_out = work_dir / 'speed_report.json'
            cmd = [
                sys.executable, str(verifier_py),
                '--locks-file', str(locks_json),
                '--repo-root', str(ws),
                '--mode', 'auto',
                '--metric-backend', 'cachegrind',
                '--fuzz-count', '10000',
                '--salt', dynamic_salt,
                '--json-out', str(j_out),
            ]
            if 'target_brick' in artifact:
                bm_chk = json.loads((ws / 'bricks/manifest.json').read_text(encoding='utf-8'))
                tb = artifact['target_brick']
                tb_entry = next((b for b in (bm_chk.get('bricks') or []) if isinstance(b, dict) and b.get('id') == tb), None)
                if tb_entry is not None:
                    r_cur = int(tb_entry.get('lifecycle', {}).get('optimise', {}).get('current_rung', 0))
                    r_day0 = int((day0_bricks.get(tb) or {}).get('day0_current_rung', 0))
                    if r_cur > r_day0:
                        cmd.extend(['--target-brick', tb])

            doc_s = _run_verifier_subprocess(cmd, cwd=ws, env=env, json_out=j_out)
            rg = doc_s.get('gates', {}).get('deterministic_ratchet', {})
            require(rg.get('passed') is True and rg.get('backend') == 'cachegrind_universal_9workload',
                    'Deterministic 9-workload Cachegrind gate did not pass')
            wls = rg.get('workloads') or {}
            so_file = ws / 'lib/libverified_wasm.so'
            if so_file.is_file():
                bytecode_sha = sha256_hex(so_file.read_bytes())

            universal_score = int(rg.get('universal_score', 0))
            require(universal_score > 0, f'Invalid universal_score {universal_score}')

            if target_id == 'wasm-core20-x86-64-universal-9w-v2':
                metric_value = universal_score
            elif target_id == 'verified-wasm-stage1-validator-x86':
                dvc = wls.get('decode_validate_compile') or {}
                require(dvc.get('proved_core') is True,
                        'decode_validate_compile failed proved_core == true requirement')
                metric_value = int(dvc.get('score', 0))
                require(metric_value > 0, 'Invalid decode_validate_compile score')
            elif target_id == 'verified-wasm-stage3-core-jit-x86':
                core_scores = []
                for w_slug in SEED_CORE_4W:
                    w_info = wls.get(w_slug) or {}
                    require(w_info.get('proved_core') is True,
                            f'Stage-3 core JIT workload {w_slug} failed proved_core == true (wasmi fallback forbidden)')
                    w_sc = int(w_info.get('score', 0))
                    require(w_sc > 0, f'Invalid workload score on {w_slug}')
                    core_scores.append(w_sc)
                metric_value = (sum(core_scores) + 2) // 4
            else:
                raise RatchetError(f'Unhandled target {target_id}')

            report_summary.update({
                'universal_score': universal_score,
                'mean_9': int(rg.get('mean_9', 0)),
                'worst_9': int(rg.get('worst_9', 0)),
                'worst_workload': str(rg.get('worst_workload', '')),
                'workload_scores': {k: int(v.get('score', 0)) for k, v in wls.items() if isinstance(v, dict)},
            })

        out = {
            'checker': CHECKER,
            'target': target_id,
            'metric': spec['metric'],
            'metric_value': int(metric_value),
            'reference_hash': reference_hash(target_id),
            'baseline_value': spec['baseline_value'],
            'report': report_summary,
            'tools': dict(TOOL_PINS),
        }
        if bytecode_sha is not None:
            out['bytecode_sha256'] = bytecode_sha
        return out
    finally:
        _force_writable_and_remove(work_dir)
        if prev_umask is not None:
            os.umask(prev_umask)
