import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bounties from '../public/open/bounties.json' with {type:'json'};
import {openBoardMarkup, openProblems, problemContext, reviewUrl, reviewForm} from '../public/open/research-figures.mjs';
import {researchBriefMarkup, ratchetResults, bountyMail} from '../public/open/research-brief.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import {siteLinks} from '../public/open/initiative-origin.mjs';

const pools = bounties.challenges.flatMap(challenge => challenge.subPools);
const targets = bounties.ratchets.targets;
// Targets pinned in the checker whose ledger enrollment is pending have no ledger record row yet.
const liveTargets = targets.filter(t => t.status !== 'enrollment-pending');
const banned = /royalt|payout|management fee|Wave|Season|co-sponsor/i;

const rendered = (options) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ethpq-research-'));
  publishInitiativePages(dir, 'abc123', undefined, false, undefined, undefined, options);
  const read = slug => fs.readFileSync(path.join(dir, slug, 'index.html'), 'utf8');
  const pages = {home: read('ethpq'), research: read('ethpq/research'), old: read('ethereum-pq/research')};
  fs.rmSync(dir, {recursive:true, force:true});
  return pages;
};

test('every open problem and live ratchet says why it matters and who it helps', () => {
  assert.equal(pools.length, 18);
  assert.equal(targets.length, 11);   // 7 Epoch 1 + 4 Epoch 2 (upstream-pinned; keccak-f1600-24r-evm staged proof), all enrolled
  // Every problem carries a unique suggested rank 1..18: I-D first, III-A runner-up.
  assert.deepEqual(pools.map(p => p.priorityRank).sort((a, b) => a - b), pools.map((_, i) => i + 1));
  const ranked = [...pools].sort((a, b) => a.priorityRank - b.priorityRank).map(p => p.id);
  assert.deepEqual(ranked, ['I-D', 'III-A', 'II-A', 'III-B', 'III-C', 'IV-D', 'II-B', 'II-C', 'II-D', 'IV-C', 'IV-A', 'I-C', 'III-D', 'IV-F', 'IV-E', 'I-A', 'I-B', 'IV-B']);
  assert.deepEqual(pools.filter(p => p.priorityTag).map(p => [p.id, p.priorityTag]).sort(), [['I-D', 'Recommended #1'], ['III-A', 'Runner-up']]);
  const top = pools.find(p => p.id === 'I-D');
  assert.equal(top.acceptanceCriteria.length, 3);
  assert.ok(top.acceptanceCriteria[0].includes('24 rounds') && top.acceptanceCriteria[1].includes('leanEthereum/leanVM@d3228718'));
  for (const item of [...pools, ...targets]) {
    assert.equal(typeof item.whyItMatters, 'string', item.id);
    assert.ok(item.whyItMatters.length >= 60 && item.whyItMatters.length <= 400, item.id);
    assert.ok(item.whyItMatters.split(/(?<=[.!?])\s+(?=[A-Z])/).length <= 3, item.id + ': one or two sentences');
    assert.doesNotMatch(item.whyItMatters, banned, item.id);
    assert.ok(Array.isArray(item.beneficiaries) && item.beneficiaries.length >= 2 && item.beneficiaries.length <= 4, item.id);
    for (const name of item.beneficiaries) assert.ok(typeof name === 'string' && name.trim() && !banned.test(name), item.id + ' ' + name);
    // Signals are optional; when present each names its kind and who gave it.
    for (const signal of item.signals ?? []) assert.ok(['useful', 'reviewed'].includes(signal.kind) && signal.by, item.id);
  }
});

