import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import goals from '../public/open/research-goals.json' with {type:'json'};
import {creditedRecords, goalTally, goalBoardMarkup, boundsFigureMarkup} from '../public/open/research-figures.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {siteLinks, siteUrl} from '../public/open/initiative-origin.mjs';

const keccak = goals.tracks.find(track => track.id === 'keccak-proving');

test('the transcribed goals are internally consistent', () => {
  for (const track of goals.tracks) {
    assert.match(track.readme, /^https:\/\/github\.com\/MuncleUscles\//);
    assert.equal(new Set(track.goals.map(goal => goal.id)).size, track.goals.length);
    for (const goal of track.goals) {
      assert.ok(['Warm-up','Target','Frontier'].includes(goal.tier), goal.id);
      assert.ok(['proved','refuted','open'].includes(goal.state), goal.id);
      assert.equal(Number.isSafeInteger(goal.pr), goal.state !== 'open', goal.id);
      assert.ok(goal.plain.length > 10, goal.id);
    }
  }
  for (const row of goals.bounds['keccak-proving'].rows) {
    assert.ok(Number.isSafeInteger(row.lower.value) && Number.isSafeInteger(row.lower.pr));
    if (row.upper) assert.ok(row.upper.value >= row.lower.value);
  }
  assert.ok(keccak.goals.some(goal => goal.id === goals.bounds['keccak-proving'].openGoal && goal.state === 'open'));
});

test('only credited records are found, by track and pull request', () => {
  const lookup = creditedRecords([
    {track:'keccak-proving', id:'pr-19-aaa-bbb', status:'credited'},
    {track:'keccak-proving', id:'pr-24-ccc-ddd', status:'rejected'},
    {track:'verified-ethereum', id:'custom', pr:7, status:'credited'},
    {track:'keccak-proving', id:'not-a-pr', status:'credited'},
    null,
  ]);
  assert.equal(lookup('keccak-proving', 19), 'pr-19-aaa-bbb');
  assert.equal(lookup('keccak-proving', 24), undefined);
  assert.equal(lookup('verified-ethereum', 7), 'custom');
  assert.equal(lookup('verified-ethereum', 19), undefined);
});

test('the board counts proofs, refutations and open goals', () => {
  assert.deepEqual(goalTally(keccak.goals), {proved:8, refuted:1, open:1, settled:9, total:10});
  const html = goalBoardMarkup(goals);
  assert.ok(html.includes('<strong>9 of 10</strong> goals settled <span>8 proofs, 1 refutation, 1 open</span>'));
  assert.equal(html.match(/class="goal-cell refuted" href/g).length, 2);
  assert.equal(html.match(/class="goal-cell open" href/g).length, 1);
  assert.ok(html.includes('4 Dec 2026'));
});

test('a settled goal links to its ledger record when one is loaded, otherwise to the pull request', () => {
  const lookup = creditedRecords([{track:'keccak-proving', id:'pr-19-f80d-d6c4', status:'credited'}]);
  const html = goalBoardMarkup(goals, {lookup, base:'/'});
  assert.ok(html.includes('href="/#/contributions/keccak-proving/pr-19-f80d-d6c4"'));
  assert.ok(html.includes('Ledger record, PR 19'));
  assert.ok(html.includes('href="https://github.com/MuncleUscles/keccak-proving/pull/24"'));
  assert.ok(!html.includes('/pull/19"'));
  const open = /<a class="goal-cell open" href="([^"]+)"/.exec(html)[1];
  assert.equal(open, keccak.readme);
});

test('goal text is escaped', () => {
  const html = goalBoardMarkup({transcribed:'2026-12-04', tracks:[{id:'t', name:'<b>T</b>', readme:'https://example.org/"x', openDirections:0,
    goals:[{id:'G<1>', tier:'Target', state:'open', plain:'a < b & "c" is open here'}]}]});
  assert.ok(!html.includes('<b>T</b>') && !html.includes('G<1>') && !html.includes('"c"'));
  assert.ok(html.includes('&lt;b&gt;T&lt;/b&gt;'));
  assert.equal(goalBoardMarkup({tracks:[]}), '');
});

