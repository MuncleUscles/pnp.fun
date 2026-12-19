"""Isolated checker for `rattle-json-dom-v1` (Verified RFC 8259 Full DOM Tape Race).

Verifies a Rattle + AnTT full DOM tape materializer (`dom_candidate`) end-to-end inside a
fresh, networkless, read-only `linux/amd64` container:
  1. Static anti-slop & Rattle THREAT_MODEL_DETAILS.md compliance gate (`pub fn parse_dom`,
     `#![total]`, zero FFI/extern, zero static/atomic state, x86-64-v3 only, corpus-literal check).
  2. Hermetic `rattle` compilation & proof check (with fresh empty `.cache` per step,
     zero axioms, zero unproved modules) linked against the verifier's immutable
     `json_dom_spec` (`Rfc8259Dom.antt`) and `dom_harness` (`Guarantee.antt` `refl`)
     down to an `-O3 --processor x86-64-v3` Linux ELF binary.
  3. Independent dual-kernel recheck (`antt-core --kernel both`, `judge` + Lean-proved
     `proved` kernel) of the candidate's proof cache (`axioms: none`).
  4. Runtime RFC 8259 DOM conformance suite (31 positive & negative edge cases including
     UTF-16 surrogate pairs, lone surrogates, overlong UTF-8, numbers, and `MAX_DEPTH = 1024`
     vs `1025`) verified against an independent Python canonical DOM tape encoder.
  5. Adversarial runtime corpus-mutation check across ALL 4 corpus files (mutating outer
     wrapper keys/strings AND injecting random array/object elements with signed/float
     numbers & escaped `\\uXXXX` strings, verifying emitted DOM tape contents / hash match
     the independent Python canonical DOM tape encoder bit-for-bit).
  6. Bit-exact deterministic Valgrind Cachegrind `(K=5 - K=1) / 4` virtual-cycle measurement
     using the **4-file equal-weight mean** `(cg_twitter + cg_citm + cg_canada + cg_github_events) // 4`
     (so `canada.json` is 25% of the score instead of 49% of raw bytes), plus informational
     native hardware wall-clock `GB/s` across all 4 files.
"""
import os
from pathlib import Path
import random
import re
import struct
import subprocess
import tempfile
import time

from ratchet.antt_false import (
    ALLOWED_NON_ASCII,
    ANTT_EMBEDDED_DASH_RE,
    DECEPTIVE_UNICODE_RE,
    DISALLOWED_CONTROL_RE,
    strip_antt_comments_and_strings,
)
from ratchet.common import RatchetError, canonical, exact_keys, require, sha256_hex, strict_json
from ratchet.rattle_json import (
    ANTT_PATH_RE,
    BENCH_TIMEOUT_SECONDS,
    COMPILE_THREADS,
    CONFORMANCE_VECTORS,
    MAX_CANDIDATE_OBJECT_BYTES,
    PROCESS_MEMORY_LIMIT,
    STEP_TIMEOUT_SECONDS,
    TOOL_PINS,
    cg_virtual_cycles,
    parse_cachegrind_summary,
    strip_rattle_comments_and_strings,
)

MAX_SOURCE_BYTES = 131072
MAX_ANTT_FILES = 24
MAX_ANTT_TOTAL_BYTES = 393216

CHECKER = 'rattle-json-dom-v1'
TARGET_ID = 'rfc8259-dom-tape-x86'
TARGET_V2_ID = 'rfc8259-dom-tape-x86-v2'
METRIC = 'cg_cycles_per_kb'
MAX_DEPTH = 1024

# 4-File Equal-Weight Corpus (`twitter.json`, `citm_catalog.json`, `canada.json`, `github_events.json`):
# Each file carries 25% weight in `metric_value` so `canada.json` cannot dominate via raw byte share.
CORPUS_SPECS = (
    ('twitter.json', 631515, '30721e496a8d73cfc50658923c34eb2c0fbe15ee6835005e43ee624d8dedf200',
     (1946, 2791, 2109, 18099, 1050, 1264, 367917)),
    ('citm_catalog.json', 1727204, 'a73e7a883f6ea8de113dff59702975e60119b4b58d451d518a929f31c92e2059',
     (1263, 0, 14392, 26604, 10451, 10937, 221379)),
    ('canada.json', 2251051, 'f83b3b354030d5dd58740c68ac4fecef64cb730a0d12a90362a7f23077f50d78',
     (0, 0, 111126, 12, 56045, 4, 90)),
    ('github_events.json', 65132, 'c9eebb2cf2d46649059e9d48700919bacb3e8e0fb58452065a1a9de7778fd22e',
     (24, 64, 149, 1891, 19, 180, 45778)),
)
TOTAL_CORPUS_BYTES = sum(item[1] for item in CORPUS_SPECS)

# Stage 2 Universal 9-File Corpus (`rfc8259-dom-tape-x86-v2`): adds 4 diverse out-of-distribution
# `simdjson-data` schemas (`mesh.json` 3D float/int arrays, `apache_builds.json` pretty-printed API JSON,
# `gsoc-2018.json` 3.3 MB HTML string blobs, `instruments.json` heterogeneous arities) PLUS deterministic
# `adversarial_stress.json` (heavy `\\uXXXX` + UTF-16 surrogates + embedded NUL escapes, 98-level deep
# nesting, 2,400 tiny keys, tabs/CRLF, and 40-digit/subnormal/extreme decimals) scored by
# `(mean_9 + worst_9) // 2` under a `<= 288 KiB` static ELF cap so every slow scalar fallback must be
# replaced by compact general SIMD.
CORPUS_SPECS_V2 = CORPUS_SPECS + (
    ('mesh.json', 723597, '45bc8bf429340a874a7af8ea7056d60497402f80f55dba1e6ecc4ca8f1e46aff',
     (0, 0, 73013, 11, 3610, 3, 92)),
    ('apache_builds.json', 127275, 'f8e3422ac7d3c3550674afcb37e979e4e9bbeccffdb66933423495d55b6f5c74',
     (0, 3, 2, 5289, 3, 884, 76964)),
    ('gsoc-2018.json', 3327831, '72f1ef4898d88049da856c2ab8f4ec3e2c968ce209b2bbfd16cef842eb2e185f',
     (0, 0, 0, 34128, 0, 3793, 2945815)),
    ('instruments.json', 220346, 'f3069235d4e2695d36c0c7735a435a7abb279fc4d64bbcf4ed9f888b8da1fdb9',
     (431, 126, 4935, 6889, 194, 1012, 69760)),
    ('adversarial_stress.json', 174219, '60f4748442866b9ed514d56aea77deeff622481349a7d5f87f3ebb9bc974b057',
     (686, 686, 4904, 4907, 753, 370, 64383)),
)

