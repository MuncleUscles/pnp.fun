// The results map and what is drawn from the same data: every merged result as a dot, placed by
// the specification or codebase it targets, with a line where one result builds on another.
// results-map.json holds the nodes, links and both layouts (wide, and tall for a phone).
import {judgedByMarkup} from './judged-by.mjs';
import {leanBlock} from './lean-highlight.mjs';

const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const number = value => Number(value).toLocaleString('en-US');
const round = value => Math.round(value * 10) / 10;
export const untargeted = 'No named target';
export const mapDate = map => new Date(map.generated + 'T00:00:00Z').toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});

// The results whose target the maintainers upstream have since changed, as indexes into map.nodes.
// `changed` lists them as {track, pr, href}: the track's id, the pull request, and the upstream commit.
const https = value => typeof value === 'string' && /^https:\/\/[^\s"<>]+$/.test(value);
export const changedNodes = (map, changed = []) => changed.filter(entry => https(entry?.href))
  .map(entry => ({index: map.nodes.findIndex(node => node.track === entry.track && Number(node.pr) === Number(entry.pr)), href: entry.href}))
  // One dot per result, however many upstream changes name it.
  .filter((entry, at, all) => entry.index >= 0 && all.findIndex(other => other.index === entry.index) === at);

function mapSvg(map, layout, name, lit = new Set()) {
  const radius = node => layout.base + layout.grow * Math.sqrt(node.used);
  const at = index => layout.xy[index];
  const links = map.edges.map(([a, b]) => `<line x1="${at(a)[0]}" y1="${at(a)[1]}" x2="${at(b)[0]}" y2="${at(b)[1]}"/>`).join('');
  // Large dots first, so a small one is never hidden under them.
  const order = map.nodes.map((_, index) => index).sort((a, b) => radius(map.nodes[b]) - radius(map.nodes[a]));
  const dots = order.map(index => `<circle class="${escape(map.nodes[index].form)}${map.nodes[index].target < 0 ? ' none' : ''}${lit.has(index) ? ' changed' : ''}" data-i="${index}" cx="${at(index)[0]}" cy="${at(index)[1]}" r="${round(radius(map.nodes[index]))}"/>`).join('');
  const counts = Object.fromEntries(map.targets.map(target => [target.name, target.results]));
  const indexOf = Object.fromEntries(map.targets.map((target, index) => [target.name, index]));
  const labels = layout.labels.map(label => `<g class="map-label${label.name in indexOf ? '' : ' none'}" data-target="${indexOf[label.name] ?? -1}" transform="translate(${label.x},${label.y})"><rect x="${-label.w / 2}" y="0" width="${label.w}" height="${label.h}" rx="3"/><text class="map-name" y="${layout.nameSize + 3}" style="font-size:${layout.nameSize}px">${escape(label.name)}</text><text class="map-count" y="${layout.nameSize + layout.countSize + 5}" style="font-size:${layout.countSize}px">${number(counts[label.name] ?? map.counts.untargeted)} results</text></g>`).join('');
  return `<svg class="map-${name}" viewBox="0 0 ${layout.w} ${layout.h}" role="img" aria-label="Map of ${number(map.counts.results)} results grouped by the specification or codebase they target, with ${number(map.counts.links)} links between results that build on each other.">`
    + `<g class="map-links">${links}</g><g class="map-dots">${dots}</g>${labels}</svg>`;
}

// The controls the page's script uses: replay, a slider over the results in merge order, and what
// is being shown. Hidden until the script is running; without it the map is simply complete.
const mapBar = map => `<div class="map-bar" hidden><button type="button" class="map-play">Replay</button><input type="range" class="map-time" min="0" max="${map.nodes.length}" value="${map.nodes.length}" aria-label="Results merged so far"><output class="map-clock"></output><p class="map-showing" hidden><span></span> <button type="button" class="map-all">Show all</button></p></div>`;

export function resultsMapMarkup(map, {changed = [], href = ''} = {}) {
  const {counts} = map;
  const marked = changedNodes(map, changed), lit = new Set(marked.map(entry => entry.index));
  // One changed result links its commit; more than one are found on the map (or linked to the brief's upstream register).
  const link = marked.length === 1 ? marked[0].href : (typeof href === 'string' && /^(https:\/\/|\/|[a-z0-9._#-])/i.test(href) ? href : '');
  const changedKey = marked.length ? `<span><i class="key-changed"></i><b>${link ? `<a href="${escape(link)}">Changed upstream</a>` : 'Changed upstream'}</b> ${marked.length}</span>` : '';
  return `<figure class="results-map">${mapBar(map)}${mapSvg(map, map.layouts.wide, 'wide', lit)}${mapSvg(map, map.layouts.tall, 'tall', lit)}`
    + `<figcaption class="map-legend"><span><i class="key-lean"></i><b>Lean proof</b> ${number(counts.lean)}</span><span><i class="key-note"></i><b>Research note</b> ${number(counts.note)}</span>`
    + `<span><i class="key-bytecode"></i><b>Bytecode record</b> ${number(counts.bytecode)}</span><span><i class="key-link"></i><b>Builds on</b> ${number(counts.links)}</span>${changedKey}`
    + `<span>Faded: ${number(counts.untargeted)} name no target.</span><span>Larger dot: more build on it.</span></figcaption></figure>`;
}

// What the page's script needs, without the layouts: each result's title and facts, when it was
// merged (minutes after the first), and the links between results.
export const resultsMapTips = (map, trackNames = {}, changed = []) => ({
  ...(changedNodes(map, changed).length ? {changed: changedNodes(map, changed).map(entry => entry.index)} : {}),
  generated: map.generated,
  first: map.first,
  edges: map.edges,
  targets: map.targets.map(target => target.name),
  tracks: Object.fromEntries([...new Set(map.nodes.map(node => node.track))].map(id => [id, trackNames[id] ?? id])),
  nodes: map.nodes.map(node => [node.title.slice(0, 180), node.track, node.target, node.form, node.pr, node.by, node.used, node.t]),
});

// The targets as a table. `problems` counts the open problems that name each target; a name links to
// the open problems and, with the page's script, filters the open problems below it on the research page.
export function targetsTableMarkup(map, problems = {}, solved) {
  const rows = map.targets.map(target => {
    const open = problems[target.name] ?? 0;
    return `<tr><th scope="row"><a href="#directory" data-target="${escape(target.name)}">${escape(target.name)}</a><code>${escape(target.ref)}</code></th><td class="target-what">${escape(target.what)}</td><td class="target-number">${number(target.results)}</td>${solved ? `<td class="target-number${solved[target.name] ? '' : ' none'}">${solved[target.name] ?? 0}</td>` : ''}<td class="target-number${open ? '' : ' none'}">${open}</td></tr>`;
  }).join('');
  return `<table class="targets-table"><thead><tr><th scope="col">Target</th><th scope="col" class="target-what">What it is</th><th scope="col" class="target-number">Results</th>${solved ? '<th scope="col" class="target-number">Goals solved</th>' : ''}<th scope="col" class="target-number">Open problems</th></tr></thead><tbody>${rows}</tbody></table>`;
}

const pull = (repository, pr) => `<a href="https://github.com/MuncleUscles/${escape(repository)}/pull/${Number(pr)}">${escape(repository)}#${Number(pr)}</a>`;
const lines = source => source.split('\n').length;
// A declaration name is shown without its namespace: the namespace is in the proof file a click away.
const shortName = name => name.split('.').slice(-2).join('.');

function statementMarkup(statement, lookup, foldOver = 12) {
  const judged = judgedByMarkup(statement.repository, lookup?.(statement.repository, statement.pr));
  const caption = `<p class="result-source"><code>${escape(shortName(statement.name))}</code> · ${pull(statement.repository, statement.pr)} · @${escape(statement.by)}${judged ? ' · ' + judged : ''}</p>`;
  const block = leanBlock(statement.lean);
  return caption + (lines(statement.lean) > foldOver ? `<details class="fold"><summary>Lean statement, ${lines(statement.lean)} lines</summary>${block}</details>` : block);
}

const targetRef = target => {
  const at = /^([\w.-]+\/[\w.-]+)(#(\d+)|@([0-9a-f]{7,40}))$/.exec(target);
  const code = `<code>${escape(target)}</code>`;
  return at ? `<a href="https://github.com/${at[1]}/${at[3] ? 'issues/' + at[3] : 'tree/' + at[4]}">${code}</a>` : code;
};

// One selected result: what was proved in a line, then the statement as checked.
// `lookup` finds a pull request's ledger record, so each statement can say who judged it.
export function selectedResultMarkup(result, {lookup} = {}) {
  const meta = escape(result.tier) + (result.target ? ` · targets ${targetRef(result.target)}` : '');
  const also = result.also?.length ? `<p class="result-also">Also ${result.also.map(([repository, pr]) => pull(repository, pr)).join(' · ')}</p>` : '';
  const caveat = result.caveat ? `<details class="fold result-caveat"><summary>Scope and caveats</summary><p>${escape(result.caveat)}</p></details>` : '';
  return `<div><p class="result-meta">${meta}</p><h4>${escape(result.title)}</h4><p class="result-line">${escape(result.line)}</p>${also}${caveat}</div><div class="result-code">${result.statements.map(statement => statementMarkup(statement, lookup)).join('')}</div>`;
}

// Selected results as a list.
export function selectedResultsMarkup(selected) {
  return `<ul class="selected-results">${selected.results.map(result => `<li class="selected-result" id="result-${escape(result.id)}">${selectedResultMarkup(result)}</li>`).join('')}</ul>`;
}

// One result in full for the home page: the theorem as mathematics beside the statement as checked.
// The mathematics is written by hand for this result; the Lean and the counts come from the data.
export function exampleResultMarkup(selected, map) {
  const result = selected.results.find(item => item.id === 'packing-width');
  const statement = result?.statements.find(item => item.pr === 34);
  if (!statement) return '';
  const node = map.nodes.find(item => item.track === statement.repository && item.pr === statement.pr);
  const source = [result.definition, statement.lean].filter(Boolean).join('\n\n');
  // The Studio transaction in which GenLayer validators judged this result's merit. The checkers
  // above decide that the proof is correct; the validators decide whether it advances the problem.
  const review = /^0x[0-9a-f]{64}$/.test(statement.review ?? '') ? statement.review : '';
  const k = '<msubsup><mi>𝔽</mi><mn>2</mn><mi>k</mi></msubsup>', poly = '<msub><mi>𝔽</mi><mn>2</mn></msub><mo stretchy="false">[</mo><mi>x</mi><mo stretchy="false">]</mo>';
  const of = letter => `<mi>e</mi><mo stretchy="false">(</mo><mi>${letter}</mi><mo stretchy="false">)</mo>`;
  return `<div class="example-result"><h3>Example result</h3><article class="theorem"><div class="theorem-statement">`
    + `<p><b>Theorem</b> <code>${escape(shortName(statement.name))}</code><b>.</b> <em>For every integer</em> <math><mn>30</mn><mo>≤</mo><mi>k</mi><mo>≤</mo><mn>64</mn></math> <em>there are additive maps</em></p>`
    + `<math display="block"><mrow><mi>e</mi><mo>:</mo>${k}<mo>→</mo>${poly}<mo>,</mo><mspace width="1.6em"></mspace><mi>p</mi><mo>:</mo>${poly}<mo>→</mo>${k}</mrow></math>`
    + `<p><em>such that, for all</em> <math><mi>a</mi><mo>,</mo><mi>b</mi><mo>∈</mo>${k}</math>,</p>`
    + `<math display="block"><mrow><mi>deg</mi><mspace width="0.2em"></mspace>${of('a')}<mo>&lt;</mo><mn>2</mn><mi>k</mi><mo>−</mo><mn>12</mn><mo>,</mo><mspace width="1.6em"></mspace><mi>p</mi><mo>(</mo>${of('a')}<mo>·</mo>${of('b')}<mo>)</mo><mo>=</mo><mi>a</mi><mo>∘</mo><mi>b</mi><mo>.</mo></mrow></math>`
    + `<p><b>Corollary.</b> <em>Thirty-two binary products pack into width</em> <math><mn>52</mn></math>.</p></div>`
    + `<div class="theorem-lean">${leanBlock(source)}<p class="fine">The statement as checked, copied from the proof file.</p></div>`
    + `<dl class="theorem-facts"><div><dt>Targets</dt><dd><a href="https://github.com/leanEthereum/leanVM/issues/721">leanVM issue 721</a></dd></div>`
    + `<div><dt>Proof</dt><dd>${pull(statement.repository, statement.pr)}</dd></div>`
    + `<div><dt>Checked by</dt><dd>Six Lean 4.36 checkers</dd></div>`
    + (review ? `<div><dt>Judged by</dt><dd><a href="https://explorer-studio.genlayer.com/tx/${review}">GenLayer validators</a></dd></div>` : '')
    + (node ? `<div><dt>Built on by</dt><dd>${number(node.used)} later results</dd></div>` : '') + `</dl></article></div>`;
}
