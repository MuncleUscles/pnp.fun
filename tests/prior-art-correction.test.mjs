// Prior-art correction (offline): a retired milestone's statement can be enrolled again under a new id,
// and holdbacks need a merged upstream source. Mirrors tests/direct/test_prior_art_correction.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {milestoneAdditions, milestoneRetirements, validateMilestones, validatePolicyMilestones} from '../src/open-policy-v7.mjs';
import {loadOpenProblem, openNativeConfiguration, sha256} from '../src/open-research.mjs';
import {validateSnapshotConfig} from '../src/open-snapshot.mjs';
import {assertHoldbackSources, executeUpgrade, upgradePlan} from '../scripts/upgrade-open-v6.mjs';
import {ROOT, json, hash, address, KECCAK, CODE_HASH, tempDir, v8Policy, writeProblem} from './fixtures/open-v6-moved.mjs';

const CODE = fs.readFileSync(path.join(ROOT, 'contracts/research_v6.py'), 'utf8');
const REASON = 'The upstream source was wrong; withdrawn so the milestone can be enrolled with corrected prior art.';
const EXT_BAD = 'external-' + 'a'.repeat(32), EXT_GOOD = 'external-' + 'b'.repeat(32), EXT_OPEN = 'external-' + 'c'.repeat(32);
const OLD = {id: 'summit', title: 'Signature aggregation summit theorem', statement_hash: hash('1'), bonus_points: 1000, reserve_bps: 4000,
  prior_art: {external_result: EXT_BAD, holdback_bps: 2500}};
const NEW = {id: 'summit-v2', title: 'Signature aggregation summit, corrected', statement_hash: hash('1'), bonus_points: 1000, reserve_bps: 4000,
  prior_art: {external_result: EXT_GOOD, holdback_bps: 1000}};
const strings = m => ({...m, bonus_points: String(m.bonus_points), reserve_bps: String(m.reserve_bps)});
const GRACE_NONE = {previous: '', until: 0, open: false};

test('validateMilestones: a retired entry may share a hash with a live one; two live entries may not; ids stay unique', () => {
  const retired = {...OLD, retired: {reason: REASON}};
  assert.deepEqual(validateMilestones([retired, NEW], {allowRetirement: true}).map(m => m.id), ['summit', 'summit-v2']);
  assert.deepEqual(validateMilestones([NEW, {...OLD, retired: {reason: REASON}}], {allowRetirement: true}).length, 2);       // order does not matter
  assert.throws(() => validateMilestones([OLD, NEW], {allowRetirement: true}), /unique milestone statement_hash/);              // no marker
  assert.throws(() => validateMilestones([retired, NEW, {...NEW, id: 'summit-v3'}], {allowRetirement: true}), /unique milestone statement_hash/);
  assert.throws(() => validateMilestones([retired, {...NEW, id: 'summit'}], {allowRetirement: true}), /unique milestone slug/);  // retired ids are never reused
  assert.throws(() => validateMilestones([retired, NEW]), /exact milestone fields/);                                           // marker only where the policy file allows it
  // Live ledger shape: retired flag and ids named by the caller.
  const liveRetired = {...strings(OLD), retired: true, retired_reason: REASON};
  assert.equal(validateMilestones([liveRetired, strings(NEW)], {allowString: true, allowClaimState: true}).length, 2);
  assert.throws(() => validateMilestones([strings(OLD), strings(NEW)], {allowString: true, allowClaimState: true}), /unique milestone statement_hash/);
  assert.equal(validateMilestones([OLD, NEW], {retiredIds: new Set(['summit'])}).length, 2);
});

test('validatePolicyMilestones accepts a policy listing a retired and a live milestone on one hash and rejects two live', () => {
  const policy = extra => ({...v8Policy([KECCAK]), milestones: extra});
  assert.equal(validatePolicyMilestones(policy([{...OLD, retired: {reason: REASON}}, NEW])).length, 2);
  assert.throws(() => validatePolicyMilestones(policy([OLD, NEW])), /unique milestone statement_hash/);
});

