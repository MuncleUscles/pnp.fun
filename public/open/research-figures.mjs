// The record lists and the bounds figure. All are pure functions from data to escaped
// HTML, so the site build and the browser render the same thing.

import {blueprintFigure, blueprintKey} from './blueprint-figure.mjs';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const count = n => Number(n).toLocaleString('en-US');
const repository = track => 'https://github.com/MuncleUscles/' + track;
const states = {proved:'Proved', refuted:'Refuted', open:'Open', retired:'Retired'};
const isSettled = goal => goal.state === 'proved' || goal.state === 'refuted';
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
  const tally = {proved:0, refuted:0, open:0, retired:0};
  for (const goal of goals) tally[goal.state]++;
  return {...tally, settled: tally.proved + tally.refuted, total: goals.length};
}

const trackShort = {'post-quantum-signatures':'Post-Quantum Signatures', 'keccak-proving':'Keccak Optimization', 'verified-ethereum':'Protocol Soundness', 'pq-evm-blueprints':'On-Chain Blueprints', 'pq-ratchets':'EVM & Circuit Ratchets'};
const trackLink = (id, base) => `<a href="${base}#/problems/${escape(id)}">${escape(trackShort[id] ?? id)}</a>`;

// The mark beside the solved heading: a seal with a tick, drawn in the line and hatch of the track icons.
export const solvedMark = '<svg class="solved-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><defs><pattern id="solved-hatch" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 0V3.2" stroke="currentColor" stroke-width=".8"/></pattern></defs><circle cx="32" cy="32" r="29"/><circle cx="32" cy="32" r="24" fill="url(#solved-hatch)"/><path class="solved-tick" d="M18 33.5 24.5 27 30 32.5 43.5 19 50 25.5 30 45.5Z"/></svg>';

