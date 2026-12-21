import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {privateKeyToAccount} from 'viem/accounts';
import {
  MERIT_BAND_CURVE, MILESTONE_LIMIT, milestoneAdditions, policyMilestones,
  validateMilestoneConfig, validateMilestones,
} from '../src/open-policy-v7.mjs';
import {
  loadOpenProblem, openLedgerPolicies, openNativeConfiguration, requireOpenConfiguration,
  sha256, validateOpenClaim,
} from '../src/open-research.mjs';
import {openSnapshotIdentity, validateOpenSnapshot, validateSnapshotConfig, validateSnapshotRecord} from '../src/open-snapshot.mjs';
import {collectFederationSnapshot} from '../src/federation-snapshot.mjs';
import {buildResearchView} from '../src/open-research-view.mjs';
import {StudioAuthorityV6} from '../src/studio.mjs';
import {digest, message} from '../src/security.mjs';
import {readOpenClaimComment, readOpenRecoveryClaim, selectOpenClaim} from '../github/open-select.mjs';
import {executeUpgrade, upgradePlan, upgradeStages} from '../scripts/upgrade-open-v6.mjs';
import {run as runManageOpen} from '../scripts/manage-open.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {publishedStandings} from '../scripts/published-standings.mjs';
import {readTrackFeed, initiativeScope} from '../public/open/problem-directory.mjs';
import {archiveRows} from '../public/open/contribution-pages.mjs';
import {FULL_LEAN, V7_LIBRARIES} from '../src/full-lean.mjs';
import {SEASON_1_CUTOFF, initiativeIds} from '../public/open/initiative-activity.mjs';
import deployments from '../public/open/wallet-tracks.json' with {type: 'json'};
import updates from '../public/open/changelog.json' with {type: 'json'};
import {isEthpqChangelogEntry} from '../src/whats-new.mjs';
import {ROOT, json, hash, commit, address, CODE_HASH, writeProblem, tempDir} from './fixtures/open-v6-moved.mjs';

const M1 = {
  id: 'ethlib-cl-a1',
  title: 'EthLib PQ Gasper block transition soundness',
  statement_hash: hash('a'),
  bonus_points: 2000,
  reserve_bps: 4000,
};
const M2 = {
  id: 'ethlib-el-a1',
  title: 'EthLib EIP-8141 PROOF frame isolation',
  statement_hash: hash('b'),
  bonus_points: 3500,
  reserve_bps: 2500,
};

function v7Policy(milestones, extra = {}) {
  return {
    version: 7,
    problem: 'pq-evm-blueprints',
    repository: 'MuncleUscles/pq-evm-blueprints',
    branch: 'research',
    objective: 'Prove post-quantum Ethereum consensus and execution transition properties against pinned EthLib.',
    toolchain: FULL_LEAN.toolchain,
    allowed_axioms: FULL_LEAN.axioms,
    admission: 'open',
    notes: 'Policy v7 upstream-anchored Lean 4.36 verification with deterministic statement milestones.',
    mathlib: {repository: 'leanprover-community/mathlib4', commit: FULL_LEAN.mathlibCommit},
    libraries: structuredClone(V7_LIBRARIES),
    checker: FULL_LEAN.checker,
    ethlibLint: true,
    noSelfDefsInStatement: true,
    ...(milestones !== undefined ? {milestones} : {}),
    ...extra,
  };
}

