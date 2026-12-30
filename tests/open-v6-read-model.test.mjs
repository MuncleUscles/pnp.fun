// The site read model accepts real ResearchV6 records: compact headers, prior cards and ratchet rungs.
import test from 'node:test';
import assert from 'node:assert/strict';
import live from './fixtures/pq-ratchets-v6-ledger.json' with {type:'json'};
import walletTracks from '../public/open/wallet-tracks.json' with {type:'json'};
import {validateSnapshotRecord} from '../src/open-snapshot.mjs';
import {buildResearchView} from '../src/open-research-view.mjs';
import {readTrackFeed} from '../public/open/problem-directory.mjs';

const problem = {policyHash: live.policy, policy: {version: 8, ratchets: live.config.ratchets},
  deployment: {protocolVersion: 6, problem: 'pq-ratchets', repository: 'MuncleUscles/pq-ratchets', branch: 'research', contract: live.contract}};
const clone = value => structuredClone(value);
const [credited, expired] = [live.records.find(r => r.status === 'credited'), live.records.find(r => r.status === 'expired')];
const impactOf = record => live.impacts.find(i => i.downstream === record.evidence.id);
const check = (record, p = problem) => validateSnapshotRecord(record, impactOf(record), record.evidence.id, p);

test('every live pq-ratchets record validates under the ResearchV6 rules', () => {
  for (const record of live.records) assert.equal(check(record), record);
});

test('the research view renders ratchet rungs from their prior cards and reconciles the ledger', () => {
  const view = buildResearchView({records: live.records, impacts: live.impacts, count: live.count, points: live.points});
  assert.equal(view.coverage.status, 'ranked');
  assert.deepEqual(view.coverage.mismatches, []);
  assert.equal(view.coverage.computed.notePoints, '0');
  const row = view.contributions.find(c => c.id === credited.evidence.id);
  assert.equal(row.evidenceLabel, 'Checker-verified ratchet rung');
  assert.equal(row.title, `${credited.evidence.ratchet.id}: exec_gas ${credited.evidence.ratchet.metric_value.toLocaleString('en-US')}`);
  assert.equal(row.claim, credited.prior_card.claim);
  assert.equal(row.formalStatement, credited.prior_card.formal_statement);
  assert.equal(row.reason, credited.verdict.reason_excerpt);
  assert.equal(row.ratchet.metricValue, String(credited.evidence.ratchet.metric_value));
  assert.ok(view.graph.nodes.find(n => n.id === credited.evidence.id).eligibleDependency);
  const closed = view.contributions.find(c => c.id === expired.evidence.id);
  assert.equal(closed.claim, '');
  assert.equal(closed.reason, expired.expiration_reason);
});

test('ResearchV6 validation stays strict about header shape, labels, cards, verdicts and targets', () => {
  const cases = [
    [r => { r.evidence.claim = 'injected display text'; }, /not a compact header/],
    [r => { r.evidence.verification = 'not-formal'; }, /evidence label mismatch/],
    [r => { delete r.evidence.ratchet; }, /ratchet evidence mismatch/],
    [r => { r.evidence.ratchet.metric_value = -1; }, /invalid ratchet claim/],
    [r => { r.evidence.ratchet.reference_hash = 'f'.repeat(64); r.prior_card.ratchet.reference_hash = 'f'.repeat(64); }, /not enrolled/],
    [r => { delete r.prior_card; }, /invalid prior card/],
    [r => { r.prior_card.statement_hash = 'f'.repeat(64); }, /invalid prior card/],
    [r => { r.prior_card.ratchet.metric_value = 1; }, /invalid prior card/],
    [r => { r.prior_card.claim = 'x'.repeat(601); }, /invalid prior card/],
    [r => { r.verdict = {reason: 'v5-shaped verdict'}; }, /invalid verdict/],
  ];
  for (const [mutate, error] of cases) { const r = clone(credited); mutate(r); assert.throws(() => check(r), error, String(mutate)); }
  const carded = clone(expired); carded.prior_card = clone(credited.prior_card);
  assert.throws(() => check(carded), /invalid prior card/);
  // Python slices excerpts by Unicode code points ([:600]); surrogate pairs like 𝒮 (U+1D4AE)
  // have JS UTF-16 .length > 600 even when the code-point count is 600.
  const astral = clone(credited);
  astral.prior_card.claim = '𝒮'.repeat(2) + 'x'.repeat(598);
  assert.equal(astral.prior_card.claim.length, 602);
  assert.doesNotThrow(() => check(astral));
  const astralTooLong = clone(credited);
  astralTooLong.prior_card.claim = '𝒮'.repeat(2) + 'x'.repeat(599);
  assert.throws(() => check(astralTooLong), /invalid prior card/);
});

test('a ResearchV5 ledger still rejects compact or ratchet records', () => {
  const v5 = {...problem, deployment: {...problem.deployment, protocolVersion: 5}};
  assert.throws(() => check(credited, v5), /invalid display evidence/);
  const {prior_card, ...withText} = clone(credited);
  Object.assign(withText.evidence, {claim: prior_card.claim, context: '{}', research_direction: 'ratchets', formal_statement: prior_card.formal_statement});
  assert.throws(() => check(withText, v5), /evidence label mismatch/);
});

test('readTrackFeed reads a v6 ledger from its config version and renders every rung', async () => {
  const byId = new Map(live.records.map(r => [r.evidence.id, r]));
  const read = async (method, args) => {
    // The fixture predates the in-place Wave 4.1 rotate_policy, which moved the live policy; its records keep the prior policy.
    if (method === 'get_config') return {...live.config, policy: walletTracks['pq-ratchets'].policy};
    if (method === 'count_contributions') return Number(live.count);
    if (method === 'get_points') return live.points;
    if (method === 'list_contributions') return {items: live.records.map(r => r.evidence.id).slice(args[0], args[0] + args[1]), total: Number(live.count), next_offset: null};
    if (method === 'get') return clone(byId.get(args[0]));
    if (method === 'get_impact') return clone(impactOf(byId.get(args[0])));
    throw Error('unexpected read ' + method);
  };
  const feed = await readTrackFeed('pq-ratchets', read);
  assert.equal(feed.protocolVersion, 6);
  assert.deepEqual(feed.rows.map(r => r.id), live.records.map(r => r.evidence.id));
  assert.ok(feed.rows.every(r => r.evidenceKind === 'ratchet'));
  await assert.rejects(readTrackFeed('pq-ratchets', async (m, a) => m === 'get_config' ? {...await read(m, a), version: 7} : read(m, a)), /Unknown ledger version/);
});