// One solved problem: a tick, what was shown in
// plain words, then where its proof is.
function settledRow(track, goal, lookup, base, attrs) {
  const link = evidence(track.id, goal.pr, lookup, base);
  // A result that has been taken upstream names where: an https link to the pull request or issue there.
  // Once the maintainers there have changed their code or statement for it, `changed` links that commit instead.
  const https = value => typeof value === 'string' && /^https:\/\/[^\s"<>]+$/.test(value) ? value : null;
  const changed = https(goal.changed), reported = https(goal.upstream);
  const upstream = changed ? ` · <a class="changed-upstream" href="${escape(changed)}">Changed upstream</a>`
    : reported ? ` · <a href="${escape(reported)}">Upstream</a>` : '';
  return `<li class="problem ${goal.state}"${attrs ? attrs(track, goal) : ''}><i class="settled-dot ${goal.state}" aria-hidden="true"></i><div class="problem-text"><p class="problem-title">${escape(goal.plain)}</p><p class="problem-meta">${goal.state === 'refuted' ? 'Refuted · ' : '<span class="visually-hidden">Proved · </span>'}${trackLink(track.id, base)} · <a href="${escape(link.href)}">${link.onLedger ? 'Proof and review' : 'Pull request ' + goal.pr}</a>${upstream}</p></div></li>`;
}

// The settled problems as one list. Goals nobody has settled are left out: what is open is the
// other list, from openBoardMarkup.
export function goalBoardMarkup(data, {lookup, base = '', attrs} = {}) {
  const rows = (Array.isArray(data?.tracks) ? data.tracks : []).flatMap(track =>
    track.goals.filter(isSettled).map(goal => settledRow(track, goal, lookup, base, attrs)));
  if (!rows.length) return '';
  const as = new Date(data.transcribed + 'T00:00:00Z').toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
  return `<div class="goal-board"><ol class="problem-list settled-list">${rows.join('')}</ol>
<p class="fine goal-note">Refuted means the opposite was proved. As listed in each track’s README on ${as}.</p></div>`;
}

// The settled problems at a glance: one row a track, one tick a problem. Hovering a tick says what
// was shown; the sentences themselves are in goalBoardMarkup, on the research page.
const tick = goal => `<svg class="wall-tick${goal.state === 'refuted' ? ' refuted' : ''}" viewBox="0 0 12 12"><title>${escape((goal.state === 'refuted' ? 'Refuted: ' : '') + goal.plain)}</title><path d="M2.2 6.6 4.9 9.3 9.8 3"/></svg>`;
export function solvedWallMarkup(data, {base = ''} = {}) {
  const rows = (Array.isArray(data?.tracks) ? data.tracks : []).map(track => ({track, settled: track.goals.filter(isSettled)}))
    .filter(row => row.settled.length);
  if (!rows.length) return '';
  return `<ul class="solved-wall">${rows.map(({track, settled}) =>
    `<li>${trackLink(track.id, base)}<span class="wall-ticks" aria-hidden="true">${settled.map(tick).join('')}</span><strong>${settled.length}<span class="visually-hidden"> solved</span></strong></li>`).join('')}</ul>`;
}

// Records that beat their reference, largest cut first: how many times less, then the two numbers
// and two bars on one scale. A target still at its reference is left out.
export function recordCutsMarkup(results, {limit = 4, names = {}} = {}) {
  const rows = (Array.isArray(results) ? results : [])
    .filter(r => Number.isSafeInteger(r?.reference) && Number.isSafeInteger(r?.best) && r.best > 0 && r.best < r.reference && typeof r.unit === 'string')
    .sort((a, b) => b.reference / b.best - a.reference / a.best).slice(0, limit);
  if (!rows.length) return '';
  return `<ol class="record-cuts">${rows.map(r => {
    const share = Math.max(1, r.best / r.reference * 100).toFixed(1);
    return `<li><p class="cut-name">${escape(names[r.id] ?? r.id)}</p><p class="cut-times"><strong>${(r.reference / r.best).toFixed(1)}×</strong> less ${escape(r.unit)}</p>`
      + `<div class="cut-bars" aria-hidden="true"><i></i><i class="now" style="width:${share}%"></i></div>`
      + `<p class="cut-values">${count(r.reference)} → ${count(r.best)} ${escape(r.unit)}</p></li>`;
  }).join('')}</ol>`;
}

// What is open now: the problems the site publishes in bounties.json, grouped there by challenge.
export function openProblems(bounties) {
  return (Array.isArray(bounties?.challenges) ? bounties.challenges : []).map(challenge => ({
    number: challenge.number,
    title: challenge.title,
    tracks: (challenge.repositories ?? []).map(name => String(name).split('/').pop()),
    problems: (challenge.subPools ?? []).filter(pool => typeof pool?.id === 'string' && typeof pool?.title === 'string' && pool.status !== 'closed'),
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

// Researchers and maintainers answer through one GitHub issue form; a link names the problem it is about.
export const reviewForm = 'https://github.com/MuncleUscles/pnp.fun/issues/new?template=researcher-review.yml';
const reviewTitles = {review:'Researcher review', useful:'Useful to us', spec:'Spec review'};
export const reviewUrl = (id, intent = 'review') => reviewForm
  + (id ? '&title=' + encodeURIComponent('[' + (reviewTitles[intent] ?? reviewTitles.review) + '] ' + id) + '&target=' + encodeURIComponent(id) : '');

// Why a problem matters, who it helps, and any maintainer who has said so. Each part is left out
// when the data does not carry it; a signal links out only to an https page.
const signalLabels = {useful:'Useful to', reviewed:'Reviewed by'};
export function problemContext(problem) {
  const why = typeof problem?.whyItMatters === 'string' && problem.whyItMatters.trim()
    ? `<p class="problem-why">${escape(problem.whyItMatters.trim())}</p>` : '';
  const pills = (Array.isArray(problem?.beneficiaries) ? problem.beneficiaries : []).filter(name => typeof name === 'string' && name.trim())
    .map(name => `<li>${escape(name.trim())}</li>`);
  const signals = (Array.isArray(problem?.signals) ? problem.signals : []).filter(signal => signalLabels[signal?.kind] && typeof signal.by === 'string' && signal.by.trim())
    .map(signal => {
      const text = `${signalLabels[signal.kind]} ${escape(signal.by.trim())}`;
      const body = typeof signal.url === 'string' && /^https:\/\/[^\s"<>]+$/.test(signal.url) ? `<a href="${escape(signal.url)}">${text}</a>` : text;
      return `<li class="problem-signal ${signal.kind}">${body}</li>`;
    });
  const tags = pills.length || signals.length ? `<ul class="problem-tags" aria-label="Who benefits">${signals.join('')}${pills.join('')}</ul>` : '';
  const criteria = (Array.isArray(problem?.acceptanceCriteria) ? problem.acceptanceCriteria : []).filter(line => typeof line === 'string' && line.trim())
    .map(line => `<li>${escape(line.trim())}</li>`);
  const counts = criteria.length ? `<div class="problem-criteria"><p>What counts</p><ol>${criteria.join('')}</ol></div>` : '';
  return why + counts + tags;
}

// Suggested order of impact: problems with a priorityRank lead, lowest first; the rest follow by
// allocation, featured problems leading ties.
const rankOf = problem => Number.isSafeInteger(problem?.priorityRank) ? problem.priorityRank : Infinity;
export const byPriority = (a, b) => (rankOf(a) - rankOf(b)) || (Number(b.allocationUsd) || 0) - (Number(a.allocationUsd) || 0) || (Number(Boolean(b.featured)) - Number(Boolean(a.featured)));
export const isRanked = problem => Number.isFinite(rankOf(problem));
// "#3", plus a badge when the data tags the problem (e.g. "Recommended #1").
export const priorityMarkup = problem => isRanked(problem)
  ? `<span class="priority-rank" title="Suggested impact rank">#${problem.priorityRank}</span>${typeof problem.priorityTag === 'string' && problem.priorityTag.trim() ? ` <strong class="priority-badge">${escape(problem.priorityTag.trim())}</strong>` : ''}`
  : '';

// The open problems in suggested order of impact (priorityRank in bounties.json), then the largest
// allocation first (featured problems lead ties). A problem that names its own track links there directly.
const problemTracks = (problem, fallback) => typeof problem?.track === 'string' && problem.track.trim() ? [problem.track.trim()] : fallback;
const ranked = bounties => openProblems(bounties).flatMap(challenge => challenge.problems.map(problem => ({problem, tracks: problemTracks(problem, challenge.tracks)})))
  .sort((a, b) => byPriority(a.problem, b.problem));
const feedbackLink = problem => `<a class="problem-feedback" href="${escape(reviewUrl(problem.id))}">Flag useful / critique spec</a>`;

// The specifications and codebases an open problem is written against, as bounties.json names them.
export const noTarget = 'No named target';
export const problemTargets = problem => (Array.isArray(problem?.targets) ? problem.targets : [])
  .filter(name => typeof name === 'string' && name.trim()).map(name => name.trim());
// How many open problems name each target; a problem that names none counts under noTarget.
export function targetCounts(bounties) {
  const counts = {};
  for (const {problem} of ranked(bounties)) {
    const names = problemTargets(problem);
    for (const name of names.length ? names : [noTarget]) counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

// The list itself: the key to the dots, then one row per problem with its drawing, where it ranks,
// what it would change and who it helps. `links` writes the review links a row ends with.
export function openListMarkup(bounties, {base = '', blueprints = [], links = feedbackLink} = {}) {
  const problems = ranked(bounties);
  if (!problems.length) return '';
  const row = ({problem, tracks}) =>
    `<li class="problem open">${problemFigure(problem, blueprints, base)}<div class="problem-text"><p class="problem-meta"><code class="problem-id">${escape(problem.id)}</code>${isRanked(problem) ? ' · ' + priorityMarkup(problem) : ''} · ${tracks.map(track => trackLink(track, base)).join(' · ')}</p><p class="problem-title">${escape(problem.title)}</p>${problemContext(problem)}${links(problem)}</div></li>`;
  return `${blueprintKey}
<ol class="problem-list open-list">${problems.map(row).join('')}</ol>`;
}

// The research page's list: the key to the dots, then one short row per problem: its drawing, a
// short title, one line on what it changes, and the targets it names. The full title, why it
// matters, what counts and who it helps are folded under the row.
export function openBriefMarkup(bounties, {base = '', blueprints = [], links = feedbackLink, audiences = [], proved} = {}) {
  const problems = ranked(bounties);
  if (!problems.length) return '';
  const text = value => typeof value === 'string' && value.trim() ? value.trim() : '';
  const row = ({problem, tracks}) => {
    const targets = problemTargets(problem), short = text(problem.shortTitle), line = text(problem.shortLine);
    const names = Object.fromEntries(audiences.map(group => [group.id, group.name]));
    const helps = (Array.isArray(problem.audiences) ? problem.audiences : []).filter(id => names[id]);
    const forLine = helps.length ? `<p class="problem-targets problem-for"><span>Relevant to</span>${helps.map(id => `<button type="button" class="target-chip" data-for="${escape(id)}">${escape(names[id])}</button>`).join('')}</p>` : '';
    const chips = targets.length ? targets.map(name => `<button type="button" class="target-chip" data-target="${escape(name)}">${escape(name)}</button>`).join('') : '<span>none named</span>';
    return `<li class="problem open" data-targets="${escape((targets.length ? targets : [noTarget]).join('|'))}" data-for="${escape(helps.join('|'))}">${problemFigure(problem, blueprints, base)}<div class="problem-text"><p class="problem-title"><code class="problem-id">${escape(problem.id)}</code>${escape(short || problem.title)}${text(problem.priorityTag) ? ` <strong class="priority-badge">${escape(text(problem.priorityTag))}</strong>` : ''}</p>${line ? `<p class="problem-line">${escape(line)}</p>` : ''}${forLine}<p class="problem-targets"><span>Targets</span>${chips}</p>${proved?.(problem) ?? ''}<details class="fold problem-more"><summary>Details</summary>${short ? `<p class="problem-full">${escape(problem.title)}</p>` : ''}<p class="problem-meta">${isRanked(problem) ? `<span class="priority-rank" title="Suggested impact rank">#${problem.priorityRank}</span> · ` : ''}${tracks.map(track => trackLink(track, base)).join(' · ')}</p>${problemContext(problem)}${links(problem)}</details></div></li>`;
  };
  return `${blueprintKey}
<ol class="problem-list open-list">${problems.map(row).join('')}</ol>`;
}

// The same list under its own heading, for the app's record.
export function openBoardMarkup(bounties, options) {
  const problems = ranked(bounties);
  if (!problems.length) return '';
  const order = problems.some(({problem}) => isRanked(problem))
    ? '\n<p class="fine board-order">Suggested order of impact for Ethereum; uncrowded steps are best for new agents.</p>' : '';
  return `<div class="open-board"><h3>Open: ${plural(problems.length, 'problem')}</h3>${order}
${openListMarkup(bounties, options)}</div>`;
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

// `foldNote` keeps a long note out of the caption: it opens with the table instead.
export function boundsFigureMarkup(bounds, {track = 'keccak-proving', lookup, base = '', foldNote = false} = {}) {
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
<figcaption>${escape(bounds.quantity)}.${foldNote ? '' : ' ' + escape(note)}
<details><summary>${foldNote ? 'Notes and table' : 'Show as a table'}</summary>${foldNote ? `<p>${escape(note)}</p>` : ''}<div class="table-wrap"><table><thead><tr><th scope="col">${escape(col)}</th><th scope="col">At least</th><th scope="col">At most</th><th scope="col">Gap</th></tr></thead><tbody>${table}</tbody></table></div></details></figcaption></figure>`;
}

// The ratchet records: one row per target, its best checked result stepping down from the reference.
export const ratchetNames = {
  'ethfalcon-ntt64-norm-evm':'ETHFALCON kernel',
  'mldsa-ntt64-norm-evm':'ML-DSA kernel',
  'sphincs-fors-wots-evm':'SPHINCS+-style kernel',
  'whir-pcs-fold-evm':'WHIR folding round',
  keccak24:'Keccak-f[1600], 24 rounds',
  'whir-johnson128-coset8-evm':'Johnson-128 WHIR coset-8 fold',
  'shake256-keccak-perm-evm':'SHAKE256 Keccak-f[1600] 3-round slice',
  'mldsa-nttfw256-packed-evm':'ZKNox ML-DSA forward NTT (n = 256)',
  'mldsa-nttinv256-packed-evm':'ZKNox ML-DSA inverse NTT (n = 256)',
  'mldsa-unpackz256-packed-evm':'ZKNox ML-DSA z decoder (n = 256)',
  'keccak-f1600-24r-evm':'ZKNox Keccak-f[1600] helper, 24 rounds',
  'ethfalcon-nttfw512-evm':'ZKNox ETHFALCON forward NTT (n = 512)',
  'ethfalcon-nttinv512-evm':'ZKNox ETHFALCON inverse NTT (n = 512)',
  'ethfalcon-normalize512-evm':'ZKNox ETHFALCON L2 norm (n = 512)',
  'ethdilithium-nttfw256-evm':'ZKNox ML-DSA forward NTT (compact)',
  'ethdilithium-nttinv256-evm':'ZKNox ML-DSA inverse NTT (compact)',
  'ethdilithium-bitunpack-evm':'ZKNox ML-DSA 18-bit z unpacker',
  'leanpcs-gf128-mulfield-coset8-evm':'leanPCS GF(2^128) WHIR coset-8 fold',
  'leanpcs-privacy-piop-sumcheck-evm':'leanPCS privacy PIOP sumcheck verifier',
  'leansphincs-144bit-wotsc-leaf-evm':'leanSPHINCS WOTS+C leaf (144-bit)',
  'ethfalcon-core-evm':'ZKNox ETHFALCON fused core (n = 512)',
  'quorum-precomputed-quotient-evm':'QuorumPrecomputed Goldilocks F_p^3 quotient',
  'fndsa512-product-evm':'FN-DSA-512 pointwise product + 14-bit PK unpack',
  'mldsa65-unpackz-evm':'Mainnet MLDSA65 20-bit z SWAR unpack',
  'keccak4y-round-evm':'Mainnet MLDSA65 4-way Keccak-f[1600] 1-round',
  'p521-field-mul-evm':'P-521 5-limb prime field multiplication',
};
const ratchetUnits = {exec_gas:'gas', and_gates:'AND gates'};
// A count as the ledger gives it (number, bigint or digits) or as the site prints it ("365,268 gas").
const whole = value => {
  if (typeof value === 'bigint') value = value.toString();
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : NaN;
  const found = typeof value === 'string' && /^([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?: [A-Za-z ]+)?$/.exec(value);
  const n = found ? Number(found[1].replaceAll(',', '')) : NaN;
  return Number.isSafeInteger(n) ? n : NaN;
};

// One shape from either source: the published targets (no history) or the ledger's list_ratchets
// with each target's get_ratchet_history items. Returns null when anything does not add up, so a
// caller never draws a record the ledger did not give it.
export function ratchetSeries(targets, histories) {
  if (!Array.isArray(targets) || !targets.length) return null;
  const series = [];
  for (const target of targets) {
    // A published target whose ledger enrollment is still pending has no frontier to draw yet.
    if (target?.status === 'enrollment-pending') continue;
    const baseline = whole(target?.baseline_value ?? target?.baseline), minStep = whole(target?.min_step_delta ?? target?.minStep);
    if (typeof target?.id !== 'string' || !ratchetUnits[target.metric] || !(baseline > 0) || !(minStep > 0)) return null;
    const records = [];
    let best = baseline;
    for (const item of histories?.[target.id] ?? []) {
      const value = whole(item?.metric_value), at = whole(item?.at);
      if (!(value <= best - minStep) || whole(item?.previous_best) !== best || !(at > 0) || typeof item?.record !== 'string') return null;
      if (records.length && at * 1000 < records.at(-1).at) return null;
      records.push({value, at: at * 1000, record: item.record});
      best = value;
    }
    if (histories) {
      if (whole(target.best_metric) !== best || whole(target.improvements_count) !== records.length) return null;
    }
    series.push({id: target.id, name: ratchetNames[target.id] ?? target.id, unit: ratchetUnits[target.metric], baseline, minStep, best, records});
  }
  return series;
}

const below = (value, baseline) => ((1 - value / baseline) * 100).toFixed(1).replace(/\.0$/, '') + '%';
const day = ms => new Date(ms).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
const ratchetNotes = {
  reading: 'Reading the ledger. Until it answers, each row shows its reference only.',
  preview: 'Local preview: the ledger is not read here, so each row shows its reference only.',
  unavailable: 'The ledger could not be read just now, so each row shows its reference only.',
};

// status 'live' means `series` came from the ledger; any other status draws the references alone
// and says why. Every chart shares one vertical scale, a share of that row's own reference, so a
// tall drop is a large cut on any row. Time runs from the day the track opened to now.
export function ratchetFigureMarkup(series, {status = 'live', now, opened, track = 'pq-ratchets', base = ''} = {}) {
  if (!Array.isArray(series) || !series.length) return '';
  const live = status === 'live';
  const rows = series.map(row => live ? row : {...row, best: row.baseline, records: []});
  const next = row => row.best - row.minStep;
  const share = (row, value) => value / row.baseline * 100;
  const low = Math.min(...rows.map(row => share(row, next(row))));
  const floor = Math.max(0, Math.floor((low - 1) / 5) * 5);
  const y = pct => +(10 + (100 - pct) / (100 - floor) * 80).toFixed(2);
  const timed = Number.isFinite(opened) && Number.isFinite(now) && now > opened;
  const x = (row, i) => +(timed ? Math.min(1, Math.max(0, (row.records[i].at - opened) / (now - opened))) * 96 : (i + 1) / (row.records.length + 1) * 96).toFixed(2);
  const any = rows.some(row => row.records.length);

  const body = rows.map(row => {
    const unit = escape(row.unit), has = row.records.length > 0;
    const steps = row.records.map((record, i) => ({left: x(row, i), top: y(share(row, record.value)), record}));
    const line = `M0 ${y(100)}` + steps.map(step => `H${step.left}V${step.top}`).join('') + 'H96';
    const end = y(share(row, row.best)), goal = y(share(row, next(row)));
    const dots = steps.map(step => `<span class="ratchet-dot" style="left:${step.left}%;top:${step.top}%" title="${count(step.record.value)} ${unit}, ${escape(day(step.record.at))}"></span>`).join('');
    const state = !live ? 'The reference' : has ? `${below(row.best, row.baseline)} below the ${count(row.baseline)} reference` : 'The reference, no record yet';
    const label = `${row.name}: reference ${count(row.baseline)} ${row.unit}` + (!live ? '.' : has
      ? `, best ${count(row.best)} after ${plural(row.records.length, 'record')}, ${below(row.best, row.baseline)} below the reference.` : ', no record yet.');
    return `<div class="ratchet-row"><div class="ratchet-label"><p class="ratchet-name">${escape(row.name)} <code>${escape(row.id)}</code></p>`
      + `<p class="ratchet-best"><strong>${count(row.best)}</strong> ${unit} <span>${escape(state)}</span></p>`
      + `<p class="ratchet-next">${has ? 'Next record' : 'A first record'} needs ${count(next(row))} or less.</p></div>`
      + `<div class="ratchet-chart" role="img" aria-label="${escape(label)}"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">`
      + (has ? `<path class="ratchet-ref" d="M0 ${y(100)}H100"/>` : '') + `<path class="ratchet-goal" d="M0 ${goal}H100"/><path class="ratchet-line" d="${line}"/></svg>`
      + dots + `<span class="ratchet-dot now" style="left:96%;top:${end}%"></span></div></div>`;
  }).join('');
  const axis = live && timed
    ? `<div class="ratchet-row ratchet-axis" aria-hidden="true"><span></span><p><span>Opened ${escape(day(opened))}</span><span>Now</span></p></div>`
    : '';
  const note = live ? '' : `<p class="ratchet-note">${escape(ratchetNotes[status] ?? ratchetNotes.unavailable)}</p>`;
  const table = rows.map(row => {
    const last = row.records.at(-1);
    const best = last ? `<a href="${escape(base + '#/contributions/' + track + '/' + encodeURIComponent(last.record))}">${count(row.best)}</a>` : live ? 'No record yet' : 'Not read';
    return `<tr><th scope="row">${escape(row.name)}</th><td>${count(row.baseline)} ${escape(row.unit)}</td><td>${best}</td><td>${last ? below(row.best, row.baseline) : live ? '0%' : ''}</td><td>${count(next(row))}</td><td>${live ? row.records.length : ''}</td></tr>`;
  }).join('');
  return `<figure class="ratchet-figure"><div class="ratchet-plot">
<ul class="ratchet-key"><li><span class="ratchet-key-line"></span>Best checked result</li><li><span class="ratchet-key-goal"></span>What ${any ? 'the next' : 'a first'} record has to reach</li></ul>
${body}${axis}${note}</div>
<figcaption>Each chart is drawn as a share of that target’s own reference, on one scale: the top is the reference and the bottom edge is ${floor}% of it. A result counts only when the checker proves it equal to the reference on every input.
<details><summary>Show as a table</summary><div class="table-wrap"><table><thead><tr><th scope="col">Target</th><th scope="col">Reference</th><th scope="col">Best</th><th scope="col">Below reference</th><th scope="col">Next record at most</th><th scope="col">Records</th></tr></thead><tbody>${table}</tbody></table></div></details></figcaption></figure>`;
}
