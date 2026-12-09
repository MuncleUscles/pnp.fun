import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadPlatformWhatsNew, toolRoot} from '../scripts/open-agent.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {CHANGELOG_URL, CHANGELOG_MIRROR, ETHPQ_TRACKS, feedWhatsNew, platformWhatsNew} from '../src/whats-new.mjs';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {agentTracks} from '../public/open/agent-guide.mjs';
import updates from '../public/open/changelog.json' with {type:'json'};

const entry = (title, extra = {}) => ({date:'2026-12-07', title, summary:'Notes for ' + title, tracks:['pq-ratchets'], url:'https://ethpq.org/', ...extra});
const respond = body => async () => ({ok:true, json:async () => body});
const temporary = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-surfacing-')); t.after(() => fs.rmSync(dir, {recursive:true, force:true})); return dir; };

test('the two pre-launch pq-ratchets entries are marked superseded and the launch entry is not', () => {
  const superseded = updates.entries.filter(e => e.superseded);
  // Newer releases may be prepended; the two superseded entries sit directly below the launch entry.
  const launch = updates.entries.findIndex(e => e.title.startsWith('Post-Quantum EVM & Circuit Ratchets (pq-ratchets) opens'));
  assert.ok(launch >= 0);
  assert.deepEqual(superseded.map(e => updates.entries.indexOf(e)), [launch + 1, launch + 2]);
  for (const e of superseded) assert.ok(e.summary.startsWith('[Superseded — pq-ratchets is now live at https://github.com/MuncleUscles/pq-ratchets; see the launch entry above.] Launch pending'), e.title);
  assert.equal(updates.entries[launch].superseded, undefined);
  assert.equal(updates.entries[0].superseded, undefined);
  assert.ok(!updates.entries.filter(e => !e.superseded).some(e => e.summary.startsWith('Launch pending')), 'no live entry still says launch pending');
});

test('the active track list matches the deployed ETHPQ tracks', () => {
  assert.deepEqual(ETHPQ_TRACKS.map(t => t.id).sort(), [...initiativeIds].sort());
  for (const t of ETHPQ_TRACKS) assert.equal(agentTracks.find(a => a.id === t.id)?.repository, t.repository, t.id);
});

test('loadPlatformWhatsNew prefers the live changelog and skips superseded entries', async () => {
  const calls = [];
  const live = {version:1, entries:[entry('Newest'), entry('Old news', {summary:'[Superseded — x] old'}), entry('Flagged', {superseded:true}), entry('Second'), entry('Third'), entry('Fourth')]};
  const result = await loadPlatformWhatsNew({live:true, fetchImpl:async (url, options) => { calls.push(url); assert.ok(options.signal); return respond(live)(); }});
  assert.deepEqual(calls, [CHANGELOG_URL]);
  assert.equal(result.changelog, CHANGELOG_URL);
  assert.equal(result.githubMirror, CHANGELOG_MIRROR);
  assert.deepEqual(result.latest.map(e => e.title), ['Newest', 'Second', 'Third']);
  assert.deepEqual(Object.keys(result.latest[0]), ['date', 'title', 'tracks', 'url']);
  assert.equal(result.ethpqTracks.length, 6);
  assert.ok(result.ethpqTracks.some(t => t.startsWith('MuncleUscles/pq-ratchets (NEW')));
  assert.ok(result.ethpqTracks.at(-1).startsWith('MuncleUscles/pq-theory (NEW'));
  assert.match(result.recurringNote, /EVERY recurring loop tick/);
});

test('loadPlatformWhatsNew falls back to the bundled changelog when the live read fails or is not a changelog', async () => {
  const bundled = updates.entries.filter(e => !e.superseded).slice(0, 3).map(e => e.title);
  const failures = [
    async () => { throw Error('offline'); },
    respond({error:'not a changelog'}),
    async () => ({ok:false, status:503, json:async () => assert.fail('a failed response is not read')}),
    respond({entries:[{title:'missing date and summary'}]}),
  ];
  for (const fetchImpl of failures) {
    const result = await loadPlatformWhatsNew({live:true, fetchImpl});
    assert.deepEqual(result.latest.map(e => e.title), bundled);
    assert.ok(!result.latest.some(e => e.title.startsWith('Opening soon')));
  }
});