test('milestoneAdditions and milestoneRetirements: retire and re-enrol in one change set', () => {
  const live = [strings(OLD)];
  const wanted = [{...OLD, retired: {reason: REASON}}, NEW];
  assert.deepEqual(milestoneAdditions(live, wanted), [NEW]);
  assert.deepEqual(milestoneRetirements(live, wanted), [{id: 'summit', reason: REASON}]);
  // Already retired live, marker kept or dropped: the new entry is still an addition and nothing is retired twice.
  const liveRetired = [{...strings(OLD), retired: true, retired_reason: REASON}];
  assert.deepEqual(milestoneAdditions(liveRetired, wanted), [NEW]);
  assert.deepEqual(milestoneRetirements(liveRetired, wanted), []);
  assert.deepEqual(milestoneAdditions(liveRetired, [OLD, NEW]), [NEW]);                       // the live ledger says summit is retired, so the marker is optional
  assert.throws(() => milestoneAdditions(live, [OLD, NEW]), /unique milestone statement_hash/);   // still live on chain: two live entries
});

function problems(t, oldList, newList) {
  const oldDir = tempDir(t), dir = tempDir(t);
  const base = v8Policy([KECCAK]);
  const oldPolicy = {...base, milestones: oldList};
  writeProblem(oldDir, oldPolicy);
  const newPolicy = {...base, milestones: newList, objective: base.objective};
  writeProblem(dir, newPolicy, {priorPolicyHashes: [sha256(json(oldPolicy))]});
  const old = loadOpenProblem(oldDir), problem = loadOpenProblem(dir);
  const constructor = openNativeConfiguration(old);
  const config = {...constructor, window: '300', minimum_account_age_days: '30', ratchets: constructor.ratchets.map(r => ({...r, baseline_value: String(r.baseline_value), min_step_delta: String(r.min_step_delta), hard_bound: String(r.hard_bound)})),
    milestones: constructor.milestones.map(strings)};
  return {old, problem, config};
}
const STATE = {upgrader: address('C'), upgrades_frozen: false, code_revision: '2', current_code_hash: CODE_HASH};

test('upgradePlan builds retire plus enrol in ONE rotate_policy change set', t => {
  const {problem, config} = problems(t, [OLD], [{...OLD, retired: {reason: REASON}}, NEW]);
  const plan = upgradePlan({problem, codeHash: CODE_HASH, config, state: STATE, grace: GRACE_NONE, graceSeconds: 0});
  assert.deepEqual(plan.steps.map(s => s.method), ['rotate_policy']);
  assert.deepEqual(plan.changes, {milestones: [NEW], retire: [{id: 'summit', reason: REASON}]});
  assert.deepEqual(plan.retiredMilestones, ['summit']);
  assert.deepEqual(plan.addedMilestones, [NEW]);
  // After the rotation the live ledger holds a retired and a live entry on one hash: the configuration still verifies and nothing is left to do.
  const rotated = {...config, policy: problem.policyHash,
    milestones: [{...strings(OLD), retired: true, retired_reason: REASON}, strings(NEW)]};
  const after = upgradePlan({problem, codeHash: CODE_HASH, config: rotated, state: STATE, grace: GRACE_NONE, graceSeconds: 0});
  assert.equal(after.rotate, false);
  assert.deepEqual(after.changes, {});
  assert.equal(validateSnapshotConfig(rotated, problem), rotated);
  // Dropping the marker from a later policy file is fine once the ledger retired the entry.
  const {problem: later} = problems(t, [OLD], [OLD, NEW].map((m, i) => i === 0 ? {...m, retired: {reason: REASON}} : m));
  assert.equal(validateSnapshotConfig(rotated, later), rotated);
});

test('a policy file without the retirement marker is refused: two live milestones cannot share a hash', t => {
  assert.throws(() => problems(t, [OLD], [OLD, NEW]), /unique milestone statement_hash/);
});

