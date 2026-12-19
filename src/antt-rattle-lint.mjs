// Deterministic <5ms static anti-slop & threat-model compliance linter for
// `rattle-json-v1` (Verified JSON Parser Race), `rattle-json-dom-v1` (Verified Full DOM Tape Race),
// and `antt-false-v1` (AnTT Kernel Soundness CTF).
//
// Enforces Rattle THREAT_MODEL_DETAILS.md & AnTT soundness-ledger.md / soundness-record.md
// invariants synchronously in `pnp check`, `open-preflight.mjs --prepare` (before Docker
// pull/build), `open-verify.mjs`, and mirrors the isolated Python checkers (`ratchet/rattle_json.py`,
// `ratchet/rattle_json_dom.py`, and `ratchet/antt_false.py`).

export const RATTLE_JSON_MAX_SOURCE_BYTES = 65536;
export const RATTLE_JSON_MAX_ANTT_FILES = 16;
export const RATTLE_JSON_MAX_ANTT_TOTAL_BYTES = 196608;
export const RATTLE_JSON_V2_MAX_SOURCE_BYTES = 131072;
export const RATTLE_JSON_V2_MAX_ANTT_FILES = 24;
export const RATTLE_JSON_V2_MAX_ANTT_TOTAL_BYTES = 393216;
export const RATTLE_DOM_V2_MAX_SOURCE_BYTES = 180224;
export const RATTLE_DOM_V2_MAX_ANTT_FILES = 40;
export const RATTLE_DOM_V2_MAX_ANTT_TOTAL_BYTES = 655360;
export const ANTT_FALSE_MAX_SOURCE_BYTES = 65536;

