import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {frontierRows, frontierTableMarkup} from '../public/open/records-chart.mjs';
import {ratchetNames} from '../public/open/research-figures.mjs';

const read = name => JSON.parse(fs.readFileSync(new URL('../public/open/' + name, import.meta.url), 'utf8'));
const bounties = read('bounties.json'), history = read('ratchet-history.json');
const targets = bounties.ratchets.targets;

test('the upstream frontier has one row for each target pinned upstream, with its best record and where to read it', () => {
  const rows = frontierRows(targets, history, ratchetNames);
  const pinnedWithRecords = targets.filter(target => target.upstream?.repository && target.metric === 'exec_gas'
    && history.records.some(record => record.target === target.id));
  assert.equal(rows.length, pinnedWithRecords.length);
  assert.equal(rows.length, 14);
  // Largest cut first, and every row a real cut: the best record is the lowest merged value under the reference.
  assert.ok(rows.every((row, index) => row.best < row.reference && (!index || rows[index - 1].reference / rows[index - 1].best >= row.reference / row.best)));
  for (const row of rows) {
    const values = history.records.filter(record => record.target === row.id).map(record => record.value);
    assert.equal(row.best, Math.min(...values), row.id);
    assert.notEqual(row.name, row.id, row.id + ' has a plain name');
    assert.match(row.pin.href, /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/blob\/[0-9a-f]{40}\/[\w./-]+$/);
  }
  const html = frontierTableMarkup(rows);
  assert.ok(html.startsWith('<div id="frontier" class="frontier"><h3>Upstream frontier</h3><p class="fine">14 functions pinned in upstream repositories, each with the cheapest bytecode proved equal to it on every input.</p>'));
  assert.equal(html.split('<tr><th scope="row">').length - 1, 14);
  // Each row: the pin, both gas figures, the size against its cap, the licence, then source, proof and pull request.
  const row = html.split('<tr>').find(text => text.includes('ZKNox ETHFALCON forward NTT (n = 512)'));
  assert.ok(row.includes('<a href="https://github.com/ZKNoxHQ/ETHFALCON/blob/5d60fa17f98fc1ca5f1791d9145c5d81a18b6152/src/ZKNOX_NTT_falcon.sol">ZKNoxHQ/ETHFALCON@5d60fa17</a> <code>_ZKNOX_NTTFW_vectorized</code>'));
  assert.ok(row.includes('<td class="frontier-gas" data-label="Baseline">555,221</td>'));
  const best = history.records.filter(record => record.target === 'ethfalcon-nttfw512-evm').sort((a, b) => a.value - b.value)[0];
  assert.ok(row.includes(`<b>${best.value.toLocaleString('en-US')}</b><small>${(555221 / best.value).toFixed(1)}× less</small>`));
  assert.ok(row.includes(`${best.bytes.toLocaleString('en-US')} bytes<small>cap 2,145</small>`) && row.includes(`<code>${best.spdx}</code>`));
  assert.ok(row.includes(`<a href="https://github.com/MuncleUscles/pq-ratchets/blob/research/${best.source}">Source</a><a href="https://github.com/MuncleUscles/pq-ratchets/blob/evidence/reports/${best.report}.json">Z3 proof</a><a href="https://github.com/MuncleUscles/pq-ratchets/pull/${best.pr}">PR ${best.pr}</a>`));
  // Every best record in the file has a source, a proof report, a size and a licence to show.
  assert.equal(html.split('>Source</a>').length - 1 + html.split('>Generator</a>').length - 1, 14);
  assert.equal(html.split(' proof</a>').length - 1, 14);
  assert.equal(html.split('<td data-label="Licence"><code>').length - 1, 14);
  // The staged Keccak record is a generator with a two-solver proof.
  const keccak = html.split('<tr>').find(text => text.includes('ZKNox Keccak-f[1600] helper, 24 rounds'));
  assert.ok(keccak.includes('>Generator</a>') && keccak.includes('>Z3 and CaDiCaL proof</a>'));
  // More than five rows: a small screen folds the rest behind one control.
  assert.ok(html.includes('<label class="frontier-more"><input type="checkbox">Show all 14</label>'));
  // Plain words: no capitals for emphasis, nothing about money, no claim that upstream uses a record.
  const text = html.replace(/<[^>]+>/g, ' ');
  assert.ok(!/royalt|payout|bounty|prize|reward|used by|adopted|partner|Wave|Season/i.test(text));
});

test('a record without a source or report, or with one in an odd form, links its pull request alone', () => {
  const target = {id:'t', metric:'exec_gas', baseline:'1,000 gas', upstream:{repository:'owner/repo', commit:'a'.repeat(40), path:'src/A.sol', function:'run (+ helper)'}};
  const at = '2026-12-10T10:00:00Z';
  const bare = frontierTableMarkup(frontierRows([target], {records:[{target:'t', pr:7, by:'x', at, value:400}]}));
  assert.ok(bare.includes('<td class="frontier-links"><a href="https://github.com/MuncleUscles/pq-ratchets/pull/7">PR 7</a></td>'));
  assert.ok(bare.includes('<td data-label="Runtime"></td><td data-label="Licence"></td>') && bare.includes('<code>run</code>') && !bare.includes('frontier-more'));
  const odd = frontierTableMarkup(frontierRows([target], {records:[{target:'t', pr:8, by:'x', at, value:300, source:'research/artifacts/../../x.json', report:'pr-8"><script>', bytes:'12', spdx:'MIT<b>'}]}));
  assert.ok(odd.includes('<td class="frontier-links"><a href="https://github.com/MuncleUscles/pq-ratchets/pull/8">PR 8</a></td>') && !odd.includes('script') && !odd.includes('MIT'));
  // A target with no upstream pin, a pin in an odd form, or no record under its reference has no row.
  assert.deepEqual(frontierRows([{...target, upstream:undefined}, {...target, upstream:{...target.upstream, commit:'main'}}, {...target, upstream:{...target.upstream, path:'../x'}}], {records:[{target:'t', pr:7, by:'x', at, value:400}]}), []);
  assert.deepEqual(frontierRows([target], {records:[{target:'t', pr:7, by:'x', at, value:1000}]}), []);
  assert.equal(frontierTableMarkup([]), '');
});