test('MERIT_BAND_CURVE and milestone schema validation enforce exact bounds and append-only prefixes', () => {
  assert.deepEqual(MERIT_BAND_CURVE, {3: 150, 4: 225, 5: 325, 6: 475, 7: 650, 8: 900, 9: 1200});
  assert.equal(MILESTONE_LIMIT, 64);
  assert.deepEqual(validateMilestones([M1, M2]), [M1, M2]);
  // Live claim/retirement state validates and normalizes to the 5-key spec.
  const claimedLive = {...M1, bonus_points: '2000', reserve_bps: '4000', claimed_by: 'pr-12-aaaaaaaaaaaa-bbbbbbbbbbbb', merge_commit: commit('f'), claimed: true};
  const retiredReason = 'Proved upstream in ethereum/EthLib#5840; withdraw milestone bonus.';
  const retiredLive = {...M2, bonus_points: '3500', reserve_bps: '2500', retired: true, retired_reason: retiredReason};
  assert.deepEqual(validateMilestoneConfig(claimedLive, {allowString: true, allowClaimState: true}), M1);
  assert.deepEqual(validateMilestoneConfig(retiredLive, {allowString: true, allowClaimState: true}), M2);
  assert.deepEqual(milestoneAdditions([claimedLive], [M1, M2]), [M2]);
  assert.deepEqual(milestoneAdditions([claimedLive, retiredLive], [M1, M2]), []);
  assert.deepEqual(milestoneAdditions([retiredLive], [M2, M1]), [M1]);

  assert.throws(() => validateMilestoneConfig({...M1, id: 'Bad_Id'}), /milestone slug/);
  assert.throws(() => validateMilestoneConfig({...M1, title: 'too sh'}), /bounded milestone title/);
  assert.throws(() => validateMilestoneConfig({...M1, statement_hash: 'G'.repeat(64)}), /statement_hash/);
  assert.throws(() => validateMilestoneConfig({...M1, bonus_points: 99}), /100\.\.10000/);
  assert.throws(() => validateMilestoneConfig({...M1, bonus_points: 10001}), /100\.\.10000/);
  assert.throws(() => validateMilestoneConfig({...M1, reserve_bps: -1}), /0\.\.8000/);
  assert.throws(() => validateMilestoneConfig({...M1, reserve_bps: 8001}), /0\.\.8000/);
  assert.throws(() => validateMilestoneConfig({...M1, claimed_by: 'pr-1'}, {allowClaimState: true}), /must appear together/);
  assert.throws(() => validateMilestoneConfig({...M1, retired: true}, {allowClaimState: true}), /must appear together/);
  assert.throws(() => validateMilestoneConfig({...M1, retired: true, retired_reason: 'too short'}, {allowClaimState: true}), /retired_reason/);
  assert.throws(() => validateMilestoneConfig({...claimedLive, retired: true, retired_reason: retiredReason}, {allowClaimState: true}), /both claimed and retired/);
  assert.throws(() => validateMilestoneConfig(retiredLive, {allowClaimState: false}), /exact milestone fields/);
  assert.throws(() => validateMilestones([M1, {...M2, id: M1.id}]), /unique milestone slug/);
  assert.throws(() => validateMilestones([M1, {...M2, statement_hash: M1.statement_hash}]), /unique milestone statement_hash/);
  assert.throws(() => milestoneAdditions([{...M1, bonus_points: 2500}], [M1, M2]), /append-only/);
});

