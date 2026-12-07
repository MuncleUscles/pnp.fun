// A ResearchV6 track migrated from ResearchV5 through import_page holds inherited records whose
// evidence.contract is the V5 address. The site must carry the on-chain paged predecessor through
// the activity summary into every page read, and still reject any other foreign contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import live from './fixtures/pq-ratchets-v6-ledger.json' with {type:'json'};
import walletTracks from '../public/open/wallet-tracks.json' with {type:'json'};
import {validateSnapshotRecord, readOpenRecordInheritance, openMigrationHash, openStoredRecord} from '../src/open-snapshot.mjs';
import {readTrackActivity, readTrackPage, readTrackFeed} from '../public/open/problem-directory.mjs';

const ID = 'pq-ratchets';
const V5 = '0x' + 'ab'.repeat(20);
const OTHER = '0x' + 'cd'.repeat(20);
const clone = value => structuredClone(value);
const impactOf = record => live.impacts.find(i => i.downstream === record.evidence.id);

const problem = {policyHash: live.policy, policy: {version: 8, ratchets: live.config.ratchets},
  deployment: {protocolVersion: 6, problem: ID, repository: 'MuncleUscles/' + ID, branch: 'research', contract: live.contract}};

// First INHERITED records become V5-origin copies; the rest stay native.
const INHERITED = 2;
const inheritedIds = new Set(live.records.slice(0, INHERITED).map(r => r.evidence.id));
const records = live.records.map(r => {
  const copy = clone(r);
  if (inheritedIds.has(copy.evidence.id)) copy.evidence.contract = V5;
  return copy;
});
const byId = new Map(records.map(r => [r.evidence.id, r]));
const predecessor = {chain_id: 61999, address: V5, count: INHERITED, pages: 1, root: '1'.repeat(64)};
const inheritanceOf = (record, overrides = {}) => ({inherited: true, predecessor: V5, page: 0,
  original_record_hash: '2'.repeat(64), original_impact_hash: '3'.repeat(64),
  record_hash: openMigrationHash(openStoredRecord(record, problem)), ...overrides});

function chain({config = {}, calls = []} = {}) {
  return async (method, args) => {
    calls.push(method);
    if (method === 'get_config') return {...live.config, policy: walletTracks[ID].policy, paged_predecessor: predecessor, ...config};
    if (method === 'count_contributions') return Number(live.count);
    if (method === 'get_points') return live.points;
    if (method === 'list_contributions') return {items: records.map(r => r.evidence.id).slice(args[0], args[0] + args[1]), total: Number(live.count), next_offset: null};
    if (method === 'get') return clone(byId.get(args[0]));
    if (method === 'get_impact') return clone(impactOf(byId.get(args[0])));
    if (method === 'get_inheritance') {
      const record = byId.get(args[0]);
      return inheritedIds.has(args[0]) ? inheritanceOf(record) : {inherited: false};
    }
    throw Error('unexpected read ' + method);
  };
}

test('regression: without pagedPredecessor an inherited V5 record is rejected as a foreign contract', async () => {
  const [id] = inheritedIds, record = records.find(r => r.evidence.id === id);
  await assert.rejects(readOpenRecordInheritance(record, id, problem, async () => inheritanceOf(record)), /record scope mismatch: foreign contract/);
});

test('readTrackActivity maps the on-chain get_config paged_predecessor into the deployment shape', async () => {
  const summary = await readTrackActivity(ID, chain());
  assert.equal(summary.protocolVersion, 6);
  assert.deepEqual(summary.pagedPredecessor, predecessor);
});

test('readTrackActivity normalizes string and bigint numerics and address case from the chain', async () => {
  const raw = {chain_id: '61999', address: V5.toUpperCase().replace('0X', '0x'), count: 2n, pages: '1', root: predecessor.root};
  const summary = await readTrackActivity(ID, chain({config: {paged_predecessor: raw}}));
  assert.deepEqual(summary.pagedPredecessor, predecessor);
});

test('a track without a predecessor has no pagedPredecessor and makes no extra reads', async () => {
  const calls = [];
  const read = chain({calls, config: {paged_predecessor: undefined}});
  const summary = await readTrackActivity(ID, read);
  assert.equal('pagedPredecessor' in summary, false);
  assert.deepEqual(calls, ['get_config', 'count_contributions', 'get_points']);
});

test('a V5 ledger never reports a pagedPredecessor even if config carries one', async () => {
  const read = chain({config: {version: undefined, paged_predecessor: predecessor}});
  const summary = await readTrackActivity(ID, async (m, a) => {const v = await read(m, a); if (m === 'get_config') delete v.version; return v;});
  assert.equal('pagedPredecessor' in summary, false);
});

test('readTrackActivity rejects a malformed on-chain predecessor', async () => {
  await assert.rejects(readTrackActivity(ID, chain({config: {paged_predecessor: {...predecessor, root: 'xyz'}}})), /Invalid paged predecessor/);
  await assert.rejects(readTrackActivity(ID, chain({config: {paged_predecessor: {address: V5}}})), /Invalid paged predecessor/);
});