# Empirically measured Apples-to-Apples Full DOM Materialization baselines on `pop` (AMD Ryzen 9 5900X Zen 3,
# x86-64-v3 AVX2, Valgrind 3.22.0 `I1=32K,D1=32K,LL=8M` `(K=5 - K=1)/4` equal-weight 4-file mean):
BOSS_MARKERS = {
    'serde_json_value_cg_cycles_per_kb': 40609,
    'serde_json_value_walk_cg_cycles_per_kb': 42376,
    'serde_json_flat_tape_cg_cycles_per_kb': 19885,
    'serde_json_flat_tape_walk_cg_cycles_per_kb': 22259,
    'simdjson_dom_cg_cycles_per_kb': 7789,
    'simdjson_dom_walk_cg_cycles_per_kb': 9557,
    'simdjson_dom_struct_3f_cg_cycles_per_kb': 4951,
}

# Stage 2 (`(mean_9 + worst_9) // 2` across all 9 workloads incl. `adversarial_stress.json` in Valgrind 3.22.0):
BOSS_MARKERS_V2 = {
    'serde_json_value_cg_cycles_per_kb': 54052,
    'serde_json_value_mean9_cg_cycles_per_kb': 41948,
    'serde_json_flat_tape_cg_cycles_per_kb': 26385,
    'serde_json_flat_tape_mean9_cg_cycles_per_kb': 20813,
    'simdjson_dom_cg_cycles_per_kb': 12532,
    'simdjson_dom_mean9_cg_cycles_per_kb': 8445,
    'simdjson_dom_walk_cg_cycles_per_kb': 14830,
    'simdjson_dom_walk_mean9_cg_cycles_per_kb': 10248,
}

# Pinned-core hardware APERF / wall-clock throughput markers on `pop` (Zen 3, x86-64-v3):
NATIVE_BOSS_MARKERS = {
    'serde_json_value_aperf_cpb_x100': 1233,
    'serde_json_value_harm_gbps_x1000': 358,
    'serde_json_flat_tape_aperf_cpb_x100': 514,
    'serde_json_flat_tape_harm_gbps_x1000': 857,
    'simdjson_dom_aperf_cpb_x100': 184,
    'simdjson_dom_harm_gbps_x1000': 2383,
}

BASELINE_VALUE = 22664
MIN_STEP_DELTA = 250
HARD_BOUND = 0

TARGET_SPECS = {
    TARGET_ID: {
        'baseline_value': BASELINE_VALUE,
        'min_step_delta': MIN_STEP_DELTA,
        'hard_bound': HARD_BOUND,
        'aggregation': 'equal_weight_4file_mean',
        'corpus_specs': CORPUS_SPECS,
        'boss_markers': BOSS_MARKERS,
        'max_source_bytes': MAX_SOURCE_BYTES,
        'max_antt_files': MAX_ANTT_FILES,
        'max_antt_total_bytes': MAX_ANTT_TOTAL_BYTES,
        'max_candidate_object_bytes': MAX_CANDIDATE_OBJECT_BYTES,
        'max_elf_bytes': None,
    },
    TARGET_V2_ID: {
        'baseline_value': 16700,
        'min_step_delta': 150,
        'hard_bound': 0,
        'aggregation': 'mean_plus_worst_9file_half',
        'corpus_specs': CORPUS_SPECS_V2,
        'boss_markers': BOSS_MARKERS_V2,
        'max_source_bytes': 180224,
        'max_antt_files': 40,
        'max_antt_total_bytes': 655360,
        'max_candidate_object_bytes': MAX_CANDIDATE_OBJECT_BYTES,
        'max_elf_bytes': 294912,
    },
}

# Canonical 64-bit flat DOM tape tags & arithmetic number constants (matching `Rfc8259Dom.antt` & `Lib.antt` bit-for-bit):
TAG_UNIT = 1 << 56
U32_UNIT = 1 << 32
TAG_NULL = 1
TAG_FALSE = 2
TAG_TRUE = 3
TAG_STRING = 4
TAG_NUMBER = 5
TAG_ARRAY_OPEN = 6
TAG_ARRAY_CLOSE = 7
TAG_OBJECT_OPEN = 8
TAG_OBJECT_CLOSE = 9
WORD_NULL = TAG_NULL * TAG_UNIT
WORD_FALSE = TAG_FALSE * TAG_UNIT
WORD_TRUE = TAG_TRUE * TAG_UNIT

MANT_MAX_DIV10 = 1_844_674_407_370_955_161  # (2^64 - 1) // 10
MANT_MAX_REM10 = 5                          # (2^64 - 1) % 10
EXP10_BIAS = 0x8000_0000                    # 2_147_483_648
EXP10_MAX_MAG = 1_000_000_000
EXP10_MIN_BIASED = EXP10_BIAS - EXP10_MAX_MAG
EXP10_MAX_BIASED = EXP10_BIAS + EXP10_MAX_MAG
MAX_INPUT_BYTES = 0xFFFF_FFFF


def reference_hash(target_id=TARGET_ID):
    require(target_id in TARGET_SPECS, f'Unknown rattle-json-dom-v1 target {target_id}')
    tspec = TARGET_SPECS[target_id]
    target_dir = Path(__file__).resolve().parent / 'targets' / target_id
    spec_file = target_dir / 'Rfc8259Dom.antt'
    spec_lib_file = target_dir / 'DomSpecLib.antt'
    spec_lemmas_file = target_dir / 'SpecLemmas.antt'
    guar_file = target_dir / 'Guarantee.antt'
    require(spec_file.is_file(), f'Missing pinned spec {spec_file}')
    require(spec_lib_file.is_file(), f'Missing pinned spec wrapper {spec_lib_file}')
    require(spec_lemmas_file.is_file(), f'Missing pinned spec lemmas {spec_lemmas_file}')
    require(guar_file.is_file(), f'Missing pinned Guarantee {guar_file}')
    pin = {
        'checker': CHECKER,
        'target': target_id,
        'metric': METRIC,
        'aggregation': tspec['aggregation'],
        'tool_pins': TOOL_PINS,
        'rfc8259_dom_antt_sha256': sha256_hex(spec_file.read_bytes()),
        'dom_spec_lib_antt_sha256': sha256_hex(spec_lib_file.read_bytes()),
        'spec_lemmas_antt_sha256': sha256_hex(spec_lemmas_file.read_bytes()),
        'guarantee_antt_sha256': sha256_hex(guar_file.read_bytes()),
        'corpus': [{'name': n, 'bytes': b, 'sha256': h, 'expected': list(e)} for n, b, h, e in tspec['corpus_specs']],
        'max_source_bytes': tspec['max_source_bytes'],
        'max_candidate_object_bytes': tspec['max_candidate_object_bytes'],
        **({'max_elf_bytes': tspec['max_elf_bytes']} if tspec['max_elf_bytes'] is not None else {}),
    }
    return sha256_hex(canonical(pin))


