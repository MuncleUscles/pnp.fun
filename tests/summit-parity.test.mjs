import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {
  MILESTONE_BONUS_MAX,
  MILESTONE_BONUS_MIN,
  MILESTONE_LIMIT,
  MILESTONE_RESERVE_BPS_MAX,
} from '../src/open-policy-v7.mjs';
import {
  DISALLOWED_SUMMIT_IDS,
  REQUIRED_SUMMIT_IDS,
  SUMMIT_MAX_TOTAL_BONUS,
  SUMMIT_TEXT_HYGIENE_RE,
  validateSummitRegistry,
} from '../src/summits.mjs';
import {BANNED_BRIEF_RE} from '../public/open/bricks-library.mjs';
import {buildOpenSite} from '../scripts/build-open-site.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {sha256} from '../src/open-research.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const readJson = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const summits = readJson('public/open/summits.json');
const milestonesSnapshot = readJson('public/open/milestones.json');
const walletTracks = readJson('public/open/wallet-tracks.json');
const bricks = readJson('public/open/bricks.json');
const ethereumPq = readJson('public/open/ethereum-pq.json');
const bounties = readJson('public/open/bounties.json');

function offlinePolicyMilestones() {
  const byTrack = {};
  for (const [trackId, info] of Object.entries(milestonesSnapshot.tracks)) {
    byTrack[trackId] = Array.isArray(info.milestones) ? [...info.milestones] : [];
  }
  // If local track checkouts exist offline inside the workspace, prefer/validate their policy files directly.
  for (const base of [path.join(ROOT, 'track-configs'), path.join(ROOT, 'research-tracks')]) {
    if (!fs.existsSync(base)) continue;
    for (const trackId of Object.keys(byTrack)) {
      const policyPath = path.join(base, trackId, '.open-math/open-policy.json');
      if (fs.existsSync(policyPath)) {
        const parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
        byTrack[trackId] = Array.isArray(parsed.milestones) ? parsed.milestones : [];
      }
    }
  }
  return byTrack;
}

function offlineRatchetsByTrack() {
  const pqTrack = ethereumPq.find(t => t.id === 'pq-ratchets');
  const pqRatchetIds = new Set([
    ...(pqTrack?.ratchets ?? []).map(r => r.id),
    ...(bounties?.ratchets?.targets ?? []).map(t => t.id),
  ]);
  return {'pq-ratchets': pqRatchetIds};
}

test('public/open/summits.json enforces Option 1 parity rules (a)-(g) against offline track policy data', t => {
  const policyMilestonesByTrack = offlinePolicyMilestones();
  const ratchetsByTrack = offlineRatchetsByTrack();

  // Cross-check offline milestones.json against wallet-tracks.json and bricks.json openMilestones.
  for (const [trackId, deployment] of Object.entries(walletTracks)) {
    if (milestonesSnapshot.tracks[trackId]) {
      assert.equal(milestonesSnapshot.tracks[trackId].policy, deployment.policy, trackId);
    }
  }
  for (const openMs of bricks.openMilestones ?? []) {
    const list = policyMilestonesByTrack[openMs.track] ?? [];
    const match = list.find(m => m.id === openMs.id);
    assert.ok(match, `bricks.json openMilestone ${openMs.track}:${openMs.id} missing from milestones.json`);
    assert.equal(match.bonus_points, openMs.bonusPoints, openMs.id);
    assert.equal(match.reserve_bps, openMs.reserveBps, openMs.id);
  }

  const result = validateSummitRegistry(summits, {policyMilestonesByTrack, ratchetsByTrack});
  assert.equal(result.valid, true);
  assert.deepEqual(result.summaries.map(s => s.id), REQUIRED_SUMMIT_IDS);

  // Soft 6,000-point rung recommendation surfaces as a diagnostic warning without failing the build.
  for (const warning of result.warnings) {
    t.diagnostic(warning.message);
  }
  assert.ok(result.warnings.some(w => w.summitId === 'S2' && w.code === 'rung-total-exceeds-target'));

  // Check explicit draft mappings and retired milestone exclusion.
  const s1 = summits.summits.find(s => s.id === 'S1');
  const s14 = s1.rungs.find(r => r.id === 'S1.4');
  assert.equal(s14.milestoneId, 'ethlib-eip8141-contract-proof-frame-isolation');
  assert.equal(s14.state, 'enrolled');
  assert.equal(s14.bonus_points, 2500);

  const s2 = summits.summits.find(s => s.id === 'S2');
  const s2Summary = result.summaries.find(s => s.id === 'S2');
  const s2Retired = s2.rungs.find(r => r.id === 'S2.2e');
  assert.equal(s2Retired.retired, true);
  assert.equal(s2Retired.bonus_points, 3000);
  // Including the retired 3,000-pt milestone would exceed 12,000; excluding it keeps total <= 12,000.
  assert.equal(s2Summary.totalBonus, 12000);
  assert.ok(s2Summary.totalBonus + s2Retired.bonus_points > SUMMIT_MAX_TOTAL_BONUS);

  // Verify T3 and T4 stay in boundsAndRecords (pq-ratchets / keccak-proving / post-quantum-signatures), not pq-theory.
  for (const id of DISALLOWED_SUMMIT_IDS) {
    assert.equal(summits.summits.some(s => s.id === id), false, id);
    const item = summits.boundsAndRecords.items.find(b => b.id === id);
    assert.ok(item, `boundsAndRecords missing ${id}`);
    assert.equal(item.tracks.includes('pq-theory'), false, `${id} must not point at pq-theory`);
  }
});

