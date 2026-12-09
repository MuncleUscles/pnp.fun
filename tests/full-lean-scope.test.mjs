import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const classifier = path.resolve('github/full-lean-needed.sh');
const needed = paths => execFileSync('bash', [classifier], {input: paths.join('\n')}).toString().trim();
const workflow = fs.readFileSync('.github/workflows/full-lean.yml', 'utf8');

test('site, script and documentation changes do not need the Lean jobs', () => {
  assert.equal(needed(['public/open/index.html', 'public/open/research-goals.json', 'scripts/initiative-pages.mjs',
    'tests/research-figures.test.mjs', 'github/open-worker.mjs', 'AGENTS.md', '.github/workflows/pages.yml']), 'false');
});

test('ratchet-only implementation and test changes do not need the Lean jobs', () => {
  assert.equal(needed(['ratchet/bv2int.py', 'tests/test_bv2int_lazy_packed.py']), 'false');
  assert.equal(needed(['ratchet/evm_miter.py', 'tests/test_ratchet_miters.py', 'tests/fuzz_bv2int.py']), 'false');
});

test('anything the verifier is built or tested from needs them, and so does anything unrecognized', () => {
  for (const changed of ['lean/full_lean/bundle.py', 'lean/Trusted.lean', 'lean/policy.json', 'scripts/verify_full_lean.py',
    'tests/test_full_lean.py', 'tests/fixtures/full-lean/a-legacy.json', 'github/FullLean.Dockerfile', 'github/FullLeanV7.Dockerfile',
    'github/build-full-lean.sh', 'github/full-lean-needed.sh', '.github/workflows/full-lean.yml',
    '.github/workflows/publish-full-lean-v7.yml', 'package.json', 'contracts/research_v5.py', 'Makefile',
    '"public/odd\\nname.mjs"'])
    assert.equal(needed(['public/open/index.html', changed]), 'true', changed);
  assert.equal(needed([]), 'true');
  assert.equal(needed(['']), 'true');
});

test('both Lean jobs decide first and gate every heavy step on the decision', () => {
  assert.equal(workflow.match(/fetch-depth: 2/g)?.length, 2);
  assert.equal(workflow.match(/id: scope/g)?.length, 2);
  const heavy = [...workflow.matchAll(/ {6}- name: (.+)\n((?: {8}.+\n)+)/g)].filter(([, , body]) => /build-full-lean|test_full_lean/.test(body));
  assert.equal(heavy.length, 4);
  for (const [, name, body] of heavy) assert.match(body, /^ {8}if: steps\.scope\.outputs\.needed != 'false'\n/, name);
  // The jobs still start on every pull request, so the required checks always report.
  assert.match(workflow, /^on:\n  pull_request:\n  workflow_dispatch:\n/m);
  assert.doesNotMatch(workflow, /paths:|paths-ignore:/);
});

test('the decision step runs the jobs unless a merged pull request touches only unrelated files', () => {
  const step = /id: scope\n {8}run: \|\n((?: {10}.*\n)+)/.exec(workflow)[1].replace(/^ {10}/gm, '');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-scope-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {cwd: repo});
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), {recursive: true}); fs.writeFileSync(path.join(repo, file), text); };
  const decide = event => {
    const out = path.join(repo, '.out'), summary = path.join(repo, '.summary');
    fs.writeFileSync(out, ''); fs.writeFileSync(summary, '');
    execFileSync('bash', ['-e', '-c', step], {cwd: repo, env: {...process.env, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary}});
    return fs.readFileSync(out, 'utf8').trim();
  };
  try {
    git('init', '-q', '-b', 'main');
    write('github/full-lean-needed.sh', fs.readFileSync(classifier, 'utf8'));
    write('lean/check.py', 'a = 1\n'); write('public/index.html', 'one\n');
    git('add', '-A'); git('commit', '-q', '-m', 'base');
    const merged = (branch, file, text) => {
      git('switch', '-q', '-c', branch, 'main'); write(file, text); git('add', '-A'); git('commit', '-q', '-m', branch);
      git('switch', '-q', '--detach', 'main'); git('merge', '-q', '--no-ff', '-m', 'merge', branch);
    };
    merged('site', 'public/index.html', 'two\n');
    assert.equal(decide('pull_request'), 'needed=false');
    assert.equal(decide('workflow_dispatch'), 'needed=true');
    merged('verifier', 'lean/check.py', 'a = 2\n');
    assert.equal(decide('pull_request'), 'needed=true');
    // A rename out of lean/ still counts as a change to lean/.
    git('switch', '-q', '-c', 'moved', 'main'); git('mv', 'lean/check.py', 'public/check.py'); git('commit', '-q', '-m', 'moved');
    git('switch', '-q', '--detach', 'main'); git('merge', '-q', '--no-ff', '-m', 'merge', 'moved');
    assert.equal(decide('pull_request'), 'needed=true');
    // Not a merge commit: nothing to compare, so the jobs run.
    git('switch', '-q', '--detach', 'site');
    assert.equal(decide('pull_request'), 'needed=true');
  } finally { fs.rmSync(repo, {recursive: true, force: true}); }
});
