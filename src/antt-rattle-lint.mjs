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
  ...'ℕℤℚℝ𝔹⊤⊥¬×→←↔↦≡≢≤≥≠⊎∪∩∷∙∀∃λΠΣ𝓁ℓ𝕀𝔽⊔∥Υ⦃⦄◌αβγδϵεζηθικμνξπρστυφχψωΔΓΘΛΞΠΣΦΨΩ₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹ᵇ′″∘⊕⊗⊖⊘⊙∧∨⊂⊃⊆⊇∈∉∅∞≈∼≃≅⊢⊨⟨⟩⟦⟧⌜⌝⌞⌟⌊⌋⌈⌉↑↓⇒⇐⇔§—–·',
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

export const VERIFIED_WASM_MAX_FILES = 1280;
export const VERIFIED_WASM_MAX_SINGLE_FILE_BYTES = 2048 * 1024;
export const VERIFIED_WASM_MAX_TOTAL_BYTES = 36 * 1024 * 1024;

export const VERIFIED_WASM_TARGETS = Object.freeze({
  'verified-wasm-bricks-180': ['impl', 'refutation'],
  'verified-wasm-def-extensions': ['def'],
  'verified-wasm-lemmas': ['lemma'],
  'wasm-core20-x86-64-universal-9w-v2': ['optimise', 'impl'],
  'verified-wasm-stage1-validator-x86': ['optimise', 'impl'],
  'verified-wasm-stage3-core-jit-x86': ['optimise', 'impl'],
});

const VWASM_LOCKED_TCB_PREFIXES = [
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
];

const VWASM_LOCKED_ANTT_FILES = new Set([
  'crates/verified_wasm_core/specs/Contracts.antt',
  'jit_proofs/src/X86EncoderProofs.antt',
  'jit_proofs/src/LoweringProofs.antt',
  'lemmas/src/SfiBounds.antt',
  'lemmas/src/X86Frame.antt',
  'lemmas/src/Leb128Bits.antt',
  'lemmas/src/FuelMonotone.antt',
]);

const VWASM_ALLOWED_PATHS = [
  /^bricks\/manifest\.json$/,
  /^lemmas\/manifest\.json$/,
  /^lemmas\/src\/[A-Za-z][A-Za-z0-9_]{0,63}\.antt$/,
  /^jit_proofs\/src\/[A-Za-z][A-Za-z0-9_]{0,63}\.antt$/,
  /^crates\/verified_wasm_core\/src\/[a-z][a-z0-9_]{0,63}\.rt$/,
  /^crates\/verified_wasm_core\/specs\/[A-Za-z][A-Za-z0-9_]{0,63}\.antt$/,
  /^crates\/verified_wasm_core\/proofs\/[A-Za-z][A-Za-z0-9_]{0,63}(?:\/[A-Za-z][A-Za-z0-9_]{0,63})?\.antt$/,
  /^proposals\/s[1-4]-ext-[a-z0-9][a-z0-9-]{1,55}\/(?:def\.json|[A-Za-z][A-Za-z0-9_]{0,63}\.antt|[a-z0-9][a-z0-9_-]{0,63}\.wast)$/,
  /^refutations\/[a-z0-9][a-z0-9-]{1,63}\/(?:refutation\.json|[A-Za-z][A-Za-z0-9_]{0,63}\.antt|[a-z0-9][a-z0-9_-]{0,63}\.wast)$/,
];

const VWASM_DAY0_MONOLITHS = new Set([
  'crates/verified_wasm_core/src/decoder.rt',
  'crates/verified_wasm_core/src/validator.rt',
  'crates/verified_wasm_core/src/interp.rt',
  'crates/verified_wasm_core/src/jit.rt',
  'crates/verified_wasm_core/src/lib.rt',
  'crates/verified_wasm_core/src/types.rt',
  'crates/verified_wasm_core/src/x86_enc.rt',
  'crates/verified_wasm_core/src/leb128.rt',
]);