def ratchet_config(target_id=TARGET_ID):
    require(target_id in TARGET_SPECS, f'Unknown rattle-json-dom-v1 target {target_id}')
    tspec = TARGET_SPECS[target_id]
    return {
        'id': target_id,
        'metric': METRIC,
        'direction': 'minimize',
        'baseline_value': tspec['baseline_value'],
        'min_step_delta': tspec['min_step_delta'],
        'hard_bound': tspec['hard_bound'],
        'checker': CHECKER,
        'reference_hash': reference_hash(target_id),
    }


def static_check_artifact(artifact):
    target_id = artifact.get('target', TARGET_ID)
    require(target_id in TARGET_SPECS, f'Expected target in {tuple(TARGET_SPECS)}')
    tspec = TARGET_SPECS[target_id]
    max_source_bytes = tspec['max_source_bytes']
    max_antt_files = tspec['max_antt_files']
    max_antt_total_bytes = tspec['max_antt_total_bytes']
    source = artifact['source']
    require(isinstance(source, str), 'source must be a UTF-8 string')
    src_bytes = len(source.encode('utf-8'))
    require(16 <= src_bytes <= max_source_bytes, f'src/lib.rt must be 16..{max_source_bytes} UTF-8 bytes')
    require(DISALLOWED_CONTROL_RE.search(source) is None, 'ASCII control characters are forbidden')
    require(DECEPTIVE_UNICODE_RE.search(source) is None, 'Deceptive Unicode characters are forbidden')
    require('\t--' not in source, '`\\t--` is forbidden')
    require(re.search(r'\bREPLACE\s*:', source) is None, 'Unmodified REPLACE: template placeholder rejected')
    fingerprint_re = (
        r'"(?:search_metadata|seatCategoryNames|subTopicIds|FeatureCollection|pull_request_review_comment'
        r'|morphTargets|assignedLabels|nodeDescription|overallLoad|graphstate|pluginstate'
        r'|stress_suite_v1|escaped_unicode_strings|heterogeneous_map|irregular_number_tuples|deep_nesting_spine)"'
        if target_id == TARGET_V2_ID
        else r'"(?:search_metadata|seatCategoryNames|subTopicIds|FeatureCollection|pull_request_review_comment)"'
    )
    require(
        re.search(fingerprint_re, source) is None,
        'Benchmark corpus literal fingerprint rejected',
    )

    stripped = strip_rattle_comments_and_strings(source)
    norm = re.sub(r'(?<![A-Za-z0-9_])r#([A-Za-z_])', r'  \1', stripped)
    for ch in norm:
        if ord(ch) > 0x7F:
            require(ch in ALLOWED_NON_ASCII, f'Forbidden non-ASCII character U+{ord(ch):04X}')
    require(re.search(r'x86-64-v4|\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b', norm) is None,
            'Target ISA is x86-64-v3 (AVX2); AVX-512 is forbidden')
    norm_no_safe_crate = re.sub(r'\bextern\s+crate\s+(?:alloc|core)\s*;', ' ', norm)
    require(re.search(r'(?<![A-Za-z0-9_])extern(?![A-Za-z0-9_])', norm_no_safe_crate) is None,
            '`extern` / FFI blocks are forbidden')
    require(re.search(r'#\s*!\s*\[\s*(?:allow|unproved)|#\s*\[\s*(?:no_mangle|export_name|link|link_section|global_allocator|partial|unconfined)\b', norm) is None,
            'Proof-weakening or linker-hijacking attributes are forbidden')
    require(re.search(r'\brequires\s+run\s+ensures\b', norm) is None,
            '`requires run ensures` spec override is forbidden')
    require(re.search(r'\bbuiltin\s*#|\b(?:include|include_bytes|include_str|env|option_env)\s*!', norm) is None,
            '`builtin #` and host file/env macros are forbidden')
    require(re.search(r'\bout_of_memory\b|\bstd\s*::\s*(?:fs|net|process|env|thread)\b|\b(?:var_bytes|var_os|vars_os|vars|args_os|try_args)\b|\b(?:core|std)\s*::\s*arch\s*::\s*(?:asm|global_asm)\s*!', norm) is None,
            'Intentional OOM, host IO/env/threads, and unverified `asm!` macros are forbidden')
    require(re.search(r"(?<!['A-Za-z0-9_])static(?![A-Za-z0-9_])", norm) is None,
            '`static` variables are forbidden in dom_candidate (use `const` for lookup tables)')
    require(re.search(
        r'\b(?:UnsafeCell|Cell|RefCell|OnceCell|OnceLock|LazyCell|LazyLock|Mutex|RwLock|KeyedCell|KeyedMutex|KeyedOnce|TakeOnce|ThreadLocal|thread_local|AtomicBool|AtomicI8|AtomicI16|AtomicI32|AtomicI64|AtomicIsize|AtomicU8|AtomicU16|AtomicU32|AtomicU64|AtomicUsize|AtomicPtr)\b',
        norm) is None,
        'Interior mutability, locks, thread-locals, and atomics are forbidden in dom_candidate')
    require(re.search(r'\bpub\s+fn\s+parse_dom_into\s*\(', norm) is not None,
            'Candidate must export `pub fn parse_dom_into(...)`')
    require(
        re.search(r'#\s*!\s*\[\s*total\s*\]', norm) is not None
        or re.search(r'#\s*\[\s*total\s*\][\s\S]{0,160}\bpub\s+fn\s+parse_dom_into\s*\(', norm) is not None,
        'Candidate must enforce totality (`#![total]` or `#[total]` on `pub fn parse_dom_into`)',
    )

    antt_files = 0
    antt_bytes = 0
    for section in ('specs', 'proofs'):
        mapping = artifact.get(section)
        if mapping is None:
            require(section != 'proofs', '`proofs` map is required')
            continue
        require(isinstance(mapping, dict), f'`{section}` must be a JSON object')
        seen_lower = set()
        for rel, content in mapping.items():
            antt_files += 1
            require(isinstance(rel, str) and ANTT_PATH_RE.fullmatch(rel) is not None and '..' not in rel,
                    f'Invalid AnTT module path {rel!r}')
            lower_rel = rel.lower()
            require(lower_rel not in seen_lower, f'Case-insensitive duplicate AnTT path {section}/{rel}')
            seen_lower.add(lower_rel)
            require(isinstance(content, str) and len(content.strip()) > 0, f'Empty AnTT file {section}/{rel}')
            antt_bytes += len(content.encode('utf-8'))
            require(DISALLOWED_CONTROL_RE.search(content) is None, f'Control char in {section}/{rel}')
            require(DECEPTIVE_UNICODE_RE.search(content) is None, f'Deceptive Unicode in {section}/{rel}')
            require('\t--' not in content, f'`\\t--` in {section}/{rel}')
            require(re.search(r'\bREPLACE\s*:', content) is None, f'REPLACE: placeholder in {section}/{rel}')
            st = strip_antt_comments_and_strings(content)
            require(ANTT_EMBEDDED_DASH_RE.search(st) is None, f'Embedded `--` identifier in {section}/{rel}')
            require(re.search(r'\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b', st) is None,
                    f'AVX-512 forbidden in {section}/{rel}')
            for ch in st:
                if ord(ch) > 0x7F:
                    require(ch in ALLOWED_NON_ASCII, f'Forbidden non-ASCII char U+{ord(ch):04X} in {section}/{rel}')
            require(re.search(r'(?<![A-Za-z0-9_-])(axiom|postulate|sorry|admit)(?![A-Za-z0-9_-])', st) is None,
                    f'Axioms/sorry forbidden in {section}/{rel}')
            require(re.search(r'\bPrim\.Axiom\b', st) is None, f'Prim.Axiom forbidden in {section}/{rel}')
            require(re.search(r'(?:^|\n)[ \t]*(?:pub[ \t]+)?mod[ \t]+Prim\b', st) is None,
                    f'`mod Prim` forbidden in {section}/{rel}')

    require(1 <= antt_files <= max_antt_files, f'Expected 1..{max_antt_files} AnTT files (got {antt_files})')
    require(antt_bytes <= max_antt_total_bytes, f'AnTT files exceed {max_antt_total_bytes} bytes')
    return {'source_bytes': src_bytes, 'antt_files': antt_files, 'antt_bytes': antt_bytes}