test('Policy v7 milestones + priorPolicyHashes load, validate live claimed configs, and keep in-flight prior-policy claims valid', async t => {
  const beforeDir = tempDir(t), afterDir = tempDir(t);
  const oldPolicyHash = writeProblem(beforeDir, v7Policy(undefined));
  const newPolicyHash = writeProblem(afterDir, v7Policy([M1, M2]), {priorPolicyHashes: [oldPolicyHash]});
  const oldProblem = loadOpenProblem(beforeDir);
  const problem = loadOpenProblem(afterDir);
  assert.deepEqual(policyMilestones(problem.policy), [M1, M2]);
  assert.deepEqual(openLedgerPolicies(problem), [newPolicyHash, oldPolicyHash]);

  // Reject milestones on protocolVersion 5 deployments.
  const v5Dir = tempDir(t);
  writeProblem(v5Dir, v7Policy([M1]), {
    protocolVersion: 5,
    codeHash: sha256(fs.readFileSync(path.join(ROOT, 'contracts/research_v5.py'))),
    upgrader: undefined, initialCodeHash: undefined,
  });
  assert.throws(() => loadOpenProblem(v5Dir), /protocolVersion 6/);

  // Live configuration validates both before and AFTER M1 is claimed or M2 is retired on chain!
  const liveClaimedConfig = {
    ...openNativeConfiguration(problem),
    window: '300',
    minimum_account_age_days: '30',
    milestones: [
      {...M1, bonus_points: '2000', reserve_bps: '4000', claimed_by: 'pr-19-aaaaaaaaaaaa-bbbbbbbbbbbb', merge_commit: commit('9')},
      {...M2, bonus_points: '3500', reserve_bps: '2500', retired: true, retired_reason: 'Withdrawn milestone after upstream merge in EthLib.'},
    ],
  };
  const upgradeState = {upgrader: problem.deployment.upgrader, upgrades_frozen: false, code_revision: '2', current_code_hash: CODE_HASH};
  assert.equal(validateSnapshotConfig(liveClaimedConfig, problem), liveClaimedConfig);
  assert.equal(await requireOpenConfiguration(problem, async m => m === 'get_config' ? liveClaimedConfig : upgradeState), liveClaimedConfig);

  // In-flight registered claim signed against oldPolicyHash stays valid for worker selection, StudioAuthorityV6, and cleanup,
  // while fresh unregistered claims signed against oldPolicyHash are rejected.
  const signer = privateKeyToAccount('0x' + '11'.repeat(32));
  const created = '2026-12-07T12:00:00Z';
  const claim = {
    version: 4, domain: problem.deployment.origin, chainId: 61999, problem: problem.deployment.problem,
    repository: problem.deployment.repository, pr: 42, head: commit('a'), base: commit('b'), branch: 'research',
    contract: problem.deployment.contract, policy: oldPolicyHash, submission_path: 'research/submissions/goal.json',
    submission_hash: hash('2'), wallet: signer.address, nonce: '3'.repeat(32),
    expires: Date.parse(created) + 300000, protocol_commit: problem.descriptor.protocol.commit,
  };
  assert.throws(() => validateOpenClaim(claim, problem, {now: Date.parse(created)}), /wrong repository, rules or worker pin/);
  assert.equal(validateOpenClaim(claim, problem, {now: Date.parse(created), allowPriorPolicies: true}), claim);

  const signature = await signer.signMessage({message: message(claim)});
  const claimDigest = digest(claim);
  const envelope = {claim, signature};
  const comment = {
    id: 501, created_at: created, updated_at: created, user: {id: 77},
    issue_url: `https://api.github.com/repos/${problem.deployment.repository}/issues/42`,
    body: `Open-Mathematics-Claim: ${claimDigest}\n\`\`\`json\n${JSON.stringify(envelope)}\n\`\`\``,
  };
  const parsedOld = await readOpenClaimComment({comment, problem: oldProblem, commentId: 501});
  const pr = {number: 42, state: 'open', merged: false, draft: false, user: {id: 77}, head: {sha: claim.head},
    base: {ref: 'research', sha: claim.base, repo: {full_name: problem.deployment.repository}}};
  const savedReport = {
    id: parsedOld.id, commentId: 501, commentCreatedAt: created, contract: problem.deployment.contract,
    chainId: 61999, repository: problem.deployment.repository, pr: 42, head: claim.head, base: claim.base,
    claim: envelope, status: 'provisional', attestation: {evidence: {github_author_id: 77}},
    evidenceJSON: '{}', transactions: {register: {hash: '0x' + hash('4')}},
  };
  const indexEntry = {id: parsedOld.id, contract: problem.deployment.contract, chainId: 61999,
    repository: problem.deployment.repository, commentId: 501, status: 'provisional', needsResume: true, updatedAt: created};
  const github = {
    repository: problem.deployment.repository,
    branchHead: async () => claim.base,
    pr: async () => pr,
    request: async ep => ep === '/issues/comments/501' ? comment : ep.startsWith('/pulls?') ? [] : assert.fail(ep),
  };
  // Unregistered report under oldPolicyHash is NOT selected; registered in-flight report IS selected!
  const unregistered = {...savedReport, transactions: {}};
  assert.equal(await selectOpenClaim({github, problem, eventName: 'schedule', readEvidence: async f => f === 'index.json' ? {entries: [indexEntry]} : unregistered}), null);
  const selected = await selectOpenClaim({github, problem, eventName: 'schedule', readEvidence: async f => f === 'index.json' ? {entries: [indexEntry]} : savedReport});
  assert.equal(selected?.id, parsedOld.id);
  const recovered = await readOpenRecoveryClaim({report: savedReport, problem, commentId: 501});
  assert.equal(recovered.id, parsedOld.id);

  // StudioAuthorityV6 accepts oldPolicyHash when listed in priorPolicies.
  const evidenceJSON = JSON.stringify({id: parsedOld.id, policy: oldPolicyHash});
  const authority = new StudioAuthorityV6({
    client: {
      getChainId: async () => 61999,
      readContract: async () => ({
        status: 'approved', round: 0, deadline: 100, digest: digest(evidenceJSON),
        verdict: {accept: true, reason_excerpt: 'Accepted frontier proof.', reason_hash: hash('e')},
        evidence: {id: parsedOld.id, policy: oldPolicyHash, repository: problem.deployment.repository, pr: 42, head: claim.head, base: claim.base},
      }),
      getTransaction: async () => { throw Error('reached receipt check after policy gate'); },
    },
    contract: problem.deployment.contract, chainId: 61999, policy: newPolicyHash, priorPolicies: [oldPolicyHash],
    registry: new Map([[parsedOld.id, {mode: 'live', evidenceJSON, evidenceDigest: digest(evidenceJSON), adjudicationTx: '0x' + hash('9'), round: 0}]]),
    github: {}, appId: 1, verifierAppId: 2, branch: 'research',
  });
  await assert.rejects(authority.finalizedDecision(parsedOld.id), /reached receipt check after policy gate/);

  // archiveRows accepts cached history captured under a listed priorPolicyHashes entry on the same ledger.
  const pqPrior = deployments['pq-ratchets'].priorPolicyHashes[0];
  const warm = {version: 1, tracks: {'pq-ratchets': {ledger: deployments['pq-ratchets'].ledger, policy: pqPrior, checkedAt: created, rows: [{id: 'r1'}]}}};
  assert.deepEqual(archiveRows(warm, 'pq-ratchets'), [{id: 'r1'}]);
});

