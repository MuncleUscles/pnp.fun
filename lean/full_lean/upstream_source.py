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
INITIAL_SNIPPET_CAP = 900
MIN_SNIPPET_ALLOC = 200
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
    '/opt/full-lean/.lake/packages/leanxmss/formal',
    '/opt/full-lean/.lake/packages/Kraken',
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


def _unwrap_sexpr_forall_body(text):
    """Unwrap nested `(forall <binder> <type> <body>)` s-expressions to return the innermost body."""
    s = text.strip()
    for _ in range(64):
        if not s.startswith('(forall '):
            break
        # Find the 3 arguments after `(forall `: binder, type, body.
        n = len(s)
        i = len('(forall ')
        args = []
        while i < n and len(args) < 3:
            while i < n and s[i].isspace():
                i += 1
            if i >= n or s[i] == ')':
                break
            start = i
            if s[i] == '(':
                depth = 0
                while i < n:
                    if s[i] == '(':
                        depth += 1
                    elif s[i] == ')':
                        depth -= 1
                        if depth == 0:
                            i += 1
                            break
                    i += 1
            else:
                while i < n and not s[i].isspace() and s[i] not in '()':
                    i += 1
            args.append(s[start:i])
        if len(args) == 3:
            s = args[2].strip()
        else:
            break
    return s


def _conclusion_slice(formal_statement):
    """Return the conclusion tail of formal_statement (after rightmost →/-> or final :, unwrapping forall)."""
    if not isinstance(formal_statement, str) or not formal_statement.strip():
        return ''
    tail = formal_statement
    arrow_uni = tail.rfind('→')
    arrow_ascii = tail.rfind('->')
    if arrow_uni != -1 or arrow_ascii != -1:
        if arrow_uni > arrow_ascii:
            return tail[arrow_uni + 1:]
        return tail[arrow_ascii + 2:]
    colon = tail.rfind(':')
    if colon != -1:
        tail = tail[colon + 1:]
    return _unwrap_sexpr_forall_body(tail)


def _extract_from_file(
    rel_path,
    file_path,
    is_imported,
    qualified_targets,
    bare_targets,
    max_lines,
    conclusion_qualified=frozenset(),
    conclusion_bare=frozenset(),
):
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

        in_conclusion = _matches_qualified(full_name, short_name, path_parts, conclusion_qualified)
        if not in_conclusion and is_imported and short_name in conclusion_bare:
            in_conclusion = True

        start_idx = _scan_up_for_comments(lines, idx)
        end_idx = _scan_down_for_body(lines, start_idx, idx, decl_indent, max_lines)
        spans.append((start_idx, end_idx, in_conclusion))

    if not spans:
        return []

    # Deduplicate / merge overlapping spans deterministically.
    spans.sort(key=lambda item: (item[0], item[1]))
    merged = []
    for s, e, in_c in spans:
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e), merged[-1][2] or in_c)
        else:
            merged.append((s, e, in_c))

    return [(rel_path, s + 1, e, '\n'.join(lines[s:e]), in_c) for s, e, in_c in merged]


def _render_fair_chunks(chunks, max_chars):
    """Allocate max_chars fairly across prioritized chunks so early decoys cannot starve later targets."""
    if not chunks:
        return ''
    total_raw = sum(len(c) for c in chunks) + 2 * (len(chunks) - 1)
    if total_raw <= max_chars:
        return '\n\n'.join(chunks)

    trunc_suffix = '\n-- …[truncated]'
    # Pass 1: fair initial cap per snippet (<= INITIAL_SNIPPET_CAP, scaled down if several
    # snippets compete so alphabetical decoys cannot starve the real target).
    fair_slots = min(len(chunks), 10)
    fair_cap = max(300, min(INITIAL_SNIPPET_CAP, (max_chars - 2 * max(0, fair_slots - 1)) // max(1, fair_slots)))

    selected = []
    allocs = []
    used = 0
    for chunk in chunks:
        sep = 2 if selected else 0
        remaining = max_chars - used - sep
        if remaining < MIN_SNIPPET_ALLOC:
            break
        want = min(len(chunk), fair_cap)
        give = min(want, remaining)
        if give < len(chunk) and give < MIN_SNIPPET_ALLOC:
            break
        selected.append(chunk)
        allocs.append(give)
        used += sep + give

    if not selected:
        return ''

    # Pass 2: expand truncated snippets fairly with any leftover budget up to max_chars.
    remaining = max_chars - used
    while remaining > 0:
        expandable = [i for i, chunk in enumerate(selected) if allocs[i] < len(chunk)]
        if not expandable:
            break
        share = max(1, remaining // len(expandable))
        grew = False
        for i in expandable:
            if remaining <= 0:
                break
            need = len(selected[i]) - allocs[i]
            add = min(need, share, remaining)
            if add > 0:
                allocs[i] += add
                remaining -= add
                grew = True
        if not grew:
            break

    parts = []
    for chunk, cap in zip(selected, allocs):
        if cap >= len(chunk):
            parts.append(chunk)
        else:
            keep = cap - len(trunc_suffix)
            if keep < 40:
                continue
            prefix = chunk[:keep]
            if '\n' in prefix:
                prefix = prefix.rsplit('\n', 1)[0]
            if prefix.strip():
                parts.append(prefix + trunc_suffix)
    return '\n\n'.join(parts)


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

    Prioritizes symbols appearing in the conclusion of formal_statement (after the rightmost
    `→`/`->` or final `:`, unwrapping nested `forall` binders) and allocates budget fairly
    across matched snippets so alphabetical decoy imports cannot starve the real target.
    Pure Python, deterministic, read-only, and strictly non-fatal: returns None when nothing
    matches or on any unexpected layout/IO error.
    """
    try:
        deadline = time.monotonic() + max(0.1, float(timeout_seconds))
        qualified_targets, bare_targets = extract_target_constants(formal_statement)
        if not qualified_targets and not bare_targets:
            return None
        conclusion_qualified, conclusion_bare = extract_target_constants(_conclusion_slice(formal_statement))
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
                    conclusion_qualified=conclusion_qualified,
                    conclusion_bare=conclusion_bare,
                )
            )
        if not snippets:
            return None

        filtered = [
            item for item in snippets
            if not (SECRET_TOKEN_RE.search(item[3]) or SECRET_TOKEN_RE.search(item[0]))
        ]
        if not filtered:
            return None

        # Prioritize conclusion symbols first; tie-break deterministically by (rel_path, start_line).
        filtered.sort(key=lambda item: (0 if item[4] else 1, item[0], item[1]))
        chunks = [f'-- {rel_path}:{start_line}-{end_line}\n{body}' for rel_path, start_line, end_line, body, _ in filtered]
        result = _render_fair_chunks(chunks, max_chars).strip()
        if not result or len(result) > max_chars:
            return None
        return result
    except Exception:
        return None