test('validateSummitRegistry rejects hard parity violations while keeping <= 12,000 valid after rung retirement', () => {
  const policyMilestonesByTrack = offlinePolicyMilestones();

  // Retiring a rung lowers sum below 12,000 and stays valid (check is <= 12,000, not == 12,000).
  const retiredValid = structuredClone(summits);
  const s1 = retiredValid.summits.find(s => s.id === 'S1');
  s1.rungs.find(r => r.id === 'S1.4').retired = true;
  const res = validateSummitRegistry(retiredValid, {policyMilestonesByTrack});
  assert.equal(res.summaries.find(s => s.id === 'S1').totalBonus, 9500);

  // (a) Sum over non-retired milestones > 12,000 fails.
  const overCap = structuredClone(summits);
  overCap.summits.find(s => s.id === 'T1').rungs[1].bonus_points = 1000;
  assert.throws(() => validateSummitRegistry(overCap, {policyMilestonesByTrack}), /exceeds 12000/);

  // (b) Out-of-bounds bonus_points or reserve_bps fails.
  for (const badBonus of [MILESTONE_BONUS_MIN - 1, MILESTONE_BONUS_MAX + 1, 0, -100, 100.5]) {
    const copy = structuredClone(summits);
    copy.summits.find(s => s.id === 'T5').rungs[0].bonus_points = badBonus;
    assert.throws(() => validateSummitRegistry(copy, {policyMilestonesByTrack}), /bonus_points/);
  }
  for (const badBps of [-1, MILESTONE_RESERVE_BPS_MAX + 1, 500.5]) {
    const copy = structuredClone(summits);
    copy.summits.find(s => s.id === 'T5').rungs[0].reserve_bps = badBps;
    assert.throws(() => validateSummitRegistry(copy, {policyMilestonesByTrack}), /reserve_bps/);
  }

  // (c) Cross-track milestone on a single summit fails.
  const crossTrack = structuredClone(summits);
  crossTrack.summits.find(s => s.id === 'S1').rungs[1].track = 'keccak-proving';
  assert.throws(() => validateSummitRegistry(crossTrack, {policyMilestonesByTrack}), /single track/);

  // (d) Summit milestone bonus not strictly largest fails.
  const notLargest = structuredClone(summits);
  const t5 = notLargest.summits.find(s => s.id === 'T5');
  t5.rungs[0].bonus_points = 6000;
  t5.rungs[1].bonus_points = 100;
  t5.rungs[2].bonus_points = 100;
  t5.rungs[3].bonus_points = 100;
  t5.summitMilestone.bonus_points = 5700;
  assert.throws(() => validateSummitRegistry(notLargest, {policyMilestonesByTrack}), /strictly largest/);

  // (e) Unknown or wrong-track enrolled milestoneId fails offline lookup.
  const unknownId = structuredClone(summits);
  unknownId.summits.find(s => s.id === 'S1').rungs[1].milestoneId = 'nonexistent-milestone-id';
  unknownId.summits.find(s => s.id === 'S1').rungs[1].state = 'enrolled';
  assert.throws(() => validateSummitRegistry(unknownId, {policyMilestonesByTrack}), /not found on track/);

  const wrongTrackId = structuredClone(summits);
  const wrongRung = wrongTrackId.summits.find(s => s.id === 'S1').rungs[1];
  wrongRung.milestoneId = 'lv-xmss-correctness';
  wrongRung.bonus_points = 2500;
  wrongRung.state = 'done';
  assert.throws(() => validateSummitRegistry(wrongTrackId, {policyMilestonesByTrack}), /not found on track pq-evm-blueprints/);

  // (f) Exceeding MILESTONE_LIMIT (64) per track fails.
  const tooMany = {
    ...policyMilestonesByTrack,
    'pq-theory': Array.from({length: MILESTONE_LIMIT + 1}, (_, i) => ({id: `m-${i}`, bonus_points: 100, reserve_bps: 0})),
  };
  assert.throws(() => validateSummitRegistry(summits, {policyMilestonesByTrack: tooMany}), /MILESTONE_LIMIT/);

  // (g) Banned words or token/price/GEN wording fail.
  for (const forbidden of ['Wave 4', 'Season 2', 'royalty split', 'used by wallets', 'adopted everywhere', 'partner program', 'new token', 'token price', 'earn GEN']) {
    const dirty = structuredClone(summits);
    dirty.summits[0].note = `${dirty.summits[0].note} (${forbidden})`;
    assert.throws(() => validateSummitRegistry(dirty, {policyMilestonesByTrack}), /banned or token\/price/);
  }
});