test('a configured deployment predecessor wins and must agree with the chain', async t => {
  walletTracks[ID].pagedPredecessor = {...predecessor};
  t.after(() => { delete walletTracks[ID].pagedPredecessor; });
  const summary = await readTrackActivity(ID, chain());
  assert.deepEqual(summary.pagedPredecessor, predecessor);
  await assert.rejects(readTrackActivity(ID, chain({config: {paged_predecessor: {...predecessor, address: OTHER}}})), /configuration mismatch/);
  // Configured but absent on chain: the reviewed deployment still supplies it.
  const bare = await readTrackActivity(ID, chain({config: {paged_predecessor: undefined}}));
  assert.deepEqual(bare.pagedPredecessor, predecessor);
});

test('readTrackFeed validates inherited V5 records on a migrated V6 track and renders every row', async () => {
  const calls = [];
  const feed = await readTrackFeed(ID, chain({calls}));
  assert.deepEqual(feed.rows.map(r => r.id), records.map(r => r.evidence.id));
  assert.deepEqual(calls.filter(m => m === 'get_inheritance').length, INHERITED);
  assert.ok(feed.rows.every(r => r.evidenceKind === 'ratchet'));
});

test('readTrackPage fallback problem carries deployment.pagedPredecessor from the summary', async () => {
  const summary = await readTrackActivity(ID, chain());
  const seen = [];
  const read = chain();
  await readTrackPage(ID, async (m, a) => { if (m === 'get_inheritance') seen.push(a[0]); return read(m, a); }, summary);
  assert.deepEqual(seen.sort(), [...inheritedIds].sort());
});

test('readTrackPage without a summary predecessor fails closed on inherited records', async () => {
  const {pagedPredecessor, ...summary} = await readTrackActivity(ID, chain());
  await assert.rejects(readTrackPage(ID, chain(), summary), /record scope mismatch: foreign contract/);
});

test('an earlier-page read (live browser path) keeps the predecessor via the spread activity summary', async () => {
  const summary = await readTrackActivity(ID, chain());
  const shown = {...summary, offset: 1, rows: []};
  const page = await readTrackPage(ID, chain(), shown, 1);
  assert.equal(page.rows.length, 1);
  const first = await readTrackPage(ID, chain(), {...shown, offset: 0}, 2);
  assert.deepEqual(first.rows.map(r => r.id), records.slice(0, 2).map(r => r.evidence.id));
});

test('an archive read with a supplied V6 problem gains the predecessor from the summary', async () => {
  const summary = await readTrackActivity(ID, chain());
  const page = await readTrackPage(ID, chain(), summary, 2, {problem: {...clone(problem), deployment: {...problem.deployment}}});
  assert.equal(page.rows.length, 2);
});

test('validateSnapshotRecord accepts inherited records and rejects a contract that is not the predecessor', () => {
  const withPredecessor = {...problem, deployment: {...problem.deployment, pagedPredecessor: predecessor}};
  for (const id of inheritedIds) {
    const record = byId.get(id);
    assert.equal(validateSnapshotRecord(record, impactOf(record), id, withPredecessor, inheritanceOf(record)), record);
  }
  const [id] = inheritedIds, record = clone(byId.get(id));
  record.evidence.contract = OTHER;
  assert.throws(() => validateSnapshotRecord(record, impactOf(record), id, withPredecessor, inheritanceOf(record, {predecessor: OTHER})), /paged inheritance commitment mismatch/);
  assert.throws(() => validateSnapshotRecord(record, impactOf(record), id, problem, inheritanceOf(record)), /foreign contract/);
});

test('inheritance commitments are enforced: tampered hash, out-of-range page, missing inheritance', async () => {
  const withPredecessor = {...problem, deployment: {...problem.deployment, pagedPredecessor: predecessor}};
  const [id] = inheritedIds, record = byId.get(id);
  const check = inheritance => validateSnapshotRecord(record, impactOf(record), id, withPredecessor, inheritance);
  assert.throws(() => check(inheritanceOf(record, {record_hash: '9'.repeat(64)})), /commitment mismatch/);
  assert.throws(() => check(inheritanceOf(record, {page: 1})), /commitment mismatch/);
  assert.throws(() => check(undefined), /commitment mismatch/);
  await assert.rejects(readOpenRecordInheritance(record, id, withPredecessor, undefined), /authenticated predecessor record required/);
});

test('a native record claiming a foreign contract on-chain is rejected by the page read', async () => {
  const rogue = new Set(live.records.slice(INHERITED, INHERITED + 1).map(r => r.evidence.id));
  const read = chain();
  const summary = await readTrackActivity(ID, read);
  await assert.rejects(readTrackPage(ID, async (m, a) => {
    const value = await read(m, a);
    if (m === 'get' && rogue.has(a[0])) value.evidence.contract = OTHER;
    if (m === 'get_inheritance' && rogue.has(a[0])) return inheritanceOf(byId.get(a[0]), {predecessor: OTHER});
    return value;
  }, summary), /paged inheritance commitment mismatch|foreign contract/);
});
