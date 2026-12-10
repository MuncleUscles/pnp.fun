import test from 'node:test';
import assert from 'node:assert/strict';
import {ratchetHistory} from '../scripts/refresh-ratchet-history.mjs';

const report = (pr, status, ratchet) => ({pr, status, record:{evidence:{ratchet}}});
const pull = (number, login, mergedAt) => ({number, mergedAt, author:{login}});

test('the record history keeps credited ratchet reports only, with the measured value and the merge time', () => {
  const history = ratchetHistory([
    report(3, 'credited', {id:'a', metric_value:90}),
    report(1, 'credited', {id:'a', metric_value:120}),
    report(4, 'rejected', {id:'a', metric_value:10}),
    report(5, 'credited', {id:'b'}),
    report(6, 'credited', {id:'b', metric_value:70}),
    report(7, 'credited', null),
    report(3, 'credited', {id:'a', metric_value:1}),
  ], [pull(1, 'x', '2026-12-07T10:00:00Z'), pull(3, 'y', '2026-12-07T09:00:00Z'), pull(5, 'z', '2026-12-07T11:00:00Z'), pull(4, 'w', '2026-12-07T12:00:00Z')], {generated:'2026-12-09'});
  assert.equal(history.generated, '2026-12-09');
  assert.deepEqual(history.records, [
    {target:'a', pr:3, by:'y', at:'2026-12-07T09:00:00Z', value:90},
    {target:'a', pr:1, by:'x', at:'2026-12-07T10:00:00Z', value:120},
  ]);
  assert.deepEqual(history.omitted.map(row => [row.target, row.pr]), [['b', 5], ['b', 6]]);
  assert.ok(history.omitted.every(row => typeof row.why === 'string' && row.why.length));
  // A link added to a record by hand survives a refresh; anything else in the old row does not.
  const kept = ratchetHistory([report(1, 'credited', {id:'a', metric_value:120})], [pull(1, 'x', '2026-12-07T10:00:00Z')], {generated:'x', kept:[{pr:1, value:5, upstream:'https://example.org/pull/1', changed:7}]});
  assert.deepEqual(kept.records, [{target:'a', pr:1, by:'x', at:'2026-12-07T10:00:00Z', value:120, upstream:'https://example.org/pull/1'}]);
  assert.deepEqual(ratchetHistory([], [], {generated:'x'}).records, []);
});

// The build's side: records its model stats hold that the checked-in list lacks are added to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bundled from '../public/open/ratchet-history.json' with {type:'json'};
import {withLiveRecords} from '../public/open/records-chart.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';

const frontier = (...targets) => ({ratchetFrontier:{families:[{targets}]}});

test('a build adds the credited records it knows to the checked-in list, and the checked-in row wins', () => {
  const history = {generated:'g', source:'s', omitted:[], records:[{target:'a', pr:1, by:'x', at:'2026-12-07T10:00:00Z', value:120}]};
  const live = withLiveRecords(history, frontier(
    {id:'a', records:[
      {pr:1, contributor:'other', at:'2026-12-08T00:00:00Z', value:1},
      {pr:4, contributor:'z', at:'2026-12-09T00:00:00Z', value:80},
      {pr:2, contributor:'y', at:'2026-12-08T00:00:00Z', value:100, model:'m'},
      {pr:4, contributor:'again', at:'2026-12-09T01:00:00Z', value:70},
    ]},
    {id:'b', records:[{pr:5, contributor:'w', at:'2026-12-06T00:00:00Z', value:9}]},
  ));
  assert.deepEqual(live.records, [
    {target:'b', pr:5, by:'w', at:'2026-12-06T00:00:00Z', value:9},
    {target:'a', pr:1, by:'x', at:'2026-12-07T10:00:00Z', value:120},
    {target:'a', pr:2, by:'y', at:'2026-12-08T00:00:00Z', value:100},
    {target:'a', pr:4, by:'z', at:'2026-12-09T00:00:00Z', value:80},
  ]);
  assert.deepEqual([live.generated, live.source, live.omitted], ['g', 's', []]);
  assert.equal(history.records.length, 1);
  // A row with no usable date, value, contributor or pull request is left out; with nothing to add the list is returned as it was.
  const unusable = [{pr:6, contributor:'c', value:5}, {pr:7, contributor:'c', at:'never', value:5}, {pr:8, contributor:'c', at:'2026-12-09T00:00:00Z', value:'5'},
    {pr:9, contributor:'c', at:'2026-12-09T00:00:00Z', value:0}, {pr:10, contributor:'', at:'2026-12-09T00:00:00Z', value:5}, {pr:'11', contributor:'c', at:'2026-12-09T00:00:00Z', value:5}, null];
  assert.equal(withLiveRecords(history, frontier({id:'a', records:unusable}, {id:7, records:[{pr:12, contributor:'c', at:'2026-12-09T00:00:00Z', value:5}]}, null)), history);
  for (const stats of [undefined, null, {}, {ratchetFrontier:{families:'x'}}, {ratchetFrontier:{families:[{targets:'x'}, {targets:[{id:'a', records:'x'}]}]}}])
    assert.equal(withLiveRecords(history, stats), history);
  assert.deepEqual(withLiveRecords(undefined, frontier({id:'a', records:[{pr:2, contributor:'y', at:'2026-12-08T00:00:00Z', value:100}]})).records, [{target:'a', pr:2, by:'y', at:'2026-12-08T00:00:00Z', value:100}]);
});

