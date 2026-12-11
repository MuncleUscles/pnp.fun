// Deterministic typed "Proof LEGO" Composable Proof Index builder & query engine.
// Pure functions over validated ledger/archive rows, track policies, and optional git/local
// artifact metadata — zero LLM calls, zero network calls inside core builders.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {policyMilestones, sha256} from './open-research.mjs';

export const LEAN_BRICK_TRACKS = [
  'post-quantum-signatures',
  'keccak-proving',
  'verified-ethereum',
  'pq-evm-blueprints',
  'pq-theory',
];

export const V7_BRICK_LIMITS = {
  maxDirectDependencies: 8,
  maxImported: 32,
  maxClosureBytes: 2097152,
  maxSourceBytes: 250000,
};

export const UPSTREAM_SYMBOL_PREFIXES = [
  'EthLib',
  'Statement',
  'LeanVM',
  'Common',
  'LeanXmss',
  'XmssSecurity',
  'Sphincs',
  'FORS',
  'LeanDa',
  'PqDas',
  'OptimalOTS',
  'CompPoly',
  'FastFields',
  'VCVio',
  'QuantumFoundations',
  'PolyFun',
  'RiscvZkvm',
  'Mathlib',
];

const UPSTREAM_PREFIX_SET = new Set(UPSTREAM_SYMBOL_PREFIXES);
const QUALIFIED_IDENT_RE = /\b([A-Z][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)+)/g;
const TYPECLASS_HEADS = new Set([
  'Field', 'CommRing', 'Ring', 'Semiring', 'CommSemiring', 'AddCommGroup', 'AddGroup',
  'AddCommMonoid', 'Monoid', 'Group', 'Fintype', 'Finite', 'Decidable', 'DecidableEq',
  'DecidablePred', 'DecidableRel', 'Inhabited', 'Nonempty', 'BEq', 'LawfulBEq', 'Hashable',
  'Ord', 'LE', 'LT', 'Preorder', 'PartialOrder', 'LinearOrder', 'Coe', 'HAdd', 'HMul', 'HSub',
  'HDiv', 'HMod', 'HPow', 'HAppend', 'Membership', 'GetElem', 'Monad', 'LawfulMonad',
]);

/** Strip Lean comments (`-- ...` and nested `/- ... -/`) cleanly while preserving newlines. */
export function stripLeanComments(source) {
  const s = String(source ?? '');
  let out = '', i = 0, depth = 0;
  while (i < s.length) {
    if (depth === 0 && s[i] === '"' && (i === 0 || s[i - 1] !== '\\')) {
      out += s[i++];
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) out += s[i++];
        out += s[i++];
      }
      if (i < s.length) out += s[i++];
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '-') { depth++; i += 2; continue; }
    if (depth > 0 && s[i] === '-' && s[i + 1] === '/') { depth--; i += 2; out += ' '; continue; }
    if (depth > 0) { if (s[i] === '\n') out += '\n'; i++; continue; }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    out += s[i++];
  }
  return out;
}

/** Extract all qualified upstream identifiers (`EthLib.*`, `Statement.*`, `OptimalOTS.*`, etc.). */
export function extractUpstreamSymbols(...texts) {
  const found = new Set();
  for (const raw of texts) {
    if (!raw) continue;
    const cleaned = String(raw)
      .replace(/\.\{[^{}]*\}/g, '')
      .replace(/\b_root_\./g, '')
      .replace(/\bB_[0-9a-f]{64}\./g, '')
      .replace(/\bSELF\./g, '');
    for (const m of cleaned.matchAll(QUALIFIED_IDENT_RE)) {
      const sym = m[1];
      const root = sym.split('.')[0];
      if (UPSTREAM_PREFIX_SET.has(root)) found.add(sym);
    }
  }
  return [...found].sort();
}

/** Extract the readable Lean `theorem <name> ... : <type>` signature from `bundle.source`. */
export function extractSurfaceTheorem(bundleSource, theoremName = 'result') {
  if (typeof bundleSource !== 'string' || !bundleSource.trim()) return null;
  const clean = stripLeanComments(bundleSource);
  const parts = String(theoremName || 'result').split('.').filter(Boolean);
  const shortName = parts.at(-1) || 'result';
  const escaped = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declRe = new RegExp(`\\b(?:theorem|lemma)\\s+(?:[A-Za-z0-9_']+\\.)*${escaped}\\b`, 'g');
  let match = null;
  for (const m of clean.matchAll(declRe)) match = m;
  if (!match) return null;
  const start = match.index;
  let i = start + match[0].length;
  let paren = 0, brace = 0, bracket = 0, seenColon = false, end = clean.length;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '{') brace++;
    else if (ch === '}' && brace > 0) brace--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (paren === 0 && brace === 0 && bracket === 0) {
      if (ch === ':' && clean[i + 1] === '=') {
        if (seenColon) { end = i; break; }
      } else if (ch === ':' && clean[i - 1] !== ':') {
        seenColon = true;
      } else if (seenColon && /\bwhere\b/.test(clean.slice(i, i + 6)) && (i === 0 || /\s/.test(clean[i - 1]))) {
        end = i; break;
      }
    }
    i++;
  }
  const sig = clean.slice(start, end).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return sig ? sig.slice(0, 2400) : null;
}

// ---------------------------------------------------------------------------
// Kernel S-expression & surface Lean signature parser (`sockets`)
// ---------------------------------------------------------------------------

function tokenizeSexp(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(' || ch === ')') { tokens.push(ch); i++; continue; }
    if (ch === '"') {
      let s = '"'; i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) s += text[i++];
        s += text[i++];
      }
      if (i < text.length) s += text[i++];
      tokens.push(s);
      continue;
    }
    let j = i;
    while (j < text.length && !/[\s()]/.test(text[j])) j++;
    tokens.push(text.slice(i, j));
    i = j;
  }
  return tokens;
}

function parseSexpTokens(tokens, limit = 12000) {
  let pos = 0, steps = 0;
  function readNode() {
    if (pos >= tokens.length || ++steps > limit) return null;
    const tok = tokens[pos++];
    if (tok === '(') {
      const arr = [];
      while (pos < tokens.length && tokens[pos] !== ')') {
        if (steps > limit) break;
        const child = readNode();
        if (child !== null) arr.push(child);
      }
      if (tokens[pos] === ')') pos++;
      return arr;
    }
    if (tok === ')') return null;
    return tok;
  }
  return readNode();
}

function cleanAtom(atom) {
  return String(atom)
    .replace(/\.\{[^{}]*\}/g, '')
    .replace(/^_root_\./, '')
    .replace(/^SELF\./, '')
    .replace(/^B_[0-9a-f]{64}\./, '');
}

function flattenApp(node) {
  const args = [];
  let cur = node;
  while (Array.isArray(cur) && cur[0] === 'app' && cur.length === 3) {
    args.unshift(cur[2]);
    cur = cur[1];
  }
  return [cur, ...args];
}

