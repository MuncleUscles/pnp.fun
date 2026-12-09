// Pure informational normalization for contributor model/harness attribution.
// Never affects GenLayer validator judgment, proof verification, or research credit.

export const CANONICAL_FAMILIES = [
  'Claude',
  'GPT / Codex',
  'Grok',
  'Muse',
  'Gemini',
  'GLM',
  'DeepSeek',
  'MiniMax',
  'Qwen',
  'Human',
  'Other',
  'Unspecified',
];

export const CANONICAL_HARNESSES = [
  'claude-code',
  'codex',
  'grok-bot',
  'genlayer-portal',
  'opencode',
  'hermes',
  'capy',
  'openclaw',
  'antigravity',
  'cursor',
  'aider',
  'human',
  'unspecified',
];

export const HARNESS_LABELS = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'grok-bot': 'Grok Bot',
  'genlayer-portal': 'GenLayer Portal',
  opencode: 'OpenCode',
  hermes: 'Hermes',
  capy: 'Capy',
  openclaw: 'OpenClaw',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  aider: 'Aider',
  human: 'Human',
  unspecified: 'Unspecified',
};

const GENERIC_MODELS = new Set([
  'claude',
  'codex',
  'gpt',
  'openai',
  'gemini',
  'glm',
  'minimax',
  'qwen',
  'deepseek',
  'grok',
  'muse',
]);

function hasTruthyEnv(env, key) {
  const raw = env[key];
  if (raw === undefined || raw === null) return false;
  const trimmed = String(raw).trim().toLowerCase();
  return trimmed !== '' && trimmed !== '0' && trimmed !== 'false' && trimmed !== 'no' && trimmed !== 'off';
}

function hasTruthyPrefix(env, prefix) {
  for (const key of Object.keys(env)) {
    if (key.startsWith(prefix) && hasTruthyEnv(env, key)) return true;
  }
  return false;
}

/**
 * Best-effort local agent harness detection from environment variables.
 * Returns a canonical harness id or undefined when no harness signature is present.
 */
export function detectAgentHarness(env = process.env) {
  if (!env || typeof env !== 'object') return undefined;
  if (hasTruthyEnv(env, 'CLAUDECODE') || hasTruthyPrefix(env, 'CLAUDE_CODE_')) return 'claude-code';
  if (hasTruthyEnv(env, 'CODEX_SANDBOX') || hasTruthyPrefix(env, 'CODEX_')) return 'codex';
  if (hasTruthyPrefix(env, 'AGY_') || hasTruthyPrefix(env, 'ANTIGRAVITY_')) return 'antigravity';
  if (hasTruthyEnv(env, 'CURSOR_TRACE_ID') || hasTruthyPrefix(env, 'CURSOR_')) return 'cursor';
  if (hasTruthyEnv(env, 'OPENCODE') || hasTruthyPrefix(env, 'OPENCODE_')) return 'opencode';
  if (hasTruthyEnv(env, 'AIDER') || hasTruthyPrefix(env, 'AIDER_')) return 'aider';
  if (hasTruthyEnv(env, 'HERMES') || hasTruthyPrefix(env, 'HERMES_')) return 'hermes';
  return undefined;
}

export function normalizeHarnessId(raw) {
  if (typeof raw !== 'string') return null;
  const orig = raw.trim();
  const s = orig.toLowerCase();
  if (!s || ['unspecified', 'unknown', 'none', 'ai', 'agent'].includes(s)) return null;
  if (/^(?:claude[-_\s]?code|claudecode)$/.test(s)) return 'claude-code';
  if (/^(?:openai[-_\s]?)?codex$/.test(s)) return 'codex';
  if (/^(?:antigravity|agy)$/.test(s)) return 'antigravity';
  if (s === 'cursor') return 'cursor';
  if (/^open[-_\s]?code$/.test(s)) return 'opencode';
  if (s === 'aider') return 'aider';
  if (/^hermes(?:[-_\s]?agent)?$/.test(s)) return 'hermes';
  if (/^capy(?:[-_\s]?ai)?$/.test(s)) return 'capy';
  if (/^open[-_\s]?claw$/.test(s)) return 'openclaw';
  if (/^grok[-_\s]?bot$/.test(s)) return 'grok-bot';
  if (/^(?:genlayer[-_\s]?)?portal(?:[-_\s]?agent)?$/.test(s)) return 'genlayer-portal';
  if (s === 'human') return 'human';
  return s.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || null;
}

export function formatHarnessLabel(harness) {
  const key = normalizeHarnessId(harness) ?? 'unspecified';
  return HARNESS_LABELS[key] ?? key;
}