def pack_tag(tag: int, payload: int) -> int:
    return tag * TAG_UNIT + payload


def pack_number_word0(neg: bool, exact_int: bool, exp_b: int) -> int:
    flags = (1 if neg else 0) + (2 if exact_int else 0)
    return TAG_NUMBER * TAG_UNIT + flags * U32_UNIT + exp_b


def encode_canonical_dom_tape(raw: bytes, max_depth: int = MAX_DEPTH):
    """Independent strict RFC 8259 parser & canonical `Rfc8259Dom.antt` / `Lib.antt` wire encoder.

    Matches `Rattle.json_dom_spec.specs.{parse_dom, encode_dom_wire}` bit-for-bit:
      - `summary`: 7-tuple `(nulls, bools, numbers, strings, arrays, objects, string_utf8_bytes)`
      - `tape`: list of 64-bit canonical tape words matching `Rfc8259Dom.parse_dom`
      - `strings`: `bytes` of all unescaped UTF-8 object keys and string values in document order
      - `wire_bytes`: exact `<tape_len u64 LE><str_len u64 LE><tape u64 LE...><strings>` bytes
      - `dom_sha256`: SHA-256 hex digest of `wire_bytes`
    """
    n = len(raw)
    if n > MAX_INPUT_BYTES:
        return None
    WS = {0x20, 0x09, 0x0A, 0x0D}
    HEX = set(b'0123456789abcdefABCDEF')
    ESC_SINGLE = {
        ord('"'): b'"',
        ord('\\'): b'\\',
        ord('/'): b'/',
        ord('b'): b'\x08',
        ord('f'): b'\x0c',
        ord('n'): b'\n',
        ord('r'): b'\r',
        ord('t'): b'\t',
    }

    tape = []
    str_chunks = []
    str_offset = 0
    counts = [0, 0, 0, 0, 0, 0, 0]  # nulls, bools, numbers, strings, arrays, objects, str_bytes

    def skip_ws(idx: int) -> int:
        while idx < n and raw[idx] in WS:
            idx += 1
        return idx

    def parse_string(idx: int):
        nonlocal str_offset
        if idx >= n or raw[idx] != 0x22:
            return None
        idx += 1
        out = bytearray()
        while idx < n:
            b = raw[idx]
            if b == 0x22:
                utf8_bytes = bytes(out)
                off = str_offset
                length = len(utf8_bytes)
                str_chunks.append(utf8_bytes)
                str_offset += length
                tape.append(pack_tag(TAG_STRING, off))
                tape.append(length)
                counts[3] += 1
                counts[6] += length
                return idx + 1
            if b == 0x5C:
                if idx + 1 >= n:
                    return None
                esc = raw[idx + 1]
                if esc in ESC_SINGLE:
                    out.extend(ESC_SINGLE[esc])
                    idx += 2
                    continue
                if esc == ord('u'):
                    if idx + 6 > n:
                        return None
                    h4 = raw[idx + 2:idx + 6]
                    if len(h4) != 4 or any(c not in HEX for c in h4):
                        return None
                    cp = int(h4.decode('ascii'), 16)
                    idx += 6
                    if 0xDC00 <= cp <= 0xDFFF:
                        return None  # lone low surrogate rejected
                    if 0xD800 <= cp <= 0xDBFF:
                        if idx + 6 > n or raw[idx] != 0x5C or raw[idx + 1] != ord('u'):
                            return None
                        h4_lo = raw[idx + 2:idx + 6]
                        if len(h4_lo) != 4 or any(c not in HEX for c in h4_lo):
                            return None
                        lo = int(h4_lo.decode('ascii'), 16)
                        if not (0xDC00 <= lo <= 0xDFFF):
                            return None
                        cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00)
                        idx += 6
                    out.extend(chr(cp).encode('utf-8'))
                    continue
                return None
            if b < 0x20:
                return None
            if b < 0x80:
                out.append(b)
                idx += 1
                continue
            # Strict RFC 3629 UTF-8 multi-byte scalar validation
            if 0xC2 <= b <= 0xDF:
                seq_len = 2
            elif 0xE0 <= b <= 0xEF:
                seq_len = 3
            elif 0xF0 <= b <= 0xF4:
                seq_len = 4
            else:
                return None
            if idx + seq_len > n:
                return None
            chunk = raw[idx:idx + seq_len]
            try:
                chunk.decode('utf-8', errors='strict')
            except UnicodeDecodeError:
                return None
            out.extend(chunk)
            idx += seq_len
        return None

    def can_push_digit(trunc: bool, mant: int, d: int) -> bool:
        return (not trunc) and (
            mant < MANT_MAX_DIV10 or (mant == MANT_MAX_DIV10 and d <= MANT_MAX_REM10)
        )

    def parse_number(idx: int):
        if idx >= n:
            return None
        neg = False
        if raw[idx] == ord('-'):
            neg = True
            idx += 1
        if idx >= n:
            return None
        trunc = False
        exp_b = EXP10_BIAS
        if raw[idx] == ord('0'):
            idx += 1
            if idx < n and 0x30 <= raw[idx] <= 0x39:
                return None
            mant = 0
        elif 0x31 <= raw[idx] <= 0x39:
            mant = raw[idx] - 0x30
            idx += 1
            while idx < n and 0x30 <= raw[idx] <= 0x39:
                d = raw[idx] - 0x30
                if can_push_digit(trunc, mant, d):
                    mant = mant * 10 + d
                else:
                    trunc = True
                    if exp_b < EXP10_MAX_BIASED:
                        exp_b += 1
                idx += 1
        else:
            return None

        has_frac = False
        if idx < n and raw[idx] == ord('.'):
            idx += 1
            if idx >= n or not (0x30 <= raw[idx] <= 0x39):
                return None
            has_frac = True
            while idx < n and 0x30 <= raw[idx] <= 0x39:
                d = raw[idx] - 0x30
                if can_push_digit(trunc, mant, d):
                    mant = mant * 10 + d
                    if EXP10_MIN_BIASED < exp_b:
                        exp_b -= 1
                else:
                    trunc = True
                idx += 1

        has_exp = False
        if idx < n and raw[idx] in (ord('e'), ord('E')):
            idx += 1
            eneg = False
            if idx < n and raw[idx] == ord('-'):
                eneg = True
                idx += 1
            elif idx < n and raw[idx] == ord('+'):
                idx += 1
            if idx >= n or not (0x30 <= raw[idx] <= 0x39):
                return None
            has_exp = True
            emag = 0
            while idx < n and 0x30 <= raw[idx] <= 0x39:
                d = raw[idx] - 0x30
                if emag < EXP10_MAX_MAG:
                    emag = emag * 10 + d
                idx += 1
            if eneg:
                exp_b = (exp_b - emag) if (EXP10_MIN_BIASED + emag) < exp_b else EXP10_MIN_BIASED
            else:
                exp_b = (exp_b + emag) if (exp_b + emag) < EXP10_MAX_BIASED else EXP10_MAX_BIASED

        exact_int = (not has_frac) and (not has_exp) and (not trunc)
        tape.append(pack_number_word0(neg, exact_int, exp_b))
        tape.append(mant)
        counts[2] += 1
        return idx

    # Iterative stack machine so depth = 1024 never hits Python's recursion limit!
    idx = skip_ws(0)
    if idx >= n:
        return None

    # Stack frames: ['arr', open_tape_idx, item_count] or ['obj', open_tape_idx, member_count]
    stack = []

    def parse_value_start(i: int):
        while True:
            if i >= n:
                return None
            b = raw[i]
            if b == ord('n'):
                if raw[i:i + 4] != b'null':
                    return None
                tape.append(WORD_NULL)
                counts[0] += 1
                return i + 4
            if b == ord('t'):
                if raw[i:i + 4] != b'true':
                    return None
                tape.append(WORD_TRUE)
                counts[1] += 1
                return i + 4
            if b == ord('f'):
                if raw[i:i + 5] != b'false':
                    return None
                tape.append(WORD_FALSE)
                counts[1] += 1
                return i + 5
            if b == 0x22:
                return parse_string(i)
            if b == ord('-') or (0x30 <= b <= 0x39):
                return parse_number(i)
            if b == ord('['):
                if len(stack) >= max_depth:
                    return None
                counts[4] += 1
                i = skip_ws(i + 1)
                if i >= n:
                    return None
                if raw[i] == ord(']'):
                    tape.append(pack_tag(TAG_ARRAY_OPEN, 2))
                    tape.append(pack_tag(TAG_ARRAY_CLOSE, 0))
                    return i + 1
                open_idx = len(tape)
                tape.append(0)
                stack.append(['arr', open_idx, 1])
                continue
            if b == ord('{'):
                if len(stack) >= max_depth:
                    return None
                counts[5] += 1
                i = skip_ws(i + 1)
                if i >= n:
                    return None
                if raw[i] == ord('}'):
                    tape.append(pack_tag(TAG_OBJECT_OPEN, 2))
                    tape.append(pack_tag(TAG_OBJECT_CLOSE, 0))
                    return i + 1
                open_idx = len(tape)
                tape.append(0)
                next_i = parse_string(i)
                if next_i is None:
                    return None
                i = skip_ws(next_i)
                if i >= n or raw[i] != ord(':'):
                    return None
                i = skip_ws(i + 1)
                stack.append(['obj', open_idx, 1])
                continue
            return None

    idx = parse_value_start(idx)
    if idx is None:
        return None

    while stack:
        idx = skip_ws(idx)
        if idx >= n:
            return None
        frame = stack[-1]
        kind, open_idx, count = frame[0], frame[1], frame[2]
        b = raw[idx]
        if kind == 'arr':
            if b == ord(']'):
                stack.pop()
                tape.append(pack_tag(TAG_ARRAY_CLOSE, count))
                span = len(tape) - open_idx
                tape[open_idx] = pack_tag(TAG_ARRAY_OPEN, span)
                idx += 1
                continue
            if b != ord(','):
                return None
            frame[2] = count + 1
            idx = skip_ws(idx + 1)
            idx = parse_value_start(idx)
            if idx is None:
                return None
        else:
            if b == ord('}'):
                stack.pop()
                tape.append(pack_tag(TAG_OBJECT_CLOSE, count))
                span = len(tape) - open_idx
                tape[open_idx] = pack_tag(TAG_OBJECT_OPEN, span)
                idx += 1
                continue
            if b != ord(','):
                return None
            frame[2] = count + 1
            idx = skip_ws(idx + 1)
            next_i = parse_string(idx)
            if next_i is None:
                return None
            idx = skip_ws(next_i)
            if idx >= n or raw[idx] != ord(':'):
                return None
            idx = skip_ws(idx + 1)
            idx = parse_value_start(idx)
            if idx is None:
                return None

    idx = skip_ws(idx)
    if idx != n:
        return None

    strings_blob = b''.join(str_chunks)
    wire_bytes = (
        struct.pack('<2Q', len(tape), len(strings_blob))
        + struct.pack(f'<{len(tape)}Q', *tape)
        + strings_blob
    )

    return {
        'summary': tuple(counts),
        'tape': tape,
        'strings': strings_blob,
        'wire_bytes': wire_bytes,
        'dom_sha256': sha256_hex(wire_bytes),
    }


