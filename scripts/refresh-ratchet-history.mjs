#!/usr/bin/env node
// Rebuilds public/open/ratchet-history.json, the record list the gas charts and the flagship card
// read. Every value is the one the pinned checker measured, taken from the credited report on the
// pq-ratchets `evidence` branch; the contributor and the time come from the merged pull request.
//
//   git clone --depth 1 --branch evidence https://github.com/MuncleUscles/pq-ratchets EVIDENCE_DIR
//   gh pr list --repo MuncleUscles/pq-ratchets --state merged --base research --limit 1000 \
//     --json number,mergedAt,author > PULLS.json
//   node scripts/refresh-ratchet-history.mjs EVIDENCE_DIR PULLS.json
//
// A site build adds newer credited records to this list by itself (`withLiveRecords` in
// public/open/records-chart.mjs), dated from the evidence index, about a minute after the merge.
// Running this script replaces those rows with the exact merge time and the report's own figure.
//
// Reports are data: they are parsed as JSON and nothing in them is run.
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const source = 'Credited records on the pq-ratchets evidence branch, with the gas the pinned checker measured.';

// One row per credited ratchet record. A credited record with no whole-number metric, or with no
// merged pull request to date it, is listed under `omitted` with the reason instead of guessed.
// `kept` is the file as it stands: links added to a record by hand (`changed`, `upstream`) carry over.
export function ratchetHistory(reports, pulls, {generated, kept = []}) {
  const notes = new Map(kept.map(record => [record.pr, Object.fromEntries(['changed', 'upstream'].filter(key => typeof record[key] === 'string').map(key => [key, record[key]]))]));
  const merged = new Map(pulls.filter(pull => Number.isSafeInteger(pull?.number) && Number.isFinite(Date.parse(pull?.mergedAt)) && typeof pull?.author?.login === 'string')
    .map(pull => [pull.number, pull]));
  const records = [], omitted = [], seen = new Set();
  for (const report of reports) {
    const ratchet = report?.record?.evidence?.ratchet;
    if (report?.status !== 'credited' || typeof ratchet?.id !== 'string' || !Number.isSafeInteger(report.pr) || seen.has(report.pr)) continue;
    seen.add(report.pr);
    const pull = merged.get(report.pr);
    if (!Number.isSafeInteger(ratchet.metric_value) || ratchet.metric_value <= 0) omitted.push({target: ratchet.id, pr: report.pr, why: 'The credited report states no whole-number metric.'});
    else if (!pull) omitted.push({target: ratchet.id, pr: report.pr, why: 'No merged pull request was found for the credited report.'});
    else records.push({target: ratchet.id, pr: report.pr, by: pull.author.login, at: pull.mergedAt, value: ratchet.metric_value, ...notes.get(report.pr)});
  }
  const order = (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.pr - b.pr;
  return {generated, source, records: records.sort(order), omitted: omitted.sort((a, b) => a.pr - b.pr)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [evidenceDir, pullsFile] = process.argv.slice(2);
  if (!evidenceDir || !pullsFile) { console.error('usage: refresh-ratchet-history.mjs EVIDENCE_DIR PULLS.json'); process.exit(2); }
  const dir = join(evidenceDir, 'reports');
  const reports = readdirSync(dir).filter(name => /^pr-\d+-[0-9a-f-]+\.json$/.test(name)).sort().map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
  const out = fileURLToPath(new URL('../public/open/ratchet-history.json', import.meta.url));
  const history = ratchetHistory(reports, JSON.parse(readFileSync(pullsFile, 'utf8')), {generated: new Date().toISOString().slice(0, 10), kept: JSON.parse(readFileSync(out, 'utf8')).records ?? []});
  writeFileSync(out, JSON.stringify(history, null, 1) + '\n');
  console.log(`${history.records.length} records, ${history.omitted.length} omitted -> ${out}`);
}
