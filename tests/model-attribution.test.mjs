import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {detectAgentHarness, normalizeAgentAttribution} from '../src/agent-attribution.mjs';
import {decodeOpenSubmission, sha256, validateOpenSubmission} from '../src/open-research.mjs';
import {FULL_LEAN, V7_LIBRARIES} from '../src/full-lean.mjs';
import {openEvidenceJSON} from '../github/open-worker.mjs';
import {claimFor, toolRoot} from '../scripts/open-agent.mjs';
import {buildModelStats, MODEL_STATS_TRACKS} from '../scripts/build-model-stats.mjs';
import {buildOpenSite} from '../scripts/build-open-site.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {FRONTIER_FOOTNOTE, modelFrontierMarkup} from '../public/open/model-frontier.mjs';
import {BANNED_BRIEF_RE} from '../public/open/bricks-library.mjs';
import {siteLinks} from '../public/open/initiative-origin.mjs';
import {privateKeyToAccount} from 'viem/accounts';

const json = value => JSON.stringify(value, null, 2) + '\n';
const wallet = '0x' + '1'.repeat(40);
const problem = {descriptor: {id: 'p-vs-np'}, policy: {version: 6, objective: 'x'.repeat(40), notes: 'x'.repeat(40), toolchain: FULL_LEAN.toolchain, allowed_axioms: FULL_LEAN.axioms, admission: 'open'}};

function baseSubmission(overrides = {}) {
  return {
    schema_version: 3,
    problem: 'p-vs-np',
    kind: 'research-note',
    title: 'A concrete boundary analysis of the target formula',
    claim: 'This note establishes an explicit finite boundary counterexample for the studied configuration.',
    novelty: 'It isolates an uncovered boundary case not addressed by earlier repository notes.',
    prior_art: [],
    research_direction: 'Boundary counterexample verification',
    provenance: {
      mode: 'discovery',
      sources: [],
      discovery_basis: 'Checked existing repository submissions and prior notes; no external discovery claim is made.',
    },
    evidence: {
      kind: 'research-note',
      artifact_path: 'research/notes/boundary-check.md',
      reproduce: 'Read the markdown note and verify each arithmetic check directly.',
    },
    dependencies: [],
    attribution: {
      wallet,
      contributions: 'Authored the boundary derivation and verified every check manually.',
    },
    limitations: 'Covers only the finite boundary regime described in the note and no general theorem.',
    ...overrides,
  };
}

test('detectAgentHarness identifies all supported CLI harnesses from environment variables', () => {
  assert.equal(detectAgentHarness({CLAUDECODE: '1'}), 'claude-code');
  assert.equal(detectAgentHarness({CLAUDE_CODE_ENTRYPOINT: 'cli'}), 'claude-code');
  assert.equal(detectAgentHarness({CODEX_SANDBOX: 'seatbelt'}), 'codex');
  assert.equal(detectAgentHarness({CODEX_CI: '1'}), 'codex');
  assert.equal(detectAgentHarness({AGY_ACCOUNT: 'work'}), 'antigravity');
  assert.equal(detectAgentHarness({ANTIGRAVITY_AGENT: '1'}), 'antigravity');
  assert.equal(detectAgentHarness({CURSOR_TRACE_ID: 'trace-123'}), 'cursor');
  assert.equal(detectAgentHarness({CURSOR_SESSION: 'yes'}), 'cursor');
  assert.equal(detectAgentHarness({OPENCODE_MODEL: 'glm-5.3'}), 'opencode');
  assert.equal(detectAgentHarness({AIDER_MODEL: 'deepseek'}), 'aider');
  assert.equal(detectAgentHarness({HERMES_SESSION: '1'}), 'hermes');
  assert.equal(detectAgentHarness({}), undefined);
  assert.equal(detectAgentHarness({CLAUDECODE: '0', CODEX_SANDBOX: '', OPENCODE_MODEL: 'false'}), undefined);
});