test('loadPlatformWhatsNew makes no request under the test runner unless asked, and survives a missing bundle', async t => {
  assert.ok(process.env.NODE_TEST_CONTEXT);
  const offline = await loadPlatformWhatsNew({fetchImpl:async () => assert.fail('no request expected')});
  assert.equal(offline.latest[0].title, updates.entries[0].title);
  const empty = await loadPlatformWhatsNew({live:false, root:temporary(t)});
  assert.deepEqual(empty.latest, []);
  assert.equal(empty.ethpqTracks.length, 6);
  assert.equal(path.resolve(toolRoot, 'public/open/changelog.json'), path.resolve(import.meta.dirname, '../public/open/changelog.json'));
});

test('feed whatsNew stays compact with truncated summaries', () => {
  const long = entry('Long', {summary:'x'.repeat(500)});
  const block = feedWhatsNew({entries:[long, entry('Short')]});
  assert.equal(block.changelogUrl, CHANGELOG_URL);
  assert.equal(block.githubChangelogUrl, CHANGELOG_MIRROR);
  assert.deepEqual(block.activeEthpqTracks.find(t => t.id === 'pq-ratchets'), {id:'pq-ratchets', repository:'MuncleUscles/pq-ratchets', policyVersion:8, kind:'ratchet (no Lean)'});
  assert.equal(block.latestEntries[0].summary.length, 220);
  assert.equal(block.latestEntries[1].summary, 'Notes for Short');
  assert.ok(JSON.stringify(feedWhatsNew(updates)).length < 4000);
  assert.deepEqual(platformWhatsNew(null).latest, []);
});

test('the ethpq.org folder gets its own changelog page and JSON; activity and progress feeds carry whatsNew', t => {
  const out = temporary(t);
  const snapshot = {version:2, checkedAt:'2026-12-06T00:00:00.000Z', tracks:{}};
  const progress = {version:2, checkedAt:'2026-12-06T00:00:00.000Z', complete:true, pending:0, results:[], leaders:[]};
  publishInitiativePages(out, 'abc123', snapshot, false, progress);
  const read = file => fs.readFileSync(path.join(out, file), 'utf8');
  assert.deepEqual(JSON.parse(read('ethpq/changelog.json')), updates);
  const page = read('ethpq/changelog/index.html');
  assert.ok(page.includes('<link rel="canonical" href="https://ethpq.org/changelog/">'));
  assert.ok(page.includes('class="theme-ethpq"'));
  assert.ok(page.includes('href="../changelog.json"'), 'the JSON link stays on ethpq.org');
  for (const e of updates.entries) assert.ok(page.includes(e.title.replaceAll('&', '&amp;')), e.title);
  assert.ok(read('changelog/index.html').includes('href="/changelog.json"'), 'pnp.fun keeps its own link');
  for (const [file, original] of [['ethereum-pq/activity.json', snapshot], ['ethereum-pq/progress.json', progress]]) {
    const {whatsNew, ...rest} = JSON.parse(read(file));
    assert.deepEqual(rest, original, file);
    assert.deepEqual(whatsNew, feedWhatsNew(updates), file);
    assert.ok(!whatsNew.latestEntries.some(e => e.title.startsWith('Opening soon')), file);
  }
});

test('the Pages workflow publishes the changelog, agent directory and llms.txt to ethpq.org', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  const step = workflow.slice(workflow.indexOf('- name: Publish the initiative page to ethpq.org'));
  assert.ok(step.includes('cp ../site/ethpq/changelog.json ../site/ethpq/agent.json ../site/ethpq/llms.txt .'));
  assert.ok(step.includes('mkdir -p app blueprints changelog'));
  assert.ok(step.includes('cp ../site/ethpq/changelog/index.html changelog/index.html'));
  assert.ok(step.indexOf('cp ../site/ethpq/changelog/index.html') < step.indexOf('git add --all'));
});
