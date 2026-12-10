// The equivalence-checked records as charts: one small step chart a target, each record a step down
// from the pinned reference. The data is ratchet-history.json, every merged record on the
// pq-ratchets research branch in merge order; a record that states no exact figure is not drawn.
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const count = n => Number(n).toLocaleString('en-US');
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const whole = text => Number(String(text ?? '').replace(/[^0-9]/g, ''));
const units = {exec_gas:'gas', and_gates:'AND gates'};
const stamp = at => new Date(at).toLocaleDateString('en-GB', {day:'numeric', month:'short', timeZone:'UTC'});
const pull = pr => 'https://github.com/MuncleUscles/pq-ratchets/pull/' + Number(pr);

// ratchet-history.json is refreshed by hand, so a build adds what it knows that the file lacks:
// the credited records in its model stats, whose gas comes from the ledger and whose date from the
// track's evidence index. A row in the file wins over the build's row for the same pull request.
export function withLiveRecords(history, modelStats) {
  const kept = Array.isArray(history?.records) ? history.records : [], seen = new Set(kept.map(record => record.pr)), added = [];
  const families = modelStats?.ratchetFrontier?.families;
  for (const family of Array.isArray(families) ? families : []) for (const target of Array.isArray(family?.targets) ? family.targets : [])
    for (const record of Array.isArray(target?.records) ? target.records : []) {
      if (typeof target.id !== 'string' || !Number.isSafeInteger(record?.pr) || record.pr <= 0 || seen.has(record.pr)) continue;
      if (!Number.isSafeInteger(record.value) || record.value <= 0 || typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))) continue;
      if (typeof record.contributor !== 'string' || !record.contributor) continue;
      seen.add(record.pr);
      added.push({target: target.id, pr: record.pr, by: record.contributor, at: record.at, value: record.value});
    }
  if (!added.length) return history;
  return {...history, records: [...kept, ...added].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.pr - b.pr)};
}
export const cutOf = (reference, best) => (reference / best).toFixed(1) + '×';

// One row a target that has at least one record: its reference and its records, oldest first.
// A record that does not beat the one before it is dropped, so a line only ever steps down.
export function recordSeries(targets, history, names = {}) {
  const records = Array.isArray(history?.records) ? history.records : [];
  return (Array.isArray(targets) ? targets : []).map(target => {
    const reference = whole(target?.baseline);
    let best = reference;
    const steps = records.filter(record => record.target === target.id && Number.isSafeInteger(record.value) && Number.isFinite(Date.parse(record.at)))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).filter(record => record.value < best && (best = record.value, true));
    return {id: target.id, name: names[target.id] ?? target.id, unit: units[target.metric] ?? '', reference, best, steps};
  }).filter(row => row.reference > 0 && row.steps.length).sort((a, b) => b.reference / b.best - a.reference / a.best);
}

const W = 240, H = 96, top = 9, bottom = 88;
export function recordsChartMarkup(series, history, {caption = true, table} = {}) {
  if (!series.length) return '';
  const times = (history?.records ?? []).map(record => Date.parse(record.at)).filter(Number.isFinite);
  const first = Math.min(...times), last = Math.max(...times), opened = first - (last - first) * .06;
  const x = at => +((Date.parse(at) - opened) / (last - opened) * (W - 8)).toFixed(1);
  const y = (row, value) => +(bottom - value / row.reference * (bottom - top)).toFixed(1);
  const panels = series.map(row => {
    const path = `M0 ${top}` + row.steps.map(step => `H${x(step.at)}V${y(row, step.value)}`).join('') + `H${W}`;
    const dots = row.steps.map(step => `<a href="${pull(step.pr)}"><circle cx="${x(step.at)}" cy="${y(row, step.value)}" r="3.2"><title>${count(step.value)} ${escape(row.unit)} · ${escape(stamp(step.at))} · @${escape(step.by)} · PR ${Number(step.pr)}</title></circle></a>`).join('');
    const label = `${row.name}: reference ${count(row.reference)} ${row.unit}, best ${count(row.best)} after ${plural(row.steps.length, 'record')}.`;
    return `<li class="record-panel"><p class="record-name">${escape(row.name)}</p><p class="record-cut"><b>${cutOf(row.reference, row.best)}</b> less ${escape(row.unit)}</p>`
      + `<svg class="record-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(label)}"><path class="record-ref" d="M0 ${top}H${W}"/><path class="record-floor" d="M0 ${bottom}H${W}"/><path class="record-line" pathLength="1" d="${path}"/>${dots}</svg>`
      + `<p class="record-range">${count(row.reference)} → ${count(row.best)}${caption ? ' · ' + plural(row.steps.length, 'record') : ''}</p></li>`;
  }).join('');
  const rows = series.map(row => `<tr><th scope="row">${escape(row.name)}<code>${escape(row.id)}</code></th><td>${count(row.reference)} ${escape(row.unit)}</td><td>${count(row.best)}</td><td>${cutOf(row.reference, row.best)}</td><td>${row.steps.map(step => `<a href="${pull(step.pr)}">${Number(step.pr)}</a>`).join(' ')}</td></tr>`).join('');
  const span = stamp(first) === stamp(last) ? stamp(first) : stamp(first) + ' to ' + stamp(new Date(last).toISOString());
  const omitted = (history?.omitted ?? []).length ? ` ${plural(history.omitted.length, 'record')} that states no exact figure is not drawn.` : '';
  if (!caption) return `<ul class="record-panels">${panels}</ul>`;
  return `<figure class="records-figure"><ul class="record-panels">${panels}</ul>`
    + `<figcaption>Each chart runs from ${escape(span)} ${new Date(last).getUTCFullYear()}. The top line is the pinned reference, the bottom is zero, and each step is a record proved equal to the reference on every input.${omitted}`
    + `<details class="fold"><summary>Show as a table</summary>${table ?? `<div class="table-wrap"><table class="research-table"><thead><tr><th scope="col">Target</th><th scope="col">Reference</th><th scope="col">Best</th><th scope="col">Cut</th><th scope="col">Records</th></tr></thead><tbody>${rows}</tbody></table></div>`}</details></figcaption></figure>`;
}