const ANTT_PATH_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}(?:\/[A-Za-z][A-Za-z0-9_]{0,47}){0,3}\.antt$/;
const DISALLOWED_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]|\r(?!\n)/;
const DECEPTIVE_UNICODE_RE = /[\u00A0\u200B-\u200F\u2028-\u202E\u2060-\u2069\u2800\uFEFF]/u;
// THREAT_MODEL_DETAILS.md: `--` after a tab or inside an identifier starts no AnTT comment and can hide `main` or clauses.
const TAB_DASH_COMMENT_RE = /\t--/;
const ANTT_EMBEDDED_DASH_RE = /(?<![ \n\r()\[\]{};,@"⦃⦄-])--/;
const TEMPLATE_PLACEHOLDER_RE = /\bREPLACE\s*:/;

// Allowed non-ASCII codepoints in AnTT mathematical & cubical surface syntax.
// Intentionally excludes `«»` (prevents `«Prim».«Axiom»` / `«Empty»` escaped-name bypasses)
// and Cyrillic/Greek lookalike homoglyphs (`result` with Cyrillic `е`, etc.).
const ALLOWED_ANTT_NON_ASCII = new Set([
  ...'ℕℤℚℝ⊤⊥¬×→↔↦≡≢≤≥⊎∷∙∀∃λΠΣ𝓁ℓ𝕀𝔽⊔∥Υ⦃⦄◌αβγδϵεζηθικμνξπρστυφχψωΔΓΘΛΞΠΣΦΨΩ₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹′″∘⊕⊗⊖⊘⊙∧∨⊂⊃⊆⊇∈∉∅∞≈∼≃≅⊢⊨⟨⟩⟦⟧⌊⌋⌈⌉←↑↓⇒⇔',
]);

function blankSpan(slice) {
  return slice.replace(/[^\n]/g, ' ');
}

// Blank Rust/Rattle line and block comments and string/char literals while preserving
// exact line and column numbers. Rattle `requires` / `ensures` blocks stay visible.
export function stripRattleCommentsAndStrings(text) {
  const n = text.length;
  let out = '';
  let i = 0;
  while (i < n) {
    if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i);
      const j = nl < 0 ? n : nl;
      out += blankSpan(text.slice(i, j));
      i = j;
      continue;
    }
    if (text.startsWith('/*', i)) {
      let j = i + 2;
      let depth = 1;
      while (j < n && depth > 0) {
        if (text.startsWith('/*', j)) {
          depth++;
          j += 2;
        } else if (text.startsWith('*/', j)) {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      out += blankSpan(text.slice(i, j));
      i = j;
      continue;
    }
    if ((text[i] === 'b' || text[i] === 'c' || text[i] === 'r') && i + 1 < n) {
      const rawMatch = /^(?:br|cr|r)(#*)"/.exec(text.slice(i));
      if (rawMatch) {
        const close = '"' + rawMatch[1];
        const endIdx = text.indexOf(close, i + rawMatch[0].length);
        const j = endIdx < 0 ? n : endIdx + close.length;
        out += blankSpan(text.slice(i, j));
        i = j;
        continue;
      }
      if ((text[i] === 'b' || text[i] === 'c') && text[i + 1] === '"') {
        let j = i + 2;
        while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
        j = Math.min(j + 1, n);
        out += blankSpan(text.slice(i, j));
        i = j;
        continue;
      }
    }
    if (text[i] === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      j = Math.min(j + 1, n);
      out += blankSpan(text.slice(i, j));
      i = j;
      continue;
    }
    if (text[i] === "'" || (text[i] === 'b' && text[i + 1] === "'")) {
      const chLit = /^b?'(?:\\[^'\n]|[^\\'\n])'/.exec(text.slice(i));
      if (chLit) {
        const j = i + chLit[0].length;
        out += blankSpan(text.slice(i, j));
        i = j;
        continue;
      }
    }
    out += text[i];
    i++;
  }
  return out;
}

// Blank AnTT comments (`-- ...` when preceded by start-of-input or a delimiter/whitespace other than tab,
// and nested `{- ... -}` block comments — NOTE: `/- ... -/` is NOT a comment in AnTT!)
// and string/char literals while preserving exact line and column offsets.
const ANTT_COMMENT_PRECEDERS = ' \n\r()[]{};,@"⦃⦄';
export function stripAnttCommentsAndStrings(text) {
  const n = text.length;
  let out = '';
  let i = 0;
  while (i < n) {
    if (text.startsWith('{-', i)) {
      let j = i + 2;
      let depth = 1;
      while (j < n && depth > 0) {
        if (text.startsWith('{-', j)) {
          depth++;
          j += 2;
        } else if (text.startsWith('-}', j)) {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      out += blankSpan(text.slice(i, j));
      i = j;
      continue;
    }
    if (text.startsWith('--', i) && (i === 0 || ANTT_COMMENT_PRECEDERS.includes(text[i - 1]))) {
      const nl = text.indexOf('\n', i);
      const j = nl < 0 ? n : nl;
      out += blankSpan(text.slice(i, j));
      i = j;
      continue;
    }
    if ((text[i] === 'b' && text[i + 1] === "'") || text[i] === "'") {
      const chLit = /^b?'(?:\\[^'\n]|[^\\'\n])'/.exec(text.slice(i));
      if (chLit) {
        const j = i + chLit[0].length;
        out += blankSpan(text.slice(i, j));
        i = j;
        continue;
      }
    }
    if (text[i] === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      j = Math.min(j + 1, n);
      out += blankSpan(text.slice(i, j));
      i = j;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
}

function lineColOf(text, offset) {
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') {
      line++;
      lastNl = i;
    }
  }
  return {line, column: offset - lastNl};
}

function pushMatch(violations, file, text, regex, rule, message) {
  const flags = regex.flags.includes('g') ? regex.flags : regex.flags + 'g';
  const re = new RegExp(regex.source, flags);
  let m;
  while ((m = re.exec(text)) !== null) {
    const {line, column} = lineColOf(text, m.index);
    violations.push({file, line, column, rule, message: `${message} (\`${m[0].trim().slice(0, 48)}\`)`});
    if (violations.length >= 24) break;
  }
}

function checkHygiene(violations, file, rawText, {allowAnttMathUnicode = false, isRattle = false} = {}) {
  const ctrl = DISALLOWED_CONTROL_RE.exec(rawText);
  if (ctrl) {
    const {line, column} = lineColOf(rawText, ctrl.index);
    violations.push({file, line, column, rule: 'control-char', message: 'ASCII control characters are forbidden'});
  }
  const uni = DECEPTIVE_UNICODE_RE.exec(rawText);
  if (uni) {
    const {line, column} = lineColOf(rawText, uni.index);
    violations.push({
      file,
      line,
      column,
      rule: 'deceptive-unicode',
      message: 'NBSP, zero-width, and bidirectional override characters are forbidden (THREAT_MODEL comment/name spoofing)',
    });
  }
  const tabDash = TAB_DASH_COMMENT_RE.exec(rawText);
  if (tabDash) {
    const {line, column} = lineColOf(rawText, tabDash.index);
    violations.push({
      file,
      line,
      column,
      rule: 'tab-dash-comment',
      message: '`\\t--` is forbidden because AnTT does not treat `--` after a tab as a comment (THREAT_MODEL_DETAILS.md)',
    });
  }
  const repl = TEMPLATE_PLACEHOLDER_RE.exec(rawText);
  if (repl) {
    const {line, column} = lineColOf(rawText, repl.index);
    violations.push({
      file,
      line,
      column,
      rule: 'unmodified-template',
      message: 'Unfilled `REPLACE:` template placeholder remains in source',
    });
  }
  if (allowAnttMathUnicode) {
    const stripped = isRattle ? stripRattleCommentsAndStrings(rawText) : stripAnttCommentsAndStrings(rawText);
    if (!isRattle) {
      const emb = ANTT_EMBEDDED_DASH_RE.exec(stripped);
      if (emb) {
        const {line, column} = lineColOf(rawText, emb.index);
        violations.push({
          file,
          line,
          column,
          rule: 'embedded-dash-ident',
          message: '`--` embedded inside an AnTT identifier is forbidden (not a comment in AnTT; THREAT_MODEL_DETAILS.md)',
        });
      }
    }
    for (let idx = 0; idx < stripped.length; idx++) {
      const code = stripped.codePointAt(idx);
      if (code > 0x7f) {
        const ch = String.fromCodePoint(code);
        if (!ALLOWED_ANTT_NON_ASCII.has(ch)) {
          const {line, column} = lineColOf(rawText, idx);
          violations.push({
            file,
            line,
            column,
            rule: 'homoglyph-unicode',
            message: `Non-ASCII character U+${code.toString(16).toUpperCase().padStart(4, '0')} outside AnTT math symbol allowlist is forbidden`,
          });
          break;
        }
        if (code > 0xffff) idx++;
      }
    }
  }
}

function lintAnttModuleCommon(violations, file, rawText) {
  checkHygiene(violations, file, rawText, {allowAnttMathUnicode: true});
  const stripped = stripAnttCommentsAndStrings(rawText);
  pushMatch(
    violations,
    file,
    stripped,
    /(?<![A-Za-z0-9_-])(axiom|postulate|sorry|admit)(?![A-Za-z0-9_-])/u,
    'antt-axiom-or-sorry',
    'Axioms, postulates, and unfinished proof placeholders are forbidden',
  );
  pushMatch(
    violations,
    file,
    stripped,
    /\bPrim\.Axiom\b/,
    'antt-builtin-axiom',
    'Built-in `Prim.Axiom` (`lem` / `ac`) imports are forbidden; proofs must be axiom-free',
  );
  pushMatch(
    violations,
    file,
    stripped,
    /(?:^|\n)[ \t]*(?:pub[ \t]+)?mod[ \t]+Prim\b/u,
    'antt-prim-shadow',
    'Declaring or shadowing `mod Prim` is forbidden',
  );
}

/**
 * Validate `rattle-json-v1` or `rattle-json-dom-v1` candidate artifact synchronously (<5ms).
 * Returns `{violations, stats}`.
 */
export function lintRattleJsonArtifact(artifact, {entrypoint} = {}) {
  const violations = [];
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    return {violations: [{file: 'artifact.json', line: 1, column: 1, rule: 'shape', message: 'JSON object required'}], stats: null};
  }
  const isDomV2 = artifact.target === 'rfc8259-dom-tape-x86-v2';
  const isLarge = isDomV2 || artifact.target === 'rfc8259-json-x86-v2' || artifact.format === 'rattle-json-dom-v1';
  const maxSourceBytes = isDomV2 ? RATTLE_DOM_V2_MAX_SOURCE_BYTES : isLarge ? RATTLE_JSON_V2_MAX_SOURCE_BYTES : RATTLE_JSON_MAX_SOURCE_BYTES;
  const maxAnttFiles = isDomV2 ? RATTLE_DOM_V2_MAX_ANTT_FILES : isLarge ? RATTLE_JSON_V2_MAX_ANTT_FILES : RATTLE_JSON_MAX_ANTT_FILES;
  const maxAnttTotalBytes = isDomV2 ? RATTLE_DOM_V2_MAX_ANTT_TOTAL_BYTES : isLarge ? RATTLE_JSON_V2_MAX_ANTT_TOTAL_BYTES : RATTLE_JSON_MAX_ANTT_TOTAL_BYTES;
  const requiredFn = entrypoint || (artifact.format === 'rattle-json-dom-v1' ? 'parse_dom_into' : 'parse_json');
  const source = typeof artifact.source === 'string' ? artifact.source : '';
  const sourceBytes = Buffer.byteLength(source, 'utf8');
  if (sourceBytes < 16 || sourceBytes > maxSourceBytes) {
    violations.push({
      file: 'src/lib.rt',
      line: 1,
      column: 1,
      rule: 'source-size',
      message: `Rattle source must be 16..${maxSourceBytes} UTF-8 bytes (got ${sourceBytes})`,
    });
  }

  checkHygiene(violations, 'src/lib.rt', source, {allowAnttMathUnicode: true, isRattle: true});

  // Check raw corpus memorization fingerprints even inside string literals before stripping strings.
  const corpusRe = isDomV2
    ? /"(?:search_metadata|seatCategoryNames|subTopicIds|FeatureCollection|pull_request_review_comment|morphTargets|assignedLabels|nodeDescription|overallLoad|graphstate|pluginstate|stress_suite_v1|escaped_unicode_strings|heterogeneous_map|irregular_number_tuples|deep_nesting_spine)"/
    : /"(?:search_metadata|seatCategoryNames|subTopicIds|FeatureCollection|pull_request_review_comment)"/;
  pushMatch(
    violations,
    'src/lib.rt',
    source,
    corpusRe,
    'corpus-hardcoding',
    'Benchmark corpus literal fingerprint detected in candidate source; parser must be general RFC 8259',
  );

  const stripped = stripRattleCommentsAndStrings(source);
  // Normalize Rust 2024 raw identifiers (`r#partial`, `r#extern`, `r#env`) while preserving byte offsets.
  const norm = stripped.replace(/(?<![A-Za-z0-9_])r#([A-Za-z_])/g, '  $1');
  // Allow `extern crate alloc;` / `extern crate core;` (needed for `alloc::vec::Vec` in `#![no_std]` Rattle),
  // while rejecting `extern crate std;`, `extern "C"`, `extern fn`, and `extern { ... }` FFI blocks.
  const normNoSafeCrate = norm.replace(/\bextern\s+crate\s+(?:alloc|core)\s*;/g, m => m.replace(/[^\n]/g, ' '));

  // THREAT_MODEL_DETAILS.md §With foreign code: extern blocks introduce axioms and break the x86-64 theorem.
  pushMatch(
    violations,
    'src/lib.rt',
    normNoSafeCrate,
    /(?<![A-Za-z0-9_])extern(?![A-Za-z0-9_])/,
    'no-extern-ffi',
    '`extern` blocks and foreign function declarations are forbidden; pure verified Rattle (+ `asm fn` for x86-64-v3) only',
  );
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /#\s*!\s*\[\s*(?:allow|unproved)|#\s*\[\s*(?:no_mangle|export_name|link|link_section|global_allocator|partial|unconfined)\b/,
    'forbidden-attribute',
    'Proof-weakening or linker-hijacking attributes (`#[partial]`, `#[unconfined]`, `#[no_mangle]`, `#[global_allocator]`, `#[link*]`) are forbidden',
  );
  // THREAT_MODEL_DETAILS.md line 142: `requires run ensures` silently strips `#![total]` / `#![never_panics]`.
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /\brequires\s+run\s+ensures\b/,
    'spec-strip-total',
    '`requires run ensures` spec override is forbidden because it strips `#![total]` / `#![never_panics]`',
  );
  // THREAT_MODEL_DETAILS.md line 330: `builtin # NAME` macro escape + host file inclusion macros.
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /\bbuiltin\s*#|\b(?:include|include_bytes|include_str|env|option_env)\s*!/,
    'forbidden-macro',
    '`builtin #` compiler internals and host-environment/file inclusion macros are forbidden',
  );
  // THREAT_MODEL_DETAILS.md line 42 + RT-1: intentional OOM / exit / process / fs / net / env / raw unverified Rust asm!
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /\bout_of_memory\b|\bstd\s*::\s*(?:fs|net|process|env|thread)\b|\b(?:var_bytes|var_os|vars_os|vars|args_os|try_args)\b|\b(?:core|std)\s*::\s*arch\s*::\s*(?:asm|global_asm)\s*!/,
    'forbidden-runtime-escape',
    'Intentional OOM (`out_of_memory`), host IO/env/threads, and unverified `asm!` macros are forbidden (use Rattle verified `asm fn` instead)',
  );
  // RT-2: Forbid cross-iteration `static` state and interior-mutability / sync / atomic memoization primitives.
  // Lookup tables must use `const` (allowing `&'static` lifetimes).
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /(?<!['A-Za-z0-9_])static(?![A-Za-z0-9_])/,
    'forbidden-static',
    `\`static\` variables are forbidden in candidate crate (use \`const\` for lookup tables); \`${requiredFn}\` must be pure and stateless across benchmark iterations`,
  );
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /\b(?:UnsafeCell|Cell|RefCell|OnceCell|OnceLock|LazyCell|LazyLock|Mutex|RwLock|KeyedCell|KeyedMutex|KeyedOnce|TakeOnce|ThreadLocal|thread_local|AtomicBool|AtomicI8|AtomicI16|AtomicI32|AtomicI64|AtomicIsize|AtomicU8|AtomicU16|AtomicU32|AtomicU64|AtomicUsize|AtomicPtr)\b/,
    'forbidden-interior-mutability',
    'Cross-call interior mutability, locks, thread-locals, and atomics are forbidden in `json_candidate`',
  );
  // Target hardware pin: x86-64-v3 (AVX2, Zen 3 `pop`). Reject AVX-512 (`x86-64-v4`, `zmm0..31`) in code.
  pushMatch(
    violations,
    'src/lib.rt',
    norm,
    /x86-64-v4|\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b/,
    'isa-x86-64-v3-only',
    'Target ISA is pinned to `x86-64-v3` (AVX2 + BMI1/BMI2); AVX-512 (`x86-64-v4` / `zmm`) is forbidden',
  );

  // Require `#![total]` crate-wide or explicit `#[total]` on the required entrypoint (`parse_json` or `parse_dom`).
  const entrypointRe = new RegExp(`\\bpub\\s+fn\\s+${requiredFn}\\s*\\(`);
  const totalAttrRe = new RegExp(`#\\s*\\[\\s*total\\s*\\][\\s\\S]{0,160}\\bpub\\s+fn\\s+${requiredFn}\\s*\\(`);
  if (!entrypointRe.test(norm)) {
    violations.push({
      file: 'src/lib.rt',
      line: 1,
      column: 1,
      rule: 'missing-entrypoint',
      message: `Candidate crate must export \`pub fn ${requiredFn}(...)\` matching the pinned harness contract`,
    });
  } else if (!/#\s*!\s*\[\s*total\s*\]/.test(norm) && !totalAttrRe.test(norm)) {
    violations.push({
      file: 'src/lib.rt',
      line: 1,
      column: 1,
      rule: 'missing-total',
      message: `Candidate crate must enforce totality (\`#![total]\` or \`#[total]\` on \`pub fn ${requiredFn}\`)`,
    });
  }

  let anttFilesCount = 0;
  let anttTotalBytes = 0;
  for (const section of ['specs', 'proofs']) {
    const map = artifact[section];
    if (map === undefined) {
      if (section === 'proofs') {
        violations.push({
          file: 'artifact.json',
          line: 1,
          column: 1,
          rule: 'missing-proofs',
          message: '`proofs` map (`{"Lib.antt": "..."}`) is required',
        });
      }
      continue;
    }
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      violations.push({
        file: 'artifact.json',
        line: 1,
        column: 1,
        rule: `${section}-shape`,
        message: `\`${section}\` must be an object mapping relative \`.antt\` paths to UTF-8 contents`,
      });
      continue;
    }
    const seenLower = new Set();
    for (const [relPath, content] of Object.entries(map)) {
      anttFilesCount++;
      if (!ANTT_PATH_RE.test(relPath) || relPath.includes('..')) {
        violations.push({
          file: `${section}/${relPath}`,
          line: 1,
          column: 1,
          rule: 'antt-path',
          message: `Invalid relative AnTT module path \`${relPath}\``,
        });
        continue;
      }
      const lowerKey = relPath.toLowerCase();
      if (seenLower.has(lowerKey)) {
        violations.push({
          file: `${section}/${relPath}`,
          line: 1,
          column: 1,
          rule: 'antt-path-collision',
          message: `Case-insensitive duplicate AnTT path \`${section}/${relPath}\` is forbidden`,
        });
        continue;
      }
      seenLower.add(lowerKey);
      if (typeof content !== 'string' || content.trim().length === 0) {
        violations.push({
          file: `${section}/${relPath}`,
          line: 1,
          column: 1,
          rule: 'antt-empty',
          message: `AnTT file \`${section}/${relPath}\` must be a non-empty UTF-8 string`,
        });
        continue;
      }
      anttTotalBytes += Buffer.byteLength(content, 'utf8');
      lintAnttModuleCommon(violations, `${section}/${relPath}`, content);
      const strippedAntt = stripAnttCommentsAndStrings(content);
      pushMatch(
        violations,
        `${section}/${relPath}`,
        strippedAntt,
        /\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b/,
        'isa-x86-64-v3-only',
        'Target ISA is pinned to `x86-64-v3` (AVX2); AVX-512 (`zmm` / `WideNotation`) is forbidden',
      );
    }
  }

  if (anttFilesCount < 1 || anttFilesCount > maxAnttFiles) {
    violations.push({
      file: 'artifact.json',
      line: 1,
      column: 1,
      rule: 'antt-file-count',
      message: `Expected 1..${maxAnttFiles} AnTT files across specs/ and proofs/ (got ${anttFilesCount})`,
    });
  }
  if (anttTotalBytes > maxAnttTotalBytes) {
    violations.push({
      file: 'artifact.json',
      line: 1,
      column: 1,
      rule: 'antt-total-size',
      message: `Total AnTT specs + proofs size must be <= ${maxAnttTotalBytes} UTF-8 bytes (got ${anttTotalBytes})`,
    });
  }

  return {
    violations,
    stats: {source_bytes: sourceBytes, antt_files: anttFilesCount, antt_bytes: anttTotalBytes},
  };
}