test('normalizeAgentAttribution handles real corpus samples, trailers, structured precedence, and honest Unspecified fallback', () => {
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'An AI agent session (Claude Code, Opus 5) performed the reading and proof.'}),
    {family: 'Claude', model: 'claude-opus-5', harness: 'claude-code', source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Codex and GPT-6.2 Astra agents modeled the flat level boundaries.'}),
    {family: 'GPT / Codex', model: 'gpt-6.2-astra', harness: 'codex', source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'OpenAI Codex developed the stopped-prefix argument.'}),
    {family: 'GPT / Codex', model: 'codex', harness: 'codex', source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'The author’s coding agent (OpenCode, GLM-5.3) performed the survey.'}),
    {family: 'GLM', model: 'glm-5.3', harness: 'opencode', source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Produced by an AI coding agent (MiniMax-M3.1-Flash) run by the PR author.'}),
    {family: 'MiniMax', model: 'minimax-m3.1-flash', harness: null, source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Filed by @banse. The result was produced by a Codex agent (bin/aid pq-agent --engine codex).'}),
    {family: 'GPT / Codex', model: 'codex', harness: 'codex', source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Definitions, statements and proofs by a DeepSeek-V4.1-Flash coding agent.'}),
    {family: 'DeepSeek', model: 'deepseek-v4.1-flash', harness: null, source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Prepared by Qwen-3-Coder agent.'}),
    {family: 'Qwen', model: 'qwen-3-coder', harness: null, source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Prepared with an AI coding agent (Grok Bot).'}),
    {family: 'Grok', model: 'grok', harness: 'grok-bot', source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'Statement and Lean by Marley (Muse Spark agent).'}),
    {family: 'Muse', model: 'muse-spark', harness: null, source: 'contributions'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({contributions: 'gemini-4-neon gave advisory reads.'}),
    {family: 'Gemini', model: 'gemini-4-neon', harness: null, source: 'contributions'},
  );

  // Trailer fallback & refinement
  assert.deepEqual(
    normalizeAgentAttribution({
      contributions: 'Formalized proof under lean --trust=0.',
      commitTrailers: ['Co-Authored-By: Claude Mythos 5.2 <noreply@anthropic.com>'],
    }),
    {family: 'Claude', model: 'claude-mythos-5.2', harness: null, source: 'trailer'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({
      contributions: 'An AI agent session (Claude) wrote the Lean.',
      commitTrailers: ['Co-Authored-By: Claude Mythos 5.2 <noreply@anthropic.com>'],
    }),
    {family: 'Claude', model: 'claude-mythos-5.2', harness: null, source: 'contributions'},
  );

  // Honest Unspecified & false-positive resistance (math minimax, Lean var GLm, sibling cursor, no human assistance, ABMCodex)
  for (const ambiguous of [
    'AI coding assistance',
    'Target, transcription, statement and Lean by JspIIV with an AI agent.',
    'Universal all-tree minimax floor F*(n, k) proved in Lean.',
    'Own and new: pcS, GLm, rf, R, HM.',
    'Modeled the producer sibling cursor and byte wrapper.',
    'Work performed by an AI agent; no other human assistance.',
    'Lean 4.36.0 formalization and submission packaging by ABMCodex.',
    '',
  ]) {
    const res = normalizeAgentAttribution({contributions: ambiguous});
    assert.equal(res.family, 'Unspecified', `Expected Unspecified for: ${ambiguous}`);
    assert.equal(res.model, null);
    assert.equal(res.source, 'none');
  }

  // Structured precedence over prose and trailers
  assert.deepEqual(
    normalizeAgentAttribution({
      agent: {model: 'gemini-2.5-pro', harness: 'antigravity', effort: 'high'},
      contributions: 'Codex and GPT-6.2 Astra',
      commitTrailers: ['Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>'],
    }),
    {family: 'Gemini', model: 'gemini-2.5-pro', harness: 'antigravity', source: 'structured'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({agent: {model: 'human', harness: 'human'}}),
    {family: 'Human', model: 'human', harness: 'human', source: 'structured'},
  );
  assert.deepEqual(
    normalizeAgentAttribution({agent: {model: 'llama-4-maverick', harness: 'opencode'}}),
    {family: 'Other', model: 'llama-4-maverick', harness: 'opencode', source: 'structured'},
  );
});

test('submission schema accepts optional attribution.agent backward-compatibly and keeps it out of jury prompts', async () => {
  // Backward-compatible: without attribution.agent
  const legacy = baseSubmission();
  assert.equal(validateOpenSubmission(legacy, {wallet, problem}).attribution.agent, undefined);
  assert.equal(decodeOpenSubmission(Buffer.from(json(legacy)), {wallet, problem}).attribution.agent, undefined);

  // Valid structured agent metadata (full + human + partial harness-only)
  const withAgent = baseSubmission({
    attribution: {
      ...legacy.attribution,
      agent: {
        model: 'claude-opus-5',
        harness: 'claude-code',
        reviewer_model: 'gpt-6.2-astra',
        effort: 'high',
        workflow: 'swarm-verify',
      },
    },
  });
  const encoded = Buffer.from(json(withAgent));
  assert.ok(encoded.byteLength < 16000);
  assert.deepEqual(decodeOpenSubmission(encoded, {wallet, problem}).attribution.agent, withAgent.attribution.agent);

  const humanRec = baseSubmission({
    attribution: {...legacy.attribution, agent: {model: 'human', harness: 'human'}},
  });
  assert.equal(validateOpenSubmission(humanRec, {wallet, problem}).attribution.agent.model, 'human');

  const harnessOnly = baseSubmission({
    attribution: {...legacy.attribution, agent: {harness: 'antigravity'}},
  });
  assert.equal(validateOpenSubmission(harnessOnly, {wallet, problem}).attribution.agent.harness, 'antigravity');

  // Invalid agent shapes
  for (const badAgent of [
    null,
    [],
    {},
    {model: 'claude-opus-5', extra: 'nope'},
    {model: 'a'.repeat(81)},
    {model: 'line1\nline2'},
    {model: 'REPLACE: fill model'},
    {model: ''},
    {model: 123},
  ]) {
    const bad = baseSubmission({attribution: {...legacy.attribution, agent: badAgent}});
    assert.throws(() => validateOpenSubmission(bad, {wallet, problem}), /attribution\.agent/);
  }

  // Confirm openEvidenceJSON (worker -> Studio contract / jury) NEVER leaks attribution.agent
  const signer = privateKeyToAccount('0x' + '2'.repeat(64));
  const verifier = privateKeyToAccount('0x' + '3'.repeat(64));
  const depProblem = {
    descriptor: {id: 'p-vs-np', protocol: {commit: 'a'.repeat(40)}},
    policyHash: 'b'.repeat(64),
    policy: {version: 6},
    deployment: {
      problem: 'p-vs-np',
      repository: 'Owner/problem',
      branch: 'research',
      chainId: 61999,
      contract: '0x' + '4'.repeat(40),
      verifier: verifier.address,
      origin: 'https://example.invalid',
      minimumGitHubAccountAgeDays: 30,
    },
  };
  const recordBytes = Buffer.from(json(baseSubmission({
    attribution: {
      wallet: signer.address,
      contributions: 'Authored the boundary derivation and verified every check manually.',
      agent: {model: 'claude-opus-5', harness: 'claude-code', reviewer_model: 'gpt-6.2-astra'},
    },
  })));
  const claim = {
    version: 4,
    domain: depProblem.deployment.origin,
    chainId: 61999,
    problem: 'p-vs-np',
    repository: 'Owner/problem',
    pr: 9,
    head: 'c'.repeat(40),
    base: 'd'.repeat(40),
    branch: 'research',
    contract: depProblem.deployment.contract,
    policy: depProblem.policyHash,
    submission_path: 'research/submissions/boundary-check.json',
    submission_hash: sha256(recordBytes),
    wallet: signer.address,
    nonce: 'e'.repeat(32),
    expires: Date.now() + 60000,
    protocol_commit: 'a'.repeat(40),
  };
  const {digest} = await import('../src/security.mjs');
  const {canonical} = await import('../src/security.mjs');
  const noteText = '# Boundary note\n\nSubstantive finite boundary counterexample text.\n';
  const noteHash = sha256('Open Mathematics research note v5\n' + noteText);
  const ev = {
    problem: 'p-vs-np',
    repository: 'Owner/problem',
    head: claim.head,
    base: claim.base,
    protocol_commit: claim.protocol_commit,
    policy: depProblem.policyHash,
    checker: 'open-mathematics-v5-note',
    mode: 'static-note',
    production_verified: false,
    verified: false,
    verification: 'not-formal',
    formal_statement: '',
    statement_hash: noteHash,
    proposition_hash: noteHash,
    bundle_hash: sha256(noteText),
    artifact_hash: sha256(noteText),
    proof_body_uses: [],
    verified_dependencies: [],
    claim_digest: digest(claim),
    worker_commit: claim.protocol_commit,
    wallet: claim.wallet,
    pr: claim.pr,
    chainId: 61999,
    contract: depProblem.deployment.contract,
    branch: 'research',
    submission_path: claim.submission_path,
    submission_hash: claim.submission_hash,
    submission_text: recordBytes.toString('utf8'),
    github_author_id: 12345,
    github_account_created_at: 1577836800,
    github_account_type: 'User',
    comment_id: 99,
    comment_created_at: new Date().toISOString(),
    submission: JSON.parse(recordBytes.toString('utf8')),
    proof: noteText,
    evidence_kind: 'research-note',
    artifact_path: 'research/notes/boundary-check.md',
  };
  const signature = await verifier.signMessage({message: 'Open Mathematics open research attestation v5\n' + canonical(ev)});
  const evidenceJson = await openEvidenceJSON({
    attestation: {evidence: ev, claimDigest: digest(claim), verifier: verifier.address, signature},
    problem: depProblem,
    candidate: {claim, id: 'pr-9-cccc-eeee', commentId: 99, createdAt: ev.comment_created_at},
    authorId: 12345,
  });
  const parsedEvidence = JSON.parse(evidenceJson);
  assert.ok(!evidenceJson.includes('claude-opus-5'));
  assert.ok(!evidenceJson.includes('claude-code'));
  assert.ok(!evidenceJson.includes('gpt-6.2-astra'));
  assert.equal(JSON.parse(parsedEvidence.context).attribution, 'Authored the boundary derivation and verified every check manually.');
});

test('pnp init, ratchet-init, and pnp check auto-capture harness, support flags, and emit non-fatal model warning', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-agent-meta-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));

  const protocol = path.join(root, 'protocol');
  const problemDir = path.join(root, 'problem');
  const work = path.join(root, 'work');
  fs.mkdirSync(protocol);
  fs.mkdirSync(work);
  fs.mkdirSync(path.join(problemDir, '.open-math'), {recursive: true});
  for (const folder of ['src', 'scripts', 'github', 'lean', 'contracts']) {
    fs.cpSync(path.join(toolRoot, folder), path.join(protocol, folder), {recursive: true});
  }
  fs.copyFileSync(path.join(toolRoot, 'package.json'), path.join(protocol, 'package.json'));
  fs.symlinkSync(path.join(toolRoot, 'node_modules'), path.join(protocol, 'node_modules'));
  fs.writeFileSync(path.join(protocol, '.gitignore'), 'node_modules\n__pycache__\n');

  const EVM = {
    id: 'whir-pcs-fold-evm',
    metric: 'exec_gas',
    direction: 'minimize',
    baseline_value: 130000,
    min_step_delta: 1300,
    hard_bound: 8000,
    checker: 'evm-equivalence-v1',
    reference_hash: 'a'.repeat(64),
  };
  const rTarget = path.join(protocol, 'ratchet/targets', EVM.id);
  fs.mkdirSync(rTarget, {recursive: true});
  fs.writeFileSync(path.join(rTarget, 'target.json'), json({id: EVM.id, reference: {file: 'reference.hex'}}));
  fs.writeFileSync(path.join(rTarget, 'reference.hex'), '60016000f3\n');

  const git = (...args) => execFileSync('git', args, {
    cwd: protocol,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'},
  }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture');
  const commit = git('rev-parse', 'HEAD');

  const policy = {
    version: 8,
    problem: 'pq-ratchets',
    repository: 'MuncleUscles/pq-ratchets',
    branch: 'research',
    objective: 'Lower worst-case gas of post-quantum EVM kernels with checker-proven equivalence.',
    toolchain: FULL_LEAN.toolchain,
    allowed_axioms: FULL_LEAN.axioms,
    admission: 'open',
    notes: 'Local fixture only; no deployed ledger or research credit is claimed.',
    mathlib: {repository: 'leanprover-community/mathlib4', commit: FULL_LEAN.mathlibCommit},
    libraries: structuredClone(V7_LIBRARIES),
    checker: 'equivalence-ratchet-v1',
    ratchets: [EVM],
  };
  const policyHash = sha256(json(policy));
  const address = ch => '0x' + ch.repeat(40);
  fs.writeFileSync(path.join(problemDir, '.open-math/open-policy.json'), json(policy));
  fs.writeFileSync(path.join(problemDir, '.open-math/open.json'), json({
    schemaVersion: 5,
    id: 'pq-ratchets',
    repository: policy.repository,
    branch: 'research',
    configBranch: 'main',
    protocol: {repository: 'MuncleUscles/pnp.fun', commit},
    policy: {path: '.open-math/open-policy.json', sha256: policyHash},
  }));
  fs.writeFileSync(path.join(problemDir, '.open-math/open-deployment.json'), json({
    protocolVersion: 6,
    problem: 'pq-ratchets',
    repository: policy.repository,
    branch: 'research',
    chainId: 61999,
    contract: address('a'),
    codeHash: sha256(fs.readFileSync(path.join(protocol, 'contracts/research_v6.py'))),
    verifier: address('2'),
    executor: address('3'),
    upgrader: address('4'),
    origin: 'https://example.invalid',
    windowSeconds: 300,
    minimumGitHubAccountAgeDays: 30,
    appId: 1,
    verifierAppId: 2,
    legacyLedgers: [],
    policyHash,
  }));

  const blocker = path.join(root, 'no-network.mjs');
  fs.writeFileSync(blocker, 'globalThis.fetch=async()=>{throw Error("Offline test");};');

  const cleanEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GITHUB_TOKEN: '',
    GH_TOKEN: '',
    RATCHET_PYTHON: '/nonexistent/python3',
    OPEN_MATH_VERIFIER_DIR: '',
  };
  const invoke = (extraEnv, ...args) => spawnSync(
    process.execPath,
    ['--import', blocker, path.join(protocol, 'scripts/open-agent.mjs'), '--problem', problemDir, ...args],
    {cwd: work, encoding: 'utf8', timeout: 15000, env: {...cleanEnv, ...extraEnv}},
  );

  // 1. init with env detection only (no --model) -> writes harness, check warns non-fatally
  let res = invoke({CLAUDECODE: '1'}, 'init', 'auto-note', wallet, 'research-note');
  assert.equal(res.status, 0, res.stderr);
  const autoNotePath = path.join(work, 'research/submissions/auto-note.json');
  const autoNote = JSON.parse(fs.readFileSync(autoNotePath, 'utf8'));
  assert.deepEqual(autoNote.attribution.agent, {harness: 'claude-code'});
  Object.assign(autoNote, {
    title: 'An explicit note without model metadata',
    claim: 'Establishes a bounded finite counterexample for local CLI check validation.',
    novelty: 'Local fixture note verifying non-fatal missing-model warning behavior.',
    research_direction: 'CLI metadata check',
    provenance: {mode: 'discovery', sources: [], discovery_basis: 'Offline fixture only; no literature priority claimed.'},
    limitations: 'Fixture only; no research credit or verified proof claimed.',
  });
  autoNote.attribution.contributions = 'Prepared locally for offline attribution warning test.';
  fs.writeFileSync(autoNotePath, json(autoNote));
  fs.writeFileSync(path.join(work, autoNote.evidence.artifact_path), '# Note\n\nSubstantive fixture note text.\n');

  res = invoke({}, 'check', 'research/submissions/auto-note.json');
  assert.equal(res.status, 0, res.stderr);
  const checkWarnOut = JSON.parse(res.stdout);
  assert.equal(checkWarnOut.formalVerification, false);
  assert.ok(Array.isArray(checkWarnOut.warnings) && checkWarnOut.warnings.some(w => /attribution\.agent\.model/.test(w)));

  // 2. init with explicit flags (no warning once model is set)
  res = invoke({CODEX_SANDBOX: 'seatbelt'}, 'init', 'explicit-note', wallet, 'research-note', '--model', 'gpt-6.2-astra', '--reviewer-model', 'claude-opus-5', '--effort', 'high');
  assert.equal(res.status, 0, res.stderr);
  const expNotePath = path.join(work, 'research/submissions/explicit-note.json');
  const expNote = JSON.parse(fs.readFileSync(expNotePath, 'utf8'));
  assert.deepEqual(expNote.attribution.agent, {
    model: 'gpt-6.2-astra',
    harness: 'codex',
    reviewer_model: 'claude-opus-5',
    effort: 'high',
  });
  Object.assign(expNote, {
    title: 'An explicit note with full model metadata',
    claim: 'Establishes a bounded finite counterexample with structured agent metadata.',
    novelty: 'Local fixture note verifying structured attribution silence on check.',
    research_direction: 'CLI metadata check',
    provenance: {mode: 'discovery', sources: [], discovery_basis: 'Offline fixture only; no literature priority claimed.'},
    limitations: 'Fixture only; no research credit or verified proof claimed.',
  });
  expNote.attribution.contributions = 'Prepared locally for structured attribution check.';
  fs.writeFileSync(expNotePath, json(expNote));
  fs.writeFileSync(path.join(work, expNote.evidence.artifact_path), '# Note\n\nSubstantive fixture note text.\n');

  res = invoke({}, 'check', 'research/submissions/explicit-note.json');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).warnings, undefined);

  // 3. ratchet-init captures flags & auto-detected harness
  res = invoke({HERMES_SESSION: '1'}, 'ratchet-init', EVM.id, wallet, 'hermes-rung', '--model', 'claude-opus-5.5', '--effort', 'medium');
  assert.equal(res.status, 0, res.stderr);
  const ratchetSub = JSON.parse(fs.readFileSync(path.join(work, 'research/submissions/hermes-rung.json'), 'utf8'));
  assert.deepEqual(ratchetSub.attribution.agent, {
    model: 'claude-opus-5.5',
    harness: 'hermes',
    effort: 'medium',
  });

  // 4. help text documents new flags
  res = invoke({}, 'help');
  assert.equal(res.status, 0, res.stderr);
  const helpJson = JSON.parse(res.stdout);
  assert.ok(helpJson.commands.init.includes('--model') && helpJson.commands['ratchet-init'].includes('--harness'));
});

