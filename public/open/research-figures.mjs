// The record lists and the bounds figure. All are pure functions from data to escaped
// HTML, so the site build and the browser render the same thing.

import {blueprintFigure} from './blueprint-figure.mjs';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const count = n => Number(n).toLocaleString('en-US');
const repository = track => 'https://github.com/MuncleUscles/' + track;
const states = {proved:'Proved', refuted:'Refuted', open:'Open'};
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

// Finds the credited ledger record for a track's pull request, if the caller has it loaded.
export function creditedRecords(contributions = []) {
  const records = new Map();
  for (const row of contributions) {
    if (row?.status !== 'credited' || typeof row.id !== 'string' || typeof row.track !== 'string') continue;
    const pr = Number.isSafeInteger(row.pr) ? row.pr : Number(/^pr-([1-9][0-9]*)-/.exec(row.id)?.[1]);
    if (Number.isSafeInteger(pr)) records.set(row.track + '#' + pr, row.id);
  }
  return (track, pr) => records.get(track + '#' + pr);
}

// A settled goal links to its ledger record when we have one, otherwise to the pull request.
function evidence(track, pr, lookup, base) {
  const id = lookup?.(track, pr);
  return id
    ? {href: base + '#/contributions/' + track + '/' + encodeURIComponent(id), onLedger: true}
    : {href: repository(track) + '/pull/' + pr, onLedger: false};
}

export function goalTally(goals) {
  const tally = {proved:0, refuted:0, open:0};
  for (const goal of goals) tally[goal.state]++;
  return {...tally, settled: tally.proved + tally.refuted, total: goals.length};
}

const trackShort = {'post-quantum-signatures':'Post-Quantum Signatures', 'keccak-proving':'Keccak Optimization', 'verified-ethereum':'Verified Ethereum', 'pq-evm-blueprints':'On-Chain Blueprints'};
const trackLink = (id, base) => `<a href="${base}#/problems/${escape(id)}">${escape(trackShort[id] ?? id)}</a>`;