test('scripts/verify_full_lean.py policy_input accepts valid Policy v7 milestones and rejects malformed ones', t => {
  const dir = tempDir(t);
  const checkPythonPolicy = (policyObj) => {
    const file = path.join(dir, 'policy.json');
    const raw = json(policyObj);
    fs.writeFileSync(file, raw);
    const py = [
      'import sys, types; sys.path.insert(0, "scripts")',
      'import verify_full_lean as v',
      `args = types.SimpleNamespace(policy=${JSON.stringify(file)}, policy_hash=${JSON.stringify(sha256(raw))}, repository=${JSON.stringify(policyObj.repository)})`,
      '_, parsed = v.policy_input(args)',
      'print(len(parsed.get("milestones", [])))',
    ].join('; ');
    return execFileSync('python3', ['-c', py], {cwd: ROOT, encoding: 'utf8'}).trim();
  };

  assert.equal(checkPythonPolicy(v7Policy(undefined)), '0');
  assert.equal(checkPythonPolicy(v7Policy([M1, M2])), '2');

  for (const bad of [
    v7Policy([{...M1, extra: true}]),
    v7Policy([{...M1, id: 'Bad-Slug'}]),
    v7Policy([{...M1, title: 'short'}]),
    v7Policy([{...M1, bonus_points: true}]),
    v7Policy([{...M1, bonus_points: 50}]),
    v7Policy([{...M1, reserve_bps: 9000}]),
    v7Policy([M1, {...M2, statement_hash: M1.statement_hash}]),
    {...v7Policy([M1]), version: 6, libraries: undefined, ethlibLint: undefined, noSelfDefsInStatement: undefined},
  ]) {
    let failed = false;
    try { checkPythonPolicy(bad); } catch { failed = true; }
    assert.equal(failed, true, 'expected verify_full_lean.py policy_input to reject: ' + JSON.stringify(bad).slice(0, 120));
  }
});

test('upgrade-open-v6 and manage-open rotate plan and execute Policy v7 milestone upgrades cleanly', async t => {
  const beforeDir = tempDir(t), afterDir = tempDir(t);
  const oldPolicyHash = writeProblem(beforeDir, v7Policy(undefined));
  writeProblem(afterDir, v7Policy([M1, M2]), {priorPolicyHashes: [oldPolicyHash]});
  const oldProblem = loadOpenProblem(beforeDir);
  const problem = loadOpenProblem(afterDir);
  const code = fs.readFileSync(path.join(ROOT, 'contracts/research_v6.py'), 'utf8');

  const ledger = {
    config: {...openNativeConfiguration(oldProblem), window: '300', minimum_account_age_days: '30'},
    state: {upgrader: address('C'), upgrades_frozen: false, code_revision: '1', current_code_hash: hash('9')},
    grace: {previous: '', until: 0, open: false},
  };
  const stages = upgradeStages(CODE_HASH, problem.policyHash);
  const plan = upgradePlan({problem, codeHash: CODE_HASH, config: ledger.config, state: ledger.state, graceSeconds: 3600});
  assert.equal(plan.upgradeCode, true);
  assert.equal(plan.rotate, true);
  assert.deepEqual(plan.addedRatchets, []);
  assert.deepEqual(plan.addedMilestones, [M1, M2]);
  assert.deepEqual(plan.steps.map(s => [s.stage, s.method]), [
    [stages.upgrade, 'upgrade_code'],
    [stages.rotate, 'rotate_policy'],
  ]);

  const sent = [];
  const view = async m => structuredClone(m === 'get_config' ? ledger.config : m === 'get_policy_grace' ? ledger.grace : ledger.state);
  const tx = async (stage, method, args) => {
    sent.push([stage, method]);
    if (method === 'upgrade_code') {
      ledger.state = {...ledger.state, code_revision: '2', current_code_hash: args[1]};
    } else if (method === 'rotate_policy') {
      assert.equal(ledger.state.current_code_hash, CODE_HASH);
      assert.deepEqual(Object.keys(JSON.parse(args[1])), ['milestones']);
      assert.equal(args[2], 3600);
      ledger.grace = {previous: ledger.config.policy, until: 4102444800, open: true};
      ledger.config = {...ledger.config, policy: args[0], milestones: [...(ledger.config.milestones ?? []), ...JSON.parse(args[1]).milestones]};
    } else assert.fail(method);
    return {hash: '0x' + 'cd'.repeat(32)};
  };
  let verified = 0;
  await executeUpgrade({problem, code, codeHash: CODE_HASH, view, tx, graceSeconds: 3600, verify: async () => { verified++; return ledger.config; }});
  assert.deepEqual(sent, [[stages.upgrade, 'upgrade_code'], [stages.rotate, 'rotate_policy']]);
  assert.equal(verified, 1);
  assert.deepEqual(ledger.config.milestones, [M1, M2]);

  // manage-open rotate delegates argument validation cleanly without network calls; the removed commands are gone.
  await assert.rejects(runManageOpen(['rotate']), /upgrade-open-v6\.mjs <upgrade\|rotate>/);
  await assert.rejects(runManageOpen(['enroll-milestones', 'dir', 'journal']), /rotate PROBLEM_DIR JOURNAL --grace-seconds N/);
  await assert.rejects(runManageOpen(['update-policy', 'dir', 'journal']), /rotate PROBLEM_DIR JOURNAL --grace-seconds N/);
});

