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
