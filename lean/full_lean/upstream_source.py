"""Deterministic, read-only extraction of pinned upstream Lean definitions and docstrings.

Used by the trusted audit stage to surface the exact upstream definitions, `/-- ... -/`
docstrings, and inline `--` comments referenced by a formal submission's statement, so the
jury can cross-check bug/discrepancy claims against documented preconditions and spec branches.
Never executes candidate code and never fails verification if extraction finds nothing.
"""
from pathlib import Path
import re
import time

MAX_UPSTREAM_SOURCE_CHARS = 3500
DEFAULT_MAX_LINES_PER_SYMBOL = 35
DEFAULT_TIMEOUT_SECONDS = 5.0

DEFAULT_UPSTREAM_ROOTS = (
    '/opt/full-lean',
    '/opt/leanvm',
    '/opt/ots-golf',
    '/opt/riscv-zkvm',
    '/opt/vcvio',
    '/opt/leanvm/formal/Bridge/.lake/packages/Kraken',
    '/opt/full-lean/.lake/packages/VCVio',
    '/opt/full-lean/.lake/packages/QuantumFoundations',
    '/opt/full-lean/.lake/packages/PolyFun',
    '/opt/full-lean/.lake/packages/CompPoly',
    '/opt/full-lean/.lake/packages/leansphincs',
    '/opt/full-lean/.lake/packages/statement',
    '/opt/full-lean/.lake/packages/lean-xmss-security',
)

IGNORED_ROOT_PREFIXES = frozenset({
    'SELF', 'Std', 'Init', 'Lean', 'Mathlib', 'Batteries', 'Aesop', 'Qq', 'ProofWidgets',
    'Plausible', 'Cli', 'ImportGraph', 'LeanSearchClient', 'Cslib', 'PnpTrunk',
    'app', 'forall', 'lam', 'let', 'proj', 'Sort', 'succ', 'max', 'imax', 'theorem', 'def',
    'Nat', 'Int', 'Bool', 'Prop', 'Type', 'List', 'Array', 'Option', 'Except', 'Result',
    'String', 'Char', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'USize', 'Fin', 'BitVec',
    'ByteArray', 'Subarray', 'Prod', 'Sum', 'Sigma', 'PSigma', 'Subtype', 'Unit', 'PUnit',
    'Empty', 'PEmpty', 'True', 'False', 'And', 'Or', 'Not', 'Iff', 'Eq', 'HEq', 'Ne',
    'Exists', 'Decidable', 'DecidableEq', 'BEq', 'Ord', 'LT', 'LE', 'Add', 'Sub', 'Mul',
    'Div', 'Mod', 'HAdd', 'HSub', 'HMul', 'HDiv', 'HMod', 'HPow', 'HAppend', 'HAnd', 'HOr',
    'HXor', 'HShiftLeft', 'HShiftRight', 'Neg', 'Complement', 'OfNat', 'Zero', 'One',
    'Inhabited', 'Nonempty', 'Functor', 'Applicative', 'Monad', 'Pure', 'Bind', 'Seq',
    'GetElem', 'Membership', 'HasSubset', 'Singleton', 'Insert', 'EmptyCollection',
    'Quot', 'Quotient', 'Setoid', 'WellFounded', 'Acc', 'LawfulBEq', 'Hashable', 'ToString',
    'Repr', 'AutoParam', 'OptParam', 'OutParam', 'SemiOutParam', 'Id', 'StateT', 'ReaderT',
    'ExceptT', 'OptionT', 'IO', 'EIO', 'BaseIO', 'ST', 'Ref', 'Task', 'Thunk',
    'instOfNatNat', 'eagerReduce', 'rfl', 'propext', 'Classical', 'Rat', 'ZMod', 'Real',
    'Complex', 'Finset', 'Fintype', 'Set', 'Multiset', 'Vector', 'Matrix',
})

