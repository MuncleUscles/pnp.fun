#!/usr/bin/env node
// Rebuilds public/open/ratchet-history.json, the record list the gas charts and the flagship card
// read. Every value is the one the pinned checker measured, taken from the credited report on the
// pq-ratchets `evidence` branch; the contributor and the time come from the merged pull request.
//
//   git clone --depth 1 --branch evidence https://github.com/MuncleUscles/pq-ratchets EVIDENCE_DIR
//   gh pr list --repo MuncleUscles/pq-ratchets --state merged --base research --limit 1000 \
//     --json number,mergedAt,author > PULLS.json
//   git clone --depth 1 --branch research https://github.com/MuncleUscles/pq-ratchets RESEARCH_DIR
//   node scripts/refresh-ratchet-history.mjs EVIDENCE_DIR PULLS.json [RESEARCH_DIR]
//
// Each record also names its report on the evidence branch (`report`) and, with RESEARCH_DIR, the
// artifact file the record was checked from (`source`), the size of its runtime bytecode (`bytes`)
// and the licence its source declares (`spdx`); `generator` and `staged` mark the records whose source is
// a program that prints the bytecode and whose proof runs in stages. The frontier table reads these.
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
// `artifact(path)` returns the parsed artifact file at a path on the research branch, if it is there.
export function ratchetHistory(reports, pulls, {generated, kept = [], artifact = () => undefined}) {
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
    else records.push({target: ratchet.id, pr: report.pr, by: pull.author.login, at: pull.mergedAt, value: ratchet.metric_value, ...provenance(report, artifact), ...notes.get(report.pr)});
  }
  const order = (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.pr - b.pr;
  return {generated, source, records: records.sort(order), omitted: omitted.sort((a, b) => a.pr - b.pr)};
}

// Where a record can be read and rebuilt. Everything here comes from files contributors wrote, so a
// value is kept only in the exact form the site will print or link: a report name, a path under
// research/artifacts, a byte count, and a licence expression in SPDX's own characters.
function provenance(report, artifact) {
  const out = {};
  if (typeof report?.id === 'string' && /^pr-\d+-[0-9a-f]{12}-[0-9a-f]{12}$/.test(report.id)) out.report = report.id;
  const path = report?.record?.evidence?.artifact_path;
  if (typeof path !== 'string' || !/^research\/artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(path)) return out;
  const file = artifact(path);
  if (!file || typeof file !== 'object') return out;
  out.source = path;
  if (typeof file.bytecode === 'string' && /^0x(?:[0-9a-fA-F]{2})+$/.test(file.bytecode)) out.bytes = (file.bytecode.length - 2) / 2;
  const text = typeof file.source === 'string' ? file.source : '';
  const spdx = /SPDX-License-Identifier:[ \t]*([A-Za-z0-9.+-]+(?: (?:OR|AND|WITH) [A-Za-z0-9.+-]+)*)/.exec(text.slice(0, 2000));
  if (spdx) out.spdx = spdx[1];
  // A source that is a program printing the bytecode (the staged Keccak records) is a generator, and is linked as one.
  if (/^python/i.test(String(file.compiler?.language ?? ''))) out.generator = true;
  // The full Keccak permutation is proved in stages, with a SAT solver beside Z3.
  if (file.format === 'evm-staged-keccak-v1') out.staged = true;
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [evidenceDir, pullsFile, researchDir] = process.argv.slice(2);
  if (!evidenceDir || !pullsFile) { console.error('usage: refresh-ratchet-history.mjs EVIDENCE_DIR PULLS.json [RESEARCH_DIR]'); process.exit(2); }
  const artifact = path => { if (!researchDir) return undefined; try { return JSON.parse(readFileSync(join(researchDir, path), 'utf8')); } catch { return undefined; } };
  const dir = join(evidenceDir, 'reports');
  const reports = readdirSync(dir).filter(name => /^pr-\d+-[0-9a-f-]+\.json$/.test(name)).sort().map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
  const out = fileURLToPath(new URL('../public/open/ratchet-history.json', import.meta.url));
  const history = ratchetHistory(reports, JSON.parse(readFileSync(pullsFile, 'utf8')), {generated: new Date().toISOString().slice(0, 10), kept: JSON.parse(readFileSync(out, 'utf8')).records ?? [], artifact});
  writeFileSync(out, JSON.stringify(history, null, 1) + '\n');
  console.log(`${history.records.length} records, ${history.omitted.length} omitted -> ${out}`);
}