def build_adversarial_mutated_payload(raw_bytes: bytes, rng: random.Random) -> bytes:
    """Wrap and inject randomized JSON structure, signed/float numbers, and `\\uXXXX` escapes
    (including valid UTF-16 surrogate pairs) around a corpus document so no candidate binary
    can hardcode corpus hashes, lengths, or static tape templates.
    """
    k1 = 'k_' + ''.join(rng.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(17))
    k2 = 'm_' + ''.join(rng.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(13))
    # Valid BMP escape + valid UTF-16 surrogate pair (U+1F600..U+1F64F)
    bmp_cp = rng.randint(0x00A1, 0x07FF)
    astral_cp = rng.randint(0x1F600, 0x1F64F)
    hi = 0xD800 + ((astral_cp - 0x10000) >> 10)
    lo = 0xDC00 + ((astral_cp - 0x10000) & 0x3FF)
    esc_str = f'pre_\\u{bmp_cp:04x}_\\u{hi:04X}\\u{lo:04X}_\\n\\t\\\\\\"_post'
    neg_int = -rng.randint(10_000, 9_999_999_999)
    pos_int = rng.randint(1, 9_999_999_999)
    flt_str = f'-{rng.randint(1, 999)}.{rng.randint(1000, 9999)}e-{rng.randint(1, 12)}'
    bool_tok = 'true' if rng.randint(0, 1) else 'false'

    prefix = (
        f'  {{\n  "{k1}" : [ "{esc_str}", {neg_int}, {flt_str}, null, {bool_tok}, '
        f'{{"{k2}": [{pos_int}, "{k2}"]}}, '
    ).encode('ascii')
    suffix = b' ] \r\n}\n'
    return prefix + raw_bytes + suffix