test('the open list shows the why, the beneficiaries and a feedback link per row, escaped', () => {
  const html = openBoardMarkup(bounties, {base:'/'});
  assert.equal(html.split('<p class="problem-why">').length - 1, pools.length);
  assert.equal(html.split('<ul class="problem-tags" aria-label="Who benefits">').length - 1, pools.length);
  assert.equal(html.split('class="problem-feedback"').length - 1, pools.length);
  assert.ok(html.includes(`href="${reviewForm.replaceAll('&', '&amp;')}&amp;title=%5BResearcher%20review%5D%20III-C&amp;target=III-C">Flag useful / critique spec</a>`));
  assert.ok(html.includes('<li>Arbitrum / ZKsync / OP Stack</li>'));
  // A bare fixture renders no empty blocks.
  const bare = openBoardMarkup({challenges:[{number:1, title:'t', repositories:['x/y'], subPools:[{id:'A', title:'a'}]}]});
  assert.ok(!bare.includes('problem-why') && !bare.includes('problem-tags') && bare.includes('class="problem-feedback"'));
  // Data is escaped, and a signal links out only to an https page.
  const hostile = problemContext({whyItMatters:'<script>x</script> & "q"', beneficiaries:['<b>', '', 7], signals:[
    {kind:'useful', by:'Team <A>', url:'https://example.org/a'}, {kind:'reviewed', by:'B', url:'javascript:alert(1)'}, {kind:'bogus', by:'C'}, {kind:'useful'}]});
  assert.ok(hostile.includes('<p class="problem-why">&lt;script&gt;x&lt;/script&gt; &amp; &quot;q&quot;</p>'));
  assert.ok(hostile.includes('<li>&lt;b&gt;</li>') && hostile.split('<li').length - 1 === 3);
  assert.ok(hostile.includes('<li class="problem-signal useful"><a href="https://example.org/a">Useful to Team &lt;A&gt;</a></li>'));
  assert.ok(hostile.includes('<li class="problem-signal reviewed">Reviewed by B</li>') && !hostile.includes('javascript:'));
  assert.equal(problemContext({}), '');
  assert.equal(problemContext({signals:[{kind:'reviewed', by:'EthLib'}]}), '<ul class="problem-tags" aria-label="Who benefits"><li class="problem-signal reviewed">Reviewed by EthLib</li></ul>');
});

test('review links prefill the form with the exact ID, by intent', () => {
  assert.equal(reviewUrl('IV-B', 'useful'), reviewForm + '&title=%5BUseful%20to%20us%5D%20IV-B&target=IV-B');
  assert.equal(reviewUrl('keccak24', 'spec'), reviewForm + '&title=%5BSpec%20review%5D%20keccak24&target=keccak24');
  assert.equal(reviewUrl('a&b'), reviewForm + '&title=%5BResearcher%20review%5D%20a%26b&target=a%26b');
  assert.equal(reviewUrl(''), reviewForm);
});

test('ethpq.org home names one problem in plain words; researchers leave for the brief from the hero', () => {
  const {home} = rendered();
  const next = /<section id="next"[^>]*>([\s\S]*?)<\/section>/.exec(home)?.[1];
  assert.ok(next, 'next section present');
  // The top-ranked problem, in the plain words bounties.json gives it, and the way to the full list.
  const top = openProblems(bounties).flatMap(challenge => challenge.problems).find(problem => problem.priorityRank === 1);
  assert.ok(top.plainTitle.length < 70 && top.plainLine.length < 170 && !/[\^\[\]]|->/.test(top.plainTitle + top.plainLine));
  assert.ok(next.includes('<h2>' + top.plainTitle + '</h2>') && next.includes(top.plainLine) && !next.includes(top.title.slice(0, 30)));
  assert.ok(next.includes('<a class="text-link" href="research/#directory">All 18 open problems, ranked</a>'));
  assert.ok(!next.includes('href="research/"'), 'the brief has two ways in, the header and the hero');
  assert.ok(home.indexOf('class="track-strip"') < home.indexOf('id="record"') && home.indexOf('id="record"') < home.indexOf('id="next"') && home.indexOf('id="next"') < home.indexOf('id="agent"'));
  // The home page carries no problem specifications: those are the brief's.
  for (const text of ['class="open-board"', 'class="problem-criteria"', 'class="goal-board"', 'class="bounds-figure"', 'id="checks"']) assert.ok(!home.includes(text), text);
  const pitch = home.slice(home.indexOf('class="hero-pitch"'), home.indexOf('class="initiative-numbers"'));
  assert.ok(pitch.includes('<a class="button secondary" href="research/">Inspect the results</a>') && pitch.split('research/').length === 2);
  assert.ok(home.includes('<a href="research/">For researchers</a>'), 'header link');
  assert.equal(/royalt|payout|management fee/i.test(home.replace(/<textarea[\s\S]*?<\/textarea>/g, '')), false);
});