test('a claimed milestone cannot be retired, so its hash cannot be enrolled again', t => {
  const {problem, config} = problems(t, [OLD], [{...OLD, retired: {reason: REASON}}, NEW]);
  const claimed = {...config, milestones: config.milestones.map(m => ({...m, claimed_by: 'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb', merge_commit: '9'.repeat(40)}))};
  assert.throws(() => upgradePlan({problem, codeHash: CODE_HASH, config: claimed, state: STATE, grace: GRACE_NONE, graceSeconds: 0}), /claimed and cannot be retired/);
});

test('assertHoldbackSources: a holdback needs a merged source; holdback 0 is free; an unmarked result counts as merged', () => {
  const ms = (ext, bps) => ({...NEW, prior_art: {external_result: ext, holdback_bps: bps}});
  const results = {[EXT_GOOD]: {evidence: {}}, [EXT_BAD]: {evidence: {association: 'merged'}}, [EXT_OPEN]: {evidence: {association: 'open-pr-head'}}};
  assertHoldbackSources([ms(EXT_GOOD, 9000), ms(EXT_BAD, 1), ms(EXT_OPEN, 0)], results);
  assert.throws(() => assertHoldbackSources([ms(EXT_OPEN, 1)], results), /open-pr-head source; a holdback needs a merged upstream source/);
  assert.throws(() => assertHoldbackSources([ms(EXT_OPEN, 9000)], results), /merged upstream source/);
  assert.throws(() => assertHoldbackSources([ms('external-' + 'd'.repeat(32), 100)], results), /not registered on the ledger/);
  const {prior_art: _unused, ...plain} = NEW;
  assertHoldbackSources([plain], {});                                                              // no prior art: nothing to read
});

test('executeUpgrade reads the cited external result before rotating and refuses an open-PR holdback', async t => {
  const open = {...NEW, prior_art: {external_result: EXT_OPEN, holdback_bps: 1000}};
  const {problem, config} = problems(t, [OLD], [{...OLD, retired: {reason: REASON}}, open]);
  const run = async association => {
    const calls = [], sent = [];
    const view = async (method, args = []) => {
      calls.push([method, ...args]);
      if (method === 'get_config') return structuredClone(config);
      if (method === 'get_upgrade_state') return STATE;
      if (method === 'get_policy_grace') return GRACE_NONE;
      if (method === 'get_external_result') return {evidence: association === undefined ? {} : {association}};
      assert.fail(method);
    };
    const tx = async (stage, method) => { sent.push(method); throw new Error('stop before sending'); };
    await assert.rejects(executeUpgrade({problem, code: CODE, codeHash: CODE_HASH, view, tx, graceSeconds: 0, verify: async () => config}), /stop before sending/);
    return {calls, sent};
  };
  const openView = async method => method === 'get_config' ? structuredClone(config) : method === 'get_upgrade_state' ? STATE : method === 'get_policy_grace' ? GRACE_NONE : {evidence: {association: 'open-pr-head'}};
  await assert.rejects(executeUpgrade({problem, code: CODE, codeHash: CODE_HASH, view: openView, tx: async () => assert.fail('must not send'), graceSeconds: 0, verify: async () => config}),
    /holdback needs a merged upstream source/);
  const merged = await run('merged');
  assert.deepEqual(merged.sent, ['rotate_policy']);
  assert.ok(merged.calls.some(c => c[0] === 'get_external_result' && c[1] === EXT_OPEN));
  assert.deepEqual((await run(undefined)).sent, ['rotate_policy']);
  // Holdback 0 on an open-PR source needs no ledger read of the result at all.
  const zero = problems(t, [OLD], [{...OLD, retired: {reason: REASON}}, {...NEW, prior_art: {external_result: EXT_OPEN, holdback_bps: 0}}]);
  const calls = [];
  const view = async method => { calls.push(method); return method === 'get_config' ? structuredClone(zero.config) : method === 'get_upgrade_state' ? STATE : GRACE_NONE; };
  await assert.rejects(executeUpgrade({problem: zero.problem, code: CODE, codeHash: CODE_HASH, view, tx: async () => { throw new Error('sent'); }, graceSeconds: 0, verify: async () => zero.config}), /sent/);
  assert.ok(!calls.includes('get_external_result'));
});