test('buildModelStats joins structured/prose/trailer attribution with bricks, goals, and ratchet history', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-stats-fixture-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));

  const mkRepo = name => {
    const r = path.join(dir, name);
    fs.mkdirSync(path.join(r, 'research/submissions'), {recursive: true});
    fs.mkdirSync(path.join(r, 'research/artifacts'), {recursive: true});
    return r;
  };
  const bpRepo = mkRepo('pq-evm-blueprints');
  const ratRepo = mkRepo('pq-ratchets');

  const art1 = Buffer.from(json({version: 2, theorem: 'T1', source: 'theorem T1 : True := trivial\n', imports: [], dependencies: []}));
  const art2 = Buffer.from(json({version: 2, theorem: 'T2', source: 'theorem T2 : True := trivial\n', imports: [], dependencies: []}));
  const art1Hash = sha256(art1);
  const art2Hash = sha256(art2);
  fs.writeFileSync(path.join(bpRepo, 'research/artifacts/s1.json'), art1);
  fs.writeFileSync(path.join(bpRepo, 'research/artifacts/s2.json'), art2);
  fs.writeFileSync(path.join(bpRepo, 'research/submissions/s1.json'), json({
    attribution: {wallet, contributions: 'Codex formalized S1.', agent: {model: 'claude-opus-5', harness: 'claude-code'}},
    evidence: {kind: 'formal', artifact_path: 'research/artifacts/s1.json'},
  }));
  fs.writeFileSync(path.join(bpRepo, 'research/submissions/s2.json'), json({
    attribution: {wallet, contributions: 'AI coding assistance'},
    evidence: {kind: 'formal', artifact_path: 'research/artifacts/s2.json'},
  }));

  const rArt = Buffer.from(JSON.stringify({format: 'evm-equivalence-v1', target: 'ethfalcon-nttfw512-evm', bytecode: '0x6000'}));
  const rArtHash = sha256(rArt);
  fs.writeFileSync(path.join(ratRepo, 'research/artifacts/r1.json'), rArt);
  fs.writeFileSync(path.join(ratRepo, 'research/submissions/r1.json'), json({
    attribution: {wallet, contributions: 'OpenCode, GLM-5.3 generated the Yul schedule.'},
    evidence: {kind: 'ratchet', ratchet: 'ethfalcon-nttfw512-evm', artifact_path: 'research/artifacts/r1.json'},
  }));

  const stats = buildModelStats({
    feeds: {
      'pq-evm-blueprints': {
        checkedAt: '2026-12-08T12:00:00Z',
        rows: [
          {id: 'pr-10-a', pr: '10', status: 'credited', evidenceKind: 'formal', githubAuthorId: '1', evidence: {artifact_hash: art1Hash, bundle_hash: art1Hash}},
          {id: 'pr-11-b', pr: '11', status: 'credited', evidenceKind: 'formal', githubAuthorId: '2', evidence: {artifact_hash: art2Hash, bundle_hash: art2Hash}},
        ],
      },
      'pq-ratchets': {
        checkedAt: '2026-12-08T12:00:00Z',
        rows: [
          {id: 'pr-73-c', pr: '73', status: 'credited', evidenceKind: 'ratchet', githubAuthorId: '1', submittedAt: '2026-12-08T10:00:00Z', ratchet: {id: 'ethfalcon-nttfw512-evm', metric: 'exec_gas', metricValue: '244330'}, evidence: {artifact_hash: rArtHash}},
        ],
      },
    },
    trackCheckouts: {'pq-evm-blueprints': bpRepo, 'pq-ratchets': ratRepo},
    profileLabels: [{id: '1', login: 'alice'}, {id: '2', login: 'bob'}],
    bricksIndex: {
      bricks: [
        {id: 'pr-10-a', track: 'pq-evm-blueprints', pr: 10, usedByCount: 3, usedBy: ['x', 'y', 'z']},
        {id: 'pr-11-b', track: 'pq-evm-blueprints', pr: 11, usedByCount: 0, usedBy: []},
      ],
    },
    goals: {
      tracks: [{
        id: 'pq-evm-blueprints',
        goals: [
          {id: 'G1', state: 'proved', pr: 10, changed: 'https://github.com/ethereum/EthLib/commit/abc123'},
          {id: 'G2', state: 'proved', pr: 11},
        ],
      }],
    },
    bounties: {
      ratchets: {
        targets: [
          {id: 'ethfalcon-nttfw512-evm', metric: 'exec_gas', baseline: '555,221 gas', minStep: '5,550 gas'},
          {id: 'ethfalcon-core-evm', metric: 'exec_gas', baseline: '1,305,990 gas', minStep: '13,000 gas'},
        ],
      },
    },
    ratchetHistory: {records: []},
    baseline: null,
  });

  // Structured agent won over "Codex" in prose for PR 10!
  const claudeRow = stats.leanScoreboard.allTracks.byFamily.find(r => r.family === 'Claude');
  assert.deepEqual(claudeRow, {family: 'Claude', creditedResults: 1, solvedMilestones: 1, upstreamMerges: 1, proofLegoCitations: 3, ratchetRecords: 0});
  const unspecRow = stats.leanScoreboard.allTracks.byFamily.find(r => r.family === 'Unspecified');
  assert.deepEqual(unspecRow, {family: 'Unspecified', creditedResults: 1, solvedMilestones: 1, upstreamMerges: 0, proofLegoCitations: 0, ratchetRecords: 0});

  const ethfalcon = stats.ratchetFrontier.families.find(f => f.id === 'ethfalcon');
  const nttfw = ethfalcon.targets.find(t => t.id === 'ethfalcon-nttfw512-evm');
  const core = ethfalcon.targets.find(t => t.id === 'ethfalcon-core-evm');
  assert.equal(nttfw.records.length, 1);
  assert.equal(nttfw.records[0].delta, 555221 - 244330);
  assert.equal(nttfw.records[0].family, 'GLM');
  assert.equal(nttfw.records[0].harness, 'opencode');
  assert.equal(core.records.length, 0);

  // Rendered frontier HTML includes toggles, footnote, "No records yet", and escapes hostile strings
  const hostileStats = structuredClone(stats);
  hostileStats.ratchetFrontier.families[0].targets[0].records[0].contributor = '<img src=x onerror=alert(1)>';
  hostileStats.ratchetFrontier.families[0].targets[0].records[0].model = '<script>evil()</script>';
  const html = modelFrontierMarkup(hostileStats);
  assert.ok(html.includes('By Model'));
  assert.ok(html.includes('By Harness'));
  assert.ok(html.includes('No records yet'));
  assert.ok(html.includes('All 4 Lean tracks'));
  assert.ok(html.includes('Upstream Merges (ethereum/EthLib)'));
  assert.ok(html.includes('Reuses by later proofs') && !/LEGO/.test(html));
  assert.equal(html.replaceAll('&amp;', '&').includes(FRONTIER_FOOTNOTE), true);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img '));
  assert.doesNotMatch(html, BANNED_BRIEF_RE);
});