test('the bounds figure shows a settled value, a floor without a ceiling, and a gap', () => {
  const html = boundsFigureMarkup(goals.bounds['keccak-proving']);
  assert.ok(html.includes('settled at exactly 1,600'));
  assert.ok(html.includes('at least 1,602, no ceiling proved yet'));
  assert.ok(html.includes('36,799 gates unaccounted for'));
  assert.ok(html.includes('class="bounds-row focus"><p class="bounds-label"><strong>All 24 rounds</strong>'));
  // 1,601 of 40,000 gates, then a gap of 36,799.
  assert.match(html, /style="left:4\.00\d*%;width:91\.99\d*%"/);
  assert.deepEqual([...html.matchAll(/<span style="left:[\d.]+%">([\d,]+)<\/span>/g)].map(m => m[1]), ['0','10,000','20,000','30,000','40,000']);
  assert.ok(html.includes('<td>None proved</td><td>Unbounded</td>'));
  assert.equal(boundsFigureMarkup({rows:[]}), '');
});

test('the Ethereum page publishes the record between the questions and the agent prompt', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-figures-'));
  publishInitiativePages(out, 'abc123', undefined, false, undefined, creditedRecords([{track:'verified-ethereum', id:'pr-9-x-y', status:'credited'}]));
  const html = fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8');
  const at = text => { const i = html.indexOf(text); assert.ok(i > 0, text); return i; };
  assert.ok(at('id="tracks"') < at('id="record"') && at('id="record"') < at('id="checks"') && at('id="checks"') < at('id="agent"'));
  assert.ok(html.includes('class="goal-board"') && html.includes('class="bounds-figure"'));
  assert.ok(html.includes('href="https://pnp.fun/#/contributions/verified-ethereum/pr-9-x-y"'));
  assert.ok(html.includes('<details class="pin-details" id="pins">'));
  assert.ok(html.includes('<h3>Judge</h3>') && html.includes('What it still trusts'));
  assert.ok(!html.includes('14 cubic cases left'));
  fs.rmSync(out, {recursive:true, force:true});
});

test('the same build publishes the initiative for ethpq.org, pointing back at pnp.fun', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-ethpq-'));
  publishInitiativePages(out, 'abc123', undefined, true, undefined, undefined);
  const html = fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8');
  assert.equal(fs.readFileSync(path.join(out, 'ethpq/CNAME'), 'utf8'), 'ethpq.org\n');
  assert.ok(html.includes('<link rel="canonical" href="https://ethpq.org/">'));
  assert.ok(html.includes('· ethpq — run on pnp.fun</title>'));
  assert.ok(html.includes('<a class="wordmark" href="./">ethpq</a><a class="run-on" href="https://pnp.fun/">run on pnp.fun</a>'));
  assert.ok(html.includes('<link rel="stylesheet" href="https://pnp.fun/style.css?v=abc123">'));
  assert.ok(html.includes('<script type="module" src="https://pnp.fun/initiative.js?v=abc123">'));
  assert.ok(html.includes('href="https://pnp.fun/#/agent/keccak-proving"'));
  assert.ok(html.includes('href="#tracks"') && html.includes('href="#agent"'));
  assert.equal(/(href|src)="\/(?!\/)/.test(html), false);
  // ethpq.org is the page's address now: pnp.fun/ethereum-pq/ only sends visitors there.
  assert.ok(fs.readFileSync(path.join(out, 'ethereum-pq/index.html'), 'utf8').includes('<meta http-equiv="refresh" content="0; url=https://ethpq.org/">'));
  // The move can be undone without losing the page on pnp.fun.
  publishInitiativePages(out, 'abc123', undefined, true, undefined, undefined, {redirected:false});
  const onPnp = fs.readFileSync(path.join(out, 'ethereum-pq/index.html'), 'utf8');
  assert.ok(onPnp.includes('<link rel="canonical" href="https://pnp.fun/ethereum-pq/">') && onPnp.includes('<a class="wordmark" href="/">pnp.fun</a>'));
  fs.rmSync(out, {recursive:true, force:true});
});