def compile_and_prove_candidate(artifact, work_dir, exec_dir):
    """Compile and prove `dom_candidate` + trusted `dom_harness` via `rattle` + `antt-core --kernel both`."""
    prebuilt = Path(os.environ.get('RATCHET_DOM_PREBUILT', os.environ.get('RATCHET_PREBUILT', '/opt/rattle/prebuilt_dom')))
    if not prebuilt.is_dir():
        prebuilt = Path(os.environ.get('RATCHET_PREBUILT', '/opt/rattle/prebuilt'))
    rattle_bin = os.environ.get('RATCHET_BIN', '/opt/rattle/bin/rattle')
    antt_core_bin = os.environ.get('RATCHET_ANTT_CORE', '/opt/rattle/bin/antt-core')
    driver = prebuilt / 'compile_and_verify_dom.sh'
    if not driver.is_file():
        driver = prebuilt / 'compile_and_verify.sh'

    require(Path(rattle_bin).is_file(), f'Pinned rattle compiler not found at {rattle_bin} (build RattleRatchetV1 image first)')
    require(Path(antt_core_bin).is_file(), f'Pinned antt-core binary not found at {antt_core_bin}')
    require(driver.is_file(), f'Pinned Rattle DOM prebuilt bundle not found at {driver}')

    expected_guar = Path(__file__).resolve().parent / 'targets' / TARGET_ID / 'Guarantee.antt'
    staged_guar = prebuilt / 'json_dom_harness' / 'proofs' / 'Guarantee.antt'
    if not staged_guar.is_file():
        staged_guar = prebuilt / 'dom_harness' / 'proofs' / 'Guarantee.antt'
    require(
        expected_guar.is_file() and staged_guar.is_file()
        and sha256_hex(staged_guar.read_bytes()) == sha256_hex(expected_guar.read_bytes()),
        'Staged json_dom_harness Guarantee.antt failed SHA-256 integrity pin',
    )

    cand_dir = work_dir / 'candidate'
    (cand_dir / 'src').mkdir(parents=True)
    (cand_dir / 'specs').mkdir(parents=True)
    (cand_dir / 'proofs').mkdir(parents=True)

    (cand_dir / 'src' / 'lib.rt').write_text(artifact['source'], encoding='utf-8')
    for section in ('specs', 'proofs'):
        for rel, content in sorted((artifact.get(section) or {}).items()):
            dest = cand_dir / section / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(content, encoding='utf-8')

    out_elf = exec_dir / 'dom_runner'
    env = {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
        'HOME': str(work_dir),
        'LC_ALL': 'C',
        'RATCHET_BIN': rattle_bin,
        'RATCHET_ANTT_CORE': antt_core_bin,
        'RATCHET_PREBUILT': str(prebuilt),
        'RATTLE_THREADS': COMPILE_THREADS,
        'ANTT_PROCESS_MEMORY': PROCESS_MEMORY_LIMIT,
    }
    proc = subprocess.run(
        ['bash', str(driver), str(cand_dir), str(work_dir / 'build'), str(out_elf)],
        capture_output=True,
        text=True,
        timeout=STEP_TIMEOUT_SECONDS,
        env=env,
        check=False,
    )
    if proc.returncode != 0:
        detail = (proc.stdout + '\n' + proc.stderr).strip()[-2200:]
        raise RatchetError('Rattle DOM proof / compilation failed: ' + detail)

    require(out_elf.is_file(), 'rattle verdict exited 0 without producing dom_runner executable')
    for obj_name in ('json_dom_candidate.bodies', 'dom_candidate.bodies', 'json_candidate.bodies'):
        cand_obj = work_dir / 'build' / obj_name
        if cand_obj.is_file():
            require(cand_obj.stat().st_size <= MAX_CANDIDATE_OBJECT_BYTES,
                    f'Candidate MIR/bodies size {cand_obj.stat().st_size} exceeds cap {MAX_CANDIDATE_OBJECT_BYTES}')
    elf_bytes = out_elf.read_bytes()
    require(elf_bytes[:4] == b'\x7fELF', 'Verified output is not a valid Linux ELF binary')
    out_elf.chmod(0o755)
    return out_elf, sha256_hex(elf_bytes), len(elf_bytes)


def decode_dom_runner_stdout(stdout_bytes: bytes):
    """Decode `json_dom_runner` canonical wire frame (`encode_dom_wire(tape, strings)`):
      `<tape_len u64 LE><str_len u64 LE><tape_len * u64 LE><str_len UTF-8 bytes>`
    """
    n = len(stdout_bytes)
    require(n >= 16, f'Malformed encode_dom_wire frame: expected >= 16 bytes, got {n}')
    tape_len, str_len = struct.unpack_from('<2Q', stdout_bytes, 0)
    expected_len = 16 + 8 * tape_len + str_len
    require(n == expected_len, f'Malformed encode_dom_wire length: expected {expected_len}, got {n}')
    return {
        'tape_words': tape_len,
        'string_bytes': str_len,
        'wire_bytes': stdout_bytes,
        'raw_sha256': sha256_hex(stdout_bytes),
    }


def verify_decoded_dom_against_reference(decoded: dict, ref_dom: dict, label: str):
    require(
        decoded['tape_words'] == len(ref_dom['tape'])
        and decoded['string_bytes'] == len(ref_dom['strings'])
        and decoded['wire_bytes'] == ref_dom['wire_bytes'],
        f'{label} canonical DOM wire output mismatch: '
        f'expected ({len(ref_dom["tape"])} tape words, {len(ref_dom["strings"])} str bytes, sha256={ref_dom["dom_sha256"][:16]}), '
        f'got ({decoded["tape_words"]} tape words, {decoded["string_bytes"]} str bytes, sha256={decoded["raw_sha256"][:16]})',
    )


def run_binary_once(elf_path, payload, iters=1, work_dir=None):
    env = {'PATH': '/usr/bin:/bin', 'HOME': str(work_dir or '/tmp'), 'LC_ALL': 'C', 'RATTLE_BENCH_ITERS': str(iters)}
    proc = subprocess.run(
        [str(elf_path)],
        input=payload,
        capture_output=True,
        timeout=30,
        env=env,
        check=False,
    )
    if proc.returncode == 2:
        require(len(proc.stdout) == 0, 'Invalid JSON exit (2) must write 0 bytes to stdout')
        return None
    if proc.returncode == 0:
        return decode_dom_runner_stdout(proc.stdout)
    raise RatchetError(f'Verified DOM binary aborted with exit code {proc.returncode}')


def resolve_corpus_file(corpus_dir: Path, target_id: str, name: str) -> Path:
    primary = corpus_dir / name
    if primary.is_file():
        return primary
    fallback = Path(__file__).resolve().parent / 'targets' / target_id / 'corpus' / name
    if fallback.is_file():
        return fallback
    return primary