test('the pages draw a record the build knows before the checked-in list is refreshed', () => {
  const keccak = 'keccak-f1600-24r-evm', before = Math.min(...bundled.records.filter(record => record.target === keccak).map(record => record.value));
  const pages = stats => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-live-records-'));
    publishInitiativePages(out, 'abc123', undefined, true, undefined, undefined, {redirected:false, ...(stats ? {modelStats:stats} : {})});
    return {home: fs.readFileSync(path.join(out, 'ethpq/index.html'), 'utf8'), research: fs.readFileSync(path.join(out, 'ethpq/research/index.html'), 'utf8')};
  };
  const cut = value => `Keccak-f[1600] on the EVM, ${Math.round((1 - value / 40948) * 100)}% cheaper than its pinned reference`;
  const still = pages(frontier());
  assert.ok(still.research.includes(cut(before)) && still.research.includes(`Records<span>${bundled.records.length}</span>`));
  const live = pages(frontier(
    {id:keccak, records:[{pr:9001, contributor:'"><script>x', at:'2099-01-01T00:00:00Z', value:20474}]},
    {id:'ethdilithium-bitunpack-evm', records:[{pr:9002, contributor:'someone', at:'2099-01-02T00:00:00Z', value:2000}]},
    {id:'no-such-target', records:[{pr:9003, contributor:'someone', at:'2099-01-03T00:00:00Z', value:1}]},
  ));
  assert.ok(live.research.includes(cut(20474)) && !live.research.includes(cut(before)));
  assert.ok(live.research.includes('20,474 gas') && live.research.includes('https://github.com/MuncleUscles/pq-ratchets/pull/9001'));
  assert.ok(live.research.includes(`Records<span>${bundled.records.length + 3}</span>`));
  assert.ok(live.research.includes('142,586 gas</td><td>2,000 gas</td><td>71.3× cut'));
  assert.ok(live.home.includes('<b>71.3×</b> less gas') && !still.home.includes('<b>71.3×</b>'));
  assert.ok(!live.research.includes('<script>x') && !live.home.includes('<script>x') && !live.research.includes('<code>no-such-target</code>'));
});

test('a record names its report, and its artifact’s path, size and licence when the artifact is at hand', () => {
  const full = (pr, id, path) => ({id, pr, status:'credited', record:{evidence:{ratchet:{id:'a', metric_value:100 - pr}, artifact_path:path}}});
  const files = {
    'research/artifacts/one.json': {bytecode:'0x6001600155', source:'// SPDX-License-Identifier: CC0-1.0 OR MIT OR Apache-2.0\ncontract A {}', compiler:{language:'Yul'}, format:'evm-equivalence-v1'},
    'research/artifacts/two.json': {bytecode:'0x60', source:'# SPDX-License-Identifier: MIT\nprint()', compiler:{language:'Python3'}, format:'evm-staged-keccak-v1'},
    'research/artifacts/three.json': {bytecode:'0x6', source:'// SPDX-License-Identifier: MIT"><script>'},
  };
  const history = ratchetHistory([
    full(1, 'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb', 'research/artifacts/one.json'),
    full(2, 'pr-2-aaaaaaaaaaaa-bbbbbbbbbbbb', 'research/artifacts/two.json'),
    full(3, 'pr-3-aaaaaaaaaaaa-bbbbbbbbbbbb', 'research/artifacts/three.json'),
    full(4, '../pr-4', 'research/artifacts/../../secrets.json'),
    full(5, 'pr-5-aaaaaaaaaaaa-bbbbbbbbbbbb', 'research/artifacts/missing.json'),
  ], [1, 2, 3, 4, 5].map(n => pull(n, 'x', `2026-12-0${n}T10:00:00Z`)), {generated:'x', artifact: path => files[path]});
  const row = pr => { const {target, by, at, value, pr: _, ...rest} = history.records.find(record => record.pr === pr); return rest; };
  assert.deepEqual(row(1), {report:'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb', source:'research/artifacts/one.json', bytes:5, spdx:'CC0-1.0 OR MIT OR Apache-2.0'});
  assert.deepEqual(row(2), {report:'pr-2-aaaaaaaaaaaa-bbbbbbbbbbbb', source:'research/artifacts/two.json', bytes:1, spdx:'MIT', generator:true, staged:true});
  // Odd bytecode gives no size, and a licence line stops at the first character SPDX does not use.
  assert.deepEqual(row(3), {report:'pr-3-aaaaaaaaaaaa-bbbbbbbbbbbb', source:'research/artifacts/three.json', spdx:'MIT'});
  // A report name or a path in any other form is not kept, so neither can reach a link.
  assert.deepEqual(row(4), {});
  assert.deepEqual(row(5), {report:'pr-5-aaaaaaaaaaaa-bbbbbbbbbbbb'});
});
