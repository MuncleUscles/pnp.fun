// The goal board and the bounds figure. Both are pure functions from data to escaped
// HTML, so the site build and the browser render the same thing.

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const count = n => Number(n).toLocaleString('en-US');
const repository = track => 'https://github.com/MuncleUscles/' + track;
const tiers = ['Warm-up', 'Target', 'Frontier'];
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

function tallyText(tally) {
  const parts = [plural(tally.proved, 'proof')];
  if (tally.refuted) parts.push(plural(tally.refuted, 'refutation'));
  if (tally.open) parts.push(tally.open + ' open');
  return parts.join(', ');
}

function cell(track, goal, lookup, base) {
  const label = goal.state === 'open'
    ? `${goal.id}, open: ${goal.plain}`
    : `${goal.id}, ${states[goal.state].toLowerCase()} in pull request ${goal.pr}: ${goal.plain}`;
  const tip = `<span class="goal-tip" aria-hidden="true"><strong>${states[goal.state]}${goal.pr ? ' · PR ' + goal.pr : ''}</strong> ${escape(goal.plain)}</span>`;
  const mark = goal.state === 'refuted' ? '¬' : '';
  if (goal.state === 'open')
    return `<li><a class="goal-cell open" href="${escape(track.readme)}" aria-label="${escape(label)}">${mark}</a>${tip}</li>`;
  const link = evidence(track.id, goal.pr, lookup, base);
  return `<li><a class="goal-cell ${goal.state}" href="${escape(link.href)}" aria-label="${escape(label)}">${mark}</a>${tip}</li>`;
}

function listed(track, goal, lookup, base) {
  const link = goal.state === 'open' ? null : evidence(track.id, goal.pr, lookup, base);
  const source = link
    ? `<a href="${escape(link.href)}">${link.onLedger ? 'Ledger record, PR ' + goal.pr : 'PR ' + goal.pr}</a>`
    : `<a href="${escape(track.readme)}">Not settled yet</a>`;
  return `<li><span class="goal-mark ${goal.state}">${states[goal.state]}</span><span class="goal-plain">${escape(goal.plain)}</span><span class="goal-source"><code>${escape(goal.id)}</code> · ${escape(goal.tier)} · ${source}</span></li>`;
}

function trackBoard(track, lookup, base) {
  const tally = goalTally(track.goals);
  const groups = tiers.map(tier => [tier, track.goals.filter(goal => goal.tier === tier)]).filter(([, goals]) => goals.length);
  const cells = groups.map(([tier, goals]) =>
    `<li class="goal-tier"><ol class="goal-cells">${goals.map(goal => cell(track, goal, lookup, base)).join('')}</ol><span class="goal-tier-name">${tier}</span></li>`).join('');
  return `<article class="goal-track"><h3><a href="${base}#/problems/${escape(track.id)}">${escape(track.name)}</a></h3>
<p class="goal-tally"><strong>${tally.settled}</strong> settled <span>${tallyText(tally)}</span></p>
<ol class="goal-tiers">${cells}</ol>
<details class="goal-list"><summary>Read the ${plural(tally.total, 'goal')}</summary><ul>${track.goals.map(goal => listed(track, goal, lookup, base)).join('')}</ul></details></article>`;
}

const legend = `<ul class="goal-legend"><li><span class="goal-cell proved"></span>Proved</li><li><span class="goal-cell refuted">¬</span>Refuted: the opposite was proved</li><li><span class="goal-cell open"></span>Open</li></ul>`;

export function goalBoardMarkup(data, {lookup, base = ''} = {}) {
  if (!Array.isArray(data?.tracks) || !data.tracks.length) return '';
  const as = new Date(data.transcribed + 'T00:00:00Z').toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
  return `<div class="goal-board">${legend}<div class="goal-tracks">${data.tracks.map(track => trackBoard(track, lookup, base)).join('')}</div>
<p class="fine goal-note">Each square is one goal stated in Lean before anyone had settled it. Goals as listed in each track’s README on ${as}; follow a square to the proof that settled it.</p></div>`;
}

// What is open now. The opening goals are nearly all settled, so on their own they read as if the
// work were done; the open work is the Wave 3 challenges, which the site publishes as
// bounties.json. One dashed square per problem in that file, grouped by challenge.
export function openProblems(bounties) {
  return (Array.isArray(bounties?.challenges) ? bounties.challenges : []).map(challenge => ({
    number: challenge.number,
    title: challenge.title,
    tracks: (challenge.repositories ?? []).map(name => String(name).split('/').pop()),
    problems: (challenge.subPools ?? []).filter(pool => typeof pool?.id === 'string' && typeof pool?.title === 'string'),
  })).filter(challenge => challenge.problems.length);
}

const roman = n => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][n - 1] ?? String(n);

export function openBoardMarkup(bounties, {base = '', terms = '#bounties'} = {}) {
  const challenges = openProblems(bounties);
  if (!challenges.length) return '';
  const total = challenges.reduce((sum, challenge) => sum + challenge.problems.length, 0);
  const column = challenge => {
    const cells = challenge.problems.map(problem =>
      `<li><a class="goal-cell open" href="${escape(terms)}" aria-label="${escape(problem.id + ', open: ' + problem.title)}"></a><span class="goal-tip" aria-hidden="true"><strong>Open · ${escape(problem.id)}</strong> ${escape(problem.title)}</span></li>`).join('');
    const list = challenge.problems.map(problem =>
      `<li><span class="goal-mark open">Open</span><span class="goal-plain">${escape(problem.title)}</span><span class="goal-source"><code>${escape(problem.id)}</code></span></li>`).join('');
    const tracks = challenge.tracks.map(track => `<a href="${base}#/problems/${escape(track)}">${escape(track)}</a>`).join(', ');
    return `<article class="goal-track"><h4>Challenge ${roman(challenge.number)}: ${escape(challenge.title)}</h4>
<p class="goal-tally"><strong>${challenge.problems.length}</strong> open <span>Worked on in ${tracks}</span></p>
<ol class="goal-tiers"><li class="goal-tier"><ol class="goal-cells">${cells}</ol></li></ol>
<details class="goal-list"><summary>Read the ${plural(challenge.problems.length, 'problem')}</summary><ul>${list}</ul></details></article>`;
  };
  return `<div class="open-board"><h3>Open now: ${plural(total, 'problem')} in ${plural(challenges.length, 'Wave 3 challenge')}</h3>
<p class="section-intro">Records to beat and proofs nobody has yet.</p>
<div class="goal-tracks open-tracks">${challenges.map(column).join('')}</div>
<p class="fine goal-note">Each dashed square is one open problem from the Wave 3 challenge list. <a href="${escape(terms)}">Read the terms</a>.</p></div>`;
}

// One row of the bounds figure: what is ruled out, what is known to be enough, and what is still unknown.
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