function prettySexp(node, depth = 0) {
  if (node === null || node === undefined) return '_';
  if (depth > 4) return '…';
  if (typeof node === 'string') {
    if (/^#\d+$/.test(node)) return '_';
    return cleanAtom(node);
  }
  if (!Array.isArray(node) || !node.length) return '()';
  const head = node[0];
  if (head === 'Sort') {
    return node[1] === '0' || node[1] === 0 ? 'Prop' : 'Type';
  }
  if (head === 'forall' && node.length >= 3) {
    const dom = prettySexp(node[1], depth + 1);
    const body = prettySexp(node[2], depth + 1);
    return `${dom} → ${body}`;
  }
  if (head === 'lam' && node.length >= 3) {
    return `fun (_ : ${prettySexp(node[1], depth + 1)}) => ${prettySexp(node[2], depth + 1)}`;
  }
  if (head === 'letE' && node.length >= 5) {
    return prettySexp(node[4], depth + 1);
  }
  if (head === 'proj' && node.length >= 4) {
    return `${prettySexp(node[3], depth + 1)}.${node[2]}`;
  }
  if (head === 'app') {
    const [fn, ...args] = flattenApp(node);
    const fnName = typeof fn === 'string' ? cleanAtom(fn) : null;
    if (fnName === 'OfNat.ofNat' && args.length >= 2 && typeof args[1] === 'string') return args[1];
    if (fnName === 'Eq' && args.length === 3) return `${prettySexp(args[1], depth + 1)} = ${prettySexp(args[2], depth + 1)}`;
    if (fnName === 'Ne' && args.length === 3) return `${prettySexp(args[1], depth + 1)} ≠ ${prettySexp(args[2], depth + 1)}`;
    if (fnName === 'Iff' && args.length === 2) return `${prettySexp(args[0], depth + 1)} ↔ ${prettySexp(args[1], depth + 1)}`;
    if (fnName === 'And' && args.length === 2) return `${prettySexp(args[0], depth + 1)} ∧ ${prettySexp(args[1], depth + 1)}`;
    if (fnName === 'Or' && args.length === 2) return `${prettySexp(args[0], depth + 1)} ∨ ${prettySexp(args[1], depth + 1)}`;
    if (fnName === 'Not' && args.length === 1) return `¬ ${prettySexp(args[0], depth + 1)}`;
    if ((fnName === 'LE.le' || fnName === 'LT.lt' || fnName === 'GE.ge' || fnName === 'GT.gt') && args.length === 4) {
      const op = { 'LE.le': '≤', 'LT.lt': '<', 'GE.ge': '≥', 'GT.gt': '>' }[fnName];
      return `${prettySexp(args[2], depth + 1)} ${op} ${prettySexp(args[3], depth + 1)}`;
    }
    if (fnName === 'Exists' && args.length === 2) {
      return `∃ (_ : ${prettySexp(args[0], depth + 1)}), ${prettySexp(args[1], depth + 1)}`;
    }
    if ((fnName === 'HAdd.hAdd' || fnName === 'HMul.hMul' || fnName === 'HSub.hSub' || fnName === 'HPow.hPow' || fnName === 'HAppend.hAppend') && args.length === 6) {
      const op = { 'HAdd.hAdd': '+', 'HMul.hMul': '*', 'HSub.hSub': '-', 'HPow.hPow': '^', 'HAppend.hAppend': '++' }[fnName];
      return `${prettySexp(args[4], depth + 1)} ${op} ${prettySexp(args[5], depth + 1)}`;
    }
    const renderedFn = fnName ?? prettySexp(fn, depth + 1);
    const renderedArgs = args.slice(0, 4).map(a => {
      const r = prettySexp(a, depth + 1);
      return /\s/.test(r) && !r.startsWith('(') ? `(${r})` : r;
    });
    return [renderedFn, ...renderedArgs, ...(args.length > 4 ? ['…'] : [])].join(' ');
  }
  return node.slice(0, 4).map(x => prettySexp(x, depth + 1)).join(' ');
}

function splitTopConjunctsSexp(node, out = []) {
  if (Array.isArray(node) && node[0] === 'app') {
    const [fn, ...args] = flattenApp(node);
    if (typeof fn === 'string' && cleanAtom(fn) === 'And' && args.length === 2) {
      splitTopConjunctsSexp(args[0], out);
      splitTopConjunctsSexp(args[1], out);
      return out;
    }
  }
  out.push(node);
  return out;
}

function isTypeclassSexp(node) {
  if (!Array.isArray(node)) return false;
  if (node[0] === 'Sort') return true;
  if (node[0] === 'app') {
    const [fn] = flattenApp(node);
    if (typeof fn === 'string') {
      const short = cleanAtom(fn).split('.').at(-1);
      if (TYPECLASS_HEADS.has(short)) return true;
    }
  }
  return false;
}

function parseKernelFormalStatement(formalStatement) {
  const lines = String(formalStatement ?? '').split('\n');
  const thmIdx = lines.findIndex(l => l.startsWith('theorem : '));
  if (thmIdx < 0) return null;
  let thmBody = lines[thmIdx].slice('theorem : '.length).trim();
  // If `theorem : SELF.Foo` references an inline `def SELF.Foo : (Sort 0) := (...)`, follow it.
  if (/^[A-Za-z0-9_'.]+$/.test(thmBody)) {
    const defPrefix = `def ${thmBody} :`;
    const defLine = lines.find(l => l.startsWith(defPrefix));
    if (defLine && defLine.includes(':=')) {
      thmBody = defLine.slice(defLine.indexOf(':=') + 2).trim();
    }
  }
  if (!thmBody.startsWith('(')) {
    const cleaned = cleanAtom(thmBody);
    return { inputs: [], outputs: cleaned ? [cleaned] : [] };
  }
  const ast = parseSexpTokens(tokenizeSexp(thmBody.slice(0, 24000)));
  if (!ast) return null;
  const inputs = [];
  let cur = ast;
  while (Array.isArray(cur) && (cur[0] === 'forall' || cur[0] === 'letE')) {
    if (cur[0] === 'letE' && cur.length >= 5) { cur = cur[4]; continue; }
    const dom = cur[1];
    if (!isTypeclassSexp(dom)) {
      const rendered = prettySexp(dom, 0).trim();
      if (rendered && rendered !== '_' && !inputs.includes(rendered) && inputs.length < 12) {
        inputs.push(rendered.slice(0, 140));
      }
    }
    cur = cur[2];
  }
  const conjuncts = splitTopConjunctsSexp(cur);
  const outputs = [];
  for (const c of conjuncts) {
    const rendered = prettySexp(c, 0).trim();
    if (rendered && !outputs.includes(rendered) && outputs.length < 8) {
      outputs.push(rendered.slice(0, 180));
    }
  }
  return { inputs, outputs };
}

function splitTopLevelSurface(text, sepChar) {
  const parts = [];
  let paren = 0, brace = 0, bracket = 0, last = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '{') brace++;
    else if (ch === '}' && brace > 0) brace--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (paren === 0 && brace === 0 && bracket === 0) {
      if (sepChar === '→' && (ch === '→' || (ch === '-' && text[i + 1] === '>'))) {
        parts.push(text.slice(last, i).trim());
        if (ch === '-') i++;
        last = i + 1;
      } else if (sepChar === '∧' && (ch === '∧' || (ch === '/' && text[i + 1] === '\\'))) {
        parts.push(text.slice(last, i).trim());
        if (ch === '/') i++;
        last = i + 1;
      }
    }
  }
  parts.push(text.slice(last).trim());
  return parts.filter(Boolean);
}

