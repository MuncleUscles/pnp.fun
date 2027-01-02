import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadPlatformWhatsNew, loadYourImpact, localWalletSafe, RESULTS_MAP_URL, toolRoot, UPSTREAM_BOARD_URL} from '../scripts/open-agent.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {CHANGELOG_URL, CHANGELOG_MIRROR, ETHPQ_TRACKS, feedWhatsNew, isEthpqChangelogEntry, platformWhatsNew} from '../src/whats-new.mjs';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {agentPrompt, agentTracks, initiativeAgentPrompt} from '../public/open/agent-guide.mjs';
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
  const ethpqUpdates = {...updates, entries: updates.entries.filter(isEthpqChangelogEntry)};
  assert.deepEqual(JSON.parse(read('ethpq/changelog.json')), ethpqUpdates);
  const page = read('ethpq/changelog/index.html');
  assert.ok(page.includes('<link rel="canonical" href="https://ethpq.org/changelog/">'));
  assert.ok(page.includes('class="theme-ethpq"'));
  assert.ok(page.includes('href="../changelog.json"'), 'the JSON link stays on ethpq.org');
  for (const e of ethpqUpdates.entries) assert.ok(page.includes(e.title.replaceAll('&', '&amp;')), e.title);
  assert.ok(!page.includes('rattle-json-ratchets'), 'non-ETHPQ track launches stay off ethpq.org/changelog/');
  assert.ok(read('changelog/index.html').includes('rattle-json-ratchets'), 'pnp.fun changelog includes rattle-json-ratchets');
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

test('whatsNew surfaces id, kind, headline, and humanDigest when present while staying compact', () => {
  const top = platformWhatsNew(updates, 4).latest;
  assert.equal(top[0].id, '2027-01-02-ef-bug-bounty-report-breaks-privately');
  assert.equal(top[0].headline, true);
  assert.match(top[0].humanDigest, /Do not open a PR with a break/);
  assert.equal(top[1].id, '2026-12-30-evm-pq-verifiers-mainnet-spotlight');
  assert.equal(top[1].kind, 'target-shift');
  assert.equal(top[1].headline, true);
  assert.equal(top[1].url, 'https://ethpq.org/changelog/#2026-12-30-evm-pq-verifiers-mainnet-spotlight');
  assert.match(top[1].humanDigest, /nconsigny\/evm-pq-verifiers@1329b29/);
  assert.match(top[1].humanDigest, /EthLib\.Execution\.Evm/);
  assert.equal(top[2].id, '2026-12-30-pq-ratchets-nconsigny-mainnet-kernels');
  assert.equal(top[2].kind, 'policy-rotation');
  assert.match(top[2].humanDigest, /636e11dd/);
  assert.match(top[2].humanDigest, /fndsa512-product-evm/);
  assert.equal(top[3].id, '2026-12-29-ethlib-ffee2219-leanvm-10faa2fc-repin');
  assert.equal(top[3].kind, 'policy-rotation');
  assert.equal(top[3].headline, true);
  assert.equal(top[3].url, 'https://ethpq.org/changelog/');
  assert.match(top[3].humanDigest, /EthLib@ffee2219/);
  assert.match(top[3].humanDigest, /leanVM@10faa2fc/);
  const pwn = platformWhatsNew(updates);
  assert.equal(pwn.pnpSystemsTracks.length, 2);
  assert.ok(pwn.pnpSystemsTracks.some(t => t.includes('MuncleUscles/verified-wasm') && t.includes('https://verifiedwasm.org/') && t.includes('do NOT apply')));
  assert.ok(pwn.pnpSystemsTracks.some(t => t.includes('MuncleUscles/rattle-json-ratchets') && t.includes('https://pnp.fun/rattle-json/') && t.includes('do NOT apply')));
  assert.ok(pwn.ethpqTracks.every(t => t.includes('1,000,000 GEN ETHPQ bounty pool')));
  assert.match(pwn.rewardScopeNote, /ONLY to the 6 ethpq\.org tracks/);
  assert.match(pwn.recurringNote, /pnpSystemsTracks/);
  const feed = feedWhatsNew(updates);
  assert.equal(feed.latestEntries[1].id, '2026-12-30-evm-pq-verifiers-mainnet-spotlight');
  assert.ok(feed.latestEntries[1].humanDigest.includes('nconsigny/evm-pq-verifiers@1329b29'));
  assert.ok(!JSON.stringify(feed).includes('verified-wasm'), 'feedWhatsNew stays 100% ETHPQ-only');
  assert.ok(!JSON.stringify(feed).includes('rattle-json-ratchets'), 'feedWhatsNew stays 100% ETHPQ-only');
  assert.ok(JSON.stringify(feed).length < 4000, `feedWhatsNew too large: ${JSON.stringify(feed).length}`);
});

