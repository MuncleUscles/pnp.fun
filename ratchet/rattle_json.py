"""Isolated checker for `rattle-json-v1` (Verified RFC 8259 JSON Parser Race).

Verifies a Rattle + AnTT candidate (`json_candidate`) end-to-end inside a fresh,
networkless, read-only `linux/amd64` container:
  1. Static anti-slop & Rattle THREAT_MODEL_DETAILS.md compliance gate.
  2. Hermetic `rattle` compilation & proof check (with fresh empty `.cache` per step,
     zero axioms, zero FFI/extern, zero unproved modules) linked against the verifier's
     immutable `json_spec` (`Rfc8259.antt`) and `json_harness` (`Guarantee.antt` `refl`)
     down to an `-O3 --processor x86-64-v3` Linux ELF binary.
  3. Independent dual-kernel recheck (`antt-core --kernel both`, `judge` + Lean-proved
     `proved` kernel) of the candidate's proof cache (`axioms: none`).
  4. Runtime RFC 8259 conformance & stack/OOM progress suite (positive & negative edge
     cases including UTF-16 surrogate pairs, lone surrogates, overlong UTF-8, numbers,
     and `MAX_DEPTH = 1024` vs `1025`).
  5. Runtime corpus-mutation check (blocks binary corpus hardcoding).
  6. Bit-exact deterministic Valgrind Cachegrind `(K=5 - K=1) / 4` virtual-cycle
     measurement (`cg_cycles_per_kb`) across `twitter.json`, `citm_catalog.json`, and
     `canada.json`, working identically on GitHub-hosted `ubuntu-24.04` VMs and bare metal.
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

CHECKER = 'rattle-json-v1'
TARGET_ID = 'rfc8259-json-x86'
TARGET_V2_ID = 'rfc8259-json-x86-v2'
METRIC = 'cg_cycles_per_kb'

MAX_SOURCE_BYTES = 65536
MAX_ANTT_FILES = 16
MAX_ANTT_TOTAL_BYTES = 196608
MAX_CANDIDATE_OBJECT_BYTES = 262144

TARGET_SPECS = {
    TARGET_ID: {
        'baseline_value': 34879,
        'min_step_delta': 500,
        'hard_bound': 1500,
        'max_source_bytes': MAX_SOURCE_BYTES,
        'max_antt_files': MAX_ANTT_FILES,
        'max_antt_total_bytes': MAX_ANTT_TOTAL_BYTES,
        'max_candidate_object_bytes': MAX_CANDIDATE_OBJECT_BYTES,
    },
    TARGET_V2_ID: {
        'baseline_value': 1899,
        'min_step_delta': 25,
        'hard_bound': 0,
        'max_source_bytes': 131072,
        'max_antt_files': 24,
        'max_antt_total_bytes': 393216,
        'max_candidate_object_bytes': 2097152,
    },
}
PROCESS_MEMORY_LIMIT = '10GiB'
COMPILE_THREADS = '4'
STEP_TIMEOUT_SECONDS = 420
BENCH_TIMEOUT_SECONDS = 180

TOOL_PINS = {
    'rattle_repo_commit': '3237c1496bb7566637d2bacf51c67d8c984d4e56',
    'rust_toolchain': 'nightly-2026-08-15',
    'processor': 'x86-64-v3',
    'valgrind': '3.22.0',
    'cachegrind_geometry': 'I1=32768,8,64;D1=32768,8,64;LL=8388608,16,64',
}

# Canonical corpus SHA-256 digests and verified 7-tuple outputs:
# (nulls, bools, numbers, strings, arrays, objects, string_utf8_bytes)
CORPUS_SPECS = (
    ('twitter.json', 631515, '30721e496a8d73cfc50658923c34eb2c0fbe15ee6835005e43ee624d8dedf200',
     (1946, 2791, 2109, 18099, 1050, 1264, 367917)),
    ('citm_catalog.json', 1727204, 'a73e7a883f6ea8de113dff59702975e60119b4b58d451d518a929f31c92e2059',
     (1263, 0, 14392, 26604, 10451, 10937, 221379)),
    ('canada.json', 2251051, 'f83b3b354030d5dd58740c68ac4fecef64cb730a0d12a90362a7f23077f50d78',
     (0, 0, 111126, 12, 56045, 4, 90)),
)
TOTAL_CORPUS_BYTES = sum(item[1] for item in CORPUS_SPECS)

# Empirically measured Cachegrind `(K=5 - K=1) / 4` boss markers across the 4.61 MB corpus:
BOSS_MARKERS = {
    'serde_json_value_cg_cycles_per_kb': 44328,
    'serde_json_visitor_cg_cycles_per_kb': 19308,
    'simdjson_ondemand_all3_cg_cycles_per_kb': 12505,
    'simdjson_ondemand_twit_citm_cg_cycles_per_kb': 6624,
}

BASELINE_VALUE = 34879
MIN_STEP_DELTA = 500
HARD_BOUND = 1500

ANTT_PATH_RE = re.compile(r'^[A-Za-z][A-Za-z0-9_]{0,47}(?:/[A-Za-z][A-Za-z0-9_]{0,47}){0,3}\.antt$')

# Embedded RFC 8259 conformance test vectors: (payload_bytes, expected_7tuple_or_None)
CONFORMANCE_VECTORS = (
    (b'', None),
    (b'   \t\r\n ', None),
    (b'null', (1, 0, 0, 0, 0, 0, 0)),
    (b' true ', (0, 1, 0, 0, 0, 0, 0)),
    (b'false', (0, 1, 0, 0, 0, 0, 0)),
    (b'0', (0, 0, 1, 0, 0, 0, 0)),
    (b'-0', (0, 0, 1, 0, 0, 0, 0)),
    (b'01', None),
    (b'-01', None),
    (b'1.', None),
    (b'.5', None),
    (b'1e', None),
    (b'1e+', None),
    (b'-123.456e-78', (0, 0, 1, 0, 0, 0, 0)),
    (b'""', (0, 0, 0, 1, 0, 0, 0)),
    (b'"a\\nb\\t\\"\\\\\\/"', (0, 0, 0, 1, 0, 0, 7)),
    (b'"\\uD83D\\uDE00"', (0, 0, 0, 1, 0, 0, 4)),  # U+1F600 -> 4 UTF-8 bytes
    (b'"\\uD800"', None),  # lone high surrogate rejected
    (b'"\\uDC00"', None),  # lone low surrogate rejected
    (b'"\\uD800\\u0041"', None),  # high surrogate followed by non-low surrogate rejected
    (b'"\x1f"', None),  # unescaped control byte rejected
    (b'"\xc0\xaf"', None),  # overlong UTF-8 rejected
    (b'"\xed\xa0\x80"', None),  # WTF-8 surrogate byte sequence rejected
    (b'"\xff"', None),  # invalid UTF-8 byte rejected
    (b'\x0cnull', None),  # form-feed 0x0C is not RFC 8259 whitespace
    (b'[1, 2, 3,]', None),  # trailing comma rejected
    (b'{"a": 1,}', None),  # trailing comma rejected
    (b'{"a": 1} trailing', None),  # trailing token rejected
    (b'{"k": [null, true, false, 42, "hi"]}', (1, 2, 1, 2, 1, 1, 3)),
    (b'[' * 1024 + b']' * 1024, (0, 0, 0, 0, 1024, 0, 0)),  # MAX_DEPTH = 1024 accepted
    (b'[' * 1025 + b']' * 1025, None),  # MAX_DEPTH + 1 = 1025 rejected
)


def reference_hash(target_id=TARGET_ID):
    require(target_id in TARGET_SPECS, f'Unknown rattle-json-v1 target {target_id}')
    spec = TARGET_SPECS[target_id]
    target_dir = Path(__file__).resolve().parent / 'targets' / TARGET_ID
    spec_file = target_dir / 'Rfc8259.antt'
    guar_file = target_dir / 'Guarantee.antt'
    rfc_sha = sha256_hex(spec_file.read_bytes()) if spec_file.is_file() else 'missing'
    guar_sha = sha256_hex(guar_file.read_bytes()) if guar_file.is_file() else 'missing'
    pin = {
        'checker': CHECKER,
        'target': target_id,
        'metric': METRIC,
        'tool_pins': TOOL_PINS,
        'rfc8259_antt_sha256': rfc_sha,
        'guarantee_antt_sha256': guar_sha,
        'corpus': [{'name': n, 'bytes': b, 'sha256': h, 'expected': list(e)} for n, b, h, e in CORPUS_SPECS],
        'max_source_bytes': spec['max_source_bytes'],
        'max_candidate_object_bytes': spec['max_candidate_object_bytes'],
    }
    return sha256_hex(canonical(pin))


def ratchet_config(target_id=TARGET_ID):
    require(target_id in TARGET_SPECS, f'Unknown rattle-json-v1 target {target_id}')
    spec = TARGET_SPECS[target_id]
    return {
        'id': target_id,
        'metric': METRIC,
        'direction': 'minimize',
        'baseline_value': spec['baseline_value'],
        'min_step_delta': spec['min_step_delta'],
        'hard_bound': spec['hard_bound'],
        'checker': CHECKER,
        'reference_hash': reference_hash(target_id),
    }


def strip_rattle_comments_and_strings(text):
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
        if (text[i] in ('b', 'c', 'r')) and i + 1 < n:
            m = re.match(r'^(?:br|cr|r)(#*)"', text[i:])
            if m:
                close = '"' + m.group(1)
                end_idx = text.find(close, i + len(m.group(0)))
                j = n if end_idx < 0 else end_idx + len(close)
                out.append(''.join('\n' if c == '\n' else ' ' for c in text[i:j]))
                i = j
                continue
        if text[i] == '"' or (text[i] in ('b', 'c') and i + 1 < n and text[i + 1] == '"'):
            j = i + (2 if text[i] in ('b', 'c') else 1)
            while j < n and text[j] != '"':
                j += 2 if text[j] == '\\' else 1
            j = min(j + 1, n)
            out.append(''.join('\n' if c == '\n' else ' ' for c in text[i:j]))
            i = j
            continue
        if text[i] == "'" or (text[i] == 'b' and i + 1 < n and text[i + 1] == "'"):
            m = re.match(r"^b?'(?:\\[^'\n]|[^\\'\n])'", text[i:])
            if m:
                span = len(m.group(0))
                out.append(' ' * span)
                i += span
                continue
        out.append(text[i])
        i += 1
    return ''.join(out)


def static_check_artifact(artifact):
    target_id = artifact.get('target', TARGET_ID)
    spec = TARGET_SPECS.get(target_id, TARGET_SPECS[TARGET_ID])
    max_src = spec['max_source_bytes']
    max_antt_files = spec['max_antt_files']
    max_antt_bytes = spec['max_antt_total_bytes']
    source = artifact['source']
    require(isinstance(source, str), 'source must be a UTF-8 string')
    src_bytes = len(source.encode('utf-8'))
    require(16 <= src_bytes <= max_src, f'src/lib.rt must be 16..{max_src} UTF-8 bytes')
    require(DISALLOWED_CONTROL_RE.search(source) is None, 'ASCII control characters are forbidden')
    require(DECEPTIVE_UNICODE_RE.search(source) is None, 'Deceptive Unicode characters are forbidden')
    require('\t--' not in source, '`\\t--` is forbidden')
    require(re.search(r'\bREPLACE\s*:', source) is None, 'Unmodified REPLACE: template placeholder rejected')
    require(re.search(r'"(?:search_metadata|seatCategoryNames|subTopicIds|FeatureCollection)"', source) is None,
            'Benchmark corpus literal fingerprint rejected')

    stripped = strip_rattle_comments_and_strings(source)
    norm = re.sub(r'(?<![A-Za-z0-9_])r#([A-Za-z_])', r'  \1', stripped)
    for ch in norm:
        if ord(ch) > 0x7F:
            require(ch in ALLOWED_NON_ASCII, f'Forbidden non-ASCII character U+{ord(ch):04X}')
    require(re.search(r'x86-64-v4|\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b', norm) is None,
            'Target ISA is x86-64-v3 (AVX2); AVX-512 is forbidden')
    require(re.search(r'(?<![A-Za-z0-9_])extern(?![A-Za-z0-9_])', norm) is None,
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
            '`static` variables are forbidden in json_candidate (use `const` for lookup tables)')
    require(re.search(
        r'\b(?:UnsafeCell|Cell|RefCell|OnceCell|OnceLock|LazyCell|LazyLock|Mutex|RwLock|KeyedCell|KeyedMutex|KeyedOnce|TakeOnce|ThreadLocal|thread_local|AtomicBool|AtomicI8|AtomicI16|AtomicI32|AtomicI64|AtomicIsize|AtomicU8|AtomicU16|AtomicU32|AtomicU64|AtomicUsize|AtomicPtr)\b',
        norm) is None,
        'Interior mutability, locks, thread-locals, and atomics are forbidden in json_candidate')
    require(re.search(r'\bpub\s+fn\s+parse_json\s*\(', norm) is not None,
            'Candidate must export `pub fn parse_json(...)`')
    require(
        re.search(r'#\s*!\s*\[\s*total\s*\]', norm) is not None
        or re.search(r'#\s*\[\s*total\s*\][\s\S]{0,160}\bpub\s+fn\s+parse_json\s*\(', norm) is not None,
        'Candidate must enforce totality (`#![total]` or `#[total]` on `pub fn parse_json`)',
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
    require(antt_bytes <= max_antt_bytes, f'AnTT files exceed {max_antt_bytes} bytes')
    return {'source_bytes': src_bytes, 'antt_files': antt_files, 'antt_bytes': antt_bytes}


def compile_and_prove_candidate(artifact, work_dir, exec_dir):
    """Compile and prove `json_candidate` + trusted `json_harness` via `rattle` + `antt-core --kernel both`."""
    prebuilt = Path(os.environ.get('RATCHET_PREBUILT', '/opt/rattle/prebuilt'))
    rattle_bin = os.environ.get('RATCHET_BIN', '/opt/rattle/bin/rattle')
    antt_core_bin = os.environ.get('RATCHET_ANTT_CORE', '/opt/rattle/bin/antt-core')
    driver = prebuilt / 'compile_and_verify.sh'

    require(Path(rattle_bin).is_file(), f'Pinned rattle compiler not found at {rattle_bin} (build RattleRatchetV1 image first)')
    require(Path(antt_core_bin).is_file(), f'Pinned antt-core binary not found at {antt_core_bin}')
    require(driver.is_file(), f'Pinned Rattle prebuilt bundle not found at {driver}')
    expected_guar = Path(__file__).resolve().parent / 'targets' / TARGET_ID / 'Guarantee.antt'
    staged_guar = prebuilt / 'json_harness' / 'proofs' / 'Guarantee.antt'
    require(staged_guar.is_file() and sha256_hex(staged_guar.read_bytes()) == sha256_hex(expected_guar.read_bytes()),
            'Staged json_harness Guarantee.antt failed SHA-256 integrity pin')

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

    out_elf = exec_dir / 'json_runner'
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
        raise RatchetError('Rattle proof / compilation failed: ' + detail)

    require(out_elf.is_file(), 'rattle verdict exited 0 without producing json_runner executable')
    max_obj = TARGET_SPECS.get(artifact.get('target', TARGET_ID), TARGET_SPECS[TARGET_ID])['max_candidate_object_bytes']
    cand_obj = work_dir / 'build' / 'json_candidate.bodies'
    if cand_obj.is_file():
        require(cand_obj.stat().st_size <= max_obj,
                f'Candidate MIR/bodies size {cand_obj.stat().st_size} exceeds cap {max_obj}')
    elf_bytes = out_elf.read_bytes()
    require(elf_bytes[:4] == b'\x7fELF', 'Verified output is not a valid Linux ELF binary')
    out_elf.chmod(0o755)
    return out_elf, sha256_hex(elf_bytes), len(elf_bytes)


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
        require(len(proc.stdout) == 56, f'Valid JSON exit (0) must write exact 56-byte JsonSummary (got {len(proc.stdout)})')
        return struct.unpack('<7Q', proc.stdout)
    raise RatchetError(f'Verified binary aborted with exit code {proc.returncode} (stack/heap overflow or syscall failure)')


def check_conformance_and_mutation(elf_path, corpus_dir, work_dir):
    child_tmp = work_dir / 'child_tmp'
    child_tmp.mkdir(exist_ok=True)
    for idx, (payload, expected) in enumerate(CONFORMANCE_VECTORS):
        got = run_binary_once(elf_path, payload, iters=1, work_dir=child_tmp)
        require(got == expected, f'RFC 8259 conformance vector #{idx} mismatch: expected {expected}, got {got}')

    # Dynamic runtime mutation across ALL 3 corpus files so no binary can hardcode corpus hashes/lengths
    rng = random.Random(int.from_bytes(os.urandom(8), 'little'))
    for name, _expected_size, _expected_sha, exp in CORPUS_SPECS:
        raw_bytes = (corpus_dir / name).read_bytes()
        nonce = ''.join(rng.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(23))
        mutated = (b'  {\n  "' + nonce.encode('ascii') + b'" : [ "' + (nonce * 2).encode('ascii') + b'", '
                   + raw_bytes + b' ] \r\n}\n')
        expected_mut = (
            exp[0],
            exp[1],
            exp[2],
            exp[3] + 2,
            exp[4] + 1,
            exp[5] + 1,
            exp[6] + len(nonce) + 2 * len(nonce),
        )
        got_mut = run_binary_once(elf_path, mutated, iters=1, work_dir=child_tmp)
        require(got_mut == expected_mut, f'Runtime mutated-corpus check failed on {name}: expected {expected_mut}, got {got_mut}')


def parse_cachegrind_summary(cg_path):
    text = Path(cg_path).read_text(encoding='utf-8')
    for line in text.splitlines():
        if line.startswith('summary:'):
            parts = [int(x) for x in line.split()[1:]]
            require(len(parts) == 13, f'Expected 13 Cachegrind summary counters, got {len(parts)}')
            return parts
    raise RatchetError('Cachegrind output missing summary: line')


def cg_virtual_cycles(vec):
    ir, i1mr, ilmr, _dr, d1mr, dlmr, _dw, d1mw, dlmw, _bc, bcm, _bi, bim = vec
    l1_misses = max(0, i1mr - ilmr) + max(0, d1mr - dlmr) + max(0, d1mw - dlmw)
    ll_misses = max(0, ilmr) + max(0, dlmr) + max(0, dlmw)
    branch_mispreds = max(0, bcm) + max(0, bim)
    return ir + 5 * l1_misses + 50 * ll_misses + 10 * branch_mispreds


def measure_corpus_cachegrind(elf_path, corpus_dir, work_dir):
    valgrind = os.environ.get('RATCHET_VALGRIND', 'valgrind')
    vg_loader = os.environ.get('RATCHET_VG_LOADER', '/opt/rattle/bin/vg_rattle_loader')
    target_cmd = [vg_loader, str(elf_path)] if Path(vg_loader).is_file() else [str(elf_path)]
    cg_dir = work_dir / 'cg_out'
    child_tmp = work_dir / 'cg_child_tmp'
    cg_dir.mkdir(exist_ok=True)
    child_tmp.mkdir(exist_ok=True)
    total_delta_cycles = 0
    total_delta_ir = 0
    total_wall_ns = 0
    per_file = {}

    for name, expected_size, expected_sha, expected_tuple in CORPUS_SPECS:
        fpath = corpus_dir / name
        require(fpath.is_file(), f'Pinned corpus file missing: {fpath}')
        data = fpath.read_bytes()
        require(len(data) == expected_size and sha256_hex(data) == expected_sha,
                f'Corpus file {name} failed SHA-256 integrity pin')

        # Run K=1, K=3, K=5 on twitter.json (exact 3-point linearity check) and K=1, K=5 on citm & canada
        iters_to_run = (1, 3, 5) if name == 'twitter.json' else (1, 5)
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
            require(proc.returncode == 0 and len(proc.stdout) == 56,
                    f'Cachegrind run failed on {name} (K={k}, rc={proc.returncode}): {proc.stderr.decode("utf-8", "replace")[-600:]}')
            got_tuple = struct.unpack('<7Q', proc.stdout)
            require(got_tuple == expected_tuple,
                    f'{name} 7-tuple mismatch: expected {expected_tuple}, got {got_tuple}')
            vecs[k] = parse_cachegrind_summary(cg_out)

        delta = [vecs[5][i] - vecs[1][i] for i in range(13)]
        # RT-1 anti-burn & monotonicity guards: Ir, Dr, Dw, Bc must grow strictly/monotonically from K=1 to K=5
        require(delta[0] >= expected_size // 64,
                f'Implausibly small instruction delta on {name}: {delta[0]} (dead-code, memoization, or harness bypass)')
        for counter_idx, counter_name in ((0, 'Ir'), (3, 'Dr'), (6, 'Dw'), (9, 'Bc')):
            require(delta[counter_idx] >= 0,
                    f'Negative Cachegrind {counter_name} delta on {name} ({delta[counter_idx]}): K=1 burn attack rejected')
        require(vecs[1][0] <= 30_000_000 + (delta[0] // 4) * 2,
                f'Excessive K=1 instruction overhead on {name} ({vecs[1][0]}): K=1 burn attack rejected')
        if 3 in vecs:
            step_1_3 = vecs[3][0] - vecs[1][0]
            step_3_5 = vecs[5][0] - vecs[3][0]
            require(abs(step_3_5 - step_1_3) <= 256,
                    f'Non-linear iteration scaling on {name} (Ir[3]-Ir[1]={step_1_3} vs Ir[5]-Ir[3]={step_3_5}): cross-call state rejected')

        cyc4 = cg_virtual_cycles(delta)
        total_delta_cycles += cyc4
        total_delta_ir += delta[0]

        # Informational native wall-clock throughput pass (5 iterations minus 1 iteration)
        t0 = time.perf_counter_ns()
        run_binary_once(elf_path, data, iters=1, work_dir=child_tmp)
        t1 = time.perf_counter_ns()
        run_binary_once(elf_path, data, iters=5, work_dir=child_tmp)
        t2 = time.perf_counter_ns()
        net_ns = max(1, (t2 - t1) - (t1 - t0))
        total_wall_ns += net_ns

        per_file[name] = {
            'cg_cycles_per_kb': (cyc4 * 1000) // (4 * expected_size),
            'insn_per_kb': (delta[0] * 1000) // (4 * expected_size),
            'branch_mispreds_per_mb': (max(0, delta[10] + delta[12]) * 1000000) // (4 * expected_size),
        }

    metric_value = (total_delta_cycles * 1000) // (4 * TOTAL_CORPUS_BYTES)
    insn_per_kb = (total_delta_ir * 1000) // (4 * TOTAL_CORPUS_BYTES)
    wall_gbps_x1000 = int((4 * TOTAL_CORPUS_BYTES * 1000) // max(1, total_wall_ns))

    return metric_value, {
        'cg_cycles_per_kb': metric_value,
        'insn_per_kb': insn_per_kb,
        'native_wall_gbps_x1000': wall_gbps_x1000,
        'vs_serde_json_visitor_x100': (BOSS_MARKERS['serde_json_visitor_cg_cycles_per_kb'] * 100) // max(1, metric_value),
        'vs_simdjson_ondemand_x100': (BOSS_MARKERS['simdjson_ondemand_all3_cg_cycles_per_kb'] * 100) // max(1, metric_value),
        'boss_markers': BOSS_MARKERS,
        'files': per_file,
    }


def verify_bytes(raw):
    artifact = strict_json(raw, 2 * 1024 * 1024)
    exact_keys(artifact, ('format', 'target', 'source', 'proofs'), optional=('specs',))
    require(artifact['format'] == CHECKER, f'Expected format {CHECKER}')
    target_id = artifact['target']
    require(target_id in TARGET_SPECS, f'Expected target in {sorted(TARGET_SPECS)}')
    spec = TARGET_SPECS[target_id]
    static_stats = static_check_artifact(artifact)

    corpus_dir = Path(os.environ.get('RATCHET_CORPUS_DIR', '/opt/rattle/corpus'))
    exec_root = Path(os.environ.get('RATCHET_EXEC_TMPDIR', '/run/rattle-bin'))
    if not exec_root.is_dir():
        exec_root = Path(tempfile.gettempdir())

    with tempfile.TemporaryDirectory(prefix='rattle-json-work-') as work_tmp, \
            tempfile.TemporaryDirectory(prefix='rattle-json-bin-', dir=str(exec_root)) as exec_tmp:
        work_dir = Path(work_tmp)
        exec_dir = Path(exec_tmp)
        elf_path, elf_sha256, elf_bytes = compile_and_prove_candidate(artifact, work_dir, exec_dir)
        check_conformance_and_mutation(elf_path, corpus_dir, work_dir)
        metric_value, bench_report = measure_corpus_cachegrind(elf_path, corpus_dir, work_dir)

    return {
        'checker': CHECKER,
        'target': target_id,
        'metric': METRIC,
        'metric_value': metric_value,
        'reference_hash': reference_hash(target_id),
        'baseline_value': spec['baseline_value'],
        'bytecode_sha256': elf_sha256,
        'report': {
            **static_stats,
            'elf_bytes': elf_bytes,
            **bench_report,
        },
        'tools': dict(TOOL_PINS),
    }