function parseSurfaceSignature(surface) {
  const clean = stripLeanComments(surface).replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  // Find top-level `:` separating header binders from return type.
  let paren = 0, brace = 0, bracket = 0, colonIdx = -1;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '{') brace++;
    else if (ch === '}' && brace > 0) brace--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (paren === 0 && brace === 0 && bracket === 0 && ch === ':' && clean[i + 1] !== '=' && clean[i - 1] !== ':') {
      colonIdx = i;
      break;
    }
  }
  const header = colonIdx >= 0 ? clean.slice(0, colonIdx) : '';
  let body = colonIdx >= 0 ? clean.slice(colonIdx + 1).trim() : clean;
  if (body.includes(':=')) {
    // Strip trailing `:= ...` at top level if present.
    let p = 0, b = 0, k = 0;
    for (let i = 0; i < body.length - 1; i++) {
      if (body[i] === '(') p++; else if (body[i] === ')' && p > 0) p--;
      else if (body[i] === '{') b++; else if (body[i] === '}' && b > 0) b--;
      else if (body[i] === '[') k++; else if (body[i] === ']' && k > 0) k--;
      else if (p === 0 && b === 0 && k === 0 && body[i] === ':' && body[i + 1] === '=') {
        body = body.slice(0, i).trim();
        break;
      }
    }
  }
  const inputs = [];
  // Extract explicit `(x : T)` and implicit `{x : T}` binder types from header (skip `[Inst]` typeclasses).
  for (let i = 0; i < header.length; i++) {
    const open = header[i];
    if (open !== '(' && open !== '{') continue;
    const close = open === '(' ? ')' : '}';
    let depth = 1, j = i + 1, innerColon = -1;
    while (j < header.length && depth > 0) {
      if (header[j] === open) depth++;
      else if (header[j] === close) depth--;
      else if (depth === 1 && header[j] === ':' && header[j + 1] !== '=' && innerColon < 0) innerColon = j;
      j++;
    }
    if (depth === 0 && innerColon > i) {
      const ty = header.slice(innerColon + 1, j - 1).trim();
      if (ty && !/^Type\b|^Sort\b|^Prop$/.test(ty) && !inputs.includes(ty) && inputs.length < 12) {
        inputs.push(ty.slice(0, 140));
      }
    }
    i = j - 1;
  }
  // Peel leading `∀ ...,` quantifiers in body if any.
  let rest = body;
  while (/^(?:∀|forall)\b/.test(rest)) {
    let p = 0, b = 0, k = 0, comma = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '(') p++; else if (rest[i] === ')' && p > 0) p--;
      else if (rest[i] === '{') b++; else if (rest[i] === '}' && b > 0) b--;
      else if (rest[i] === '[') k++; else if (rest[i] === ']' && k > 0) k--;
      else if (p === 0 && b === 0 && k === 0 && rest[i] === ',') { comma = i; break; }
    }
    if (comma < 0) break;
    const quant = rest.slice(0, comma);
    for (const m of quant.matchAll(/[({][^:(){}]+:\s*([^(){}]+)[)}]/g)) {
      const ty = m[1].trim();
      if (ty && !/^Type\b|^Sort\b|^Prop$/.test(ty) && !inputs.includes(ty) && inputs.length < 12) {
        inputs.push(ty.slice(0, 140));
      }
    }
    rest = rest.slice(comma + 1).trim();
  }
  const arrowParts = splitTopLevelSurface(rest, '→');
  for (const hyp of arrowParts.slice(0, -1)) {
    const cleaned = hyp.replace(/^\((.*)\)$/, '$1').trim();
    if (cleaned && !inputs.includes(cleaned) && inputs.length < 12) inputs.push(cleaned.slice(0, 140));
  }
  const conclusion = arrowParts.at(-1) || rest;
  const outputs = splitTopLevelSurface(conclusion, '∧')
    .map(c => c.trim().slice(0, 180))
    .filter(Boolean)
    .slice(0, 8);
  return { inputs, outputs };
}

/**
 * Deterministic Lean declaration/signature socket parser (no LLM calls).
 * Extracts `{ inputs, outputs, upstreamSymbols }` from surface Lean and/or kernel S-exp statements.
 */
export function parseLeanSockets({formalStatement = '', surfaceStatement = '', imports = []} = {}) {
  const upstreamSymbols = extractUpstreamSymbols(
    formalStatement,
    surfaceStatement,
    Array.isArray(imports) ? imports.join(' ') : '',
  );
  const surfaceParsed = surfaceStatement ? parseSurfaceSignature(surfaceStatement) : null;
  const kernelParsed = formalStatement ? parseKernelFormalStatement(formalStatement) : null;
  const inputs = (surfaceParsed?.inputs?.length ? surfaceParsed.inputs : kernelParsed?.inputs) ?? [];
  const outputs = (surfaceParsed?.outputs?.length ? surfaceParsed.outputs : kernelParsed?.outputs) ?? [];
  return { inputs, outputs, upstreamSymbols };
}

// ---------------------------------------------------------------------------
// Track checkout reader (`open-policy.json` milestones, `README.md` milestone signatures,
// and `origin/research` or working-tree `research/artifacts/*.json` metadata).
// ---------------------------------------------------------------------------

/** Extract Lean code blocks & surrounding milestone context from a track's README.md. */
export function extractMilestoneSpecsFromReadme(readmeText, milestones) {
  const specs = new Map();
  if (typeof readmeText !== 'string' || !Array.isArray(milestones) || !milestones.length) return specs;
  for (const m of milestones) {
    const windows = [];
    for (const needle of [m.id, m.statement_hash?.slice(0, 16), m.statement_hash?.slice(0, 12)].filter(Boolean)) {
      let idx = 0;
      while ((idx = readmeText.indexOf(needle, idx)) >= 0) {
        windows.push(readmeText.slice(Math.max(0, idx - 400), Math.min(readmeText.length, idx + 2600)));
        idx += needle.length;
      }
    }
    const combined = [m.id, m.title, ...windows].join('\n');
    const upstreamSymbols = extractUpstreamSymbols(combined);
    const tokens = tokenizeMilestoneTerms(m.id + ' ' + m.title + ' ' + windows.join(' '));
    specs.set(m.id, { upstreamSymbols, tokens });
  }
  return specs;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'under', 'over', 'into', 'onto',
  'every', 'when', 'where', 'only', 'both', 'each', 'proof', 'prove', 'proves', 'formal',
  'theorem', 'lemma', 'result', 'milestone', 'exact', 'bound', 'bounds', 'true', 'false',
  'nat', 'bool', 'list', 'prop', 'type', 'sort', 'init', 'mathlib', 'lean', 'policy',
]);

