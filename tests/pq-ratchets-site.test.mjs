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

const epoch1Retired = ['ethfalcon-ntt64-norm-evm', 'mldsa-ntt64-norm-evm', 'sphincs-fors-wots-evm', 'whir-pcs-fold-evm'];
const epoch1 = [...epoch1Retired, 'keccak24', 'whir-johnson128-coset8-evm', 'shake256-keccak-perm-evm'];
const epoch2 = ['mldsa-nttfw256-packed-evm', 'mldsa-nttinv256-packed-evm', 'mldsa-unpackz256-packed-evm'];
// Epoch 2 staged-proof target, enrolled on the live ledger under policy 9095f65e….
const staged = ['keccak-f1600-24r-evm'];
const epoch3 = [
  'ethfalcon-nttfw512-evm', 'ethfalcon-nttinv512-evm', 'ethfalcon-normalize512-evm',
  'ethdilithium-nttfw256-evm', 'ethdilithium-nttinv256-evm', 'ethdilithium-bitunpack-evm',
  'leanpcs-gf128-mulfield-coset8-evm',
  'leanpcs-privacy-piop-sumcheck-evm',
  'leansphincs-144bit-wotsc-leaf-evm',
  'ethfalcon-core-evm',
  'quorum-precomputed-quotient-evm',
  'fndsa512-product-evm',
  'mldsa65-unpackz-evm',
  'keccak4y-round-evm',
  'p521-field-mul-evm',
];
const retiredRatchets = new Set([...epoch1Retired, ...epoch2]);
const ids = [...epoch1, ...epoch2, ...staged, ...epoch3];
const live = tracks.find(t => t.id === 'pq-ratchets');
const LEDGER = '0xb8b9102Db3777C43113046E4470e33e5fa358A53';
const INTAKE = deployments['pq-ratchets'].intake, POLICY = deployments['pq-ratchets'].policy;
const KECCAK_STAGED_POLICY = '9095f65ec00530c6d08c2f22b9685f9884abf278b786f5b80be8f823080fe4e2', EPOCH2_POLICY = 'd9da76d85831c3967e6d22aef4a2b93efcb4b9488de34e4eb4bfbbb08c5b7335', WAVE41_POLICY = '50dd614bc0208b8e37768bcbfdec30736a37b9abe9d790bea26367e4ab0d2e70';
// The launch changelog entry is historical: it keeps the launch intake and 5-target policy.
const LAUNCH_INTAKE = '0xA1c823F8c7746b9297a177dbE616C914bc02D721', LAUNCH_POLICY = '7c995436c9c03f13005180f41aa6a7d75c9750944d64df650d2214b392454880';