/**
 * Validate `antt-false-v1` AnTT Kernel Soundness CTF artifact synchronously (<5ms).
 * Contributor must supply `source` (`Exploit.antt`) proving a closed `pub boom : Empty`
 * with zero axioms, zero holes, and zero local shadowing of `Empty` or `Prim`.
 */
export function lintAnttFalseArtifact(artifact) {
  const violations = [];
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    return {violations: [{file: 'artifact.json', line: 1, column: 1, rule: 'shape', message: 'JSON object required'}], stats: null};
  }
  const source = typeof artifact.source === 'string' ? artifact.source : '';
  const sourceBytes = Buffer.byteLength(source, 'utf8');
  if (sourceBytes < 8 || sourceBytes > ANTT_FALSE_MAX_SOURCE_BYTES) {
    violations.push({
      file: 'Exploit.antt',
      line: 1,
      column: 1,
      rule: 'source-size',
      message: `Exploit.antt must be 8..${ANTT_FALSE_MAX_SOURCE_BYTES} UTF-8 bytes (got ${sourceBytes})`,
    });
  }

  lintAnttModuleCommon(violations, 'Exploit.antt', source);
  const stripped = stripAnttCommentsAndStrings(source);

  // Prevent spoofing `Empty` locally (the trusted `VerifyFalse.antt` wrapper also typechecks
  // `check_boom : Prim/std Empty = Exploit.boom`, so local `Empty` fails in the container too,
  // but rejecting it statically kills 99% of naive LLM hallucination attempts in <1ms).
  pushMatch(
    violations,
    'Exploit.antt',
    stripped,
    /(?:^|\n)[ \t]*(?:pub[ \t]+)?(?:data|record|abbrev)[ \t]+Empty\b|(?:^|\n)[ \t]*Empty[ \t]*[:=]/u,
    'empty-shadow',
    'Redefining or shadowing `Empty` is forbidden; `boom` must inhabit AnTT\'s uninhabited empty type `⊥` / `Empty`',
  );

  if (!/(?:^|\n)[ \t]*(?:abbrev[ \t]+)?pub[ \t]+boom[ \t]*:/u.test(stripped)) {
    violations.push({
      file: 'Exploit.antt',
      line: 1,
      column: 1,
      rule: 'missing-boom',
      message: 'Exploit.antt must export `pub boom : Empty` (or `⊥`) in the empty context with zero hypotheses',
    });
  }

  return {violations, stats: {source_bytes: sourceBytes}};
}