SKIP_DIRS = frozenset({'.git', '.lake', 'build', 'node_modules', 'mathlib', '__pycache__'})
BUNDLE_PREFIX_RE = re.compile(r'^B_[0-9a-f]{64}$')
UNIVERSE_PARAM_RE = re.compile(r'^u\d+$')
TOKEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*")
COMPILER_SUFFIX_RE = re.compile(
    r'\.(?:mk|rec|recOn|casesOn|noConfusion|noConfusionType|brecOn|below|ibelow|'
    r'binductionOn|sizeOf_spec|injEq|eq_def|eq_\d+|match_\d+|_unary|_cstage\d+)$'
)
DECL_RE = re.compile(
    r'^(\s*)(?:@\[[^\]]*\]\s*)*'
    r'(?:(?:private|protected|noncomputable|partial|unsafe|local|scoped)\s+)*'
    r'(?:def|theorem|lemma|structure|inductive|abbrev|opaque|class)\s+'
    r"([A-Za-z_][A-Za-z0-9_.']*)"
)
NAMESPACE_RE = re.compile(r'^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*(?:--.*)?$')
SECTION_RE = re.compile(r'^\s*section(?:\s+[A-Za-z_][A-Za-z0-9_.]*)?\s*(?:--.*)?$')
END_RE = re.compile(r'^\s*end(?:\s+([A-Za-z_][A-Za-z0-9_.]*))?\s*(?:--.*)?$')
SECRET_TOKEN_RE = re.compile(r'glk_[A-Za-z0-9._~-]{8,}')


def _strip_compiler_suffixes(name):
    prev = None
    while prev != name:
        prev = name
        name = COMPILER_SUFFIX_RE.sub('', name)
    return name


def extract_target_constants(formal_statement):
    """Return (qualified_targets, bare_targets) referenced in formal_statement."""
    if not isinstance(formal_statement, str) or not formal_statement.strip():
        return set(), set()
    qualified_targets = set()
    bare_targets = set()
    for match in TOKEN_RE.finditer(formal_statement):
        raw = _strip_compiler_suffixes(match.group(0))
        if not raw:
            continue
        parts = raw.split('.')
        head = parts[0]
        if head in IGNORED_ROOT_PREFIXES or BUNDLE_PREFIX_RE.fullmatch(head):
            continue
        if len(parts) >= 2:
            qualified_targets.add(raw)
        else:
            if len(raw) < 3 or raw.startswith('_') or raw.startswith('inst') or UNIVERSE_PARAM_RE.fullmatch(raw):
                continue
            bare_targets.add(raw)
    return qualified_targets, bare_targets


def _upstream_import_suffixes(imports):
    exact_suffixes = set()
    leaf_names = set()
    for mod in imports or ():
        if not isinstance(mod, str) or not mod:
            continue
        head = mod.split('.', 1)[0]
        if head in IGNORED_ROOT_PREFIXES:
            continue
        rel = mod.replace('.', '/') + '.lean'
        exact_suffixes.add(rel)
        leaf_names.add(mod.rsplit('.', 1)[-1] + '.lean')
    return exact_suffixes, leaf_names


def _qualified_path_hints(qualified_targets):
    """Namespace segments from qualified targets that likely appear in file/directory names."""
    hints = set()
    for target in qualified_targets:
        parts = target.split('.')
        # Include all namespace prefixes (excluding the final declaration name)
        for seg in parts[:-1]:
            if len(seg) >= 2:
                hints.add(seg)
    return hints