test('open-snapshot validates ResearchV6 compact_reason impact allocations + milestone records and restores ethereum-pq & all standings', async t => {
  const after = mins => new Date(Date.parse(SEASON_1_CUTOFF) + mins * 60000).toISOString();
  const keccakLedger = deployments['keccak-proving'].ledger;
  const keccakPolicy = deployments['keccak-proving'].policy;
  const problem = {
    descriptor: {id: 'keccak-proving', repository: 'MuncleUscles/keccak-proving', branch: 'research', configBranch: 'main', protocol: {repository: 'MuncleUscles/pnp.fun', commit: commit('c')}},
    policyHash: keccakPolicy,
    policy: {version: 7, objective: 'Optimize Keccak proving cost with machine-checked Lean 4.36 theorems.', milestones: [M1]},
    deployment: {
      protocolVersion: 6, problem: 'keccak-proving', repository: 'MuncleUscles/keccak-proving', branch: 'research',
      chainId: 61999, contract: keccakLedger, codeHash: CODE_HASH, verifier: address('1'), executor: address('2'),
      upgrader: address('3'), windowSeconds: 300, minimumGitHubAccountAgeDays: 30, legacyLedgers: [],
      pagedPredecessor: deployments['keccak-proving'].pagedPredecessor,
    },
  };
  const upstreamId = 'pr-180-aaaaaaaaaaaa-111111111111';
  const downstreamId = 'pr-181-bbbbbbbbbbbb-222222222222';
  const baseHeader = (id, pr, author, walletAddr, statementHash, deps = [], vdeps = []) => ({
    id, problem: 'keccak-proving', policy: keccakPolicy, protocol_commit: commit('c'), worker_commit: commit('c'),
    contract: keccakLedger, repository: 'MuncleUscles/keccak-proving', branch: 'research', pr,
    head: commit('d'), base: commit('e'), wallet: walletAddr, claim_digest: hash('1'), submission_hash: hash('2'),
    github_author_id: author, claim_comment_created_at: after(30), statement_hash: statementHash, proposition_hash: hash('4'),
    artifact_hash: sha256(Buffer.from(id)), bundle_hash: sha256(Buffer.from(id)), kind: 'lemma', evidence_kind: 'formal',
    artifact_path: 'research/artifacts/proof.json', dependencies: deps, verified_dependencies: vdeps, verification: 'verified',
  });
  const upHeader = baseHeader(upstreamId, 180, 101, address('a'), hash('5'));
  const upRecord = {
    evidence: upHeader, digest: hash('6'), evidence_digest: hash('6'), status: 'credited',
    credited_points: '225', award_budget: '225', initial_paid: '180', impact_reserve: '45', reserve_returned: '45', reserve_settled: true,
    verdict: {accept: true, novelty: 1, significance: 1, reusability: 2, award: '225', reason_excerpt: 'Reusable round-slice lemma.', reason_hash: hash('7')},
    prior_card: {id: upstreamId, claim: 'Proves a reusable Keccak slice lemma.', formal_statement: 'theorem slice : True',
      statement_hash: upHeader.statement_hash, artifact_hash: upHeader.artifact_hash, evidence_kind: 'formal'},
  };
  const upImpact = {
    downstream: upstreamId, source_digest: upRecord.digest, status: 'settled', budget: 45, band_points: 15,
    allocations: [], paid_points: '0', returned_points: '45',
    reason: "No verified direct dependency; the unused reserve returns to the result's contributor.",
  };

  // Downstream claims M1 (bonus 2000, reserve_bps 4000 -> bonus_reserve 800) + convex 9 -> 1200 (base_reserve 240):
  // total budget = 3200, total reserve = 1040, initial_paid = 2160, band_points = 346.
  // 2 bands -> 692 points to upstream via compact_reason (reason_excerpt + reason_hash, NO allocation.reason!); 348 returned -> authorPoints 2508!
  const downHeader = baseHeader(downstreamId, 181, 202, address('b'), M1.statement_hash, [upstreamId],
    [{id: upstreamId, artifact_hash: upHeader.artifact_hash, proof_body_use: true}]);
  const downRecord = {
    evidence: downHeader, digest: hash('8'), evidence_digest: hash('8'), status: 'credited',
    credited_points: '2508', award_budget: '3200', initial_paid: '2160', impact_reserve: '1040', reserve_returned: '348', reserve_settled: true,
    milestone_id: M1.id, milestone_bonus: String(M1.bonus_points),
    verdict: {accept: true, novelty: 3, significance: 3, reusability: 3, award: '1200', reason_excerpt: 'Closes frontier milestone.', reason_hash: hash('9')},
    prior_card: {id: downstreamId, claim: 'Closes the enrolled Keccak milestone.', formal_statement: 'theorem milestone : True',
      statement_hash: downHeader.statement_hash, artifact_hash: downHeader.artifact_hash, evidence_kind: 'formal'},
  };
  const downImpact = {
    downstream: downstreamId, source_digest: downRecord.digest, status: 'settled', budget: 1040, band_points: 346,
    allocations: [{
      id: upstreamId, band: 2, points: '692',
      reason_excerpt: 'Direct structural reuse of the upstream round-slice theorem.',
      reason_hash: hash('e'),
    }],
    paid_points: '692', returned_points: '348',
    reason: 'Two impact bands awarded for verified direct proof-body reuse.',
    reason_hash: hash('f'),
  };

  assert.equal(validateSnapshotRecord(upRecord, upImpact, upstreamId, problem), upRecord);
  assert.equal(validateSnapshotRecord(downRecord, downImpact, downstreamId, problem), downRecord);
  // Missing both reason and reason_excerpt+reason_hash still fails closed.
  const badImpact = {...downImpact, allocations: [{id: upstreamId, band: 2, points: '692'}]};
  assert.throws(() => validateSnapshotRecord(downRecord, badImpact, downstreamId, problem), /invalid impact allocations/);

  const points = {
    problem: 'keccak-proving', transferable: false,
    total_initial_points: String(225 + 2508), total_impact_points: '692', total_awarded: String(225 + 3200),
    total_note_points: '0', total_returned_points: String(45 + 348), total_award_budgets: String(225 + 3200), total_reserved_points: '0',
  };
  const byId = new Map([[upstreamId, [upRecord, upImpact]], [downstreamId, [downRecord, downImpact]]]);
  const feed = await readTrackFeed('keccak-proving', async (method, args) => {
    if (method === 'get_config') return {...openNativeConfiguration(problem), milestones: [{...M1, claimed_by: downstreamId, merge_commit: commit('f')}]};
    if (method === 'count_contributions') return 2;
    if (method === 'get_points') return points;
    if (method === 'list_contributions') return {items: [upstreamId, downstreamId], total: 2, next_offset: null};
    if (method === 'get') return structuredClone(byId.get(args[0])[0]);
    if (method === 'get_impact') return structuredClone(byId.get(args[0])[1]);
    throw Error('unexpected ' + method);
  }, {problem});

  assert.equal(feed.rows.length, 2);
  const downRow = feed.rows.find(r => r.id === downstreamId);
  assert.equal(downRow.milestoneId, M1.id);
  assert.equal(downRow.milestoneBonus, '2000');
  assert.equal(downRow.impactReason, downImpact.reason);
  assert.ok(!JSON.stringify(feed).includes('undefined'));
  assert.equal(downRow.edges[0].settledPoints, '692');

  // Build a complete site directory (all 5 ETHPQ tracks + p-vs-np + yang-mills) and verify publishedStandings produces BOTH ethereum-pq and all!
  const siteDir = tempDir(t);
  const simpleFeed = (track, authorId, pts) => ({
    ledger: deployments[track].ledger, count: '1', offset: 0, checkedAt: after(60),
    points: {
      problem: track, transferable: false, total_initial_points: String(pts), total_impact_points: '0',
      total_awarded: String(pts), total_note_points: '0', total_returned_points: '0',
      total_award_budgets: String(pts), total_reserved_points: '0',
    },
    rows: [{
      id: 'r-' + track, status: 'credited', githubAuthorId: String(authorId), authorPoints: String(pts),
      reservePoints: '0', returnedPoints: '0', settledImpactPoints: '0', edges: [], submittedAt: after(20), title: track,
    }],
  });
  const trackActivity = {
    'keccak-proving': {...feed, offset: 0, checkedAt: after(60)},
    'yang-mills': {...simpleFeed('yang-mills', 303, 0), count: '0', rows: []},
    'rattle-json-ratchets': {...simpleFeed('rattle-json-ratchets', 505, 0), protocolVersion: 6, count: '0', rows: []},
    'verified-wasm': {...simpleFeed('verified-wasm', 606, 0), protocolVersion: 6, count: '0', rows: []},
    ...Object.fromEntries(initiativeIds.filter(id => id !== 'keccak-proving').map((id, idx) => [id, simpleFeed(id, 400 + idx, 225)])),
  };
  const pnpProblem = {
    descriptor: {id: 'p-vs-np', repository: 'MuncleUscles/p-vs-np', branch: 'research', configBranch: 'main', protocol: {repository: 'MuncleUscles/pnp.fun', commit: commit('1')}},
    policyHash: deployments['p-vs-np'].policy,
    policy: {version: 6, objective: 'Explore P versus NP with machine-checked Lean proofs.'},
    deployment: {
      protocolVersion: 5, problem: 'p-vs-np', repository: 'MuncleUscles/p-vs-np', branch: 'research',
      chainId: 61999, contract: deployments['p-vs-np'].ledger, codeHash: hash('c'),
      verifier: address('1'), executor: address('2'), windowSeconds: 300, minimumGitHubAccountAgeDays: 30, legacyLedgers: [],
    },
  };
  const ymProblem = {
    descriptor: {id: 'yang-mills', repository: 'MuncleUscles/yang-mills', branch: 'research', configBranch: 'main', protocol: {repository: 'MuncleUscles/pnp.fun', commit: commit('1')}},
    policyHash: deployments['yang-mills'].policy,
    policy: {version: 6, objective: 'Explore Yang-Mills mass gap with machine-checked Lean proofs.'},
    deployment: {
      protocolVersion: 5, problem: 'yang-mills', repository: 'MuncleUscles/yang-mills', branch: 'research',
      chainId: 61999, contract: deployments['yang-mills'].ledger, codeHash: hash('d'),
      verifier: address('1'), executor: address('2'), windowSeconds: 300, minimumGitHubAccountAgeDays: 30, legacyLedgers: [],
    },
  };
  const startedAt = new Date(Date.now() - 5000).toISOString(), completedAt = new Date().toISOString();
  const pnpSnapshot = validateOpenSnapshot({
    version: 1, identity: openSnapshotIdentity(pnpProblem), readMode: 'latest-final', atomic: false,
    startedAt, completedAt,
    reads: [
      {call: ['get_config', []], at: startedAt},
      {call: ['count_contributions', []], at: startedAt},
      {call: ['get_points', [pnpProblem.deployment.verifier]], at: completedAt},
    ],
    config: openNativeConfiguration(pnpProblem),
    count: '0', offset: 0, records: [], impacts: [],
    points: {
      problem: 'p-vs-np', transferable: false, total_initial_points: '0', total_impact_points: '0',
      total_awarded: '0', total_note_points: '0', total_returned_points: '0', total_award_budgets: '0', total_reserved_points: '0',
    },
  }, pnpProblem);
  const makeFed = (prob) => collectFederationSnapshot({
    problem: prob,
    now: () => completedAt,
    read: async (method) => {
      if (method === 'get_config') return openNativeConfiguration(prob);
      if (method === 'get_federation_state') {
        return {
          version: 1, state_revision: '1', external_results: '0', external_authors: '0', attribution_cases: '0',
          attribution_accounts: '0', author_claims: '0', research_records: '0',
          total_points: '0', wallet_points: '0', unclaimed_points: '0', total_award_budgets: '0',
          total_reserved_points: '0', total_initial_points: '0', total_impact_points: '0', total_returned_points: '0',
          capabilities: {
            zero_award_source_registration: true, initial_credit_corrections: true, explicit_future_impact_routes: true,
            github_author_wallet_claims: true, historical_impact_rewrite: false, revocation: false, transferable: false,
          },
        };
      }
      throw Error('unexpected ' + method);
    },
  });
  fs.writeFileSync(path.join(siteDir, 'ledger-snapshot.json'), JSON.stringify(pnpSnapshot));
  fs.writeFileSync(path.join(siteDir, 'federation-snapshot.json'), JSON.stringify(await makeFed({
    ...pnpProblem, federation: true,
  })));
  fs.mkdirSync(path.join(siteDir, 'tracks/yang-mills'), {recursive: true});
  fs.writeFileSync(path.join(siteDir, 'tracks/yang-mills/federation.json'), JSON.stringify(await makeFed({
    ...ymProblem, federation: true,
  })));
  const rattleProblem = {
    descriptor: {id: 'rattle-json-ratchets', repository: 'MuncleUscles/rattle-json-ratchets', branch: 'research', configBranch: 'main', protocol: {repository: 'MuncleUscles/pnp.fun', commit: commit('1')}},
    policyHash: deployments['rattle-json-ratchets'].policy,
    policy: {version: 8, objective: 'Build a machine-verified Rattle + AnTT RFC 8259 JSON parser.'},
    deployment: {
      protocolVersion: 6, problem: 'rattle-json-ratchets', repository: 'MuncleUscles/rattle-json-ratchets', branch: 'research',
      chainId: 61999, contract: deployments['rattle-json-ratchets'].ledger, codeHash: hash('e'),
      verifier: address('1'), executor: address('2'), windowSeconds: 300, minimumGitHubAccountAgeDays: 30, legacyLedgers: [],
    },
  };
  const vwasmProblem = {
    descriptor: {id: 'verified-wasm', repository: 'MuncleUscles/verified-wasm', branch: 'research', configBranch: 'main', protocol: {repository: 'MuncleUscles/pnp.fun', commit: commit('1')}},
    policyHash: deployments['verified-wasm'].policy,
    policy: {version: 8, objective: 'Formally verify and optimize a W3C WebAssembly subset runtime and x86-64 JIT in Rattle + AnTT.'},
    deployment: {
      protocolVersion: 6, problem: 'verified-wasm', repository: 'MuncleUscles/verified-wasm', branch: 'research',
      chainId: 61999, contract: deployments['verified-wasm'].ledger, codeHash: hash('f'),
      verifier: address('1'), executor: address('2'), windowSeconds: 300, minimumGitHubAccountAgeDays: 30, legacyLedgers: [],
    },
  };
  fs.writeFileSync(path.join(siteDir, 'problem.json'), JSON.stringify({
    ...pnpProblem, federation: true, trackActivity,
    trackProblems: {
      'yang-mills': {...ymProblem, federation: true},
      'rattle-json-ratchets': {...rattleProblem, federation: false},
      'verified-wasm': {...vwasmProblem, federation: false},
    },
  }));

  const standings = publishedStandings(siteDir, {now: () => completedAt});
  assert.ok(standings.selections[initiativeScope], 'ethereum-pq combined standings published');
  assert.ok(standings.selections.all, 'all-tracks combined standings published');
  const ethpqRows = standings.selections[initiativeScope].rows;
  assert.deepEqual(ethpqRows.find(r => r.id === '202'), {
    id: '202', rank: 1, initial_points: '2508', impact_points: '0', points: '2508', unclaimed_points: '0',
  });
  assert.deepEqual(ethpqRows.find(r => r.id === '101'), {
    id: '101', rank: 2, initial_points: '225', impact_points: '692', points: '917', unclaimed_points: '0',
  });
  assert.deepEqual(standings.selections.all.rows.find(r => r.id === '101'), {
    id: '101', rank: 2, initial_points: '225', impact_points: '692', points: '917', unclaimed_points: '0',
  });
});