test('pq-ratchets lists its five live targets then the two Wave 4.1 max_codesize targets and its ResearchV6 deployment', () => {
  assert.equal(Object.hasOwn(live, 'status'), false);
  assert.equal(live.repository, 'MuncleUscles/pq-ratchets');
  assert.equal(live.checker, 'equivalence-ratchet-v1');
  assert.deepEqual(live.ratchets.map(r => r.id), ids);
  for (const r of live.ratchets) assert.ok(!Object.hasOwn(r, 'hardBound') && !/[0-9a-f]{64}/.test(JSON.stringify(r)) && !r.baseline.startsWith('~'), r.id);
  assert.doesNotMatch(JSON.stringify(live), /[Ll]aunch pending|not yet deployed/);
  assert.equal(deployments['pq-ratchets'].ledger, LEDGER);
  assert.equal(deployments['pq-ratchets'].origin, 'https://pnp.fun');
  for (const p of [LAUNCH_POLICY, WAVE41_POLICY, EPOCH2_POLICY, KECCAK_STAGED_POLICY]) assert.ok(deployments['pq-ratchets'].priorPolicyHashes.includes(p), p);
  const listed = goals.tracks.find(t => t.id === 'pq-ratchets');
  assert.equal(Object.hasOwn(listed, 'status'), false);
  assert.deepEqual(listed.goals.map(g => g.id), ids);
  assert.ok(listed.goals.every(g => (
    g.id === 'keccak24' ? g.state === 'refuted' && g.pr === 8
      : retiredRatchets.has(g.id) ? g.state === 'retired' && !Object.hasOwn(g, 'pr')
      : g.state === 'open' && !Object.hasOwn(g, 'pr')
  ) && !/Launch pending/.test(g.plain)));
  assert.equal(listed.openDirections, listed.goals.filter(g => g.state === 'open').length);
  assert.match(listed.goals.find(g => g.id === 'keccak24').plain, /proved tight.*PR #8/);
  // Epoch 2 exp/packed-verifier: upstream-pinned, require_source, marked retired/closed; Epoch 3: active-main, SPDX MIT + maxCodesize.
  for (const id of epoch2) {
    const r = live.ratchets.find(x => x.id === id);
    assert.equal(r.epoch, 2); assert.equal(r.requireSource, true); assert.equal(r.status, 'closed');
    assert.deepEqual(Object.keys(r.upstream), ['repository', 'commit', 'path', 'function', 'license']);
    assert.equal(r.upstream.repository, 'ZKNoxHQ/ETHDILITHIUM'); assert.match(r.upstream.commit, /^f85ca80c[0-9a-f]{32}$/);
    assert.match(listed.goals.find(g => g.id === id).plain, /^Retired .*Epoch 2 \(upstream-pinned/);
  }
  for (const id of epoch3) {
    const r = live.ratchets.find(x => x.id === id), b = bounties.ratchets.targets.find(x => x.id === id), g = listed.goals.find(x => x.id === id);
    assert.equal(r.epoch, 3); assert.equal(r.requireSource, true); assert.equal(r.upstream.enforceSpdx, true);
    assert.ok(Number.isSafeInteger(r.maxCodesize) && r.maxCodesize <= 24576);
    assert.equal(Object.hasOwn(r, 'status'), false); assert.equal(Object.hasOwn(b, 'status'), false);
    assert.equal(g.state, 'open');
    assert.match(g.plain, /^Epoch 3 \(active-main/);
  }
  for (const id of staged) {
    const r = live.ratchets.find(x => x.id === id), b = bounties.ratchets.targets.find(x => x.id === id), g = listed.goals.find(x => x.id === id);
    assert.equal(r.checker, 'evm-staged-keccak-v1'); assert.equal(r.epoch, 2); assert.equal(r.requireSource, true);
    assert.deepEqual(Object.keys(r.upstream), ['repository', 'commit', 'path', 'function', 'license']);
    assert.equal(r.upstream.repository, 'ZKNoxHQ/ETHFALCON'); assert.equal(r.upstream.commit, '012e08074e8c1a2b79b046ac8eac740122ec3a73');
    assert.equal(r.baseline, '40,948 gas'); assert.equal(r.minStep, '410 gas');
    // Enrolled on the live ledger: no pending status anywhere.
    for (const item of [r, b]) { assert.equal(Object.hasOwn(item, 'status'), false); assert.equal(Object.hasOwn(item, 'statusNote'), false); }
    assert.match(g.plain, /^Epoch 2 \(upstream-pinned.*live on the ledger/);
    for (const text of [JSON.stringify(r), JSON.stringify(b), g.plain]) assert.doesNotMatch(text, /enrollment pending|enrollment is pending/i);
  }
  assert.match(bounties.ratchets.note, /accept rungs now.*keccak-f1600-24r-evm/);
  assert.doesNotMatch(bounties.ratchets.note, /pending/);
  for (const id of epoch1) assert.equal(live.ratchets.find(x => x.id === id).epoch, 1);
  assert.equal(live.ratchets.find(r => r.id === 'keccak24').status, 'closed');
  assert.equal(live.ratchets.find(r => r.id === 'keccak24').minStep, '64 AND gates');
  assert.equal(live.ratchets.find(r => r.id === 'mldsa-ntt64-norm-evm').baseline, '231,892 gas');
  for (const [id, baseline] of [['whir-johnson128-coset8-evm', '62,699 gas'], ['shake256-keccak-perm-evm', '71,420 gas']]) {
    const r = live.ratchets.find(x => x.id === id);
    assert.equal(r.baseline, baseline); assert.equal(r.maxCodesize, 2048); assert.equal(r.wave, '4.1');
  }
  for (const r of live.ratchets.slice(0, 5)) assert.ok(!Object.hasOwn(r, 'maxCodesize') && !Object.hasOwn(r, 'wave'), r.id);
});

test('pq-evm-blueprints lists the post-BN254 single-withdrawal privacy pool as an open, unfunded goal', () => {
  const goal = goals.tracks.find(t => t.id === 'pq-evm-blueprints').goals.find(g => g.id === 'GoalW41_PostBn254PrivacyPool');
  assert.ok(goal && goal.state === 'open' && !Object.hasOwn(goal, 'pr'));
  for (const text of ['600,000', 'B = 1', 'Johnson-128', 'Prague/Osaka', 'zero precompiles', 'BN254', 'RAILGUN', 'Privacy Pools', 'whir-johnson128-coset8-evm', 'shake256-keccak-perm-evm']) assert.ok(goal.plain.includes(text), text);
  const pool = bounties.challenges.flatMap(c => c.subPools).find(p => p.goalId === goal.id);
  assert.ok(pool && pool.track === 'pq-evm-blueprints' && pool.batchSize === 1 && pool.maxTotalBlockGas === 600000);
  assert.deepEqual(pool.precompilesAllowed, []);
  assert.equal(Object.hasOwn(pool, 'allocationUsd'), false, 'no dollar amount is attached');
  assert.ok(openProblems(bounties).some(c => c.tracks.includes('pq-evm-blueprints') && c.problems.some(p => p.id === pool.id)));
});

test('post-quantum-signatures retires the study-model hardware-wallet envelope and tracks enroll pinned 0-self-def goals', () => {
  const sigs = goals.tracks.find(t => t.id === 'post-quantum-signatures');
  const goal = sigs.goals.find(g => g.id === 'GoalW4_HardwareWalletEnvelope');
  assert.ok(goal && goal.state === 'retired' && !Object.hasOwn(goal, 'pr'));
  const pool = bounties.challenges.flatMap(c => c.subPools).find(p => p.goalId === goal.id);
  assert.ok(pool && pool.status === 'closed');
  assert.ok(!openProblems(bounties).some(c => c.problems.some(p => p.id === pool.id)));
  const bp = goals.tracks.find(t => t.id === 'pq-evm-blueprints');
  assert.equal(bp.openDirections, bp.goals.filter(g => g.state === 'open').length);
  for (const id of [
    'EthLib5566_HonestBlockSignedPq', 'EthLib5566_HonestSlotAggregatePq', 'EthLib5566_XmssDutyDomainSep',
    'EthLib5566_ExternalBuilderBidPq', 'EthLib5566_ParentRequestsKeepReads', 'EthLib5604_FrameTxHashInjective',
    'EthLib5604_ProofFramePrefixInvariants', 'EthLib5604_ProofFrameDefaultVerify', 'EthLib5604_FrameValidityRules',
    'EthLib5604_FrameGasAccounting', 'EthLib5604_FrameAttemptApproval', 'EthLib5689_Eip8483Predeploys',
    'LeanSphincsEvm_M1_AdrsEncodingMutation', 'LeanSphincsEvm_M2_HmsgDigestExtraction', 'LeanSphincsEvm_M3_ForsRootRecovery',
    'LeanSphincsEvm_M4_WotsCHypertreeLayer',
  ]) assert.equal(bp.goals.find(g => g.id === id)?.state, 'proved', id);
  assert.equal(bp.goals.find(g => g.id === 'LeanSphincsEvm_M5_EvmVerifyEquivalence')?.state, 'refuted');
  // Settled on 9 Dec: the quorum drift bound was proved, and the secp256k1 verifier goal was replaced by its v2.
  assert.equal(bp.goals.find(g => g.id === 'EthLib2060_QuorumDriftWithinPq')?.state, 'proved');
  assert.equal(bp.goals.find(g => g.id === 'EthLib5604_ProtocolVerifierSecp256k1')?.state, 'retired');
  assert.equal(bp.goals.find(g => g.id === 'EthLib5604_ProtocolVerifierSecp256k1V2')?.state, 'proved');
  for (const dropped of ['EthLib3738_QuorumBeforePq', 'EthLib3738_PlausibleLivenessBeforePq', 'EthLib5627_HonestBlockVotesPq'])
    assert.equal(bp.goals.find(g => g.id === dropped), undefined, dropped);
  const kp = goals.tracks.find(t => t.id === 'keccak-proving');
  assert.equal(kp.openDirections, kp.goals.filter(g => g.state === 'open').length);
  for (const id of ['GoalRmfe64_Upper114', 'GoalRmfe64_Lower105'])
    assert.equal(kp.goals.find(g => g.id === id)?.state, 'open', id);
  // The two one-time-signature goals moved to post-quantum-signatures, where both were settled.
  const pqs = goals.tracks.find(t => t.id === 'post-quantum-signatures');
  for (const id of ['GoalOts_LowerGenerality1_91', 'GoalOts_UpperCompressions_84']) {
    assert.equal(kp.goals.find(g => g.id === id)?.state, 'retired', id);
    assert.equal(pqs.goals.find(g => g.id === id)?.state, 'proved', id);
  }
  assert.equal(kp.goals.find(g => g.id === 'GoalB2_Keccak256Indifferentiable')?.state, 'proved');
  for (const id of ['GoalOts_UpperRiscv_686', 'GoalOts_UpperRiscvHint_500'])
    assert.equal(kp.goals.find(g => g.id === id)?.state, 'retired', id);
  assert.equal(sigs.openDirections, sigs.goals.filter(g => g.state === 'open').length);
  // All four were settled between 8 and 10 Dec (post-quantum-signatures#433, #435, #518, #476).
  for (const id of ['GoalLv_XmssCorrectness', 'GoalLv_SphincsCorrectness', 'GoalOts_UpperRiscv_340', 'GoalOts_UpperRiscvHint_309'])
    assert.equal(sigs.goals.find(g => g.id === id)?.state, 'proved', id);
});

test('the live track joins every ledger read, route, filter and agent assignment', () => {
  assert.ok(initiativeIds.includes('pq-ratchets'));
  assert.equal(trackNames['pq-ratchets'], live.name);
  assert.ok(submissionTracks(initiativeScope).includes('pq-ratchets'));
  const agent = agentTracks.find(t => t.id === 'pq-ratchets');
  assert.equal(agent.guide, 'https://github.com/MuncleUscles/pq-ratchets/blob/main/AGENTS.md');
  assert.equal(agent.ledger, LEDGER);
  assert.equal(agent.intake, INTAKE);
  assert.deepEqual(pendingInitiativeTracks, []);
  assert.deepEqual(pendingAgentTracks, []);
  for (const step of ['pnp ratchet-init TARGET_ID PUBLIC_WALLET', 'pnp check research/submissions/', '--local-dev', 'pnp preflight PR_NUMBER --wait', 'pnp submit COMMENT_ID --send', 'worst-case'])
    assert.ok(ratchetWorkflow.includes(step), step);
  // The initiative prompt lists all five live tracks, with the no-Lean ratchet option.
  const prompt = initiativeAgentPrompt();
  assert.match(prompt, /5\. Post-Quantum EVM & Circuit Ratchets \(No Lean Required\) \[TIER-1 NO-LEAN: EPOCH 3\] — https:\/\/raw\.githubusercontent\.com\/MuncleUscles\/pq-ratchets\/main\/AGENTS\.md/);
  assert.match(prompt, /6\. Post-Quantum Cryptographic Theory \[THEORY SUMMITS: 12 MILESTONES \(\+37\.1k\)\] — https:\/\/raw\.githubusercontent\.com\/MuncleUscles\/pq-theory\/main\/AGENTS\.md/);
  assert.match(prompt, /Inspect all six tracks/);
  assert.match(prompt, /pnp ratchet-init TARGET_ID PUBLIC_WALLET/);
  for (const t of agentTracks.filter(t => initiativeIds.includes(t.id))) assert.ok(prompt.includes('gh pr list -R ' + t.repository + ' --state open --base research'), t.id);
});

test('the pq-ratchets launch changelog entry announces the launch with the deployed addresses', () => {
  // Later releases (e.g. the Wave 4.1 enrollment) may be prepended; the launch entry is found by its title.
  const entry = updates.entries.find(e => e.title.startsWith('Post-Quantum EVM & Circuit Ratchets (pq-ratchets) opens') && !e.superseded);
  assert.deepEqual(Object.keys(entry), ['date', 'title', 'summary', 'tracks', 'url']);
  assert.deepEqual(entry.tracks, ['pq-ratchets']);
  assert.match(entry.summary, /is open for submissions/);
  for (const value of [LEDGER, LAUNCH_INTAKE, LAUNCH_POLICY, 'pnp preflight PR_NUMBER --wait']) assert.ok(entry.summary.includes(value), value);
  assert.equal(entry.url, 'https://github.com/MuncleUscles/pq-ratchets/blob/main/AGENTS.md');
});

test('bounties.json lists the live ratchet targets without a bounty allocation and no longer advertises the demoted fixtures', () => {
  const text = JSON.stringify(bounties);
  for (const fixture of ['koalabear-ext5-mul-evm', 'pq-tweakable-hash-chain-evm']) assert.ok(!text.includes(fixture), fixture);
  assert.equal(Object.hasOwn(bounties, 'launchPending'), false);
  assert.equal(bounties.ratchets.status, 'live');
  assert.equal(bounties.ratchets.ledger, LEDGER);
  assert.equal(bounties.ratchets.intake, INTAKE);
  assert.deepEqual(bounties.ratchets.targets.map(t => t.id), ids);
  assert.deepEqual(bounties.ratchets.targets.map(t => t.baseline), live.ratchets.map(r => r.baseline));
  assert.ok(openProblems(bounties).every(c => !c.tracks.includes('pq-ratchets')), 'no USD bounty is attached to the ratchets');
});

test('ethpq.org shows the live track with its problem page, agent link and assignment option', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-pending-'));
  publishInitiativePages(out, 'abc123');
  // The strip and the agent card are on the home page; the research page names the track in a line.
  const html = fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8') + fs.readFileSync(path.join(out, 'ethpq/research/index.html'), 'utf8');
  fs.rmSync(out, {recursive:true, force:true});
  assert.ok(html.includes('<a id="track-pq-ratchets" href="app/#/problems/pq-ratchets">'));
  assert.ok(html.includes('<li id="track-pq-ratchets"><a href="../app/#/problems/pq-ratchets">') && html.includes('href="https://github.com/MuncleUscles/pq-ratchets/blob/main/AGENTS.md">Contributor guide</a>'));
  assert.ok(!html.includes('class="track-pending"') && !html.includes('Launch pending'));
  assert.ok(html.includes('/#/problems/pq-ratchets'));
  assert.ok(html.includes('<option value="pq-evm-blueprints">') && html.includes('<option value="pq-ratchets">'));
  assert.ok(html.includes(LEDGER) && html.includes(POLICY));
  const index = fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('<p class="track-activity" data-activity="pq-ratchets">Reading ledger…</p>'));
  assert.ok(index.includes('href="#/problems/pq-ratchets"') && !index.includes('Launch pending'));
});