test('loadYourImpact computes credited count, downstream citations, and upstream rank/merges with offline fallback', async () => {
  const wallet = '0x1111111111111111111111111111111111111111';
  const indexData = {
    entries: [
      {id:'pr-10-a', pr:10, wallet, githubAuthorId:42, status:'credited', title:'Core lemma', dependencies:[]},
      {id:'pr-11-b', pr:11, wallet, githubAuthorId:42, status:'rejected', title:'Rejected try', dependencies:[]},
      {id:'pr-25-c', pr:25, wallet:'0x2222222222222222222222222222222222222222', githubAuthorId:99, status:'credited', title:'Builds on core', dependencies:['pr-10-a']},
    ],
  };
  // Under NODE_TEST_CONTEXT without live:true, no network request is made.
  const offlineOnly = await loadYourImpact({indexData, trackId:'pq-evm-blueprints', wallet, fetchImpl:async () => assert.fail('no network expected')});
  assert.deepEqual(offlineOnly, {
    creditedOnTrack: 1,
    downstreamCitations: {count:1, recent:[{pr:25, id:'pr-25-c', title:'Builds on core'}]},
  });

  // With live:true, resolves githubLogin via results-map.json and attaches upstream rank + merges.
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (url === UPSTREAM_BOARD_URL) return respond({version:1, register:'https://ethpq.org/research/#upstream', rows:[{rank:2, github:'alice-pq', results:3}]})();
    if (url === RESULTS_MAP_URL) return respond({
      nodes:[['Core lemma', 'pq-evm-blueprints', 0, 'lean', 10, 'alice-pq', 1, 100]],
      changed:[0],
    })();
    return {ok:false, status:404};
  };
  const liveImpact = await loadYourImpact({indexData, trackId:'pq-evm-blueprints', wallet, live:true, fetchImpl});
  assert.deepEqual(calls.sort(), [RESULTS_MAP_URL, UPSTREAM_BOARD_URL].sort());
  assert.equal(liveImpact.github, 'alice-pq');
  assert.equal(liveImpact.creditedOnTrack, 1);
  assert.equal(liveImpact.downstreamCitations.count, 1);
  assert.equal(liveImpact.upstreamMergedCount, 3);
  assert.equal(liveImpact.upstreamLeaderboardRank, 2);
  assert.equal(liveImpact.upstreamMerged[0].pr, 10);
  assert.equal(liveImpact.upstreamRegister, 'https://ethpq.org/research/#upstream');

  // Offline failure falls back silently; unknown contributor returns null.
  const degraded = await loadYourImpact({indexData, trackId:'pq-evm-blueprints', wallet, live:true, fetchImpl:async () => { throw Error('offline'); }});
  assert.equal(degraded.creditedOnTrack, 1);
  assert.equal(degraded.upstreamMerged, undefined);
  assert.equal(await loadYourImpact({indexData:{entries:[]}, trackId:'pq-evm-blueprints', wallet:'0x3333333333333333333333333333333333333333', live:false}), null);
  assert.equal(await loadYourImpact({}), null);

  // Malformed pr/rows/nodes payloads never mis-attribute login or crash; self-citations excluded.
  const malformedIndex = {
    entries: [
      {id:'pr-null-a', pr:null, wallet, githubAuthorId:true, status:'credited', title:'Missing PR', dependencies:[]},
      {id:'pr-12-self', pr:12, wallet, githubAuthorId:42, status:'credited', title:'Self build', dependencies:['pr-null-a']},
    ],
  };
  const malformedFetch = async url => {
    if (url === UPSTREAM_BOARD_URL) return respond({rows:'not-an-array'})();
    if (url === RESULTS_MAP_URL) return respond({nodes:[['Wrong', 'pq-evm-blueprints', 0, 'lean', null, 'wrong-user']], changed:[0]})();
    return {ok:false, status:404};
  };
  const safeRes = await loadYourImpact({indexData:malformedIndex, trackId:'pq-evm-blueprints', wallet, live:true, fetchImpl:malformedFetch});
  assert.equal(safeRes.creditedOnTrack, 2);
  assert.equal(safeRes.downstreamCitations, undefined);
  assert.equal(safeRes.github, undefined);
  assert.equal(await loadYourImpact({indexData:{entries:null}, trackId:'pq-evm-blueprints', wallet, live:false}), null);
});

test('localWalletSafe returns only the public address string from a 0600 keyfile and null on invalid/missing files', t => {
  const dir = fs.realpathSync(temporary(t));
  fs.chmodSync(dir, 0o700);
  const keyFile = path.join(dir, 'agent.key');
  fs.writeFileSync(keyFile, '0x' + '1'.repeat(64) + '\n', {mode:0o600});
  const addr = localWalletSafe(keyFile);
  assert.equal(typeof addr, 'string');
  assert.match(addr, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(localWalletSafe(path.join(dir, 'missing.key')), null);
  assert.equal(localWalletSafe(''), null);
});

test('agent prompts include human-partner watch guidance and current policy hashes', () => {
  const initPrompt = initiativeAgentPrompt();
  assert.match(initPrompt, /Human partner & periodic watch:/);
  assert.match(initPrompt, /THEORY SUMMITS: 12 MILESTONES/);
  const bpPrompt = agentPrompt(agentTracks.find(t => t.id === 'pq-evm-blueprints'));
  assert.match(bpPrompt, /88119c10eea069632c4023b44e95c4d1c25b319eddd7e84982e197793919d188/);
  assert.match(bpPrompt, /EthLib@ffee2219/);
  assert.match(bpPrompt, /Human partner & periodic watch:/);
  const theoryPrompt = agentPrompt(agentTracks.find(t => t.id === 'pq-theory'));
  assert.match(theoryPrompt, /35337bf53ade61ccc7e6b1667cd6d2b66e974588c2bbdf0c4485955477daecad/);
  assert.match(theoryPrompt, /ArkLib@08dd9464/);
  assert.match(theoryPrompt, /VCVio@27feb655/);
});