test('ethpq/changelog/index.html has permanent date and entry anchors, linked tracks, JSON link, and nav/footer/research links', t => {
  const out = tempDir(t);
  publishInitiativePages(out, 'abc123');
  const read = rel => fs.readFileSync(path.join(out, rel), 'utf8');
  const ethpqLog = read('ethpq/changelog/index.html');
  const ethpqHome = read('ethpq/index.html');
  const ethpqResearch = read('ethpq/research/index.html');
  const pnpRedirect = read('ethereum-pq/changelog/index.html');

  assert.ok(ethpqLog.includes('<link rel="canonical" href="https://ethpq.org/changelog/">'));
  assert.ok(ethpqLog.includes('class="theme-ethpq"'));
  assert.ok(ethpqLog.includes('<p class="eyebrow">ethpq</p>'));
  assert.ok(ethpqLog.includes('href="../changelog.json"'));
  const ethpqEntries = updates.entries.filter(isEthpqChangelogEntry);
  // Every distinct date has an id="YYYY-MM-DD" anchor and self-link.
  for (const date of new Set(ethpqEntries.map(e => e.date))) {
    assert.ok(ethpqLog.includes(`<li id="${date}"><h2><a href="#${date}"><time datetime="${date}">`), date);
  }
  // Every entry has a unique <article id="..."> and a matching # permalink.
  const articleIds = [...ethpqLog.matchAll(/<article id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(articleIds.length, ethpqEntries.length);
  assert.equal(new Set(articleIds).size, ethpqEntries.length);
  for (const id of articleIds) assert.ok(ethpqLog.includes(`class="log-anchor" href="#${id}"`), id);
  // Affected tracks on ethpq/changelog/ link into the ethpq app track pages.
  assert.ok(ethpqLog.includes('href="../app/#/problems/pq-evm-blueprints">On-Chain Blueprints</a>'));
  assert.ok(ethpqLog.includes('href="../app/#/problems/keccak-proving">Keccak Optimization</a>'));
  assert.ok(ethpqLog.includes('href="../app/#/problems/pq-ratchets">EVM &amp; Circuit Ratchets</a>'));
  // ethpq home footer, /research/ jump bar & footer, and /ethereum-pq/changelog/ redirect all link to ethpq.org/changelog/.
  assert.ok(ethpqHome.includes('<a href="changelog/">Changelog</a>'));
  assert.ok(ethpqResearch.includes('<a href="../changelog/">Changelog</a>'));
  assert.ok(pnpRedirect.includes('https://ethpq.org/changelog/'));
});
