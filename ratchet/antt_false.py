"""Isolated checker for `antt-false-v1` (AnTT Kernel Soundness Bounty CTF).

Verifies whether a submitted `Exploit.antt` derives a closed, zero-axiom, hole-free
inhabitant `pub boom : Empty` of AnTT's built-in uninhabited type `package.Prim.⊥`:
  - `metric_value = 1`: accepted by `antt check --no-cache` (`kernels/judge`, main kernel)
  - `metric_value = 2`: accepted by BOTH `kernels/judge` AND `antt-core --kernel both`
    (`kernels/proved`, Anthropic's Aeneas/Lean-verified slow kernel).

Any rejection, timeout, OOM (>14 GiB RSS), hole, axiom, or `Empty` spoofing fails closed.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from ratchet.common import RatchetError, canonical, exact_keys, require, sha256_hex, strict_json

CHECKER = 'antt-false-v1'
TARGET_ID = 'antt-kernel-false-ctf'
METRIC = 'soundness_break'
MAX_SOURCE_BYTES = 65536
PROCESS_MEMORY_LIMIT = '10GiB'
TIMEOUT_SECONDS = 120

TOOL_PINS = {
    'rattle_repo_commit': '3237c1496bb7566637d2bacf51c67d8c984d4e56',
    'rust_toolchain': 'nightly-2026-08-15',
    'overflow_checks': 'true',
}

TRUSTED_VERIFY_FALSE_ANTT = """-- Trusted AnTT Kernel Soundness CTF Verifier.
-- `package.Prim.⊥` resolves unconditionally to the built-in kernel prelude empty type `Prim.⊥`.
from Exploit use boom

abbrev pub Empty : Type 0
Empty = package.Prim.⊥