def check_conformance_and_mutation(elf_path, corpus_dir, work_dir, target_id=TARGET_ID):
    tspec = TARGET_SPECS[target_id]
    child_tmp = work_dir / 'child_tmp'
    child_tmp.mkdir(exist_ok=True)
    for idx, (payload, expected_tuple) in enumerate(CONFORMANCE_VECTORS):
        ref_dom = encode_canonical_dom_tape(payload, max_depth=MAX_DEPTH)
        if expected_tuple is None:
            require(ref_dom is None, f'Internal conformance vector #{idx} reference mismatch')
        else:
            require(ref_dom is not None and ref_dom['summary'] == expected_tuple,
                    f'Internal conformance vector #{idx} reference summary mismatch')
        got = run_binary_once(elf_path, payload, iters=1, work_dir=child_tmp)
        if ref_dom is None:
            require(got is None, f'RFC 8259 DOM conformance vector #{idx} must be rejected, got {got}')
        else:
            require(got is not None, f'RFC 8259 DOM conformance vector #{idx} unexpectedly rejected')
            verify_decoded_dom_against_reference(got, ref_dom, f'conformance vector #{idx}')

    # Adversarial runtime randomized mutation across ALL target corpus files
    rng = random.Random(int.from_bytes(os.urandom(8), 'little'))
    for name, _expected_size, _expected_sha, _exp in tspec['corpus_specs']:
        raw_bytes = resolve_corpus_file(corpus_dir, target_id, name).read_bytes()
        mutated = build_adversarial_mutated_payload(raw_bytes, rng)
        ref_mut = encode_canonical_dom_tape(mutated, max_depth=MAX_DEPTH)
        require(ref_mut is not None, f'Internal mutated payload failed reference parse on {name}')
        got_mut = run_binary_once(elf_path, mutated, iters=1, work_dir=child_tmp)
        require(got_mut is not None, f'Runtime mutated-corpus DOM check unexpectedly rejected {name}')
        verify_decoded_dom_against_reference(got_mut, ref_mut, f'mutated {name}')