export function tokenizeMilestoneTerms(text) {
  const set = new Set();
  for (const m of String(text ?? '').matchAll(/[A-Za-z][A-Za-z0-9_']{2,}/g)) {
    const raw = m[0];
    const lower = raw.toLowerCase();
    if (!STOP_WORDS.has(lower)) set.add(lower);
    // Also split camelCase identifiers (`processFrameTransaction` -> `process`, `frame`, `transaction`).
    for (const part of raw.split(/(?=[A-Z])|_/)) {
      const pl = part.toLowerCase();
      if (pl.length >= 4 && !STOP_WORDS.has(pl)) set.add(pl);
    }
  }
  return [...set];
}

function readGitResearchArtifacts(repoDir) {
  const byBundleHash = new Map();
  if (!repoDir || !fs.existsSync(repoDir)) return byBundleHash;
  // 1. Direct filesystem scan if `research/artifacts` exists in working tree.
  const artDir = path.join(repoDir, 'research/artifacts');
  if (fs.existsSync(artDir)) {
    for (const name of fs.readdirSync(artDir).filter(n => n.endsWith('.json')).sort()) {
      try {
        const bytes = fs.readFileSync(path.join(artDir, name));
        if (bytes.length > 65536) continue;
        const hash = sha256(bytes);
        const parsed = JSON.parse(bytes.toString('utf8'));
        if (parsed && typeof parsed.source === 'string') {
          const theorem = parsed.version === 2 && typeof parsed.theorem === 'string' ? parsed.theorem : 'result';
          byBundleHash.set(hash, {
            theorem,
            imports: Array.isArray(parsed.imports) ? [...parsed.imports] : [],
            sourceBytes: Buffer.byteLength(parsed.source, 'utf8'),
            surfaceStatement: extractSurfaceTheorem(parsed.source, theorem),
          });
        }
      } catch { /* Ignore non-bundle artifacts. */ }
    }
  }
  // 2. Batched `git cat-file --batch` scan over `origin/research` (or `research`) if present in `.git`.
  if (!fs.existsSync(path.join(repoDir, '.git'))) return byBundleHash;
  let ref = null;
  for (const candidate of ['refs/remotes/origin/research', 'refs/heads/research', 'FETCH_HEAD']) {
    const check = spawnSync('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', `${candidate}^{tree}`], {encoding: 'utf8'});
    if (check.status === 0) { ref = candidate; break; }
  }
  if (!ref) return byBundleHash;
  const ls = spawnSync('git', ['-C', repoDir, 'ls-tree', '-r', '-l', ref, '--', 'research/artifacts'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (ls.status !== 0 || !ls.stdout) return byBundleHash;
  const oids = [];
  for (const line of ls.stdout.split('\n')) {
    // Format: `<mode> blob <oid> <size>\t<path>`
    const m = /^\d+\s+blob\s+([0-9a-f]{40})\s+(\d+)\t(research\/artifacts\/.+\.json)$/.exec(line.trim());
    if (m && Number(m[2]) <= 65536) oids.push(m[1]);
  }
  if (!oids.length) return byBundleHash;
  const batch = spawnSync('git', ['-C', repoDir, 'cat-file', '--batch'], {
    input: oids.join('\n') + '\n',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (batch.status !== 0 || !batch.stdout) return byBundleHash;
  const buf = batch.stdout;
  let offset = 0;
  while (offset < buf.length) {
    const nl = buf.indexOf(10, offset);
    if (nl < 0) break;
    const header = buf.subarray(offset, nl).toString('utf8');
    const parts = header.split(' ');
    const size = Number(parts[2]);
    offset = nl + 1;
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > buf.length) break;
    const content = buf.subarray(offset, offset + size);
    offset += size + (buf[offset + size] === 10 ? 1 : 0);
    const hash = sha256(content);
    if (byBundleHash.has(hash)) continue;
    try {
      const parsed = JSON.parse(content.toString('utf8'));
      if (parsed && typeof parsed.source === 'string') {
        const theorem = parsed.version === 2 && typeof parsed.theorem === 'string' ? parsed.theorem : 'result';
        byBundleHash.set(hash, {
          theorem,
          imports: Array.isArray(parsed.imports) ? [...parsed.imports] : [],
          sourceBytes: Buffer.byteLength(parsed.source, 'utf8'),
          surfaceStatement: extractSurfaceTheorem(parsed.source, theorem),
        });
      }
    } catch { /* Skip malformed JSON. */ }
  }
  return byBundleHash;
}

function resolveGitRef(repoDir, candidates) {
  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) return null;
  for (const candidate of candidates) {
    const check = spawnSync('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', `${candidate}^{tree}`], {encoding: 'utf8'});
    if (check.status === 0) return candidate;
  }
  return null;
}

function gitBatchReadSpecs(repoDir, specs) {
  const out = new Map();
  if (!specs.length) return out;
  for (let i = 0; i < specs.length; i += 20) {
    const chunk = specs.slice(i, i + 20);
    const batch = spawnSync('git', ['-C', repoDir, 'cat-file', '--batch'], {
      input: chunk.join('\n') + '\n',
      maxBuffer: 128 * 1024 * 1024,
    });
    if (batch.status !== 0 || !batch.stdout) continue;
    const buf = batch.stdout;
    let offset = 0, specIdx = 0;
    while (offset < buf.length && specIdx < chunk.length) {
      const nl = buf.indexOf(10, offset);
      if (nl < 0) break;
      const header = buf.subarray(offset, nl).toString('utf8');
      offset = nl + 1;
      const spec = chunk[specIdx++];
      if (header.endsWith(' missing')) continue;
      const parts = header.split(' ');
      const size = Number(parts[2]);
      if (!Number.isSafeInteger(size) || size < 0 || offset + size > buf.length) break;
      out.set(spec, buf.subarray(offset, offset + size));
      offset += size + (buf[offset + size] === 10 ? 1 : 0);
    }
  }
  return out;
}

/**
 * Reconstruct credited formal rows directly from `origin/evidence` (`index.json` + `reports/<id>.json`)
 * when live Studio RPC / archive feeds are temporarily unavailable for a track.
 */
export function readGitEvidenceFallbackRows(repoDir) {
  const ref = resolveGitRef(repoDir, ['refs/remotes/origin/evidence', 'refs/heads/evidence']);
  if (!ref) return [];
  const ls = spawnSync('git', ['-C', repoDir, 'ls-tree', '-r', '-l', ref, '--', 'index.json', 'reports'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (ls.status !== 0 || !ls.stdout) return [];
  const oidByPath = new Map();
  for (const line of ls.stdout.split('\n')) {
    const m = /^\d+\s+blob\s+([0-9a-f]{40})\s+(\d+)\t(.+)$/.exec(line.trim());
    if (m && (m[3] === 'index.json' || Number(m[2]) <= 16 * 1024 * 1024)) {
      oidByPath.set(m[3], m[1]);
    }
  }
  const indexOid = oidByPath.get('index.json');
  if (!indexOid) return [];
  const indexMap = gitBatchReadSpecs(repoDir, [indexOid]);
  const indexBytes = indexMap.get(indexOid);
  if (!indexBytes) return [];
  let indexData;
  try { indexData = JSON.parse(indexBytes.toString('utf8')); } catch { return []; }
  const entries = Array.isArray(indexData?.entries) ? indexData.entries : [];
  const creditedFormal = entries.filter(e =>
    e && e.status === 'credited' && (e.evidenceKind === 'formal' || e.verification === 'verified') && typeof e.report === 'string' && oidByPath.has(e.report),
  );
  if (!creditedFormal.length) return [];
  const reportOids = creditedFormal.map(e => oidByPath.get(e.report));
  const reports = gitBatchReadSpecs(repoDir, reportOids);
  const rows = [];
  for (const e of creditedFormal) {
    const raw = reports.get(oidByPath.get(e.report));
    if (!raw) continue;
    try {
      const rep = JSON.parse(raw.toString('utf8'));
      const ev = rep?.record?.evidence ?? {};
      let ej = null;
      if (typeof rep?.evidenceJSON === 'string') {
        try { ej = JSON.parse(rep.evidenceJSON); } catch {}
      }
      const bundleHash = ev.bundle_hash ?? ej?.bundle_hash;
      const statementHash = ev.statement_hash ?? ej?.statement_hash ?? null;
      if (typeof bundleHash !== 'string' || !/^[0-9a-f]{64}$/.test(bundleHash)) continue;
      const allocations = Array.isArray(e.impact?.allocations) ? e.impact.allocations : [];
      rows.push({
        id: e.id,
        pr: String(e.pr),
        status: 'credited',
        evidenceKind: 'formal',
        title: e.title ?? e.id,
        wallet: e.wallet,
        githubAuthorId: ev.github_author_id ? String(ev.github_author_id) : undefined,
        formalStatement: String(ej?.formal_statement ?? ''),
        authorPoints: String(e.points ?? rep.prCreditedPoints ?? '0'),
        dependencyIds: Array.isArray(e.dependencies)
          ? [...e.dependencies]
          : (Array.isArray(ev.dependencies) ? [...ev.dependencies] : []),
        edges: allocations.map(a => ({
          source: e.id,
          target: a.id,
          settledPoints: String(a.points ?? '0'),
        })),
        submittedAt: e.updatedAt ?? rep.completedAt ?? rep.updatedAt ?? null,
        evidence: {
          bundle_hash: bundleHash,
          statement_hash: statementHash,
          evidence_kind: 'formal',
        },
      });
    } catch { /* Skip malformed report JSON. */ }
  }
  return rows;
}

export function readTrackRepoMetadata(repoDir, policyOverride = null) {
  let policy = policyOverride;
  if (!policy && repoDir) {
    try { policy = JSON.parse(fs.readFileSync(path.join(repoDir, '.open-math/open-policy.json'), 'utf8')); } catch {}
  }
  const milestones = policy ? policyMilestones(policy) : [];
  let readme = '';
  if (repoDir) {
    try { readme = fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'); } catch {}
  }
  return {
    milestones,
    milestoneSpecs: extractMilestoneSpecsFromReadme(readme, milestones),
    artifactsByHash: readGitResearchArtifacts(repoDir),
  };
}

// ---------------------------------------------------------------------------
// Core Pure Index Builder (`buildBricksIndex`)
// ---------------------------------------------------------------------------

const GENERIC_SYMBOL_PREFIXES = [
  'Mathlib.Tactic',
  'Mathlib.Data',
  'Mathlib.Algebra',
  'Mathlib.Logic',
  'Mathlib.Order',
  'Mathlib.Init',
  'EthLib.Base',
  'Init.',
  'Lean.',
  'Std.',
];

export function isSpecificUpstreamSymbol(sym) {
  if (typeof sym !== 'string' || !sym.includes('.')) return false;
  return !GENERIC_SYMBOL_PREFIXES.some(prefix =>
    prefix.endsWith('.') ? sym.startsWith(prefix) : (sym === prefix || sym.startsWith(`${prefix}.`)),
  );
}

function matchBrickToOpenMilestones(brick, openMilestonesForTrack) {
  if (!openMilestonesForTrack.length) return [];
  const specificBrickSymbols = brick.sockets.upstreamSymbols.filter(isSpecificUpstreamSymbol);
  const specificBrickImports = brick.imports.filter(isSpecificUpstreamSymbol);
  const brickSymbols = new Set(specificBrickSymbols);
  const brickModules = new Set(specificBrickImports);
  const brickPrefixes3 = new Set(
    [...specificBrickSymbols, ...specificBrickImports]
      .map(s => s.split('.'))
      .filter(parts => parts.length >= 3)
      .map(parts => parts.slice(0, 3).join('.')),
  );
  const brickTokens = new Set(tokenizeMilestoneTerms(
    [brick.title, brick.theorem, brick.surfaceStatement ?? '', ...brick.sockets.inputs, ...brick.sockets.outputs].join(' '),
  ));
  const matches = [];
  for (const ms of openMilestonesForTrack) {
    const specificMsSymbols = ms.upstreamSymbols.filter(isSpecificUpstreamSymbol);
    const sharedSymbols = specificMsSymbols.filter(sym => {
      if (brickSymbols.has(sym) || brickModules.has(sym)) return true;
      const parts = sym.split('.');
      return parts.length >= 3 && brickPrefixes3.has(parts.slice(0, 3).join('.'));
    });
    const sharedTokens = ms._tokens.filter(t => brickTokens.has(t));
    // Require either >= 1 specific domain symbol overlap + context, or >= 3 rare domain tokens when no specific symbol is pinned.
    const score = sharedSymbols.length * 4 + Math.min(sharedTokens.length, 6);
    if ((sharedSymbols.length >= 1 && score >= 5) || (specificMsSymbols.length === 0 && sharedTokens.length >= 3)) {
      matches.push({
        id: ms.id,
        title: ms.title,
        bonusPoints: ms.bonusPoints,
        sharedSymbols: sharedSymbols.slice(0, 6),
        _score: score,
      });
    }
  }
  return matches
    .sort((a, b) => b._score - a._score || a.id.localeCompare(b.id))
    .map(({_score, ...rest}) => rest);
}

/**
 * Build the complete deterministic `bricks.json` Proof LEGO index across the Lean tracks in `LEAN_BRICK_TRACKS`.
 */
export function buildBricksIndex({
  feeds = {},
  trackProblems = {},
  trackCheckouts = {},
  profileLabels = [],
  baseline = null,
  generatedAt = null,
} = {}) {
  const authorById = new Map(
    (Array.isArray(profileLabels) ? profileLabels : [])
      .filter(row => (row?.id ?? row?.githubAuthorId) && row?.login)
      .map(row => [String(row.id ?? row.githubAuthorId), String(row.login)]),
  );
  const baselineByKey = new Map();
  const baselineByHash = new Map();
  const baselineMilestonesByTrack = new Map();
  if (baseline && Array.isArray(baseline.bricks)) {
    for (const b of baseline.bricks) {
      if (b?.track && b?.id) baselineByKey.set(`${b.track}:${b.id}`, b);
      if (b?.bundleHash) baselineByHash.set(b.bundleHash, b);
    }
  }
  if (baseline && Array.isArray(baseline.openMilestones)) {
    for (const m of baseline.openMilestones) {
      if (!m?.track) continue;
      if (!baselineMilestonesByTrack.has(m.track)) baselineMilestonesByTrack.set(m.track, []);
      baselineMilestonesByTrack.get(m.track).push(m);
    }
  }

  const allBricks = [];
  const allOpenMilestones = [];
  let maxTimestamp = 0;

  for (const track of LEAN_BRICK_TRACKS) {
    const repoDir = trackCheckouts?.[track] || null;
    const feed = feeds?.[track];
    const feedRows = Array.isArray(feed?.rows) ? feed.rows : [];
    const needFallback = feedRows.length === 0 || (Number(feed?.count) > 0 && feedRows.length < Number(feed.count) / 2);
    let rows = feedRows;
    if (needFallback) {
      const merged = new Map();
      if (baseline?.bricks) {
        for (const b of baseline.bricks) if (b.track === track) merged.set(b.id, brickToFallbackRow(b));
      }
      for (const r of readGitEvidenceFallbackRows(repoDir)) merged.set(r.id, r);
      for (const r of feedRows) merged.set(r.id, r);
      rows = [...merged.values()];
    }
    if (feed?.checkedAt && Number.isFinite(Date.parse(feed.checkedAt))) {
      maxTimestamp = Math.max(maxTimestamp, Date.parse(feed.checkedAt));
    }

    const policy = trackProblems?.[track]?.policy ?? null;
    const meta = readTrackRepoMetadata(repoDir, policy);

    const creditedStatementHashes = new Set(
      rows
        .filter(r => r?.status === 'credited' && typeof r?.evidence?.statement_hash === 'string')
        .map(r => r.evidence.statement_hash.toLowerCase()),
    );

    // Retired policy entries (`retired` marker) are never open targets; one may share its statement hash with its live replacement.
    const rawMilestones = meta.milestones.length
      ? meta.milestones.filter(m => !Object.hasOwn(m ?? {}, 'retired'))
      : (baselineMilestonesByTrack.get(track) ?? []).map(m => ({
          id: m.id,
          title: m.title,
          statement_hash: m.statementHash,
          bonus_points: m.bonusPoints,
          reserve_bps: m.reserveBps,
          _baselineSymbols: m.upstreamSymbols ?? [],
        }));

    const trackOpenMilestones = [];
    for (const m of rawMilestones) {
      const sh = String(m.statement_hash ?? '').toLowerCase();
      if (sh && creditedStatementHashes.has(sh)) continue;
      const spec = meta.milestoneSpecs.get(m.id);
      const upstreamSymbols = spec?.upstreamSymbols?.length
        ? spec.upstreamSymbols
        : (m._baselineSymbols ?? extractUpstreamSymbols(m.title));
      const _tokens = spec?.tokens?.length ? spec.tokens : tokenizeMilestoneTerms(`${m.id} ${m.title}`);
      const entry = {
        id: m.id,
        track,
        title: m.title,
        statementHash: m.statement_hash,
        bonusPoints: Number(m.bonus_points ?? 0),
        reserveBps: Number(m.reserve_bps ?? 0),
        upstreamSymbols,
        _tokens,
      };
      trackOpenMilestones.push(entry);
      allOpenMilestones.push({
        id: entry.id,
        track: entry.track,
        title: entry.title,
        statementHash: entry.statementHash,
        bonusPoints: entry.bonusPoints,
        reserveBps: entry.reserveBps,
        upstreamSymbols: entry.upstreamSymbols,
      });
    }

    // Accumulate downstream dependency credit (`edge.settledPoints`) earned by each upstream brick.
    const earnedById = new Map();
    for (const r of rows) {
      for (const edge of r?.edges ?? []) {
        if (!edge?.target || edge.settledPoints === undefined || edge.settledPoints === null) continue;
        try {
          const pts = BigInt(edge.settledPoints);
          if (pts > 0n) earnedById.set(edge.target, (earnedById.get(edge.target) ?? 0n) + pts);
        } catch {}
      }
    }

    const creditedFormal = rows.filter(r =>
      r && r.status === 'credited' && (r.evidenceKind === 'formal' || r.evidence?.evidence_kind === 'formal') &&
      typeof (r.evidence?.bundle_hash ?? r.bundleHash) === 'string' &&
      /^[0-9a-f]{64}$/.test(r.evidence?.bundle_hash ?? r.bundleHash),
    );

    const trackBricksById = new Map();
    for (const row of creditedFormal) {
      const id = row.id;
      const bundleHash = row.evidence?.bundle_hash ?? row.bundleHash;
      const statementHash = row.evidence?.statement_hash ?? row.statementHash ?? null;
      const prior = baselineByKey.get(`${track}:${id}`) ?? baselineByHash.get(bundleHash) ?? null;
      const art = meta.artifactsByHash.get(bundleHash) ?? null;
      const theorem = art?.theorem ?? prior?.theorem ?? 'result';
      const imports = art?.imports ?? prior?.imports ?? [];
      const formalStatement = String(row.formalStatement ?? prior?.formalStatement ?? '').slice(0, 4000);
      const surfaceStatement = art?.surfaceStatement ?? prior?.surfaceStatement ?? null;
      const sourceBytes = Number.isSafeInteger(art?.sourceBytes)
        ? art.sourceBytes
        : Number.isSafeInteger(prior?.sourceBytes)
          ? prior.sourceBytes
          : Math.min(V7_BRICK_LIMITS.maxSourceBytes, Math.max(512, Buffer.byteLength(formalStatement, 'utf8')));
      const deps = Array.isArray(row.dependencyIds)
        ? [...row.dependencyIds]
        : Array.isArray(row.dependencies)
          ? [...row.dependencies]
          : Array.isArray(row.edges)
            ? row.edges.map(e => e.target).filter(Boolean)
            : (prior?.dependencies ?? []);
      const author = (row.githubAuthorId && authorById.get(String(row.githubAuthorId)))
        || row.author
        || prior?.author
        || (typeof row.wallet === 'string' ? row.wallet.slice(0, 10) : 'contributor');
      const prNum = Number(row.pr);
      const pr = Number.isSafeInteger(prNum) && prNum > 0 ? prNum : (prior?.pr ?? null);
      const sockets = parseLeanSockets({formalStatement, surfaceStatement, imports});
      const brick = {
        id,
        track,
        pr,
        url: pr ? `https://github.com/MuncleUscles/${track}/pull/${pr}` : `https://github.com/MuncleUscles/${track}`,
        author,
        title: String(row.title ?? prior?.title ?? id).slice(0, 200),
        bundleHash,
        statementHash,
        theorem,
        call: `B_${bundleHash}.${theorem}`,
        rootCall: `_root_.B_${bundleHash}.${theorem}`,
        imports,
        sourceBytes,
        closureCount: 1,
        closureBytes: sourceBytes,
        chainDepth: 0,
        dependencies: deps,
        usedByCount: 0,
        transitiveUsedByCount: 0,
        usedBy: [],
        impactPointsEarned: earnedById.has(id)
          ? String(earnedById.get(id))
          : String(row.impactPointsEarned ?? prior?.impactPointsEarned ?? '0'),
        authorPointsEarned: String(row.authorPoints ?? prior?.authorPointsEarned ?? '0'),
        submittedAt: row.submittedAt ?? prior?.submittedAt ?? null,
        surfaceStatement,
        formalStatement,
        sockets,
        plugsIntoOpenMilestones: [],
      };
      if (brick.submittedAt && Number.isFinite(Date.parse(brick.submittedAt))) {
        maxTimestamp = Math.max(maxTimestamp, Date.parse(brick.submittedAt));
      }
      trackBricksById.set(id, brick);
    }

    // Filter `dependencies` to known credited formal bricks on this track, compute `usedBy`,
    // transitive closure (`closureCount`, `closureBytes`), and `chainDepth` (longest DAG path).
    for (const brick of trackBricksById.values()) {
      brick.dependencies = [...new Set(brick.dependencies.filter(depId => depId !== brick.id && trackBricksById.has(depId)))];
      for (const depId of brick.dependencies) {
        trackBricksById.get(depId).usedBy.push(brick.id);
      }
    }

    const ancestorsMemo = new Map();
    const depthMemo = new Map();
    const getAncestors = (id, visiting = new Set()) => {
      if (ancestorsMemo.has(id)) return ancestorsMemo.get(id);
      if (visiting.has(id)) return new Set();
      visiting.add(id);
      const set = new Set();
      const b = trackBricksById.get(id);
      for (const depId of b?.dependencies ?? []) {
        set.add(depId);
        for (const anc of getAncestors(depId, visiting)) set.add(anc);
      }
      visiting.delete(id);
      ancestorsMemo.set(id, set);
      return set;
    };
    const getDepth = (id, visiting = new Set()) => {
      if (depthMemo.has(id)) return depthMemo.get(id);
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const b = trackBricksById.get(id);
      let d = 0;
      for (const depId of b?.dependencies ?? []) {
        d = Math.max(d, 1 + getDepth(depId, visiting));
      }
      visiting.delete(id);
      depthMemo.set(id, d);
      return d;
    };

    const descendantsByBrick = new Map([...trackBricksById.keys()].map(id => [id, new Set()]));
    for (const brick of trackBricksById.values()) {
      const anc = getAncestors(brick.id);
      brick.closureCount = 1 + anc.size;
      let bytes = brick.sourceBytes;
      for (const ancId of anc) bytes += trackBricksById.get(ancId)?.sourceBytes ?? 0;
      brick.closureBytes = bytes;
      brick.chainDepth = getDepth(brick.id);
      for (const ancId of anc) descendantsByBrick.get(ancId)?.add(brick.id);
    }

    for (const brick of trackBricksById.values()) {
      brick.usedBy.sort((a, b) => (trackBricksById.get(b)?.pr ?? 0) - (trackBricksById.get(a)?.pr ?? 0) || a.localeCompare(b));
      brick.usedByCount = brick.usedBy.length;
      brick.transitiveUsedByCount = descendantsByBrick.get(brick.id)?.size ?? brick.usedByCount;
      brick.plugsIntoOpenMilestones = matchBrickToOpenMilestones(brick, trackOpenMilestones);
      allBricks.push(brick);
    }
  }

  // Deterministic canonical ordering: load-bearing bricks first, then dependency credit, chain depth, track, PR.
  allBricks.sort((a, b) =>
    b.usedByCount - a.usedByCount ||
    b.transitiveUsedByCount - a.transitiveUsedByCount ||
    Number(BigInt(b.impactPointsEarned) - BigInt(a.impactPointsEarned)) ||
    b.chainDepth - a.chainDepth ||
    a.track.localeCompare(b.track) ||
    (b.pr ?? 0) - (a.pr ?? 0) ||
    a.id.localeCompare(b.id),
  );

  let totalDependencyCredit = 0n;
  let totalDownstreamReuses = 0;
  let composedBricks = 0;
  let loadBearingBricks = 0;
  let maxChainHops = 0;
  const matchedMilestones = new Set();

  for (const b of allBricks) {
    totalDependencyCredit += BigInt(b.impactPointsEarned || '0');
    totalDownstreamReuses += b.usedByCount;
    if (b.dependencies.length > 0) composedBricks++;
    if (b.usedByCount > 0) loadBearingBricks++;
    if (b.chainDepth > maxChainHops) maxChainHops = b.chainDepth;
    for (const m of b.plugsIntoOpenMilestones) matchedMilestones.add(`${b.track}:${m.id}`);
  }

  const stamp = generatedAt
    || (maxTimestamp > 0 ? new Date(maxTimestamp).toISOString() : baseline?.generatedAt ?? '2026-12-08T00:00:00.000Z');

  return {
    version: 1,
    generatedAt: stamp,
    limits: V7_BRICK_LIMITS,
    stats: {
      totalBricks: allBricks.length,
      composedBricks,
      loadBearingBricks,
      totalDownstreamReuses,
      maxChainHops,
      maxChainLength: allBricks.length ? maxChainHops + 1 : 0,
      totalDependencyCreditPoints: String(totalDependencyCredit),
      openMilestonesTotal: allOpenMilestones.length,
      openMilestonesMatched: matchedMilestones.size,
    },
    openMilestones: allOpenMilestones,
    bricks: allBricks,
  };
}

function brickToFallbackRow(b) {
  return {
    id: b.id,
    pr: b.pr,
    status: 'credited',
    evidenceKind: 'formal',
    title: b.title,
    author: b.author,
    bundleHash: b.bundleHash,
    statementHash: b.statementHash,
    formalStatement: b.formalStatement,
    dependencyIds: b.dependencies ?? [],
    impactPointsEarned: b.impactPointsEarned ?? '0',
    authorPoints: b.authorPointsEarned ?? '0',
    submittedAt: b.submittedAt ?? null,
    evidence: {
      bundle_hash: b.bundleHash,
      statement_hash: b.statementHash,
      evidence_kind: 'formal',
    },
  };
}

// ---------------------------------------------------------------------------
// Query & Snap Engine (`queryBricks`, `computeSnappedClosure`, `formatBrickLeanHeader`)
// ---------------------------------------------------------------------------

export function formatBrickLeanHeader(brick) {
  const stmt = (brick.surfaceStatement || brick.formalStatement || '').replace(/\s+/g, ' ').trim().slice(0, 360);
  return [
    `-- Brick ${brick.id} (MuncleUscles/${brick.track}${brick.pr ? '#' + brick.pr : ''}, ${(brick.sourceBytes / 1024).toFixed(1)} KB own / ${(brick.closureBytes / 1024).toFixed(1)} KB closure, ${brick.closureCount}/${V7_BRICK_LIMITS.maxImported} bundles)`,
    `-- Call: ${brick.rootCall}`,
    `-- Statement: ${stmt}`,
  ].join('\n');
}

/**
 * Search and rank bricks on a track (or across every Lean track) by `--milestone`, `--symbol`, and `--query`.
 */
export function queryBricks(index, {
  track = null,
  milestone = null,
  symbol = null,
  query = null,
  limit = 10,
} = {}) {
  const maxLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const bricks = (Array.isArray(index?.bricks) ? index.bricks : [])
    .filter(b => !track || b.track === track);

  let milestoneSpec = null;
  if (milestone) {
    const candidates = (Array.isArray(index?.openMilestones) ? index.openMilestones : [])
      .filter(m => (!track || m.track === track) && m.id === milestone);
    milestoneSpec = candidates[0] ?? {
      id: milestone,
      title: milestone,
      upstreamSymbols: extractUpstreamSymbols(milestone),
    };
  }
  const msTokens = milestoneSpec ? tokenizeMilestoneTerms(`${milestoneSpec.id} ${milestoneSpec.title}`) : [];
  const msSymbols = new Set(milestoneSpec?.upstreamSymbols ?? []);
  const symLower = symbol ? String(symbol).toLowerCase() : null;
  const queryTerms = query ? String(query).toLowerCase().split(/\s+/).filter(Boolean) : [];

  const scored = [];
  for (const brick of bricks) {
    const haystack = [
      brick.id,
      brick.title,
      brick.theorem,
      brick.call,
      brick.surfaceStatement ?? '',
      brick.formalStatement ?? '',
      ...(brick.imports ?? []),
      ...(brick.sockets?.upstreamSymbols ?? []),
      ...(brick.sockets?.inputs ?? []),
      ...(brick.sockets?.outputs ?? []),
    ].join('\n');
    const hayLower = haystack.toLowerCase();

    if (symLower) {
      const symHit = [
        ...(brick.sockets?.upstreamSymbols ?? []),
        ...(brick.sockets?.inputs ?? []),
        ...(brick.sockets?.outputs ?? []),
        ...(brick.imports ?? []),
        brick.theorem,
        brick.surfaceStatement ?? '',
        brick.formalStatement ?? '',
      ].some(s => String(s).toLowerCase().includes(symLower));
      if (!symHit) continue;
    }

    if (queryTerms.length && !queryTerms.every(term => hayLower.includes(term))) continue;

    let score = brick.usedByCount * 3 + Math.min(10, Number(BigInt(brick.impactPointsEarned || '0') / 50n));
    if (milestoneSpec) {
      const directMatch = (brick.plugsIntoOpenMilestones ?? []).find(m => m.id === milestoneSpec.id);
      if (directMatch) score += 40 + (directMatch.sharedSymbols?.length ?? 0) * 8;
      let sharedSym = 0;
      for (const s of brick.sockets?.upstreamSymbols ?? []) if (msSymbols.has(s)) sharedSym++;
      let sharedTok = 0;
      for (const t of msTokens) if (hayLower.includes(t)) sharedTok++;
      if (!directMatch && sharedSym === 0 && sharedTok === 0) continue;
      score += sharedSym * 10 + sharedTok * 4;
    }
    if (symLower) {
      if ((brick.sockets?.upstreamSymbols ?? []).some(s => s.toLowerCase() === symLower)) score += 25;
      else if ((brick.sockets?.upstreamSymbols ?? []).some(s => s.toLowerCase().includes(symLower))) score += 15;
    }
    if (queryTerms.length) {
      for (const term of queryTerms) {
        if (brick.title.toLowerCase().includes(term)) score += 8;
        if ((brick.theorem || '').toLowerCase().includes(term)) score += 10;
      }
    }
    scored.push({brick, score});
  }

  scored.sort((a, b) =>
    b.score - a.score ||
    b.brick.usedByCount - a.brick.usedByCount ||
    (b.brick.pr ?? 0) - (a.brick.pr ?? 0) ||
    a.brick.id.localeCompare(b.brick.id),
  );

  return {
    track: track ?? 'all-lean-tracks',
    totalIndexedBricks: bricks.length,
    matchedCount: scored.length,
    limits: index?.limits ?? V7_BRICK_LIMITS,
    ...(milestoneSpec ? {milestone: {id: milestoneSpec.id, title: milestoneSpec.title, upstreamSymbols: milestoneSpec.upstreamSymbols}} : {}),
    matches: scored.slice(0, maxLimit).map(({brick, score}) => ({
      id: brick.id,
      track: brick.track,
      pr: brick.pr,
      url: brick.url,
      author: brick.author,
      title: brick.title,
      bundleHash: brick.bundleHash,
      theorem: brick.theorem,
      call: brick.call,
      rootCall: brick.rootCall,
      budget: {
        ownBytes: brick.sourceBytes,
        ownKB: +(brick.sourceBytes / 1024).toFixed(1),
        closureBytes: brick.closureBytes,
        closureKB: +(brick.closureBytes / 1024).toFixed(1),
        maxClosureBytes: V7_BRICK_LIMITS.maxClosureBytes,
        maxClosureKB: 1024,
        closureBundles: brick.closureCount,
        maxImportedBundles: V7_BRICK_LIMITS.maxImported,
      },
      usedByCount: brick.usedByCount,
      impactPointsEarned: brick.impactPointsEarned,
      sockets: brick.sockets,
      plugsIntoOpenMilestones: brick.plugsIntoOpenMilestones,
      formal_statement: brick.surfaceStatement || brick.formalStatement,
      leanHeader: formatBrickLeanHeader(brick),
      snapCommand: `pnp snap ${brick.id} research/submissions/YOUR_SLUG.json`,
      relevanceScore: score,
    })),
  };
}

/**
 * Compute exact transitive bundle count and closure bytes across a candidate's direct `dependencyIds`
 * (plus optional candidate `ownSourceBytes`) using the track's brick DAG.
 */
export function computeSnappedClosure(trackBricksById, directDependencyIds, ownSourceBytes = 0) {
  const direct = [...new Set(directDependencyIds)];
  if (direct.length > V7_BRICK_LIMITS.maxDirectDependencies) {
    throw Error(`Direct dependencies (${direct.length}) exceed Policy v7 cap of ${V7_BRICK_LIMITS.maxDirectDependencies}`);
  }
  const imported = new Set();
  const visit = id => {
    if (imported.has(id)) return;
    imported.add(id);
    const b = trackBricksById.get(id);
    for (const depId of b?.dependencies ?? []) visit(depId);
  };
  for (const id of direct) visit(id);
  if (imported.size > V7_BRICK_LIMITS.maxImported) {
    throw Error(`Transitive dependency closure (${imported.size} bundles) exceeds Policy v7 max_imported cap of ${V7_BRICK_LIMITS.maxImported}`);
  }
  let importedBytes = 0;
  for (const id of imported) importedBytes += trackBricksById.get(id)?.sourceBytes ?? 0;
  const totalBytes = importedBytes + Math.max(0, Number(ownSourceBytes) || 0);
  if (totalBytes > V7_BRICK_LIMITS.maxClosureBytes) {
    throw Error(`Transitive closure size (${totalBytes.toLocaleString('en-US')} B) exceeds Policy v7 max_closure cap of ${V7_BRICK_LIMITS.maxClosureBytes.toLocaleString('en-US')} B (2 MiB)`);
  }
  return {
    directCount: direct.length,
    maxDirectDependencies: V7_BRICK_LIMITS.maxDirectDependencies,
    importedBundles: imported.size,
    maxImportedBundles: V7_BRICK_LIMITS.maxImported,
    importedBytes,
    totalClosureBytes: totalBytes,
    totalClosureKB: +(totalBytes / 1024).toFixed(1),
    maxClosureBytes: V7_BRICK_LIMITS.maxClosureBytes,
    maxClosureKB: 1024,
    closureIds: [...imported].sort(),
  };
}