test('once moved, pnp.fun/ethereum-pq/ redirects and keeps its data files', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-ethpq-'));
  publishInitiativePages(out, 'abc123', undefined, true, {version:2}, undefined, {redirected:true});
  const stub = fs.readFileSync(path.join(out, 'ethereum-pq/index.html'), 'utf8');
  assert.ok(stub.includes('<meta http-equiv="refresh" content="0; url=https://ethpq.org/">'));
  assert.ok(stub.includes("location.replace('https://ethpq.org/'+location.hash)"));
  // A link shared before the move still gets its preview card.
  assert.ok(stub.includes('<meta property="og:image" content="https://pnp.fun/assets/monkey-post-quantum-signatures-800.webp">'));
  assert.ok(stub.includes('<meta property="og:url" content="https://ethpq.org/">') && stub.includes('<meta property="og:title" content="Apes together migrate'));
  assert.ok(!stub.includes('goal-board'));
  assert.ok(fs.existsSync(path.join(out, 'ethereum-pq/progress.json')));
  assert.ok(fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8').includes('goal-board'));
  fs.rmSync(out, {recursive:true, force:true});
});

test('root paths are pointed at another site only when one is named', () => {
  const html = '<a href="/#/problems">x</a><img src="/assets/a.webp"><a href="#tracks">y</a><a href="//cdn.example/x">z</a><a href="https://github.com/">g</a>';
  assert.equal(siteLinks(html), html);
  assert.equal(siteLinks(html, 'https://pnp.fun'),
    '<a href="https://pnp.fun/#/problems">x</a><img src="https://pnp.fun/assets/a.webp"><a href="#tracks">y</a><a href="//cdn.example/x">z</a><a href="https://github.com/">g</a>');
  assert.equal(siteUrl('/ethereum-pq/progress.json'), '/ethereum-pq/progress.json');
});

test('the Pages workflow publishes ethpq.org after pnp.fun, with a pinned action and no forced push', () => {
  const yaml = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
  const deployed = yaml.indexOf('actions/deploy-pages@');
  const read = yaml.indexOf('repository: MuncleUscles/ethpq.org');
  const pushed = yaml.indexOf('git push origin HEAD:gh-pages');
  assert.ok(deployed > 0 && deployed < read && read < pushed);
  assert.match(yaml, /ssh-key: \$\{\{ secrets\.ETHPQ_DEPLOY_KEY \}\}/);
  assert.match(yaml, /cp \.\.\/site\/ethpq\/index\.html \.\.\/site\/ethpq\/CNAME \.\.\/site\/ethpq\/\.nojekyll \./);
  assert.match(yaml, /git diff --cached --quiet/);
  assert.doesNotMatch(yaml, /--force|push -f|\+HEAD/);
  // The key reaches a step only as an action input, never a shell variable that a script could print.
  assert.doesNotMatch(yaml, /^\s+[A-Z_]+: \$\{\{ secrets\.ETHPQ_DEPLOY_KEY \}\}/m);
  for (const [, ref] of yaml.matchAll(/uses: [\w\/-]+@(\S+)/g)) assert.match(ref, /^[a-f0-9]{40}$/);
});

test('a claim is bound to its track deployment, never to the site the page is served from', () => {
  // ethpq.org is a second front door. Claims signed in the pnp.fun app must keep the domain of the
  // track's deployed contract, so nothing here may take it from the page's own address.
  const wallet = fs.readFileSync('public/open/wallet-submission.mjs', 'utf8');
  assert.match(wallet, /domain:deployment\.origin/);
  assert.doesNotMatch(wallet, /domain:\s*(globalThis\.)?location\./);
  for (const file of ['initiative-page.mjs', 'initiative-live.mjs', 'initiative-origin.mjs']) {
    const source = fs.readFileSync(path.join('public/open', file), 'utf8');
    assert.doesNotMatch(source, /validateClaim|signTypedData|personal_sign|wallet-submission/, file);
  }
});

test('an older activity reading never replaces a newer one on the page', async () => {
  const {supersedes} = await import('../public/open/initiative-live.mjs');
  assert.equal(supersedes('2026-12-04T16:12:08.868Z', undefined), true);
  assert.equal(supersedes('2026-12-04T16:12:08.868Z', '2026-12-04T16:12:08.868Z'), true);
  assert.equal(supersedes('2026-12-04T17:00:00Z', '2026-12-04T16:12:08.868Z'), true);
  assert.equal(supersedes('2026-12-04T15:33:08.903Z', '2026-12-04T16:12:08.868Z'), false);
  assert.equal(supersedes('not a date', '2026-12-04T16:12:08.868Z'), false);
});