// The upstream frontier: one row for each target pinned to a function in someone else's repository,
// with the reference's gas, the cheapest bytecode proved equal to it, and where to read both. The
// pin (repository, commit, file, function), the reference gas and the size cap come from the
// enrolled target; the best record, its size, licence, source file and proof report from the
// record history. A record the build added by itself (newer than the history file) has no source or
// report yet, and links its pull request alone until the history is refreshed.
const repo = 'https://github.com/MuncleUscles/pq-ratchets';
const pinned = target => {
  const up = target?.upstream;
  if (typeof up?.repository !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(up.repository)) return null;
  if (typeof up.commit !== 'string' || !/^[0-9a-f]{40}$/.test(up.commit) || typeof up.path !== 'string' || !/^[A-Za-z0-9._\/-]+$/.test(up.path) || up.path.includes('..')) return null;
  // The function is the first name in the target's description of it: "_NTTFW (+ helpers)" reads "_NTTFW".
  const fn = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(typeof up.function === 'string' ? up.function : '')?.[0] ?? '';
  return {repository: up.repository, at: up.commit.slice(0, 8), fn, href: `https://github.com/${up.repository}/blob/${up.commit}/${up.path}`};
};
export function frontierRows(targets, history, names = {}) {
  const records = Array.isArray(history?.records) ? history.records : [];
  return (Array.isArray(targets) ? targets : []).map(target => {
    const pin = pinned(target), reference = whole(target?.baseline);
    if (!pin || target.metric !== 'exec_gas' || !(reference > 0)) return null;
    const best = records.filter(record => record.target === target.id && Number.isSafeInteger(record.value) && record.value > 0 && record.value < reference)
      .sort((a, b) => a.value - b.value || Date.parse(a.at) - Date.parse(b.at))[0];
    if (!best) return null;
    return {id: target.id, name: names[target.id] ?? target.id, pin, reference, best: best.value, record: best, cap: Number.isSafeInteger(target.maxCodesize) ? target.maxCodesize : null};
  }).filter(Boolean).sort((a, b) => b.reference / b.best - a.reference / a.best);
}

export function frontierTableMarkup(rows, {heading = 'h3', lead = true} = {}) {
  if (!rows.length) return '';
  const body = rows.map(row => {
    const record = row.record, pr = Number(record.pr);
    const source = typeof record.source === 'string' && /^research\/artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(record.source) ? `<a href="${repo}/blob/research/${record.source}">${record.generator ? 'Generator' : 'Source'}</a>` : '';
    const proof = typeof record.report === 'string' && /^pr-\d+-[0-9a-f]{12}-[0-9a-f]{12}$/.test(record.report) ? `<a href="${repo}/blob/evidence/reports/${record.report}.json">${record.staged ? 'Z3 and CaDiCaL proof' : 'Z3 proof'}</a>` : '';
    const size = Number.isSafeInteger(record.bytes) ? `${count(record.bytes)} bytes${row.cap ? `<small>cap ${count(row.cap)}</small>` : ''}` : '';
    const licence = typeof record.spdx === 'string' && /^[A-Za-z0-9.+ -]+$/.test(record.spdx) ? `<code>${escape(record.spdx)}</code>` : '';
    return `<tr><th scope="row">${escape(row.name)}<small><a href="${row.pin.href}">${escape(row.pin.repository)}@${row.pin.at}</a>${row.pin.fn ? ` <code>${escape(row.pin.fn)}</code>` : ''}</small></th>`
      + `<td class="frontier-gas" data-label="Baseline">${count(row.reference)}</td><td class="frontier-gas frontier-best" data-label="Frontier"><b>${count(row.best)}</b><small>${cutOf(row.reference, row.best)} less</small></td>`
      + `<td data-label="Runtime">${size}</td><td data-label="Licence">${licence}</td>`
      + `<td class="frontier-links">${source}${proof}<a href="${pull(pr)}">PR ${pr}</a></td></tr>`;
  }).join('');
  return `<div id="frontier" class="frontier"><${heading}>Upstream frontier</${heading}>`
    + (lead ? `<p class="fine">${count(rows.length)} functions pinned in upstream repositories, each with the cheapest bytecode proved equal to it on every input.</p>` : '')
    + `<div class="frontier-wrap"><table class="frontier-table"><thead><tr><th scope="col">Target</th><th scope="col">Baseline gas</th><th scope="col">Frontier gas</th><th scope="col">Runtime size</th><th scope="col">Licence</th><th scope="col">Source and proof</th></tr></thead><tbody>${body}</tbody></table></div>`
    + (rows.length > 5 ? `<label class="frontier-more"><input type="checkbox">Show all ${count(rows.length)}</label>` : '')
    + `<p class="fine frontier-how">Rebuild a row with <code>pnp export-source</code> and re-run its proof with <code>pnp check</code>. <a href="${repo}#upstream-frontier">How to reproduce</a></p></div>`;
}