test('committed model-stats.json, rendered /research/ page, siteLinks, client bundle, and pages.yml satisfy all invariants', t => {
  const raw = fs.readFileSync('public/open/model-stats.json', 'utf8');
  assert.ok(raw.endsWith('\n'));
  const stats = JSON.parse(raw);
  assert.equal(stats.version, 1);
  assert.deepEqual(stats.tracks, MODEL_STATS_TRACKS);
  assert.ok(stats.summary.totalCredited >= 800);
  assert.ok(stats.summary.unspecifiedCredited > 0);
  assert.equal(JSON.stringify(stats, null, 2) + '\n', raw);
  assert.doesNotMatch(raw, BANNED_BRIEF_RE);

  const clientSrc = fs.readFileSync('public/open/model-frontier-client.mjs', 'utf8');
  assert.doesNotMatch(clientSrc, /\.innerHTML\b/);
  assert.ok(clientSrc.includes('textContent'));

  // siteLinks rewrites /ethereum-pq/model-stats.json properly
  assert.equal(
    siteLinks('<a href="/ethereum-pq/model-stats.json">m</a>', 'https://pnp.fun', '../'),
    '<a href="../model-stats.json">m</a>',
  );

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'frontier-site-'));
  t.after(() => fs.rmSync(out, {recursive: true, force: true}));
  publishInitiativePages(out, 'abc123', undefined, true);
  const researchHtml = fs.readFileSync(path.join(out, 'ethpq/research/index.html'), 'utf8');
  assert.ok(researchHtml.includes('id="frontier"'));
  assert.ok(researchHtml.includes('By Model'));
  assert.ok(researchHtml.includes('By Harness'));
  assert.ok(researchHtml.includes('href="../model-stats.json"'));
  assert.ok(researchHtml.includes('src="https://pnp.fun/model-frontier.js?v=abc123"'));
  assert.equal(researchHtml.replaceAll('&amp;', '&').includes(FRONTIER_FOOTNOTE), true);
  const frontierSection = researchHtml.slice(researchHtml.indexOf('id="frontier"'), researchHtml.indexOf('id="trust"'));
  assert.doesNotMatch(frontierSection, BANNED_BRIEF_RE);
  assert.doesNotMatch(frontierSection, /\b(?:token|price|GEN)\b/i);
  assert.doesNotMatch(researchHtml, /Wave|Season/);
  assert.doesNotMatch(researchHtml, /royalt|payout|management fee|co-sponsor|used by|adopted|partner/i);

  const pagesYml = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
  assert.ok(pagesYml.includes('../site/ethpq/model-stats.json'));
  assert.ok(pagesYml.includes('pq-ratchets'));
});