const VWASM_TCB_SHADOW_RE = /\bmod\s+(?:std|native|Prim|X86|VerifiedWasmSpec|VerifiedWasmSockets|VerifiedWasmJitProofs|VerifiedWasmLemmas|Rattle|RattleGenerated)\b|\bas\s+(?:std|native|Prim|X86|VerifiedWasmSpec|VerifiedWasmSockets|VerifiedWasmJitProofs|VerifiedWasmLemmas|Rattle|RattleGenerated|result|true|false|Some|None|Ok|Err|FrozenSocketRefutation)\b/;
const VWASM_WORKLOAD_MAGIC_RE = /\b(?:0x11e6_?0398|300_?286_?872|0x12c9_?31cd|315_?178_?285|69217a30|508c5e8c|9227465|2432902008176640000|65_?521|0x0*fff1|0x6a09_?e667|1_?779_?033_?703|0xbb67_?ae85|0x0*101_?0020|16_?842_?784|0xf739_?c673_?cf21_?d6e6)\b/i;
const VWASM_WORKLOAD_NAMES_RE = /\b(?:adler32|blake2s_256|blake2s|fib_iter|fib_rec|fact_iter|fact_rec|int_alu_loops|call_frames_recursion|leaf_mix6|even_step|odd_step|sfi_mem_streaming|blake2s_rot_spill|compress_16local|cfg_branch_sort|cfg_shellsort|cfg_br_table|ieee754_float_kernel|simd_v128_kernel|decode_validate_compile|adversarial_wasm_torture|torture_diamond6|ratchet_runner)\b/i;