// One settled problem: what was shown, in plain words, then where its proof is.
function settledRow(track, goal, lookup, base) {
  const link = evidence(track.id, goal.pr, lookup, base);
  // A result that has been taken upstream names where: an https link to the pull request or issue there.
  const upstream = typeof goal.upstream === 'string' && /^https:\/\/[^\s"<>]+$/.test(goal.upstream)
    ? ` · <a href="${escape(goal.upstream)}">Upstream</a>` : '';
  return `<li class="problem ${goal.state}"><span class="goal-mark ${goal.state}">${states[goal.state]}</span><div class="problem-text"><p class="problem-title">${escape(goal.plain)}</p><p class="problem-meta">${trackLink(track.id, base)} · <a href="${escape(link.href)}">${link.onLedger ? 'Proof and review' : 'Pull request ' + goal.pr}</a>${upstream}</p></div></li>`;
}

// The settled problems as one list. Goals nobody has settled are left out: what is open is the
// other list, from openBoardMarkup.
export function goalBoardMarkup(data, {lookup, base = ''} = {}) {
  const rows = (Array.isArray(data?.tracks) ? data.tracks : []).flatMap(track =>
    track.goals.filter(goal => goal.state !== 'open').map(goal => settledRow(track, goal, lookup, base)));
  if (!rows.length) return '';
  const as = new Date(data.transcribed + 'T00:00:00Z').toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
  return `<div class="goal-board"><ol class="problem-list settled-list">${rows.join('')}</ol>
<p class="fine goal-note">Refuted means the opposite was proved. As listed in each track’s README on ${as}.</p></div>`;
}

// What is open now: the problems the site publishes in bounties.json, grouped there by challenge.
export function openProblems(bounties) {
  return (Array.isArray(bounties?.challenges) ? bounties.challenges : []).map(challenge => ({
    number: challenge.number,
    title: challenge.title,
    tracks: (challenge.repositories ?? []).map(name => String(name).split('/').pop()),
    problems: (challenge.subPools ?? []).filter(pool => typeof pool?.id === 'string' && typeof pool?.title === 'string'),
  })).filter(challenge => challenge.problems.length);
}

// A problem split into steps names its blueprint steps in bounties.json. Two or more of them get
// drawn; a single step would be one dot.
function problemSteps(problem, blueprints) {
  const ids = new Set([...(problem.nodes ?? []).map(node => node?.nodeId), ...(problem.blueprintNodes ?? [])].filter(id => typeof id === 'string'));
  if (ids.size < 2) return null;
  for (const blueprint of blueprints) {
    const nodes = (Array.isArray(blueprint?.nodes) ? blueprint.nodes : []).filter(node => ids.has(node.id));
    if (nodes.length >= 2) return {blueprint, nodes};
  }
  return null;
}

// Where a problem is a record to beat, the record, in the units the track counts.
const records = {
  and_gates: value => 'Record to beat: ' + count(value) + ' AND gates',
  and_gates_lower_bound: value => 'Floor to raise: ' + count(value) + ' AND gates',
};

// The open problems as one list, the largest allocation in bounties.json first.
export function openBoardMarkup(bounties, {base = '', terms = '#bounties', blueprints = []} = {}) {
  const problems = openProblems(bounties).flatMap(challenge => challenge.problems.map(problem => ({problem, tracks: challenge.tracks})))
    .sort((a, b) => (Number(b.problem.allocationUsd) || 0) - (Number(a.problem.allocationUsd) || 0));
  if (!problems.length) return '';
  const row = ({problem, tracks}) => {
    const steps = problemSteps(problem, blueprints);
    const record = Number.isFinite(problem.baselineValue) && records[problem.metric]?.(problem.baselineValue);
    const side = steps
      ? `<a class="problem-steps" href="${base}open/blueprints/#${encodeURIComponent(steps.blueprint.id)}">${blueprintFigure(steps.nodes)}<span>${plural(steps.nodes.length, 'step')}, ${steps.nodes.filter(node => node.status === 'ready').length} open to claim</span></a>`
      : record ? `<span class="problem-record">${record}</span>` : '';
    return `<li class="problem open"><code class="problem-id">${escape(problem.id)}</code><div class="problem-text"><p class="problem-title">${escape(problem.title)}</p><p class="problem-meta">${tracks.map(track => trackLink(track, base)).join(' · ')}</p></div>${side}</li>`;
  };
  return `<div class="open-board"><h3>Open: ${plural(problems.length, 'problem')}</h3>
<p class="section-intro">Records to beat and proofs nobody has yet.</p>
<ol class="problem-list">${problems.map(row).join('')}</ol>
<p class="fine goal-note"><a href="${escape(terms)}">How each one is rewarded</a></p></div>`;
}

function boundsRow(track, row, scale, focus, lookup, base) {
  const share = value => Math.max(0, Math.min(100, value / scale * 100));
  const link = bound => {
    const to = evidence(track, bound.pr, lookup, base);
    return `<a href="${escape(to.href)}">PR&nbsp;${bound.pr}</a>`;
  };
  const name = row.rounds === 1 ? 'One round' : row.rounds === 2 ? 'Two rounds' : 'All ' + row.rounds + ' rounds';
  const {lower, upper} = row;
  let verdict, bar, ends, label;
  if (upper && upper.value === lower.value) {
    verdict = `settled at exactly ${count(lower.value)}`;
    label = `${name}: exactly ${count(lower.value)} AND gates.`;
    bar = `<span class="bounds-no" style="width:${share(lower.value)}%"></span><span class="bounds-yes" style="left:${share(lower.value)}%;right:0"></span>`;
    ends = `<span>Needs ${count(lower.value)} <span>(${link(lower)})</span>, and ${count(upper.value)} is enough <span>(${link(upper)})</span></span>`;
  } else if (upper) {
    verdict = `somewhere between ${count(lower.value)} and ${count(upper.value)}`;
    label = `${name}: at least ${count(lower.value)} and at most ${count(upper.value)} AND gates. The ${count(upper.value - lower.value)} between are unknown.`;
    bar = `<span class="bounds-no" style="width:${share(lower.value)}%"></span><span class="bounds-gap" style="left:${share(lower.value)}%;width:${share(upper.value - lower.value)}%"><span>${count(upper.value - lower.value)} gates unaccounted for</span></span><span class="bounds-yes" style="left:${share(upper.value)}%;right:0"></span>`;
    ends = `<span>At least ${count(lower.value)} <span>(${link(lower)})</span></span><span>At most ${count(upper.value)} <span>(${link(upper)})</span></span>`;
  } else {
    verdict = `at least ${count(lower.value)}, no ceiling proved yet`;
    label = `${name}: at least ${count(lower.value)} AND gates. No upper bound is on the ledger.`;
    bar = `<span class="bounds-no" style="width:${share(lower.value)}%"></span><span class="bounds-gap unbounded" style="left:${share(lower.value)}%;right:0"></span>`;
    ends = `<span>At least ${count(lower.value)} <span>(${link(lower)})</span></span><span>No ceiling on the ledger</span>`;
  }
  return `<div class="bounds-row${focus ? ' focus' : ''}"><p class="bounds-label"><strong>${name}</strong> ${verdict}</p>
<div class="bounds-bar" role="img" aria-label="${escape(label)}">${bar}</div><p class="bounds-ends">${ends}</p></div>`;
}

export function boundsFigureMarkup(bounds, {track = 'keccak-proving', lookup, base = ''} = {}) {
  if (!Array.isArray(bounds?.rows) || !bounds.rows.length) return '';
  const top = Math.max(...bounds.rows.map(row => row.upper?.value ?? row.lower.value));
  const step = 10 ** Math.floor(Math.log10(top));
  const scale = Math.ceil(top * 1.02 / step) * step;
  const ticks = Array.from({length: scale / step + 1}, (_, i) => `<span style="left:${i * step / scale * 100}%">${count(i * step)}</span>`).join('');
  const cellFor = bound => bound ? `${count(bound.value)} (PR ${bound.pr})` : 'None proved';
  const table = bounds.rows.map(row => `<tr><th scope="row">${row.rounds}</th><td>${cellFor(row.lower)}</td><td>${cellFor(row.upper)}</td><td>${row.upper ? count(row.upper.value - row.lower.value) : 'Unbounded'}</td></tr>`).join('');
  return `<figure class="bounds-figure"><div class="bounds-plot">
<ul class="bounds-legend"><li><span class="bounds-no"></span>Proved too few</li><li><span class="bounds-gap"></span>Unknown</li><li><span class="bounds-yes"></span>Proved enough</li></ul>
${bounds.rows.map(row => boundsRow(track, row, scale, row.rounds === bounds.figureRounds, lookup, base)).join('')}
<div class="bounds-axis" aria-hidden="true">${ticks}</div><p class="bounds-unit">AND gates</p></div>
<figcaption>${escape(bounds.quantity)}. Each row is its own Lean theorem: the two-round floor has not been carried over to 24 rounds.
<details><summary>Show as a table</summary><div class="table-wrap"><table><thead><tr><th scope="col">Rounds</th><th scope="col">At least</th><th scope="col">At most</th><th scope="col">Gap</th></tr></thead><tbody>${table}</tbody></table></div></details></figcaption></figure>`;
}