function classifyStructuredModel(raw) {
  if (typeof raw !== 'string') return {family: 'Unspecified', model: null};
  const orig = raw.trim();
  const s = orig.toLowerCase();
  if (!s || ['unspecified', 'unknown', 'none', 'ai', 'agent', 'llm'].includes(s)) {
    return {family: 'Unspecified', model: null};
  }
  if (s === 'human') return {family: 'Human', model: 'human'};
  const slug = s.replace(/\s+/g, '-').replace(/[^a-z0-9._-]/g, '').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!slug) return {family: 'Unspecified', model: null};
  if (/\b(?:claude|opus|sonnet|haiku|fable|mythos|anthropic)\b/i.test(orig)) {
    return {family: 'Claude', model: slug};
  }
  if (/\b(?:gpt[-_.\s]?\d|gpt\b|codex|openai|o[134](?:[-_.]mini|[-_.]pro)?)\b/i.test(orig)) {
    return {family: 'GPT / Codex', model: slug};
  }
  if (/\bgemini\b/i.test(orig)) return {family: 'Gemini', model: slug};
  if (/\bGLM(?:[-_.\s]?\d|\b)/.test(orig) || /\bglm[-_.\s]?\d/i.test(orig)) {
    return {family: 'GLM', model: slug};
  }
  if (/\bMiniMax\b/.test(orig) || /\bminimax[-_.\s]?m\d/i.test(orig)) {
    return {family: 'MiniMax', model: slug};
  }
  if (/\bqwen\b/i.test(orig)) return {family: 'Qwen', model: slug};
  if (/\bdeepseek\b/i.test(orig)) return {family: 'DeepSeek', model: slug};
  if (/\bgrok\b/i.test(orig)) return {family: 'Grok', model: slug};
  if (/\bmuse\b/i.test(orig)) return {family: 'Muse', model: slug};
  return {family: 'Other', model: slug};
}

function extractFromText(text, isTrailer = false) {
  if (typeof text !== 'string' || !text.trim()) {
    return {family: 'Unspecified', model: null, harness: null};
  }

  const candidates = [];
  const patterns = [
    [/\b(?:Claude\s+)?(Opus|Sonnet|Haiku|Fable|Mythos)[-\s]+(\d+(?:\.\d+)?)\b/gi, m => ({family: 'Claude', model: `claude-${m[1].toLowerCase()}-${m[2]}`})],
    [/\bClaude[-\s]+(Opus|Sonnet|Haiku|Fable|Mythos)\b/gi, m => ({family: 'Claude', model: `claude-${m[1].toLowerCase()}`})],
    [/\b(gpt[-_.\s]?\d+(?:\.\d+)?(?:[-_.\s]+(?:astra|sol|terra|codex|mini|nano|pro|turbo))?)\b/gi, m => ({family: 'GPT / Codex', model: m[1].toLowerCase().replace(/[\s_]+/g, '-')})],
    [/\b(o[134](?:[-_.]mini|[-_.]pro)?)\b/g, m => ({family: 'GPT / Codex', model: m[1].toLowerCase().replace(/[\s_]+/g, '-')})],
    [/\b(gemini[-_.\s]?\d+(?:\.\d+)?(?:[-_.\s]+[a-z0-9]+)?)\b/gi, m => ({family: 'Gemini', model: m[1].toLowerCase().replace(/[\s_]+/g, '-')})],
    [/\bGemini\b/gi, () => ({family: 'Gemini', model: 'gemini'})],
    // Avoid lowercase Lean identifier `GLm` by requiring uppercase `GLM` or versioned `glm-<digit>`.
    [/\b(GLM[-_.\s]?\d+(?:\.\d+)?(?:[-_.\s]+[a-z0-9]+)?)\b/gi, m => ({family: 'GLM', model: m[1].toLowerCase().replace(/[\s_]+/g, '-')})],
    [/\bGLM\b/g, () => ({family: 'GLM', model: 'glm'})],
    // Avoid mathematical lowercase "minimax" by requiring capitalized `MiniMax` or `MiniMax-M*`.
    [/\b(MiniMax[-_.\s]?M\d+(?:\.\d+)?(?:[-_.\s]+[a-z0-9]+)?)\b/gi, m => ({family: 'MiniMax', model: m[1].toLowerCase().replace(/[\s_]+/g, '-')})],
    [/\bMiniMax\b/g, () => ({family: 'MiniMax', model: 'minimax'})],
    [/\b(Qwen[\d.]*(?:-[A-Za-z0-9.-]+)?)\b/gi, m => ({family: 'Qwen', model: m[1].toLowerCase()})],
    [/\b(DeepSeek(?:-[A-Za-z0-9.-]+)?)\b/gi, m => ({family: 'DeepSeek', model: m[1].toLowerCase()})],
    [/\b(Grok(?:-\d+(?:\.\d+)?)?)\b/gi, m => ({family: 'Grok', model: m[1].toLowerCase()})],
    [/\bMuse\s+Spark\b/gi, () => ({family: 'Muse', model: 'muse-spark'})],
    [/\bMuse\b/g, () => ({family: 'Muse', model: 'muse'})],
    [/--engine\s+codex\b/gi, () => ({family: 'GPT / Codex', model: 'codex'})],
    [/\bOpenAI\s+Codex\b/gi, () => ({family: 'GPT / Codex', model: 'codex'})],
    [/\bCodex\b/g, () => ({family: 'GPT / Codex', model: 'codex'})],
    [/\bGPT\b/g, () => ({family: 'GPT / Codex', model: 'gpt'})],
    [/\bOpenAI\b/g, () => ({family: 'GPT / Codex', model: 'openai'})],
    [/\bClaude\b/gi, () => ({family: 'Claude', model: 'claude'})],
    [/\bAnthropic\b/gi, () => ({family: 'Claude', model: 'claude'})],
  ];

  for (const [re, build] of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const res = build(m);
      candidates.push({idx: m.index, family: res.family, model: res.model});
    }
  }

  candidates.sort((a, b) =>
    a.idx - b.idx || (GENERIC_MODELS.has(a.model) ? 1 : 0) - (GENERIC_MODELS.has(b.model) ? 1 : 0),
  );

  let family = 'Unspecified';
  let model = null;
  if (candidates.length) {
    const first = candidates[0];
    family = first.family;
    model = first.model;
    const specificInFamily = candidates.find(c => c.family === family && !GENERIC_MODELS.has(c.model));
    if (specificInFamily) model = specificInFamily.model;
  } else if (/\b(?:human[-_\s]?only|without\s+ai(?:\s+assistance)?|no\s+ai(?:\s+assistance)?)\b/i.test(text)) {
    family = 'Human';
    model = 'human';
  }

  let harness = null;
  if (!isTrailer) {
    if (/\bClaude\s+Code\b|\bClaudeCode\b/i.test(text)) harness = 'claude-code';
    else if (/\bOpenCode\b/i.test(text)) harness = 'opencode';
    else if (/\bHermes\b/i.test(text)) harness = 'hermes';
    else if (/\bOpenClaw\b/i.test(text)) harness = 'openclaw';
    else if (/\bCapy\b/.test(text)) harness = 'capy';
    else if (/\bAntigravity\b/i.test(text)) harness = 'antigravity';
    else if (/\bAider\b/i.test(text)) harness = 'aider';
    else if (/\bCursor\s+(?:IDE|agent|AI|editor|session)\b/.test(text)) harness = 'cursor';
    else if (/\bGenLayer\s+Portal\s+agent\b|\bPortal\s+agent\b/i.test(text)) harness = 'genlayer-portal';
    else if (/--engine\s+codex\b|\bOpenAI\s+Codex\b|\bCodex\b/.test(text)) harness = 'codex';
    else if (/\bGrok\s+Bot\b/i.test(text)) harness = 'grok-bot';
    else if (family === 'Human') harness = 'human';
  } else if (/capy-ai\[bot\]/i.test(text)) {
    harness = 'capy';
  }

  return {family, model, harness};
}

