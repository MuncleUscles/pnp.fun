import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {initiativeScope} from '../public/open/problem-directory.mjs';

const app = fs.readFileSync(new URL('../public/open/app.mjs', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/open/style.css', import.meta.url), 'utf8');

// app.mjs runs against the page on import, so the route decision is lifted out of its source.
function sourceOf(name) {
  const start = app.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' is defined');
  return app.slice(start, app.indexOf('\n}\n', start) + 2);
}
const initiativeRoute = new Function('initiativeIds', 'initiativeScope', sourceOf('initiativeRoute') + 'return initiativeRoute;')(initiativeIds, initiativeScope);

test('routes about the initiative wear the ethpq look, decided from the route alone', () => {
  for (const id of initiativeIds) {
    assert.equal(initiativeRoute('/problems/' + id), id);
    assert.equal(initiativeRoute('/agent/' + id), id);
    assert.equal(initiativeRoute('/agent/' + id + '?task=Anything'), id);
    assert.equal(initiativeRoute('/contributions?track=' + id), id);
    assert.equal(initiativeRoute('/contributions/' + id + '/pr-7-abc-def'), id);
    assert.equal(initiativeRoute('/leaderboard?track=' + id), id);
  }
  for (const path of ['/agent/ethereum-pq', '/contributions?track=ethereum-pq&season=1', '/contributions?track=ethereum-pq&season=0&page=2',
    '/leaderboard?track=ethereum-pq', '/submit?track=ethereum-pq', '/how-it-works?track=ethereum-pq',
    '/appeals?track=ethereum-pq', '/appeals/0xabc?track=ethereum-pq']) {
    assert.equal(initiativeRoute(path), initiativeScope, path);
  }
});

test('pnp.fun content keeps the pnp.fun look', () => {
  for (const path of ['/', '/problems', '/problems/p-vs-np', '/problems/yang-mills', '/problems/rattle-json-ratchets', '/agent', '/agent/p-vs-np', '/agent/yang-mills', '/agent/rattle-json-ratchets',
    '/contributions', '/contributions?track=p-vs-np', '/contributions?track=all', '/contributions/yang-mills/pr-12-x-y',
    '/leaderboard', '/leaderboard?track=yang-mills', '/submit', '/how-it-works', '/forecasts', '/appeals', '/graph', '/federation',
    '/problems/ethereum-pq', '/contributions/ethereum-pq/pr-1', '/problems/not-a-track', '/appeals/0xabc', '/appeals?track=p-vs-np',
    '/forecasts?track=ethereum-pq', '/graph?track=ethereum-pq']) {
    assert.equal(initiativeRoute(path), null, path);
  }
});

test('the route sets the theme, the tab title and the agent button from the same decision', () => {
  const route = sourceOf('route');
  assert.match(route, /const initiative = initiativeRoute\(path\);\n[^\n]*\n if \(onEthpq && !initiative\) \{ location\.replace\(initiativeStay\(path, initiativeScope\) \?\? siteFile\('\.\/'\) \+ '#' \+ path\); return; \}\n[^\n]*\n if \(!onEthpq && initiative\) \{ location\.replace\(ethpqApp \+ '#' \+ path\); return; \}\n applySiteTheme\(initiative\);/);
  assert.match(route, /document\.title=\(initiative\?'ethpq — ':'pnp\.fun — '\)/);
  assert.match(route, /\$\('header-agent'\)\.href = initiative \? '#\/agent\/' \+ initiative/);
  assert.match(sourceOf('applySiteTheme'), /classList\.toggle\('theme-ethpq',Boolean\(initiative\)\)/);
});

test('the masthead carries both lockups and the theme shows one', () => {
  const masthead = html.slice(html.indexOf('<header class="masthead">'), html.indexOf('</header>'));
  assert.ok(masthead.includes('<a class="wordmark site-pnp" href="#/" aria-label="pnp.fun home">pnp.fun</a>'));
  assert.ok(masthead.includes('<div class="lockup site-ethpq"><a class="lockup-mark" href="https://ethpq.org/" tabindex="-1" aria-hidden="true"><img src="assets/ethpq-logo.webp" alt="" width="64" height="64"></a><a class="wordmark" href="https://ethpq.org/" aria-label="ethpq home">eth<span>pq</span></a><a class="run-on" href="#/">runs on pnp.fun</a></div>'));
  assert.match(css, /^\.site-ethpq \{ display: none; \}$/m);
  assert.match(css, /^:root\.theme-ethpq \.site-pnp, :root\.theme-ethpq \.pnp-only \{ display: none; \}$/m);
  assert.match(css, /^:root\.theme-ethpq \.site-ethpq \{ display: flex;/m);
});

test('links swapped in under the theme stay inside the initiative', () => {
  const swapped = [...html.matchAll(/data-ethpq-href="([^"]+)"/g)].map(match => match[1]);
  assert.ok(swapped.length >= 5);
  for (const href of swapped) {
    if (href.startsWith('https://ethpq.org/')) continue;
    assert.ok(href.startsWith('#/'), href);
    assert.equal(initiativeRoute(href.slice(1)), initiativeScope, href);
  }
});

test('under the ethpq look, in-app links stay in it; only links that name pnp.fun leave', () => {
  const home = 'https://ethpq.org/';
  const stay = new Function('initiativeRoute', 'initiativeScope', 'ethpqHome', sourceOf('initiativeStay') + 'return initiativeStay;')(initiativeRoute, initiativeScope, home);
  const track = initiativeIds[0];
  for (const [leaves, stays] of [['/', home], ['/problems', home + '#tracks'], ['/agent', '#/agent/' + track], ['/agent?task=A+task', '#/agent/' + track + '?task=A+task'],
    ['/how-it-works', '#/how-it-works?track=ethereum-pq'], ['/leaderboard', '#/leaderboard?track=ethereum-pq'], ['/contributions', '#/contributions?track=ethereum-pq'],
    ['/contributions?season=0', '#/contributions?season=0&track=ethereum-pq'], ['/submit', '#/submit?track=ethereum-pq'],
    ['/appeals', '#/appeals?track=ethereum-pq'], ['/appeals/0xabc', '#/appeals/0xabc?track=ethereum-pq']]) {
    assert.equal(stay(leaves, track), stays, leaves);
    if (stays.startsWith('#/')) assert.notEqual(initiativeRoute(stays.slice(1)), null, stays);
  }
  // Already inside, or a link that names a pnp.fun track: left alone.
  for (const path of ['/problems/' + track, '/leaderboard?track=ethereum-pq', '/problems/p-vs-np', '/contributions?track=p-vs-np', '/contributions/yang-mills/pr-12-x-y', '/agent/p-vs-np'])
    assert.equal(stay(path, track), null, path);
  // Every in-app link in the shell either stays or is hidden under the look; the lockup is the way out.
  // What is left names a pnp.fun track, or is hidden under the look (itself or its wrapper).
  const anchors = [...html.matchAll(/<a ([^>]*)href="#(\/[^"]*)"([^>]*)>/g)].map(match => ({attributes: match[1] + match[3], path: match[2], before: html.slice(match.index - 70, match.index)}));
  const leaving = anchors.filter(({attributes, path}) => !/data-ethpq-href=/.test(attributes) && initiativeRoute(path) === null && stay(path, track) === null);
  assert.ok(leaving.length > 0);
  for (const {attributes, path, before} of leaving)
    assert.ok(/[/=](p-vs-np|yang-mills|rattle-json-ratchets|verified-wasm)\b/.test(path) || /pnp-only|site-pnp/.test(attributes) || /class="pnp-only"[^<]*>$/.test(before), path + ' ' + attributes);
  assert.match(app, /anchor\.classList\.contains\('run-on'\)\)return;/);
  // The track pickers offer only the initiative under the look, the agent picker included.
  assert.match(sourceOf('applySiteTheme'), /for\(const option of \$\('agent-track'\)\.options\)/);
  // A page that keeps pnp.fun's look is named as pnp.fun's.
  assert.equal((html.match(/<a href="terms\.html" data-ethpq-label="pnp\.fun Terms of Service">/g) ?? []).length, 4);
  assert.ok(html.includes('<a href="/changelog/" data-ethpq-label="pnp.fun changelog">Research changelog</a>'));
});

test('the wallet page signs from the ethpq submit route as well as the plain one', () => {
  // The guard checks the reader is still on the submit page; the query only carries the look.
  const wallet = fs.readFileSync(new URL('../public/open/wallet-submission.mjs', import.meta.url), 'utf8');
  assert.ok(wallet.includes("location.hash.split('?')[0]!=='#/submit'"));
  assert.ok(!wallet.includes("location.hash!=='#/submit'"));
  assert.equal('#/submit?track=ethereum-pq'.split('?')[0], '#/submit');
});

test('ethpq.org serves its own copy of the app page, with pnp.fun only as the named host', async () => {
  const {ethpqAppShell} = await import('../scripts/initiative-pages.mjs');
  const shell = ethpqAppShell(html.replace('href="style.css"', 'href="style.css?v=abc"').replace('src="app.js"', 'src="app.js?v=abc"'));
  assert.ok(/<html lang="en" class="theme-ethpq" data-site="ethpq" data-type="paper"[^>]* data-tone="dark"[^>]* data-inner>/.test(shell), 'the ethpq look, the home page’s picks included, from the first paint');
  assert.ok(shell.includes('<title>ethpq</title><link rel="canonical" href="https://ethpq.org/app/">'));
  assert.ok(shell.includes('<link rel="stylesheet" href="https://pnp.fun/style.css?v=abc">'));
  assert.ok(shell.includes('<script type="module" src="https://pnp.fun/app.js?v=abc"></script>'));
  assert.ok(!shell.includes('rel="preload"') && !shell.includes('pnp.fun — A new way to build software'));
  // Nothing is left to resolve against ethpq.org except the in-app routes.
  const relative = [...shell.matchAll(/\b(?:href|src)="([^"]*)"/g)].map(match => match[1]).filter(url => !/^(#|https:\/\/|mailto:|[a-z]+:)/.test(url));
  assert.deepEqual(relative, []);
  for (const list of [...shell.matchAll(/\bsrcset="([^"]*)"/g)]) for (const item of list[1].split(',')) assert.match(item.trim(), /^https:\/\/pnp\.fun\//);
  // The lockup names the host and goes there; in-app links stay hash routes on ethpq.org.
  assert.equal((shell.match(/<a class="run-on" href="https:\/\/pnp\.fun\/">runs on pnp\.fun<\/a>/g) ?? []).length, 1);
  // The footer is ethpq.org's own four columns; the ledger links of the app's footer stay, in a list above it.
  assert.ok(shell.includes('<footer class="ethpq-foot"><div class="foot-about">') && !shell.includes('class="site-footer"'));
  assert.ok(shell.includes('<section class="app-ledgers') && shell.includes('<ul class="footer-tracks">') && shell.includes('class="app-legal"'));
  assert.ok(shell.includes('<a href="#/leaderboard?track=ethereum-pq">Leaderboard</a>') && shell.includes('<a href="https://ethpq.org/research/">For researchers</a>'));
  assert.ok(shell.includes('data-ethpq-href="#/contributions?track=ethereum-pq"'));
  // A local preview loads the site's files from its own server.
  assert.ok(ethpqAppShell(html, '').includes('<script type="module" src="/app.js"></script>'));
  // The app reads its data and images from beside its script, wherever the page is served.
  assert.ok(!/fetch\('\.\//.test(app) && !/publishedArchive\('\.\//.test(app));
  assert.match(app, /const onEthpq = document\.documentElement\.dataset\.site === 'ethpq';/);
  // The publish step copies it to ethpq.org.
  const workflow = fs.readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes('cp ../site/ethpq/app/index.html app/index.html'));
  assert.ok(workflow.includes('mkdir -p app blueprints') && workflow.includes('cp ../site/ethpq/blueprints/index.html blueprints/index.html'));
});

test('off ethpq.org an initiative page goes to ethpq.org, by redirect and from the link itself', () => {
  // ethpq.org's app is one address: pnp.fun names it in full, a preview finds the copy its build wrote.
  assert.match(app, /const ethpqHome = onEthpq \? [^\n]* : location\.hostname === 'pnp\.fun' \? 'https:\/\/ethpq\.org\/' : new URL\('ethpq\/', document\.baseURI\)\.pathname;/);
  assert.match(app, /const ethpqApp = ethpqHome \+ 'app\/';/);
  // The two redirects ask the same question of the same route, so a page has one home and they cannot loop.
  const redirects = [...sourceOf('route').matchAll(/if \((!?)onEthpq && (!?)initiative\) \{ location\.replace/g)].map(match => [match[1], match[2]]);
  assert.deepEqual(redirects, [['', '!'], ['!', '']]);
  // A link into the initiative is sent there as it is used, so a new tab opens on ethpq.org at once.
  assert.match(app, /const stays=onEthpq\?initiative&&initiativeStay\(leaves\.slice\(1\),initiative\):initiativeRoute\(leaves\.slice\(1\)\)!==null&&ethpqApp\+leaves;/);
  // The submit page without a track stays on pnp.fun, as does everything about pnp.fun's own tracks.
  for (const path of ['/submit', '/contributions', '/leaderboard', '/problems/p-vs-np', '/agent/yang-mills', '/appeals/0xabc']) assert.equal(initiativeRoute(path), null, path);
});

test('the agent prompts send an agent to ethpq.org for the initiative\'s pages', async () => {
  const {agentPrompt, agentTracks, initiativeAgentPrompt} = await import('../public/open/agent-guide.mjs');
  const prompts = initiativeIds.map(id => [id, agentPrompt(agentTracks.find(track => track.id === id))]);
  for (const [id, prompt] of [...prompts, [initiativeScope, initiativeAgentPrompt()]]) {
    assert.ok(!prompt.includes('pnp.fun/#/'), id + ': no app page on pnp.fun');
    assert.ok(!prompt.includes('pnp.fun/open/blueprints/`'), id + ': the blueprint index is on ethpq.org');
  }
  for (const [id, prompt] of prompts) assert.ok(prompt.includes('https://ethpq.org/app/#/problems/' + id), id);
  assert.ok(prompts.some(([, prompt]) => prompt.includes('https://ethpq.org/blueprints/')));
});

test('how it works names GenLayer with its mark and where to read more', () => {
  const how = html.slice(html.indexOf('<section id="how-view"'), html.indexOf('<section id="agent-view"'));
  assert.ok(how.includes('<a class="genlayer-logo" href="https://genlayer.com/"><img src="assets/genlayer-logo-white.svg" alt="GenLayer" width="126" height="30"></a>'));
  for (const href of ['https://docs.genlayer.com/understand-genlayer-protocol/what-is-genlayer', 'https://docs.genlayer.com/developers/intelligent-contracts/introduction',
    'https://docs.genlayer.com/understand-genlayer-protocol/core-concepts/optimistic-democracy', 'https://studio.genlayer.com/']) assert.ok(how.includes('href="' + href + '"'), href);
  assert.ok(fs.existsSync(new URL('../public/open/assets/genlayer-logo-white.svg', import.meta.url)));
});

test('initiative copy on the track page drops internal wave and season labels', () => {
  const brief = html.slice(html.indexOf('<div class="pqc-brief"'), html.indexOf('</section>', html.indexOf('<div class="pqc-brief"')));
  assert.doesNotMatch(brief, /Wave \d|Season 1/);
  for (const phrase of ['Season 1 anchor', 'Season 1 is open', 'Season 1 starts fresh', "' · Season 1'"]) assert.ok(!app.includes(phrase), phrase);
});

test('the home record shows what is open before what is settled', () => {
  const record = html.slice(html.indexOf('id="record-view"'), html.indexOf('</section>', html.indexOf('id="record-view"')));
  assert.ok(record.indexOf('id="open-board"') > 0 && record.indexOf('id="open-board"') < record.indexOf('id="goal-board"'));
  assert.match(app, /\$\('open-board'\)\.innerHTML = openBoardMarkup\(bounties\)/);
});

// The app's script looks its elements up by id and sets them without checking. One missing element stops start-up
// before any ledger is read: on 10 Dec 2026 ethpq.org/app lost the old footer's history block that way, and its
// leaderboard, activity and feed stayed empty. Whatever the script looks up on pnp.fun's page must be on this one.
test('the ethpq app page keeps every element the app script looks up', async () => {
  const {ethpqAppShell} = await import('../scripts/initiative-pages.mjs');
  const read = name => fs.readFileSync(new URL('../public/open/' + name, import.meta.url), 'utf8');
  const page = read('index.html'), shell = ethpqAppShell(page);
  const wanted = [...new Set([...read('app.mjs').matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map(m => m[1]))];
  assert.ok(wanted.length > 20 && wanted.includes('pnp-history'));
  const lost = wanted.filter(id => page.includes(`id="${id}"`) && !shell.includes(`id="${id}"`));
  assert.deepEqual(lost, []);
  // Same day, same way: ethpq-nav.js puts a measuring copy of the bar in the header, a nav whose anchors have no
  // address, and the route code read every header anchor's address. It must look at links only.
  assert.ok(read('assets/ethpq-nav.js').includes("el('nav', 'pn-twin')"));
  assert.ok(read('app.mjs').includes("querySelectorAll('.masthead nav a[href]')"));
  assert.ok(!read('app.mjs').includes("querySelectorAll('.masthead nav a')"));
});