def _discover_candidate_files(search_roots, imports, qualified_targets, deadline):
    """Return sorted list of (rel_path, Path, is_imported) for candidate upstream .lean files."""
    exact_suffixes, leaf_names = _upstream_import_suffixes(imports)
    hints = _qualified_path_hints(qualified_targets)
    if not exact_suffixes and not hints:
        return []

    existing_roots = []
    for root in search_roots:
        p = Path(root)
        try:
            if p.is_dir():
                existing_roots.append(p)
        except OSError:
            continue
    # Prefer more specific (deeper) roots first so rel_path is concise and deduplicated.
    existing_roots.sort(key=lambda p: (-len(p.parts), str(p)))

    seen_real = set()
    discovered = []
    matched_exact = set()

    for root in existing_roots:
        if time.monotonic() >= deadline:
            break
        stack = [root]
        while stack:
            if time.monotonic() >= deadline:
                break
            current = stack.pop()
            try:
                entries = sorted(current.iterdir(), key=lambda e: e.name)
            except OSError:
                continue
            for entry in entries:
                if entry.is_symlink():
                    continue
                if entry.is_dir():
                    if entry.name in SKIP_DIRS:
                        continue
                    stack.append(entry)
                elif entry.is_file() and entry.suffix == '.lean':
                    try:
                        real = entry.resolve()
                    except OSError:
                        continue
                    if real in seen_real:
                        continue
                    seen_real.add(real)
                    rel = entry.relative_to(root).as_posix()
                    is_exact = any(rel == s or rel.endswith('/' + s) for s in exact_suffixes)
                    if is_exact:
                        for s in exact_suffixes:
                            if rel == s or rel.endswith('/' + s):
                                matched_exact.add(s)
                    is_leaf = (not is_exact) and (entry.name in leaf_names)
                    stem = entry.stem
                    path_parts = set(entry.relative_to(root).with_suffix('').parts)
                    is_hint = bool(hints and (stem in hints or (path_parts & hints)))
                    if is_exact or is_leaf or is_hint:
                        discovered.append((rel, entry, is_exact, is_leaf))

    # Only treat leaf-name matches as imported when no exact suffix match existed for that leaf.
    matched_leaves = {s.rsplit('/', 1)[-1] for s in matched_exact}
    results = []
    for rel, entry, is_exact, is_leaf in discovered:
        is_imported = is_exact or (is_leaf and entry.name not in matched_leaves)
        results.append((rel, entry, is_imported))
    results.sort(key=lambda item: (item[0], str(item[1])))
    return results


def _scan_up_for_comments(lines, decl_idx):
    """Walk upwards from decl_idx to capture immediately preceding docstrings, comments, and attributes."""
    start = decl_idx
    i = decl_idx - 1
    while i >= 0:
        stripped = lines[i].strip()
        if not stripped:
            break
        if stripped.startswith('--') or stripped.startswith('@['):
            start = i
            i -= 1
            continue
        if stripped.endswith('-/'):
            # Walk back to matching /-- or /- (bounded to 40 lines).
            j = i
            found = None
            floor = max(0, i - 40)
            while j >= floor:
                if '/--' in lines[j] or '/-' in lines[j]:
                    found = j
                    break
                j -= 1
            if found is not None:
                start = found
                i = found - 1
                continue
            break
        break
    return start


def _scan_down_for_body(lines, start_idx, decl_idx, decl_indent, max_lines):
    """Walk downwards from decl_idx to capture declaration signature/body up to max_lines."""
    limit = min(len(lines), start_idx + max_lines)
    end = decl_idx + 1
    while end < limit:
        line = lines[end]
        stripped = line.strip()
        indent = len(line) - len(line.lstrip(' '))
        if end > decl_idx and stripped and indent <= decl_indent:
            if (DECL_RE.match(line) or NAMESPACE_RE.match(line) or END_RE.match(line)
                    or SECTION_RE.match(line) or stripped.startswith('/--')):
                break
        end += 1
    while end > decl_idx + 1 and not lines[end - 1].strip():
        end -= 1
    return end


def _matches_qualified(full_name, short_name, path_parts, qualified_targets):
    if full_name in qualified_targets:
        return True
    has_dot = '.' in full_name
    for q in qualified_targets:
        if has_dot and (q.endswith('.' + full_name) or full_name.endswith('.' + q)):
            return True
        if not has_dot:
            q_parts = q.split('.')
            if q_parts[-1] == short_name and len(q_parts) >= 2 and q_parts[-2] in path_parts:
                return True
    return False