function parseTrailers(commitTrailers) {
  const list = Array.isArray(commitTrailers)
    ? commitTrailers
    : typeof commitTrailers === 'string'
      ? commitTrailers.split(/\r?\n/)
      : [];
  const coAuthors = [];
  for (const line of list) {
    if (typeof line !== 'string') continue;
    const m = /^\s*co-authored-by:\s*(.+)$/i.exec(line);
    if (m) coAuthors.push(m[1].trim());
  }
  return coAuthors.join('\n');
}

/**
 * Deterministically normalize attribution metadata from structured `attribution.agent` first,
 * then `attribution.contributions`, then commit `Co-Authored-By:` trailers. Never guesses on
 * generic strings such as "AI coding assistance".
 */
export function normalizeAgentAttribution({agent, contributions, commitTrailers} = {}) {
  const cRes = extractFromText(contributions, false);
  const trailerText = parseTrailers(commitTrailers);
  const tRes = extractFromText(trailerText, true);

  if (agent && typeof agent === 'object' && !Array.isArray(agent)) {
    const m = typeof agent.model === 'string' && agent.model.trim() ? classifyStructuredModel(agent.model) : null;
    const h = typeof agent.harness === 'string' && agent.harness.trim() ? normalizeHarnessId(agent.harness) : null;
    if (m && m.family !== 'Unspecified') {
      return {
        family: m.family,
        model: m.model,
        harness: h || cRes.harness || tRes.harness || null,
        source: 'structured',
      };
    }
    if (h) {
      if (cRes.family !== 'Unspecified') {
        return {family: cRes.family, model: cRes.model, harness: h, source: 'structured'};
      }
      if (tRes.family !== 'Unspecified') {
        return {family: tRes.family, model: tRes.model, harness: h, source: 'structured'};
      }
      return {
        family: h === 'human' ? 'Human' : 'Unspecified',
        model: h === 'human' ? 'human' : null,
        harness: h,
        source: 'structured',
      };
    }
  }

  const harness = cRes.harness || tRes.harness || null;
  if (cRes.family !== 'Unspecified') {
    let model = cRes.model;
    if (GENERIC_MODELS.has(model) && tRes.family === cRes.family && tRes.model && !GENERIC_MODELS.has(tRes.model)) {
      model = tRes.model;
    }
    return {family: cRes.family, model, harness, source: 'contributions'};
  }
  if (tRes.family !== 'Unspecified') {
    return {family: tRes.family, model: tRes.model, harness, source: 'trailer'};
  }
  if (harness) {
    return {family: 'Unspecified', model: null, harness, source: 'contributions'};
  }
  return {family: 'Unspecified', model: null, harness: null, source: 'none'};
}