test('ethpq.org/research/ is an ethpq page: its header, links on ethpq.org, no calendar or sales words', () => {
  const {research} = rendered();
  assert.ok(research.includes('<html lang="en" class="theme-ethpq">'));
  assert.ok(research.includes('<link rel="canonical" href="https://ethpq.org/research/">'));
  assert.match(research, /<title>The results, and how to check them · ethpq — runs on pnp\.fun<\/title>/);
  for (const href of ['../#tracks', '../app/#/contributions?track=ethereum-pq', '../app/#/leaderboard?track=ethereum-pq', '../app/#/how-it-works?track=ethereum-pq', '../#agent', '../research/'])
    assert.ok(research.includes('href="' + href + '"'), href);
  assert.ok(!/href="(https:\/\/pnp\.fun)?\/#\//.test(research), 'no link into the app on pnp.fun');
  assert.equal(/(href|src)="\/(?!\/)/.test(research), false, 'no root path left for the wrong site');
  assert.ok(research.includes('href="../blueprints/"') && research.includes('href="../app/#/problems/pq-ratchets"'));
  // Each open problem is on the page once, in the brief's list, with its step drawing.
  assert.equal(research.split('<li class="problem open">').length - 1, pools.length);
  assert.ok(!research.includes('class="open-board"') && research.includes('class="problem-figure problem-steps" href="../blueprints/#'));
  for (const {id} of pools) assert.equal(research.split(`<code class="problem-id">${id}</code>`).length - 1, 1, id);
  assert.doesNotMatch(research, /Wave|Season/);
  assert.doesNotMatch(research, /royalt|payout|co-sponsor/i);
});

test('the page opens with a title, two sentences and the way down; then the tiers, the records table and the formal digest', () => {
  const html = researchBriefMarkup(bounties);
  // The head asks for nothing: the title, the disclaimer and the four sections by name, in page order.
  const head = /<header class="research-head">([\s\S]*?)<\/header>/.exec(html)[1];
  assert.ok(head.startsWith('<h1>The results, and how to check them</h1>') && !head.includes('class="eyebrow"') && !head.includes('class="button'));
  const jump = [...head.matchAll(/<a href="#([a-z]+)">([^<]+)<\/a>/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(jump, [['trust', 'How results are checked'], ['record', 'Proved so far'], ['directory', 'Open problems'], ['fund', 'Steer or fund a target']]);
  for (const [id, label] of jump) assert.match(html, new RegExp(`<section id="${id}"[^>]*><(?:div class="bounty-lead"><)?h2 id="${id}-heading">${label}</h2>`), id);
  assert.deepEqual(jump.map(([id]) => html.indexOf(`<section id="${id}"`)), jump.map(([id]) => html.indexOf(`<section id="${id}"`)).sort((a, b) => a - b));
  // One label above a heading is left: the recommended target's.
  assert.equal(html.split('class="eyebrow"').length - 1, 1);
  assert.ok(html.includes('not affiliated with the Ethereum Foundation') && html.includes('no token') && html.includes('More than 90'));
  for (const tier of ['Tier 1</span> Pinned bytecode and circuit equivalence', 'Tier 2</span> Upstream-anchored Lean 4.36', 'Tier 3</span> Self-contained formal models and notes']) assert.ok(html.includes(tier), tier);
  for (const pin of ['ethereum/EthLib@212d502f', 'VCVio@de1c84d6', 'QuantumFoundations@5ecbeec2', 'PolyFun@7f64d8b2', 'anvil 1.7.1', '.open-math/open-policy.json', 'con-ron', 'leanchecker-paranoid']) assert.ok(html.includes(pin), pin);
  // Measured results: reference, best, reduction and evidence per ratchet target.
  assert.deepEqual(ratchetResults.map(r => r.id).sort(), liveTargets.map(t => t.id).sort());
  for (const r of ratchetResults) {
    assert.equal(r.reference.toLocaleString('en-US') + ' ' + (r.unit === 'gas' ? 'gas' : 'AND gates'), targets.find(t => t.id === r.id).baseline, r.id);
    if (r.pr) assert.ok(html.includes(`href="https://github.com/MuncleUscles/pq-ratchets/pull/${r.pr}"`), r.id);
  }
  // The two code-size-capped targets have no record yet, so they say so instead of claiming a tight bound.
  // Each ratchet is on the page once, as a row: its minimum step and one review link are in the row.
  for (const t of liveTargets) {
    assert.equal(html.split(`<code>${t.id}</code>`).length - 1, 1, t.id);
    assert.ok(html.includes(`<span>Minimum step ${t.minStep}</span>`), t.id);
    assert.ok(html.includes(reviewUrl(t.id).replaceAll('&', '&amp;') + '">Flag or review</a>'), t.id);
  }
  assert.ok(!html.includes('Live ratchets (') && !html.includes('class="directory-row"'));
  for (const text of ['62,699 gas</td><td>62,699 gas</td><td>No record yet', '71,420 gas</td><td>71,420 gas</td><td>No record yet'])
    assert.ok(html.includes(text), text);
  for (const text of ['127,842 gas</td><td>5,235 gas</td><td>24.4× cut', '138,223 gas</td><td>17,037 gas</td><td>8.1× cut', '231,892 gas</td><td>26,181 gas</td><td>8.9× cut', '365,268 gas</td><td>44,171 gas</td><td>8.3× cut', '38,400 AND gates</td><td>38,400 AND gates</td><td>Tight for this model'])
    assert.ok(html.includes(text), text);
  assert.ok(html.includes('24 × 1,600 independent quadratic χ outputs'));
  // Formal digest: the curated items, their PRs and the candid caveats; no bootstrap lemma.
  for (const [repo, pr] of [['pq-evm-blueprints', 141], ['keccak-proving', 34], ['keccak-proving', 49], ['pq-evm-blueprints', 140], ['pq-evm-blueprints', 143], ['pq-evm-blueprints', 158], ['pq-evm-blueprints', 160], ['pq-evm-blueprints', 168], ['pq-evm-blueprints', 175], ['post-quantum-signatures', 132], ['post-quantum-signatures', 134], ['post-quantum-signatures', 137]])
    assert.ok(html.includes(`https://github.com/MuncleUscles/${repo}/pull/${pr}`), repo + '#' + pr);
  assert.ok(html.includes('https://github.com/leanEthereum/leanVM/issues/721'));
  assert.ok(html.includes('r2 = c2 − c5 + c7 + c8') && html.includes('caught by the Z3 miter'));
  assert.doesNotMatch(html, /KoalaBear is prime/i);
  // The SPHINCS- question is told once: three lines, no table of its own, and the one caveat the figure does not carry.
  const sphincs = html.slice(html.indexOf('id="sphincs"'), html.indexOf('id="directory"'));
  for (const bytes of ['3,704 bytes', '3,688', '3,096', '3,012 bytes', '2,920', '3,204 bytes', '2,804']) assert.ok(sphincs.includes(bytes), bytes);
  assert.ok(sphincs.includes('about 124.8 bits') && sphincs.includes('https://sig.golf') && !sphincs.includes('<table'));
  // The digest items are headed a level below the part they sit in.
  assert.equal(html.split('<h4>').length - 1, 4);
  // The rendered page draws the figure, whose caption names the box and whose table view has the rows.
  const {research} = rendered();
  const drawn = research.slice(research.indexOf('id="sphincs"'), research.indexOf('id="keccak-gap"'));
  assert.ok(drawn.includes('class="bounds-figure"') && drawn.includes('SECURITY-ANALYSIS.md') && drawn.split('<table').length - 1 === 1);
  assert.ok(drawn.includes('<summary>Notes and table</summary><p>') && drawn.replace(/<details[\s\S]*?<\/details>/g, '').replace(/<[^>]+>/g, ' ').split(/\s+/).length < 450, 'the SPHINCS- part stays short');
});

test('the page ends with the ask: steer or fund a target, released only when the checks pass', () => {
  const html = researchBriefMarkup(bounties);
  assert.ok(html.indexOf('id="directory"') < html.indexOf('id="fund"'));
  const fund = html.slice(html.indexOf('id="fund"'));
  assert.ok(fund.includes('class="research-section bounty"') && fund.includes('>Steer or fund a target</h2>'));
  // The ways to answer are in one row, here and nowhere else on the page.
  assert.equal(html.split('<ol class="research-actions">').length - 1, 1);
  const bar = /<ol class="research-actions">([\s\S]*?)<\/ol>/.exec(fund)[1];
  assert.equal(bar.split('<a ').length - 1, 4);
  assert.ok(bar.includes('Propose a kernel or theorem') && bar.includes('Flag a problem useful / tighten a spec') && bar.includes('>Email Edgars<'));
  assert.equal(bar.split('template=researcher-review.yml').length - 1, 2);
  assert.ok(fund.includes('href="' + bountyMail + '"') && bountyMail === 'mailto:edgars@ethpq.org?subject=Bounty%20or%20problem%20on%20ethpq.org');
  assert.ok(fund.includes('href="https://x.com/EdgarsNemse"') && fund.includes('template=researcher-review.yml'));
  assert.ok(fund.includes('releases only when') && /Arbitrum, ZKsync/.test(fund));
  assert.doesNotMatch(fund, /royalt|payout|co-sponsor|Wave|Season/i);
});

test('the open list has every open problem once, with prefilled review links, and points at the ratchet rows', () => {
  const html = researchBriefMarkup(bounties);
  const directory = html.slice(html.indexOf('id="directory"'), html.indexOf('id="fund"'));
  assert.equal(directory.split('<li class="problem open">').length - 1, pools.length);
  assert.ok(directory.includes(`${pools.length} problems, in suggested order of impact`) && directory.includes(`The ${liveTargets.length} live ratchets are rows of <a href="#measured">the records table</a>.`));
  // One key to the dots, and a drawing in every problem row.
  assert.equal(directory.split('class="blueprint-key"').length - 1, 1);
  assert.equal(directory.split('class="problem-figure').length - 1, pools.length);
  for (const {id} of pools) {
    assert.ok(directory.includes(`<code class="problem-id">${id}</code>`), id);
    assert.ok(directory.includes(reviewUrl(id, 'useful').replaceAll('&', '&amp;') + '">Flag useful to us</a>'), id);
    assert.ok(directory.includes(reviewUrl(id, 'spec').replaceAll('&', '&amp;') + '">Tighten spec / review</a>'), id);
  }
  assert.equal(directory.split('<p class="problem-why">').length - 1, pools.length);
  // Problems run #1..#18 in suggested order of impact.
  const problemsPart = directory.slice(directory.indexOf('class="problem-list open-list"'));
  const ids = [...problemsPart.matchAll(/<li class="problem open">[\s\S]*?<code class="problem-id">([^<]+)<\/code>/g)].map(m => m[1]);
  assert.ok(!problemsPart.includes('class="problem-feedback"') && !directory.includes('href="#record"'));
  assert.deepEqual(ids.map(id => pools.find(p => p.id === id).priorityRank), pools.map((_, i) => i + 1));
  assert.deepEqual(ids.slice(0, 2), ['I-D', 'III-A']);
  // Missing data does not break the page.
  assert.ok(researchBriefMarkup({}).includes('0 problems, in suggested order') && !researchBriefMarkup({}).includes('live ratchet'));
});

test('the page spotlights I-D above the open list: why it leads and a review link for leanVM; what counts is in its row', () => {
  const html = researchBriefMarkup(bounties);
  const card = /<aside id="recommended" class="research-spotlight"[^>]*>([\s\S]*?)<\/aside>/.exec(html)?.[1];
  assert.ok(card, 'spotlight present');
  assert.ok(html.indexOf('id="directory"') < html.indexOf('id="recommended"') && html.indexOf('id="recommended"') < html.indexOf('class="problem-list open-list"'));
  assert.ok(card.includes('Recommended #1 target for provers &amp; spec review') && card.includes('<code>I-D</code> — <code>leanVM</code> Annex C Keccak-to-KoalaBear^5 GKR/sumcheck soundness'));
  for (const text of ['Consensus-critical', 'Original and unreviewed', 'Lean 4.36 without QROM', '<code>III-A</code>', '<code>leanXMSS</code>']) assert.ok(card.includes(text), text);
  // The three acceptance criteria are on the page once, in the row under the card.
  assert.ok(!card.includes('spotlight-criteria') && !card.includes('What counts'));
  assert.equal(html.split(pools.find(p => p.id === 'I-D').acceptanceCriteria[0].replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')).length - 1, 1);
  assert.equal(card.split('<a ').length - 1, 2);
  assert.ok(card.includes(reviewUrl('I-D', 'spec').replaceAll('&', '&amp;')) && card.includes('review or pin the exact Annex C statement'));
  assert.ok(card.includes('https://github.com/leanEthereum/leanVM/tree/d3228718029c792de015f75f469624ba2ac8f080'));
  // No rank-1 problem, no card.
  assert.ok(!researchBriefMarkup({}).includes('research-spotlight'));
  // The rendered page keeps it, and still says nothing about calendars.
  const {research} = rendered();
  assert.ok(research.includes('id="recommended"') && research.includes('max_codesize ≤ 2,048 B'));
  assert.doesNotMatch(research, /Wave|Season/);
});

test('agents see I-D as the recommended target in the initiative prompt, the keccak-proving prompt and llms.txt', async () => {
  const {initiativeAgentPrompt, agentPrompt, agentTracks, recommendedTargetBlock} = await import('../public/open/agent-guide.mjs');
  const initiative = initiativeAgentPrompt();
  assert.ok(initiative.includes('★ RECOMMENDED HIGH-IMPACT TARGET (`I-D` on `MuncleUscles/keccak-proving`): `leanVM` Annex C Keccak-to-KoalaBear^5 GKR/Sumcheck Soundness (`leanEthereum/leanVM@d3228718`)'));
  assert.ok(initiative.indexOf('RECOMMENDED HIGH-IMPACT TARGET') < initiative.indexOf('Challenge III-C'), 'beside III-C');
  for (const text of ['24-round', 'pad10*1', 'concrete error bound', 'leanVM@d3228718', 'maintainer review', '[RECOMMENDED #1: I-D]']) assert.ok(initiative.includes(text), text);
  const keccak = agentPrompt(agentTracks.find(t => t.id === 'keccak-proving'));
  assert.ok(keccak.includes(recommendedTargetBlock) && keccak.includes('gh pr list -R MuncleUscles/keccak-proving --state open --base research'));
  assert.ok(recommendedTargetBlock.includes('do NOT submit abstract soundness on a simplified bipolar/toy model'));
  const ratchets = agentPrompt(agentTracks.find(t => t.id === 'pq-ratchets'));
  for (const text of ['whir-johnson128-coset8-evm` (62,699 gas, step 630', 'shake256-keccak-perm-evm` (71,420 gas, step 720', '`max_codesize` 2,048 bytes']) assert.ok(ratchets.includes(text), text);
  const build = fs.readFileSync('scripts/build-open-site.mjs', 'utf8');
  assert.ok(build.includes("'- [★ Recommended #1 · ' + recommendedTarget.title") && build.includes('recommendedProblem:recommendedTarget.id'));
});

test('the brief address on pnp.fun follows the home page to ethpq.org, and can be undone', () => {
  assert.ok(rendered().old.includes('<meta http-equiv="refresh" content="0; url=https://ethpq.org/research/">'));
  const unmoved = rendered({redirected:false}).old;
  assert.ok(unmoved.includes('<link rel="canonical" href="https://pnp.fun/ethereum-pq/research/">') && unmoved.includes('class="research-brief"'));
});

test('initiative paths point at ethpq.org pages, at any depth', () => {
  const html = '<a href="/ethereum-pq/research/">r</a><a href="/ethereum-pq/#record">h</a><a href="/ethereum-pq/">i</a><a href="/ethereum-pq/progress.json">p</a>';
  assert.equal(siteLinks(html), html);
  assert.equal(siteLinks(html, 'https://pnp.fun'), '<a href="research/">r</a><a href="./#record">h</a><a href="./">i</a><a href="https://pnp.fun/ethereum-pq/progress.json">p</a>');
  assert.equal(siteLinks(html, 'https://pnp.fun', '../'), '<a href="../research/">r</a><a href="../#record">h</a><a href="../">i</a><a href="https://pnp.fun/ethereum-pq/progress.json">p</a>');
});

test('the researcher review form asks the four questions', () => {
  const form = fs.readFileSync('.github/ISSUE_TEMPLATE/researcher-review.yml', 'utf8');
  assert.match(form, /^name: /m);
  assert.match(form, /type: dropdown\n\s+id: intent\n\s+attributes:\n\s+label: How can we make this useful for you\?/);
  for (const option of ['Flag an open problem or ratchet as useful to our team / EIP ("this matters to us")', 'Suggest a tighter specification, parameter box, or upstream EthLib / leanVM pin', 'Review or sign off on a solved theorem statement or ratchet kernel', 'Propose a new Ethereum, wallet, or L2 bottleneck for provers'])
    assert.ok(form.includes('        - ' + option), option);
  // The `target` id is what review links prefill.
  assert.match(form, /type: input\n\s+id: target\n\s+attributes:\n\s+label: Problem ID, ratchet ID, PR link, or new target name/);
  assert.match(form, /type: input\n\s+id: affiliation\n\s+attributes:\n\s+label: Team, client, EIP, or affiliation/);
  assert.match(form, /type: textarea\n\s+id: feedback/);
  assert.ok(form.includes('edgars@ethpq.org'));
});

test('the Pages workflow deploys ethpq.org/research/, and llms.txt points agents at it', () => {
  const yaml = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
  assert.match(yaml, /mkdir -p app blueprints changelog research\n/);
  assert.match(yaml, /cp \.\.\/site\/ethpq\/research\/index\.html research\/index\.html\n/);
  assert.ok(yaml.indexOf('research/index.html') < yaml.indexOf('git add --all'));
  const build = fs.readFileSync('scripts/build-open-site.mjs', 'utf8');
  assert.ok(build.includes('[Technical Brief for Researchers & Maintainers](https://ethpq.org/research/)'));
});