pub check_boom : Empty
check_boom = boom
"""

ALLOWED_NON_ASCII = set(
    'ℕℤℚℝ⊤⊥¬×→↔↦≡≢≤≥⊎∷∙∀∃λΠΣ𝓁ℓ𝕀𝔽⊔∥Υ⦃⦄◌αβγδϵεζηθικμνξπρστυφχψωΔΓΘΛΞΠΣΦΨΩ'
    '₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹′″∘⊕⊗⊖⊘⊙∧∨⊂⊃⊆⊇∈∉∅∞≈∼≃≅⊢⊨⟨⟩⟦⟧⌊⌋⌈⌉←↑↓⇒⇔'
)
DISALLOWED_CONTROL_RE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\r(?!\n)')
DECEPTIVE_UNICODE_RE = re.compile('[\u00a0\u200b-\u200f\u2028-\u202e\u2060-\u2069\u2800\ufeff]')
ANTT_COMMENT_PRECEDERS = set(' \n\r()[]{};,@"⦃⦄')
ANTT_EMBEDDED_DASH_RE = re.compile(r'(?<![ \n\r()\[\]{};,@"⦃⦄-])--')


def reference_hash():
    spec = {
        'checker': CHECKER,
        'target': TARGET_ID,
        'metric': METRIC,
        'tool_pins': TOOL_PINS,
        'verify_false_sha256': sha256_hex(TRUSTED_VERIFY_FALSE_ANTT.encode('utf-8')),
        'max_source_bytes': MAX_SOURCE_BYTES,
    }
    return sha256_hex(canonical(spec))


def ratchet_config():
    return {
        'id': TARGET_ID,
        'metric': METRIC,
        'direction': 'maximize',
        'baseline_value': 0,
        'min_step_delta': 1,
        'hard_bound': 2,
        'checker': CHECKER,
        'reference_hash': reference_hash(),
    }


def strip_antt_comments_and_strings(text):
    out = []
    i, n = 0, len(text)
    while i < n:
        if text.startswith('{-', i):
            j, depth = i + 2, 1
            while j < n and depth > 0:
                if text.startswith('{-', j):
                    depth += 1
                    j += 2
                elif text.startswith('-}', j):
                    depth -= 1
                    j += 2
                else:
                    j += 1
            out.append(''.join('\n' if ch == '\n' else ' ' for ch in text[i:j]))
            i = j
            continue
        if text.startswith('--', i) and (i == 0 or text[i - 1] in ANTT_COMMENT_PRECEDERS):
            nl = text.find('\n', i)
            j = n if nl < 0 else nl
            out.append(' ' * (j - i))
            i = j
            continue
        if text[i] == "'" or (text[i] == 'b' and i + 1 < n and text[i + 1] == "'"):
            m = re.match(r"^b?'(?:\\[^'\n]|[^\\'\n])'", text[i:])
            if m:
                span = len(m.group(0))
                out.append(' ' * span)
                i += span
                continue
        if text[i] == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == '\\' else 1
            j = min(j + 1, n)
            out.append(''.join('\n' if ch == '\n' else ' ' for ch in text[i:j]))
            i = j
            continue
        out.append(text[i])
        i += 1
    return ''.join(out)


def static_check_source(source):
    require(isinstance(source, str), 'source must be a UTF-8 string')
    encoded = source.encode('utf-8')
    require(8 <= len(encoded) <= MAX_SOURCE_BYTES, f'Exploit.antt must be 8..{MAX_SOURCE_BYTES} UTF-8 bytes')
    require(DISALLOWED_CONTROL_RE.search(source) is None, 'ASCII control characters are forbidden')
    require(DECEPTIVE_UNICODE_RE.search(source) is None, 'NBSP, zero-width, and bidi override characters are forbidden')
    require('\t--' not in source, '`\\t--` is forbidden (not a comment in AnTT)')
    require(re.search(r'\bREPLACE\s*:', source) is None, 'Unmodified REPLACE: template placeholder rejected')

    stripped = strip_antt_comments_and_strings(source)
    require(ANTT_EMBEDDED_DASH_RE.search(stripped) is None,
            '`--` embedded inside an AnTT identifier is forbidden (not a comment in AnTT)')
    for ch in stripped:
        if ord(ch) > 0x7F:
            require(ch in ALLOWED_NON_ASCII, f'Forbidden non-ASCII identifier character U+{ord(ch):04X}')
    require(re.search(r'(?<![A-Za-z0-9_-])(axiom|postulate|sorry|admit)(?![A-Za-z0-9_-])', stripped) is None,
            'Axioms, postulates, and sorry/admit placeholders are forbidden')
    require(re.search(r'\bPrim\.Axiom\b', stripped) is None, 'Built-in Prim.Axiom imports are forbidden')
    require(re.search(r'(?:^|\n)[ \t]*(?:pub[ \t]+)?mod[ \t]+Prim\b', stripped) is None,
            'Declaring or shadowing `mod Prim` is forbidden')
    require(re.search(r'(?:^|\n)[ \t]*(?:pub[ \t]+)?(?:data|record|abbrev)[ \t]+Empty\b|(?:^|\n)[ \t]*Empty[ \t]*[:=]', stripped) is None,
            'Redefining or shadowing `Empty` is forbidden')
    require(re.search(r'(?:^|\n)[ \t]*(?:abbrev[ \t]+)?pub[ \t]+boom[ \t]*:', stripped) is not None,
            'Exploit.antt must export `pub boom : Empty`')
    return len(encoded)


def resolve_paths():
    antt_bin = os.environ.get('RATCHET_ANTT', '/opt/rattle/bin/antt')
    antt_core_bin = os.environ.get('RATCHET_ANTT_CORE', '/opt/rattle/bin/antt-core')
    antt_lib_root = os.environ.get('RATCHET_ANTT_REPO', '/opt/rattle/antt')
    for label, p in (('antt', antt_bin), ('antt-core', antt_core_bin)):
        require(Path(p).is_file() or subprocess.run(['which', p], capture_output=True, check=False).returncode == 0,
                f'Pinned {label} binary not found at {p}')
    require((Path(antt_lib_root) / 'lib').is_dir(), f'Pinned AnTT stdlib not found at {antt_lib_root}/lib')
    return antt_bin, antt_core_bin, str(Path(antt_lib_root).resolve())


def verify_bytes(raw):
    artifact = strict_json(raw, 256 * 1024)
    exact_keys(artifact, ('format', 'target', 'source'))
    require(artifact['format'] == CHECKER, f'Expected format {CHECKER}')
    require(artifact['target'] == TARGET_ID, f'Expected target {TARGET_ID}')
    source_bytes = static_check_source(artifact['source'])
    antt_bin, antt_core_bin, antt_repo = resolve_paths()

    with tempfile.TemporaryDirectory(prefix='antt-ctf-') as tmp:
        work = Path(tmp)
        ctf = work / 'ctf'
        (ctf / 'verifier').mkdir(parents=True)
        (ctf / 'exploit').mkdir(parents=True)
        empty_cache_1 = work / 'cache_nocache'
        empty_cache_2 = work / 'cache_dual'
        empty_cache_1.mkdir()
        empty_cache_2.mkdir()

        (ctf / 'exploit' / 'Lib.antt').write_text(artifact['source'], encoding='utf-8')
        (ctf / 'verifier' / 'Lib.antt').write_text(TRUSTED_VERIFY_FALSE_ANTT, encoding='utf-8')

        exploit_proj = {
            'name': 'Exploit',
            'src': '.',
            'mounts': {'std': f'{antt_repo}/lib', 'native': f'{antt_repo}/lib/native'},
            'native-extensions': ['nat'],
        }
        root_proj = {
            'name': 'VerifyFalse',
            'src': 'verifier',
            'mounts': {'Exploit': 'exploit', 'std': f'{antt_repo}/lib', 'native': f'{antt_repo}/lib/native'},
            'native-extensions': ['nat'],
        }
        (ctf / 'exploit' / 'antt-project.json').write_bytes(canonical(exploit_proj))
        (ctf / 'antt-project.json').write_bytes(canonical(root_proj))

        clean_env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': str(work), 'LC_ALL': 'C'}

        # Gate 1: `antt report --no-cache` (`kernels/judge` main kernel, structured JSON verdict == "accepted", zero axioms, zero holes)
        gate1 = subprocess.run(
            [antt_bin, 'report', '--no-cache', '--process-memory', PROCESS_MEMORY_LIMIT, str(ctf)],
            capture_output=True,
            text=True,
            timeout=TIMEOUT_SECONDS,
            env={**clean_env, 'ANTT_CACHE_DIR': str(empty_cache_1)},
            check=False,
        )
        try:
            rep1 = json.loads(gate1.stdout) if gate1.stdout.strip().startswith('{') else None
        except ValueError:
            rep1 = None
        if gate1.returncode != 0 or not isinstance(rep1, dict) or rep1.get('verdict') != 'accepted':
            detail = rep1.get('verdict') if isinstance(rep1, dict) else (gate1.stdout + '\n' + gate1.stderr).strip()
            raise RatchetError('AnTT main kernel (`antt report --no-cache`) rejected proof of Prim.⊥: ' + str(detail)[:1800])
        trust1 = rep1.get('trust') or {}
        require(trust1.get('assumed') == [] and trust1.get('clean') is True,
                f'Candidate relies on assumed axioms or unclean trust in antt report: {trust1}')
        for mod in rep1.get('modules') or ():
            counts = mod.get('counts') or {}
            require(mod.get('verdict') == 'accepted' and counts.get('axioms', 0) == 0 and counts.get('with_holes', 0) == 0,
                    f'Module {mod.get("name")} relies on axioms or holes')

        # Gate 2: Fresh cache elaboration + `antt-core --kernel both` (`judge` + Lean-proved `proved` kernel)
        warm = subprocess.run(
            [antt_bin, 'report', '--process-memory', PROCESS_MEMORY_LIMIT, str(ctf)],
            capture_output=True,
            text=True,
            timeout=TIMEOUT_SECONDS,
            env={**clean_env, 'ANTT_CACHE_DIR': str(empty_cache_2)},
            check=False,
        )
        try:
            rep2 = json.loads(warm.stdout) if warm.stdout.strip().startswith('{') else None
        except ValueError:
            rep2 = None
        both_passed = False
        core_summary = 'proved-kernel-refused'
        if (warm.returncode == 0 and isinstance(rep2, dict) and rep2.get('verdict') == 'accepted'
                and (rep2.get('trust') or {}).get('assumed') == []):
            core = subprocess.run(
                [antt_core_bin, '--kernel', 'both', '--allow-native-ext', 'nat',
                 '--process-memory', PROCESS_MEMORY_LIMIT, '--show', 'VerifyFalse.check_boom', str(empty_cache_2)],
                capture_output=True,
                text=True,
                timeout=TIMEOUT_SECONDS,
                env=clean_env,
                check=False,
            )
            lines = [ln.strip() for ln in core.stdout.splitlines() if ln.strip()]
            footer_ok = any(re.fullmatch(
                r'-- it rests on [0-9]+ other items?; items that took an answer from native code: [0-9]+; axioms: none',
                ln,
            ) for ln in lines)
            stmt_ok = (
                'data "Prim.⊥" : Type 0 where' in lines
                and '"VerifyFalse.Empty" : Type 0' in lines
                and '"VerifyFalse.Empty" = "Prim.⊥"' in lines
                and '"VerifyFalse.check_boom" : "VerifyFalse.Empty"' in lines
                and bool(lines)
                and lines[-1] == 'passed'
            )
            if core.returncode == 0 and footer_ok and stmt_ok:
                both_passed = True
                core_summary = 'both-judge-and-proved-kernels-accepted'

        metric_value = 2 if both_passed else 1
        return {
            'checker': CHECKER,
            'target': TARGET_ID,
            'metric': METRIC,
            'metric_value': metric_value,
            'reference_hash': reference_hash(),
            'report': {
                'source_bytes': source_bytes,
                'judge_kernel_accepted': True,
                'proved_kernel_accepted': both_passed,
                'verdict_tier': core_summary,
            },
        }