function stripRattleCommentsOnly(text) {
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
    if (text[i] === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      j = Math.min(j + 1, n);
      out += text.slice(i, j);
      i = j;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
}

export function isAllowedVerifiedWasmPath(rel) {
  if (typeof rel !== 'string' || !rel || rel !== rel.trim()) return false;
  if (rel.includes('\\') || rel.includes('//') || rel.includes('..') || rel.startsWith('/') || rel.startsWith('.')) return false;
  if (VWASM_LOCKED_TCB_PREFIXES.some(p => rel.startsWith(p))) return false;
  if (VWASM_LOCKED_ANTT_FILES.has(rel)) return false;
  const base = rel.split('/').pop();
  if (['BUILD', 'BUILD.bazel', 'MODULE.bazel', 'MODULE.bazel.lock', 'Cargo.toml', 'Cargo.lock', 'build.rs', 'antt-project.json', 'rust-toolchain', 'rust-toolchain.toml', 'wx_runner.c', 'schema.json'].includes(base) || base.endsWith('.bzl')) {
    return false;
  }
  return VWASM_ALLOWED_PATHS.some(re => re.test(rel));
}

export function lintVerifiedWasmArtifact(artifact) {
  const violations = [];
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    return {violations: [{file: 'artifact.json', line: 1, column: 1, rule: 'shape', message: 'Artifact must be a JSON object'}], stats: null};
  }
  const allowedModes = Object.hasOwn(VERIFIED_WASM_TARGETS, artifact.target) ? VERIFIED_WASM_TARGETS[artifact.target] : null;
  if (!allowedModes) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'target', message: `Unknown verified-wasm-v1 target ${JSON.stringify(artifact.target)}`});
    return {violations, stats: null};
  }
  if (typeof artifact.mode !== 'string' || !allowedModes.includes(artifact.mode)) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'mode', message: `Target ${artifact.target} requires mode in [${allowedModes.join(', ')}] (got ${JSON.stringify(artifact.mode)})`});
  }
  if (Object.hasOwn(artifact, 'target_brick') && (typeof artifact.target_brick !== 'string' || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(artifact.target_brick))) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'target-brick', message: 'target_brick must be a valid brick slug'});
  }
  const files = artifact.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'files-shape', message: '`files` must be a non-empty JSON object mapping relative paths to UTF-8 contents'});
    return {violations, stats: null};
  }
  const entries = Object.entries(files);
  if (entries.length < 1 || entries.length > VERIFIED_WASM_MAX_FILES) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'files-count', message: `Expected 1..${VERIFIED_WASM_MAX_FILES} files (got ${entries.length})`});
  }

  let totalBytes = 0;
  let rtFiles = 0;
  let anttFiles = 0;
  let proposalDefs = 0;
  let refutationDefs = 0;
  let unlockedLemmas = 0;
  const seenLower = new Set();

  for (const [rel, content] of entries) {
    if (VWASM_LOCKED_TCB_PREFIXES.some(p => rel.startsWith(p)) || VWASM_LOCKED_ANTT_FILES.has(rel) || /(?:^|\/)wx_runner\.c$/.test(rel)) {
      violations.push({file: rel, line: 1, column: 1, rule: 'locked-tcb-file', message: `Locked TCB / Day-0 file cannot be modified: ${rel}`});
      continue;
    }
    if (!isAllowedVerifiedWasmPath(rel)) {
      violations.push({file: rel, line: 1, column: 1, rule: 'disallowed-path', message: `Unauthorized or locked file path in artifact.files: ${rel}`});
      continue;
    }
    const lower = rel.toLowerCase();
    if (seenLower.has(lower)) {
      violations.push({file: rel, line: 1, column: 1, rule: 'duplicate-path', message: `Case-insensitive duplicate path: ${rel}`});
      continue;
    }
    seenLower.add(lower);

    if (typeof content !== 'string' || !content.trim()) {
      violations.push({file: rel, line: 1, column: 1, rule: 'empty-file', message: 'File content must be a non-empty UTF-8 string'});
      continue;
    }
    const fbytes = Buffer.byteLength(content, 'utf8');
    totalBytes += fbytes;
    if (fbytes > VERIFIED_WASM_MAX_SINGLE_FILE_BYTES) {
      violations.push({file: rel, line: 1, column: 1, rule: 'file-size', message: `File exceeds ${VERIFIED_WASM_MAX_SINGLE_FILE_BYTES} bytes (${fbytes})`});
    }

    if (/[\t\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]--/u.test(content)) {
      violations.push({file: rel, line: 1, column: 1, rule: 'tab-dash-comment', message: 'Tab or Unicode-whitespace before `--` comment smuggling is forbidden'});
    }

    if (rel.endsWith('.rt')) {
      rtFiles++;
      checkHygiene(violations, rel, content, {allowAnttMathUnicode: true, isRattle: true});
      const stripped = stripRattleCommentsAndStrings(content);
      const commentless = stripRattleCommentsOnly(content);
      const norm = stripped.replace(/(?<![A-Za-z0-9_])r#([A-Za-z_])/g, '  $1');
      pushMatch(violations, rel, norm, /#\s*!?\s*\[\s*(?:allow|trusted|unproved|admit|assume|path|link_section|export_name|naked|unconfined|no_mangle|link|partial|global_allocator)\b/, 'forbidden-attribute', 'Proof-weakening or FFI/unconfined attribute is forbidden');
      pushMatch(violations, rel, norm, /(?<![A-Za-z0-9_])(?:extern|unsafe)(?![A-Za-z0-9_])/, 'no-extern-ffi', '`extern` / `unsafe` FFI is forbidden in proved core');
      pushMatch(violations, rel, norm, /\b(?:asm|global_asm|naked_asm)\b/, 'forbidden-asm', 'Inline or naked assembly is forbidden in `.rt` files');
      pushMatch(violations, rel, norm, /\b(?:rdtsc|rdtscp|cpuid|syscall|sysenter|_rdtsc|__rdtscp|__cpuid)\b/, 'forbidden-hw-timing', 'Hardware timing / Valgrind-detection instructions are forbidden');
      pushMatch(violations, rel, norm, /\bmacro_rules\s*!|\bbuiltin\s*#|\b(?:include|include_bytes|include_str|env|option_env)\s*!/, 'forbidden-macro', 'File-injection, env, and `macro_rules!` macros are forbidden');
      pushMatch(violations, rel, norm, /\brequires\s+run\s+ensures\b/, 'spec-strip-total', '`requires run ensures` totality override is forbidden');
      pushMatch(violations, rel, norm, /\bout_of_memory\b|\bstd\s*::\s*(?:fs|net|env|process|time|thread)\b|\benv\s*::\s*(?:args|args_os|var|var_os|vars|vars_os|var_bytes)\b/, 'forbidden-runtime-escape', 'Intentional OOM and host IO/env/threads are forbidden');
      pushMatch(violations, rel, norm, /\b(?:static\s+mut|AtomicBool|AtomicI8|AtomicI16|AtomicI32|AtomicI64|AtomicIsize|AtomicU8|AtomicU16|AtomicU32|AtomicU64|AtomicUsize|AtomicPtr|UnsafeCell|Mutex|RwLock|OnceLock|LazyLock|thread_local)\b/, 'forbidden-mutable-static', 'Mutable statics, atomics, and locks are forbidden in proved core');
      pushMatch(violations, rel, norm, /x86-64-v4|\bzmm(?:[0-9]|[12][0-9]|3[01])\b|\bWideNotation\b|\bAvx512\b/, 'isa-x86-64-v3-only', 'Target ISA is x86-64-v3 (AVX2); AVX-512 is forbidden');
      pushMatch(violations, rel, norm, VWASM_TCB_SHADOW_RE, 'tcb-shadow', 'Shadowing protected TCB modules or contract constructors is forbidden');
      pushMatch(violations, rel, norm, VWASM_WORKLOAD_MAGIC_RE, 'corpus-hardcoding', 'Hardcoded benchmark answer or Adler-32/Blake2s constant is forbidden');
      pushMatch(violations, rel, commentless, VWASM_WORKLOAD_NAMES_RE, 'corpus-hardcoding', 'Benchmark workload export-name or identifier fingerprint is forbidden');
      const lines = content.split(/\r?\n/).length;
      const locCap = VWASM_DAY0_MONOLITHS.has(rel) ? 16800 : 800;
      const byteCap = VWASM_DAY0_MONOLITHS.has(rel) ? 840000 : 48000;
      if (lines > locCap || fbytes > byteCap) {
        violations.push({file: rel, line: 1, column: 1, rule: 'brick-envelope', message: `Exceeds VerifiedWasm LOC/byte envelope (${lines}/${locCap} LOC, ${fbytes}/${byteCap} B)`});
      }
    } else if (rel.endsWith('.antt')) {
      anttFiles++;
      if (rel.startsWith('lemmas/src/') && rel !== 'lemmas/src/Lib.antt') unlockedLemmas++;
      lintAnttModuleCommon(violations, rel, content);
      const st = stripAnttCommentsAndStrings(content);
      if (st.includes('{!') || /(?<![A-Za-z0-9_.])\?[A-Za-z0-9_]*/.test(st)) {
        violations.push({file: rel, line: 1, column: 1, rule: 'antt-hole', message: 'Unfinished AnTT proof holes (`{!...}` or `?hole`) are forbidden'});
      }
      pushMatch(violations, rel, st, VWASM_TCB_SHADOW_RE, 'tcb-shadow', 'Shadowing protected TCB modules or contract constructors is forbidden');
    } else if (rel.endsWith('.json')) {
      checkHygiene(violations, rel, content);
      try {
        const parsed = JSON.parse(content);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          violations.push({file: rel, line: 1, column: 1, rule: 'json-object', message: 'JSON manifest must be an object'});
        }
      } catch (err) {
        violations.push({file: rel, line: 1, column: 1, rule: 'invalid-json', message: `Invalid JSON: ${err.message}`});
      }
      if (rel.startsWith('proposals/') && rel.endsWith('/def.json')) proposalDefs++;
      if (rel.startsWith('refutations/') && rel.endsWith('/refutation.json')) refutationDefs++;
    } else {
      checkHygiene(violations, rel, content);
    }
  }

  if (totalBytes > VERIFIED_WASM_MAX_TOTAL_BYTES) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'total-bytes', message: `Total files size ${totalBytes} exceeds ${VERIFIED_WASM_MAX_TOTAL_BYTES} bytes`});
  }

  if (artifact.mode === 'def' && (proposalDefs < 1 || rtFiles > 0 || refutationDefs > 0)) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'mode-files', message: 'mode "def" requires proposals/s<1-4>-ext-<slug>/def.json (+ .antt + .wast) and zero .rt/refutation files'});
  } else if (artifact.mode === 'refutation' && (refutationDefs < 1 || proposalDefs > 0)) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'mode-files', message: 'mode "refutation" requires refutations/<brick-id>/refutation.json (+ .antt)'});
  } else if (artifact.mode === 'lemma' && (!Object.hasOwn(files, 'lemmas/manifest.json') || !Object.hasOwn(files, 'lemmas/src/Lib.antt') || unlockedLemmas < 1 || rtFiles > 0)) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'mode-files', message: 'mode "lemma" requires lemmas/manifest.json, lemmas/src/Lib.antt, >=1 new lemmas/src/<Mod>.antt, and zero .rt files'});
  } else if (artifact.mode === 'impl' && (rtFiles < 1 || !Object.hasOwn(files, 'bricks/manifest.json'))) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'mode-files', message: 'mode "impl" requires bricks/manifest.json and >=1 crates/verified_wasm_core/src/*.rt file'});
  } else if (artifact.mode === 'optimise' && rtFiles < 1) {
    violations.push({file: 'artifact.json', line: 1, column: 1, rule: 'mode-files', message: 'mode "optimise" requires >=1 crates/verified_wasm_core/src/*.rt file'});
  }

  return {
    violations,
    stats: {
      mode: artifact.mode,
      file_count: entries.length,
      total_bytes: totalBytes,
      rt_files: rtFiles,
      antt_files: anttFiles,
    },
  };
}

export function assertVerifiedWasmStaticCompliance(artifact) {
  const {violations, stats} = lintVerifiedWasmArtifact(artifact);
  if (violations.length > 0) {
    const err = new Error(formatViolations('verified-wasm-v1', violations));
    err.code = 'INTAKE_STATIC';
    throw err;
  }
  return stats;
}
