import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tracks from '../public/open/ethereum-pq.json' with {type:'json'};
import goals from '../public/open/research-goals.json' with {type:'json'};
import bounties from '../public/open/bounties.json' with {type:'json'};
import updates from '../public/open/changelog.json' with {type:'json'};
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {initiativeScope, pendingInitiativeTracks, submissionTracks, trackNames} from '../public/open/problem-directory.mjs';
import {agentTracks, initiativeAgentPrompt, pendingAgentTracks, ratchetWorkflow} from '../public/open/agent-guide.mjs';
import {openProblems} from '../public/open/research-figures.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';

const ids = ['ethfalcon-ntt64-norm-evm', 'mldsa-ntt64-norm-evm', 'sphincs-fors-wots-evm', 'whir-pcs-fold-evm', 'keccak24'];
const pending = tracks.find(t => t.id === 'pq-ratchets');

test('pq-ratchets is listed as launch pending with its five targets and no deployment', () => {
  assert.equal(pending.status, 'launch-pending');
  assert.equal(pending.repository, 'MuncleUscles/pq-ratchets');
  assert.equal(pending.checker, 'equivalence-ratchet-v1');
  assert.deepEqual(pending.ratchets.map(r => r.id), ids);
  for (const r of pending.ratchets) assert.ok(!Object.hasOwn(r, 'hardBound') && !/[0-9a-f]{64}/.test(JSON.stringify(r)), r.id);
  assert.equal(Object.hasOwn(deployments, 'pq-ratchets'), false);
  const listed = goals.tracks.find(t => t.id === 'pq-ratchets');
  assert.equal(listed.status, 'launch-pending');
  assert.deepEqual(listed.goals.map(g => g.id), ids);
  assert.ok(listed.goals.every(g => g.state === 'open' && !Object.hasOwn(g, 'pr')));
  assert.equal(pending.ratchets.find(r => r.id === 'keccak24').minStep, '64 AND gates');
});

test('post-quantum-signatures lists the hardware-wallet signing envelope as an open, unfunded goal', () => {
  const sigs = goals.tracks.find(t => t.id === 'post-quantum-signatures');
  const goal = sigs.goals.find(g => g.id === 'GoalW4_HardwareWalletEnvelope');
  assert.ok(goal && goal.state === 'open' && !Object.hasOwn(goal, 'pr'));
  for (const text of ['50,000', '500,000', 'ERC-4337', 'SLH-DSA-128s', 'FALCON-512', 'mldsa-ntt64-norm-evm', 'sphincs-fors-wots-evm']) assert.ok(goal.plain.includes(text), text);
  const pool = bounties.challenges.flatMap(c => c.subPools).find(p => p.goalId === goal.id);
  assert.ok(pool && pool.maxSigningHashes === 50000 && pool.maxErc4337VerificationGas === 500000);
  assert.equal(Object.hasOwn(pool, 'allocationUsd'), false, 'no dollar amount is attached');
  assert.ok(openProblems(bounties).some(c => c.tracks.includes('post-quantum-signatures') && c.problems.some(p => p.id === pool.id)));
});

test('a pending track stays out of every ledger read, route, filter and agent assignment', () => {
  assert.ok(!initiativeIds.includes('pq-ratchets'));
  assert.ok(!Object.hasOwn(trackNames, 'pq-ratchets'));
  assert.ok(!submissionTracks(initiativeScope).includes('pq-ratchets'));
  assert.ok(!agentTracks.some(t => t.id === 'pq-ratchets'));
  assert.deepEqual(pendingInitiativeTracks.map(t => t.id), ['pq-ratchets']);
  const [agent] = pendingAgentTracks;
  assert.equal(agent.status, 'launch-pending');
  assert.equal(agent.guide, 'https://github.com/MuncleUscles/pq-ratchets/blob/main/AGENTS.md');
  assert.equal(agent.ledger, undefined);
  assert.equal(agent.intake, undefined);
  assert.equal(agent.workflow, ratchetWorkflow);
  for (const step of ['pnp ratchet-init TARGET_ID PUBLIC_WALLET', 'pnp check research/submissions/', '--local-dev', 'pnp preflight PR_NUMBER --wait', 'pnp submit COMMENT_ID --send', 'worst-case'])
    assert.ok(ratchetWorkflow.includes(step), step);
  // The live-track prompt is unchanged until the track deploys: no pending track, every live brief link kept.
  const prompt = initiativeAgentPrompt();
  assert.doesNotMatch(prompt, /pq-ratchets|Circuit Ratchets/);
  assert.equal((prompt.match(/ · Brief: https:\/\/raw\.githubusercontent\.com\//g) || []).length, 4);
});

test('the changelog announces the track as opening, not live', () => {
  const entry = updates.entries.find(e => e.date === '2026-12-06' && e.tracks.includes('pq-ratchets'));
  assert.ok(entry);
  assert.deepEqual(Object.keys(entry), ['date', 'title', 'summary', 'tracks', 'url']);
  assert.match(entry.summary, /Launch pending, not yet deployed/);
  assert.match(entry.url, /^https:\/\//);
  assert.doesNotMatch(entry.title + entry.summary, /\b(is|now) (live|open)\b/i);
});

test('bounties.json lists the launch targets as pending and no longer advertises the demoted fixtures', () => {
  const text = JSON.stringify(bounties);
  for (const fixture of ['koalabear-ext5-mul-evm', 'pq-tweakable-hash-chain-evm']) assert.ok(!text.includes(fixture), fixture);
  assert.equal(bounties.launchPending.status, 'launch-pending');
  assert.deepEqual(bounties.launchPending.targets.map(t => t.id), ids);
  assert.deepEqual(bounties.launchPending.targets.map(t => t.baseline), pending.ratchets.map(r => r.baseline));
  assert.ok(openProblems(bounties).every(c => !c.tracks.includes('pq-ratchets')), 'nothing pending is on the open board');
});

test('ethpq.org shows the pending track as a card without a problem page or agent link', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-pending-'));
  publishInitiativePages(out, 'abc123');
  const html = fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8');
  fs.rmSync(out, {recursive:true, force:true});
  assert.ok(html.includes('<article id="track-pq-ratchets" class="track-pending">'));
  assert.ok(html.includes('<strong>Launch pending.</strong>'));
  for (const id of ids) assert.ok(html.includes('<code>' + id + '</code>'), id);
  assert.ok(!html.includes('#/problems/pq-ratchets') && !html.includes('#/agent/pq-ratchets'));
  assert.ok(html.includes('<option value="pq-evm-blueprints">') && !html.includes('<option value="pq-ratchets">'));
  const index = fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('<p class="track-activity">Launch pending · 0 records</p>'));
  assert.ok(!index.includes('data-activity="pq-ratchets"'));
});