def measure_corpus_cachegrind(elf_path, corpus_dir, work_dir, target_id=TARGET_ID):
    tspec = TARGET_SPECS[target_id]
    corpus_specs = tspec['corpus_specs']
    boss_markers = tspec['boss_markers']
    total_corpus_bytes = sum(item[1] for item in corpus_specs)
    valgrind = os.environ.get('RATCHET_VALGRIND', 'valgrind')
    vg_loader = os.environ.get('RATCHET_VG_LOADER', '/opt/rattle/bin/vg_rattle_loader')
    target_cmd = [vg_loader, str(elf_path)] if Path(vg_loader).is_file() else [str(elf_path)]
    cg_dir = work_dir / 'cg_out'
    child_tmp = work_dir / 'cg_child_tmp'
    cg_dir.mkdir(exist_ok=True)
    child_tmp.mkdir(exist_ok=True)

    total_delta_cycles = 0
    total_delta_ir = 0
    total_wall_bytes = 0
    total_wall_ns = 0
    per_file = {}
    eq_cg_list = []
    eq_ir_list = []
    eq_gbps_x1000_list = []

    for name, expected_size, expected_sha, expected_tuple in corpus_specs:
        fpath = resolve_corpus_file(corpus_dir, target_id, name)
        require(fpath.is_file(), f'Pinned corpus file missing: {fpath}')
        data = fpath.read_bytes()
        require(len(data) == expected_size and sha256_hex(data) == expected_sha,
                f'Corpus file {name} failed SHA-256 integrity pin')

        ref_corpus_dom = encode_canonical_dom_tape(data, max_depth=MAX_DEPTH)
        require(
            ref_corpus_dom is not None and ref_corpus_dom['summary'] == expected_tuple,
            f'Internal corpus {name} canonical DOM reference mismatch',
        )

        # 3-point K=1, 3, 5 linearity check on smaller files (<700 KB); K=1, 5 on >=700 KB
        iters_to_run = (1, 3, 5) if name in ('twitter.json', 'github_events.json', 'apache_builds.json', 'instruments.json', 'adversarial_stress.json') else (1, 5)
        vecs = {}
        for k in iters_to_run:
            cg_out = cg_dir / f'cg_{name}_{k}.out'
            with fpath.open('rb') as fin:
                proc = subprocess.run(
                    [valgrind, '--tool=cachegrind', '--cache-sim=yes', '--branch-sim=yes',
                     '--main-stacksize=16777216',
                     '--I1=32768,8,64', '--D1=32768,8,64', '--LL=8388608,16,64',
                     f'--cachegrind-out-file={cg_out}', *target_cmd],
                    stdin=fin,
                    capture_output=True,
                    timeout=BENCH_TIMEOUT_SECONDS,
                    env={'PATH': '/usr/bin:/bin', 'HOME': str(child_tmp), 'TMPDIR': str(child_tmp),
                         'LC_ALL': 'C', 'RATTLE_BENCH_ITERS': str(k)},
                    check=False,
                )
            require(proc.returncode == 0 and len(proc.stdout) >= 24,
                    f'Cachegrind run failed on {name} (K={k}, rc={proc.returncode}): {proc.stderr.decode("utf-8", "replace")[-600:]}')
            decoded = decode_dom_runner_stdout(proc.stdout)
            verify_decoded_dom_against_reference(decoded, ref_corpus_dom, f'{name} (K={k})')
            vecs[k] = parse_cachegrind_summary(cg_out)

        delta = [vecs[5][i] - vecs[1][i] for i in range(13)]
        require(delta[0] >= expected_size // 64,
                f'Implausibly small instruction delta on {name}: {delta[0]} (dead-code, memoization, or harness bypass)')
        for counter_idx, counter_name in ((0, 'Ir'), (3, 'Dr'), (6, 'Dw'), (9, 'Bc')):
            require(delta[counter_idx] >= 0,
                    f'Negative Cachegrind {counter_name} delta on {name} ({delta[counter_idx]}): K=1 burn attack rejected')
        require(vecs[1][0] <= 45_000_000 + (delta[0] // 4) * 2,
                f'Excessive K=1 instruction overhead on {name} ({vecs[1][0]}): K=1 burn attack rejected')
        if 3 in vecs:
            step_1_3 = vecs[3][0] - vecs[1][0]
            step_3_5 = vecs[5][0] - vecs[3][0]
            lin_tol = 512 if target_id == TARGET_V2_ID else 256
            require(abs(step_3_5 - step_1_3) <= lin_tol,
                    f'Non-linear iteration scaling on {name} (Ir[3]-Ir[1]={step_1_3} vs Ir[5]-Ir[3]={step_3_5}): cross-call state rejected')

        cyc4 = cg_virtual_cycles(delta)
        total_delta_cycles += cyc4
        total_delta_ir += delta[0]

        file_cg_kb = (cyc4 * 1000) // (4 * expected_size)
        file_ir_kb = (delta[0] * 1000) // (4 * expected_size)
        eq_cg_list.append(file_cg_kb)
        eq_ir_list.append(file_ir_kb)

        # Informational native wall-clock throughput pass (51-1=50 net parses for <100 KB files; 5-1=4 net parses for >=100 KB)
        hi_k = 51 if expected_size < 100_000 else 5
        net_iters = hi_k - 1
        t0 = time.perf_counter_ns()
        run_binary_once(elf_path, data, iters=1, work_dir=child_tmp)
        t1 = time.perf_counter_ns()
        run_binary_once(elf_path, data, iters=hi_k, work_dir=child_tmp)
        t2 = time.perf_counter_ns()
        net_ns = max(1, (t2 - t1) - (t1 - t0))
        file_wall_gbps_x1000 = int((net_iters * expected_size * 1000) // net_ns)
        eq_gbps_x1000_list.append(max(1, file_wall_gbps_x1000))
        total_wall_bytes += net_iters * expected_size
        total_wall_ns += net_ns

        per_file[name] = {
            'cg_cycles_per_kb': file_cg_kb,
            'insn_per_kb': file_ir_kb,
            'branch_mispreds_per_mb': (max(0, delta[10] + delta[12]) * 1000000) // (4 * expected_size),
            'native_wall_gbps_x1000': file_wall_gbps_x1000,
        }

    mean_cg = sum(eq_cg_list) // len(corpus_specs)
    worst_cg = max(eq_cg_list)
    worst_file = max(per_file.items(), key=lambda kv: kv[1]['cg_cycles_per_kb'])[0]
    if tspec['aggregation'] == 'mean_plus_worst_9file_half':
        metric_value = (mean_cg + worst_cg) // 2
    else:
        metric_value = mean_cg
    eq_insn_per_kb = sum(eq_ir_list) // len(corpus_specs)
    byte_weighted_cg_per_kb = (total_delta_cycles * 1000) // (4 * total_corpus_bytes)
    byte_weighted_insn_per_kb = (total_delta_ir * 1000) // (4 * total_corpus_bytes)

    eq_arith_gbps_x1000 = sum(eq_gbps_x1000_list) // len(eq_gbps_x1000_list)
    inv_gbps_sum = sum(1.0 / g for g in eq_gbps_x1000_list)
    eq_harm_gbps_x1000 = int(len(eq_gbps_x1000_list) / inv_gbps_sum) if inv_gbps_sum > 0 else 0
    byte_weighted_wall_gbps_x1000 = int((total_wall_bytes * 1000) // max(1, total_wall_ns))

    extra_v2 = (
        {
            'mean_9file_cg_cycles_per_kb': mean_cg,
            'worst_file_cg_cycles_per_kb': worst_cg,
            'worst_file_name': worst_file,
        }
        if target_id == TARGET_V2_ID
        else {}
    )

    return metric_value, {
        'cg_cycles_per_kb': metric_value,
        'insn_per_kb': eq_insn_per_kb,
        'aggregation': tspec['aggregation'],
        **extra_v2,
        'byte_weighted_cg_cycles_per_kb': byte_weighted_cg_per_kb,
        'byte_weighted_insn_per_kb': byte_weighted_insn_per_kb,
        'native_wall_gbps_x1000': eq_harm_gbps_x1000,
        'native_arith_mean_gbps_x1000': eq_arith_gbps_x1000,
        'native_byte_weighted_gbps_x1000': byte_weighted_wall_gbps_x1000,
        'vs_serde_json_value_cg_x100': (boss_markers['serde_json_value_cg_cycles_per_kb'] * 100) // max(1, metric_value),
        'vs_serde_json_flat_tape_cg_x100': (boss_markers['serde_json_flat_tape_cg_cycles_per_kb'] * 100) // max(1, metric_value),
        'vs_simdjson_dom_cg_x100': (boss_markers['simdjson_dom_cg_cycles_per_kb'] * 100) // max(1, metric_value),
        'vs_serde_json_value_native_x100': (eq_harm_gbps_x1000 * 100) // max(1, NATIVE_BOSS_MARKERS['serde_json_value_harm_gbps_x1000']),
        'vs_serde_json_flat_tape_native_x100': (eq_harm_gbps_x1000 * 100) // max(1, NATIVE_BOSS_MARKERS['serde_json_flat_tape_harm_gbps_x1000']),
        'vs_simdjson_dom_native_x100': (eq_harm_gbps_x1000 * 100) // max(1, NATIVE_BOSS_MARKERS['simdjson_dom_harm_gbps_x1000']),
        'boss_markers': boss_markers,
        'native_boss_markers': NATIVE_BOSS_MARKERS,
        'files': per_file,
    }


def verify_bytes(raw):
    artifact = strict_json(raw, 2 * 1024 * 1024)
    exact_keys(artifact, ('format', 'target', 'source', 'proofs'), optional=('specs',))
    require(artifact['format'] == CHECKER, f'Expected format {CHECKER}')
    target_id = artifact['target']
    require(target_id in TARGET_SPECS, f'Expected target in {tuple(TARGET_SPECS)}')
    tspec = TARGET_SPECS[target_id]
    static_stats = static_check_artifact(artifact)

    corpus_dir = Path(os.environ.get('RATCHET_CORPUS_DIR', '/opt/rattle/corpus'))
    exec_root = Path(os.environ.get('RATCHET_EXEC_TMPDIR', '/run/rattle-bin'))
    if not exec_root.is_dir():
        exec_root = Path(tempfile.gettempdir())

    with tempfile.TemporaryDirectory(prefix='rattle-dom-work-') as work_tmp, \
            tempfile.TemporaryDirectory(prefix='rattle-dom-bin-', dir=str(exec_root)) as exec_tmp:
        work_dir = Path(work_tmp)
        exec_dir = Path(exec_tmp)
        elf_path, elf_sha256, elf_bytes = compile_and_prove_candidate(artifact, work_dir, exec_dir)
        if tspec['max_elf_bytes'] is not None:
            require(
                elf_bytes <= tspec['max_elf_bytes'],
                f"Compiled static ELF size {elf_bytes} exceeds Stage 2 anti-bloat cap {tspec['max_elf_bytes']} bytes (unify specialized fast paths into compact general SIMD)",
            )
        check_conformance_and_mutation(elf_path, corpus_dir, work_dir, target_id=target_id)
        metric_value, bench_report = measure_corpus_cachegrind(elf_path, corpus_dir, work_dir, target_id=target_id)

    return {
        'checker': CHECKER,
        'target': target_id,
        'metric': METRIC,
        'metric_value': metric_value,
        'reference_hash': reference_hash(target_id),
        'baseline_value': tspec['baseline_value'],
        'bytecode_sha256': elf_sha256,
        'report': {
            **static_stats,
            'elf_bytes': elf_bytes,
            **bench_report,
        },
        'tools': dict(TOOL_PINS),
    }