test('live pq-theory track with a1-qrom-collision-bound-capped integrates cleanly into site build, pages, and workflow', async t => {
  assert.equal(Object.hasOwn(walletTracks, 'pq-theory'), true);
  assert.equal(summits.tracks['pq-theory'].status, 'live');
  assert.equal(summits.tracks['pq-theory'].deployed, true);
  assert.equal(milestonesSnapshot.tracks['pq-theory'].deployed, true);
  const t1 = summits.summits.find(s => s.id === 'T1');
  assert.equal(t1.status, 'active');
  assert.equal(t1.rungs[0].milestoneId, 'a1-qrom-collision-bound-capped');
  assert.equal(t1.rungs[0].state, 'enrolled');
  assert.equal(t1.rungs[0].bonus_points, 1500);

  // Text hygiene across summits.json, milestones.json, docs/SUMMITS.md, and docs/FULL-LEAN.md.
  for (const rel of ['public/open/summits.json', 'public/open/milestones.json', 'docs/SUMMITS.md', 'docs/FULL-LEAN.md']) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(raw, BANNED_BRIEF_RE, rel);
    assert.doesNotMatch(raw, SUMMIT_TEXT_HYGIENE_RE, rel);
  }
  const summitsDoc = fs.readFileSync(path.join(ROOT, 'docs/SUMMITS.md'), 'utf8');
  for (const needle of ['12,000', 'retire_milestone', 'pop', 'open PRs', 'pq-theory', 'T3', 'T4', 'T5']) {
    assert.ok(summitsDoc.includes(needle), `docs/SUMMITS.md missing ${needle}`);
  }

  // publishInitiativePages works cleanly with planned pq-theory and no deployment.
  const pageOut = fs.mkdtempSync(path.join(os.tmpdir(), 'summit-pages-'));
  t.after(() => fs.rmSync(pageOut, {recursive: true, force: true}));
  publishInitiativePages(pageOut, 'abc123');
  assert.ok(fs.existsSync(path.join(pageOut, 'ethpq/research/index.html')));

  // Pages workflow explicitly copies summits.json and milestones.json to ethpq.org root.
  const pagesYml = fs.readFileSync(path.join(ROOT, '.github/workflows/pages.yml'), 'utf8');
  assert.ok(pagesYml.includes('../site/ethpq/summits.json'));
  assert.ok(pagesYml.includes('../site/ethpq/milestones.json'));

  // buildOpenSite emits summits.json and milestones.json cleanly when present in renderer.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'summit-site-build-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const protocol = path.join(dir, 'protocol');
  const renderer = path.join(dir, 'renderer');
  const problemDir = path.join(dir, 'problem');
  const output = path.join(dir, 'site');
  const write = (base, rel, text) => {
    const file = path.join(base, rel);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
  };
  const git = (base, ...args) => execFileSync('git', args, {
    cwd: base,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'},
  }).trim();
  const commitRepo = base => {
    git(base, 'init', '-q');
    git(base, 'add', '.');
    git(base, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture');
    return git(base, 'rev-parse', 'HEAD');
  };

  const contract = '# Fixture\n';
  write(protocol, 'contracts/research_v5.py', contract);
  const protocolCommit = commitRepo(protocol);

  write(renderer, 'LICENSE', 'Apache-2.0');
  for (const name of [
    'index.html', 'terms.html', 'style.css', 'favicon.svg', 'bounties.json',
    'model-stats.json', 'bricks.json', 'commons.json', 'commons-config.json',
    'commons-verify.mjs', 'commons-client.mjs', 'model-frontier-client.mjs',
    'summits.json', 'milestones.json',
  ]) {
    write(renderer, `public/open/${name}`, fs.readFileSync(path.join(ROOT, 'public/open', name)));
  }
  for (const rel of ['src/agent-attribution.mjs', 'src/commons-core.mjs']) {
    write(renderer, rel, fs.readFileSync(path.join(ROOT, rel)));
  }
  write(renderer, 'public/open/initiative-page.mjs', '/* Fixture */');
  write(renderer, 'public/open/app.mjs', 'document.title="Fixture";');
  fs.cpSync(path.join(ROOT, 'public/open/assets'), path.join(renderer, 'public/open/assets'), {recursive: true});
  fs.cpSync(path.join(ROOT, 'public/open/blueprints'), path.join(renderer, 'public/open/blueprints'), {recursive: true});
  commitRepo(renderer);

  const json = value => JSON.stringify(value, null, 2) + '\n';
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

  await buildOpenSite(
    {directory: problemDir, destination: output, protocolCheckout: protocol},
    {rendererRoot: renderer, commonsLive: false},
  );
  for (const rel of [
    'summits.json', 'open/summits.json', 'ethereum-pq/summits.json', 'ethpq/summits.json',
    'milestones.json', 'open/milestones.json', 'ethereum-pq/milestones.json', 'ethpq/milestones.json',
  ]) {
    assert.ok(fs.existsSync(path.join(output, rel)), `Missing emitted ${rel}`);
  }
  const emittedSummits = JSON.parse(fs.readFileSync(path.join(output, 'ethpq/summits.json'), 'utf8'));
  assert.equal(emittedSummits.tracks['pq-theory'].deployed, true);
});
