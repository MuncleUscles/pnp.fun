// The record lists and the bounds figure. All are pure functions from data to escaped
// HTML, so the site build and the browser render the same thing.

import {blueprintFigure, blueprintKey} from './blueprint-figure.mjs';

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

const trackShort = {'post-quantum-signatures':'Post-Quantum Signatures', 'keccak-proving':'Keccak Optimization', 'verified-ethereum':'Protocol Soundness', 'pq-evm-blueprints':'On-Chain Blueprints', 'pq-ratchets':'EVM & Circuit Ratchets'};
const trackLink = (id, base) => `<a href="${base}#/problems/${escape(id)}">${escape(trackShort[id] ?? id)}</a>`;

// The mark beside the solved heading: a seal with a tick, drawn in the line and hatch of the track icons.
export const solvedMark = '<svg class="solved-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><defs><pattern id="solved-hatch" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 0V3.2" stroke="currentColor" stroke-width=".8"/></pattern></defs><circle cx="32" cy="32" r="29"/><circle cx="32" cy="32" r="24" fill="url(#solved-hatch)"/><path class="solved-tick" d="M18 33.5 24.5 27 30 32.5 43.5 19 50 25.5 30 45.5Z"/></svg>';

// One solved problem: a tick, what was shown in
// plain words, then where its proof is.
function settledRow(track, goal, lookup, base) {
  const link = evidence(track.id, goal.pr, lookup, base);
  // A result that has been taken upstream names where: an https link to the pull request or issue there.
  const upstream = typeof goal.upstream === 'string' && /^https:\/\/[^\s"<>]+$/.test(goal.upstream)
    ? ` · <a href="${escape(goal.upstream)}">Upstream</a>` : '';
  return `<li class="problem ${goal.state}"><i class="settled-dot ${goal.state}" aria-hidden="true"></i><div class="problem-text"><p class="problem-title">${escape(goal.plain)}</p><p class="problem-meta">${goal.state === 'refuted' ? 'Refuted · ' : '<span class="visually-hidden">Proved · </span>'}${trackLink(track.id, base)} · <a href="${escape(link.href)}">${link.onLedger ? 'Proof and review' : 'Pull request ' + goal.pr}</a>${upstream}</p></div></li>`;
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

// A problem split into steps names its blueprint steps in bounties.json.
function problemSteps(problem, blueprints) {
  const ids = new Set([...(problem.nodes ?? []).map(node => node?.nodeId), ...(problem.blueprintNodes ?? [])].filter(id => typeof id === 'string'));
  if (!ids.size) return null;
  for (const blueprint of blueprints) {
    const all = Array.isArray(blueprint?.nodes) ? blueprint.nodes : [];
    const nodes = all.filter(node => ids.has(node.id));
    if (nodes.length) return {blueprint, all, nodes, ids};
  }
  return null;
}

// A record to beat, per metric: where the record stands and the marks set beyond it.
const rungs = (problem, field) => (Array.isArray(problem.rungs) ? problem.rungs : []).map(rung => rung?.[field]);
const ladders = {
  and_gates: {unit:'AND gates', from: problem => problem.baselineValue, to: problem => [problem.asymptoticTargetValue]},
  and_gates_lower_bound: {unit:'AND gates', from: problem => problem.baselineValue, to: problem => rungs(problem, 'thresholdGates')},
  evm_gas: {unit:'gas', from: problem => problem.baselineTotalBlockGas, to: problem => rungs(problem, 'maxTotalBlockGas')},
  sig_bytes: {unit:'bytes', from: problem => problem.baselineSigBytes, to: problem => rungs(problem, 'maxSigBytes')},
};
const short = n => n >= 1e6 ? String(Math.round(n / 1e5) / 10) + 'M' : count(n);
const chain = states => blueprintFigure(states.map((status, i) => ({id:String(i), status, dependsOn: i ? [String(i - 1)] : []})), {gapX: 30});

// Every open problem gets a drawing in the dots of the step drawings: ivory is proved, light is
// open to claim, hollow waits on earlier steps.
//  - split into steps: the whole result, with the steps of other problems faded;
//  - a record to beat: the record, then each mark beyond it, all of them open;
//  - a gap to close: the two proved bounds with the open answer between them;
//  - anything else: the one proof it asks for.
function problemFigure(problem, blueprints, base) {
  const steps = problemSteps(problem, blueprints);
  if (steps) {
    const open = steps.nodes.filter(node => node.status === 'ready').length;
    const caption = steps.nodes.length > 1 ? `${plural(steps.nodes.length, 'step')}, ${open} open`
      : open ? '1 step, open to claim' : '1 step, waiting on earlier ones';
    return `<a class="problem-figure problem-steps" href="${base}open/blueprints/#${encodeURIComponent(steps.blueprint.id)}">${blueprintFigure(steps.all, {faded: node => !steps.ids.has(node.id)})}<span>${caption}</span></a>`;
  }
  const ladder = ladders[problem.metric], from = ladder?.from(problem), to = (ladder?.to(problem) ?? []).filter(Number.isFinite);
  if (Number.isFinite(from) && to.length)
    return `<div class="problem-figure">${chain(['proved', ...to.map(() => 'ready')])}<span>${short(from)} → ${short(to.at(-1))} ${ladder.unit}</span></div>`;
  if (Number.isFinite(problem.currentLowerWidth) && Number.isFinite(problem.currentUpperWidth))
    return `<div class="problem-figure">${chain(['proved', 'ready', 'proved'])}<span>Between ${count(problem.currentLowerWidth)} and ${count(problem.currentUpperWidth)}</span></div>`;
  return `<div class="problem-figure">${chain(['ready'])}<span>One proof</span></div>`;
}

// The open problems as one list, the largest allocation in bounties.json first (featured problems lead ties).
export function openBoardMarkup(bounties, {base = '', blueprints = []} = {}) {
  const problems = openProblems(bounties).flatMap(challenge => challenge.problems.map(problem => ({problem, tracks: challenge.tracks})))
    .sort((a, b) => (Number(b.problem.allocationUsd) || 0) - (Number(a.problem.allocationUsd) || 0) || (Number(Boolean(b.problem.featured)) - Number(Boolean(a.problem.featured))));
  if (!problems.length) return '';
  const row = ({problem, tracks}) =>
    `<li class="problem open">${problemFigure(problem, blueprints, base)}<div class="problem-text"><p class="problem-meta"><code class="problem-id">${escape(problem.id)}</code> · ${tracks.map(track => trackLink(track, base)).join(' · ')}</p><p class="problem-title">${escape(problem.title)}</p></div></li>`;
  return `<div class="open-board"><h3>Open: ${plural(problems.length, 'problem')}</h3>
${blueprintKey}
<ol class="problem-list open-list">${problems.map(row).join('')}</ol></div>`;
}

function boundsRow(track, row, scale, focus, lookup, base, unit = 'AND gates') {
  const share = value => Math.max(0, Math.min(100, value / scale * 100));
  const link = bound => {
    if (typeof bound.ref === 'string' && /^https:\/\/[^\s"<>]+$/.test(bound.ref))
      return `<a href="${escape(bound.ref)}">${escape(bound.text ?? 'Spec')}</a>`;
    const to = evidence(track, bound.pr, lookup, base);
    return `<a href="${escape(to.href)}">PR&nbsp;${bound.pr}</a>`;
  };
  const name = row.label ?? (row.rounds === 1 ? 'One round' : row.rounds === 2 ? 'Two rounds' : 'All ' + row.rounds + ' rounds');
  const {lower, upper} = row;
  let verdict, bar, ends, label;
  if (lower && upper && upper.value === lower.value) {
    verdict = `exactly ${count(lower.value)}`;
    label = `${name}: exactly ${count(lower.value)} ${unit}.`;
    bar = `<span class="bounds-no" style="width:${share(lower.value)}%"></span><span class="bounds-yes" style="left:${share(lower.value)}%;right:0"></span>`;
    ends = `<span>Needs ${count(lower.value)} <span>(${link(lower)})</span>, and ${count(upper.value)} is enough <span>(${link(upper)})</span></span>`;
  } else if (lower && upper) {
    verdict = `somewhere between ${count(lower.value)} and ${count(upper.value)}`;
    label = `${name}: at least ${count(lower.value)} and at most ${count(upper.value)} ${unit}. The ${count(upper.value - lower.value)} between are unknown.`;
    bar = `<span class="bounds-no" style="width:${share(lower.value)}%"></span><span class="bounds-gap" style="left:${share(lower.value)}%;width:${share(upper.value - lower.value)}%"><span>${count(upper.value - lower.value)} ${unit === 'AND gates' ? 'gates' : escape(unit)} unaccounted for</span></span><span class="bounds-yes" style="left:${share(upper.value)}%;right:0"></span>`;
    ends = `<span>At least ${count(lower.value)} <span>(${link(lower)})</span></span><span>At most ${count(upper.value)} <span>(${link(upper)})</span></span>`;
  } else if (upper) {
    verdict = `at most ${count(upper.value)}, no global floor proved yet`;
    label = `${name}: at most ${count(upper.value)} ${unit}. No global lower bound is on the ledger yet.`;
    bar = `<span class="bounds-gap" style="left:0;width:${share(upper.value)}%"><span>Floor open</span></span><span class="bounds-yes" style="left:${share(upper.value)}%;right:0"></span>`;
    ends = `<span>No global floor on the ledger</span><span>At most ${count(upper.value)} <span>(${link(upper)})</span></span>`;
  } else {
    verdict = `at least ${count(lower.value)}, no ceiling proved yet`;
    label = `${name}: at least ${count(lower.value)} ${unit}. No upper bound is on the ledger.`;
    bar = `<span class="bounds-no" style="width:${share(lower.value)}%"></span><span class="bounds-gap unbounded" style="left:${share(lower.value)}%;right:0"></span>`;
    ends = `<span>At least ${count(lower.value)} <span>(${link(lower)})</span></span><span>No ceiling on the ledger</span>`;
  }
  return `<div class="bounds-row${focus ? ' focus' : ''}"><p class="bounds-label"><strong>${escape(name)}</strong> ${verdict}</p>
<div class="bounds-bar" role="img" aria-label="${escape(label)}">${bar}</div><p class="bounds-ends">${ends}</p></div>`;
}

export function boundsFigureMarkup(bounds, {track = 'keccak-proving', lookup, base = ''} = {}) {
  if (!Array.isArray(bounds?.rows) || !bounds.rows.length) return '';
  const unit = bounds.unit ?? 'AND gates';
  const col = bounds.columnLabel ?? 'Rounds';
  const note = bounds.note ?? 'Each row is its own Lean theorem: the two-round floor has not been carried over to 24 rounds.';
  const top = Math.max(...bounds.rows.map(row => row.upper?.value ?? row.lower?.value ?? 0));
  const step = 10 ** Math.floor(Math.log10(top));
  const scale = Math.ceil(top * 1.02 / step) * step;
  const ticks = Array.from({length: scale / step + 1}, (_, i) => `<span style="left:${i * step / scale * 100}%">${count(i * step)}</span>`).join('');
  const cellFor = bound => bound ? `${count(bound.value)} (${bound.text ?? 'PR ' + bound.pr})` : 'None proved';
  const table = bounds.rows.map(row => `<tr><th scope="row">${escape(String(row.rounds))}</th><td>${escape(cellFor(row.lower))}</td><td>${escape(cellFor(row.upper))}</td><td>${row.lower && row.upper ? count(row.upper.value - row.lower.value) : 'Unbounded'}</td></tr>`).join('');
  return `<figure class="bounds-figure"><div class="bounds-plot">
<ul class="bounds-legend"><li><span class="bounds-no"></span>Proved too few</li><li><span class="bounds-gap"></span>Unknown</li><li><span class="bounds-yes"></span>Proved enough</li></ul>
${bounds.rows.map(row => boundsRow(track, row, scale, row.rounds === bounds.figureRounds, lookup, base, unit)).join('')}
<div class="bounds-axis" aria-hidden="true">${ticks}</div><p class="bounds-unit">${escape(unit)}</p></div>
<figcaption>${escape(bounds.quantity)}. ${escape(note)}
<details><summary>Show as a table</summary><div class="table-wrap"><table><thead><tr><th scope="col">${escape(col)}</th><th scope="col">At least</th><th scope="col">At most</th><th scope="col">Gap</th></tr></thead><tbody>${table}</tbody></table></div></details></figcaption></figure>`;
}