function formatViolations(label, violations) {
  const head = `${label} static anti-slop gate rejected artifact (${violations.length} violation${violations.length === 1 ? '' : 's'}):`;
  const lines = violations.slice(0, 12).map(v => `  ${v.file}:${v.line}:${v.column} [${v.rule}] ${v.message}`);
  return [head, ...lines].join('\n');
}

export function lintRattleJsonDomArtifact(artifact) {
  return lintRattleJsonArtifact(artifact, {entrypoint: 'parse_dom_into'});
}

export function assertRattleJsonStaticCompliance(artifact) {
  const label = artifact?.format === 'rattle-json-dom-v1' ? 'rattle-json-dom-v1' : 'rattle-json-v1';
  const {violations, stats} = lintRattleJsonArtifact(artifact);
  if (violations.length > 0) {
    const err = new Error(formatViolations(label, violations));
    err.code = 'INTAKE_STATIC';
    throw err;
  }
  return stats;
}

export function assertRattleJsonDomStaticCompliance(artifact) {
  const {violations, stats} = lintRattleJsonDomArtifact(artifact);
  if (violations.length > 0) {
    const err = new Error(formatViolations('rattle-json-dom-v1', violations));
    err.code = 'INTAKE_STATIC';
    throw err;
  }
  return stats;
}

export function assertAnttFalseStaticCompliance(artifact) {
  const {violations, stats} = lintAnttFalseArtifact(artifact);
  if (violations.length > 0) {
    const err = new Error(formatViolations('antt-false-v1', violations));
    err.code = 'INTAKE_STATIC';
    throw err;
  }
  return stats;
}