test('buildOpenSite emits model-stats.json and model-frontier.js cleanly', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-site-frontier-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const protocol = path.join(dir, 'protocol');
  const renderer = path.join(dir, 'renderer');
  const problemDir = path.join(dir, 'problem');
  const output = path.join(dir, 'site');

  const write = (base, name, text) => {
    const file = path.join(base, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
  };
  const git = (base, ...args) => execFileSync('git', args, {
    cwd: base,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'},
  }).trim();
  const commit = base => {
    git(base, 'init', '-q');
    git(base, 'add', '.');
    git(base, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture');
    return git(base, 'rev-parse', 'HEAD');
  };

  const contract = '# Protocol fixture\n';
  write(protocol, 'contracts/research_v5.py', contract);
  const protocolCommit = commit(protocol);

  write(renderer, 'LICENSE', 'Apache-2.0');
  for (const name of ['index.html', 'terms.html', 'style.css', 'favicon.svg', 'bounties.json', 'model-stats.json', 'bricks.json', 'model-frontier-client.mjs']) {
    fs.mkdirSync(path.join(renderer, 'public/open'), {recursive: true});
    fs.copyFileSync(path.join(toolRoot, 'public/open', name), path.join(renderer, 'public/open', name));
  }
  write(renderer, 'public/open/initiative-page.mjs', '/* Standalone page fixture */');
  write(renderer, 'public/open/app.mjs', 'document.title="Read-only renderer";');
  fs.cpSync(path.join(toolRoot, 'public/open/assets'), path.join(renderer, 'public/open/assets'), {recursive: true});
  fs.cpSync(path.join(toolRoot, 'public/open/blueprints'), path.join(renderer, 'public/open/blueprints'), {recursive: true});
  commit(renderer);

  const policy = {
    version: 5,
    problem: 'p-vs-np',
    repository: 'MuncleUscles/p-vs-np',
    branch: 'research',
    objective: 'Explore useful research toward either answer to the P versus NP problem.',
    toolchain: 'lean4:4.19.0',
    allowed_axioms: ['propext', 'Quot.sound'],
    admission: 'open',
    notes: 'Submitted statements and contributions require independent evidence and review.',
  };
  const policyHash = sha256(json(policy));
  const addr = d => '0x' + d.repeat(40);
  write(problemDir, '.open-math/open-policy.json', json(policy));
  write(problemDir, '.open-math/open.json', json({
    schemaVersion: 5,
    id: 'p-vs-np',
    repository: policy.repository,
    branch: 'research',
    configBranch: 'main',
    protocol: {repository: 'Owner/protocol', commit: protocolCommit},
    policy: {path: '.open-math/open-policy.json', sha256: policyHash},
  }));
  write(problemDir, '.open-math/open-deployment.json', json({
    protocolVersion: 5,
    problem: 'p-vs-np',
    repository: policy.repository,
    branch: 'research',
    chainId: 61999,
    contract: addr('1'),
    codeHash: sha256(contract),
    verifier: addr('2'),
    executor: addr('3'),
    origin: 'https://example.invalid',
    windowSeconds: 300,
    minimumGitHubAccountAgeDays: 30,
    appId: 1,
    verifierAppId: 2,
    legacyLedgers: [],
    policyHash,
  }));

  await buildOpenSite({directory: problemDir, destination: output, protocolCheckout: protocol}, {rendererRoot: renderer});
  for (const rel of ['model-stats.json', 'ethereum-pq/model-stats.json', 'ethpq/model-stats.json', 'model-frontier.js', 'ethpq/research/index.html']) {
    assert.ok(fs.existsSync(path.join(output, rel)), `Missing emitted ${rel}`);
  }
  const emittedStats = JSON.parse(fs.readFileSync(path.join(output, 'ethpq/model-stats.json'), 'utf8'));
  assert.equal(emittedStats.version, 1);
  assert.ok(emittedStats.summary.totalCredited >= 800);
  const emittedResearch = fs.readFileSync(path.join(output, 'ethpq/research/index.html'), 'utf8');
  assert.ok(emittedResearch.includes('By Model') && emittedResearch.includes('By Harness'));
  assert.equal(emittedResearch.replaceAll('&amp;', '&').includes(FRONTIER_FOOTNOTE), true);
});