def _extract_from_file(rel_path, file_path, is_imported, qualified_targets, bare_targets, max_lines):
    try:
        raw = file_path.read_text(encoding='utf-8', errors='replace')
    except OSError:
        return []
    lines = raw.splitlines()
    if not lines:
        return []

    path_parts = set(Path(rel_path).with_suffix('').parts)
    ns_stack = []  # list of list[str]: pushed namespace segments (empty list for section)
    spans = []

    for idx, line in enumerate(lines):
        ns_match = NAMESPACE_RE.match(line)
        if ns_match:
            ns_stack.append(ns_match.group(1).split('.'))
            continue
        if SECTION_RE.match(line):
            ns_stack.append([])
            continue
        end_match = END_RE.match(line)
        if end_match:
            if ns_stack:
                ns_stack.pop()
            continue

        decl_match = DECL_RE.match(line)
        if not decl_match:
            continue
        decl_indent = len(decl_match.group(1))
        decl_name = decl_match.group(2)
        active_ns = [seg for frame in ns_stack for seg in frame]
        full_name = '.'.join(active_ns + [decl_name]) if active_ns else decl_name
        short_name = decl_name.rsplit('.', 1)[-1]

        matched = _matches_qualified(full_name, short_name, path_parts, qualified_targets)
        if not matched and is_imported and short_name in bare_targets:
            matched = True
        if not matched:
            continue

        start_idx = _scan_up_for_comments(lines, idx)
        end_idx = _scan_down_for_body(lines, start_idx, idx, decl_indent, max_lines)
        spans.append((start_idx, end_idx))

    if not spans:
        return []

    # Deduplicate / merge overlapping spans deterministically.
    spans.sort()
    merged = []
    for s, e in spans:
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))

    return [(rel_path, s + 1, e, '\n'.join(lines[s:e])) for s, e in merged]


def extract_pinned_upstream_source(
    formal_statement,
    image=None,
    libraries=None,
    *,
    imports=None,
    search_roots=None,
    max_chars=MAX_UPSTREAM_SOURCE_CHARS,
    max_lines_per_symbol=DEFAULT_MAX_LINES_PER_SYMBOL,
    timeout_seconds=DEFAULT_TIMEOUT_SECONDS,
):
    """Extract bounded upstream Lean definitions + docstrings referenced by formal_statement.

    Pure Python, deterministic, read-only, and strictly non-fatal: returns None when nothing
    matches or on any unexpected layout/IO error.
    """
    try:
        deadline = time.monotonic() + max(0.1, float(timeout_seconds))
        qualified_targets, bare_targets = extract_target_constants(formal_statement)
        if not qualified_targets and not bare_targets:
            return None
        roots = tuple(search_roots) if search_roots is not None else DEFAULT_UPSTREAM_ROOTS
        candidates = _discover_candidate_files(roots, imports, qualified_targets, deadline)
        if not candidates:
            return None

        snippets = []
        for rel_path, file_path, is_imported in candidates:
            if time.monotonic() >= deadline:
                break
            snippets.extend(
                _extract_from_file(
                    rel_path, file_path, is_imported,
                    qualified_targets, bare_targets, max_lines_per_symbol,
                )
            )
        if not snippets:
            return None

        snippets.sort(key=lambda item: (item[0], item[1]))
        parts = []
        total = 0
        trunc_suffix = '\n-- …[truncated]'
        for rel_path, start_line, end_line, body in snippets:
            if SECRET_TOKEN_RE.search(body) or SECRET_TOKEN_RE.search(rel_path):
                continue
            chunk = f'-- {rel_path}:{start_line}-{end_line}\n{body}'
            sep = '\n\n' if parts else ''
            if total + len(sep) + len(chunk) <= max_chars:
                parts.append(sep + chunk)
                total += len(sep) + len(chunk)
            else:
                remaining = max_chars - total - len(sep) - len(trunc_suffix)
                if remaining >= 200:
                    prefix = chunk[:remaining]
                    if '\n' in prefix:
                        prefix = prefix.rsplit('\n', 1)[0]
                    if prefix.strip():
                        parts.append(sep + prefix + trunc_suffix)
                break

        result = ''.join(parts).strip()
        if not result or len(result) > max_chars:
            return None
        return result
    except Exception:
        return None
