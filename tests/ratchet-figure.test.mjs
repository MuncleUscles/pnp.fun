import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {ratchetSeries, ratchetFigureMarkup} from '../public/open/research-figures.mjs';

const track = JSON.parse(fs.readFileSync(new URL('../public/open/ethereum-pq.json', import.meta.url), 'utf8')).find(t => t.id === 'pq-ratchets');
const opened = Date.parse(track.opened), dayMs = 86400000;
// The ledger's list_ratchets and get_ratchet_history, as the contract writes them.
const ledger = (id, metric, baseline, step, values) => {
  let best = baseline;
  const items = values.map(([value, days], index) => { const item = {index, record:'pr-' + (index + 1) + '-' + id, metric_value:value, previous_best:best, at:(opened + days * dayMs) / 1000}; best = value; return item; });
  return {target:{id, metric, baseline_value:baseline, min_step_delta:step, best_metric:best, improvements_count:items.length, hard_bound:1}, items};
};

test('the published ratchet targets parse into one series each, at their references', () => {
  const series = ratchetSeries(track.ratchets);
  assert.deepEqual(series.map(row => [row.id, row.baseline, row.minStep, row.unit, row.best, row.records.length]), [
    ['ethfalcon-ntt64-norm-evm', 365268, 3650, 'gas', 365268, 0],
    ['mldsa-ntt64-norm-evm', 231892, 2300, 'gas', 231892, 0],
    ['sphincs-fors-wots-evm', 138223, 1380, 'gas', 138223, 0],
    ['whir-pcs-fold-evm', 127842, 1280, 'gas', 127842, 0],
    ['keccak24', 38400, 64, 'AND gates', 38400, 0],
    ['whir-johnson128-coset8-evm', 62699, 630, 'gas', 62699, 0],
    ['shake256-keccak-perm-evm', 71420, 720, 'gas', 71420, 0],
    ['mldsa-nttfw256-packed-evm', 48810, 490, 'gas', 48810, 0],
    ['mldsa-nttinv256-packed-evm', 52828, 530, 'gas', 52828, 0],
    ['mldsa-unpackz256-packed-evm', 76592, 770, 'gas', 76592, 0],
    ['keccak-f1600-24r-evm', 40948, 410, 'gas', 40948, 0],
    ['ethfalcon-nttfw512-evm', 555221, 5550, 'gas', 555221, 0],
    ['ethfalcon-nttinv512-evm', 590382, 5900, 'gas', 590382, 0],
    ['ethfalcon-normalize512-evm', 301812, 3000, 'gas', 301812, 0],
    ['ethdilithium-nttfw256-evm', 265723, 2650, 'gas', 265723, 0],
    ['ethdilithium-nttinv256-evm', 281604, 2800, 'gas', 281604, 0],
    ['ethdilithium-bitunpack-evm', 142586, 1450, 'gas', 142586, 0],
    ['leanpcs-gf128-mulfield-coset8-evm', 161193, 1600, 'gas', 161193, 0],
    ['leanpcs-privacy-piop-sumcheck-evm', 276027, 2750, 'gas', 276027, 0],
    ['leansphincs-144bit-wotsc-leaf-evm', 75701, 760, 'gas', 75701, 0],
    ['ethfalcon-core-evm', 1305990, 13000, 'gas', 1305990, 0],
    ['quorum-precomputed-quotient-evm', 4148, 40, 'gas', 4148, 0],
    ['fndsa512-product-evm', 44206, 440, 'gas', 44206, 0],
    ['mldsa65-unpackz-evm', 12345, 120, 'gas', 12345, 0],
    ['keccak4y-round-evm', 3151, 30, 'gas', 3151, 0],
    ['p521-field-mul-evm', 1037, 10, 'gas', 1037, 0],
  ]);   // keccak-f1600-24r-evm and all 11 Epoch 3 targets are enrolled on the live ledger, so they are drawn
  assert.ok(track.ratchets.every(r => r.status !== 'enrollment-pending'));
  // A published target marked enrollment-pending has no frontier yet and is skipped.
  assert.deepEqual(ratchetSeries([{...track.ratchets[0], status:'enrollment-pending'}, track.ratchets[1]]).map(row => row.id), [track.ratchets[1].id]);
  assert.ok(Number.isFinite(opened));
  assert.equal(ratchetSeries([]), null);
  assert.equal(ratchetSeries([{...track.ratchets[0], baseline:'about 365k gas'}]), null);
});

test('before the ledger answers the figure shows references only and says why', () => {
  const series = ratchetSeries(track.ratchets);
  for (const [status, words] of [['reading', 'Reading the ledger'], ['preview', 'Local preview'], ['unavailable', 'could not be read']]) {
    const html = ratchetFigureMarkup(series, {status, now:opened + dayMs, opened});
    assert.ok(html.includes(words), status);
    assert.ok(!html.includes('no record yet') && !html.includes('No record yet') && !html.includes('ratchet-axis'), status);
    assert.equal(html.split('class="ratchet-row"').length - 1, track.ratchets.filter(r => r.status !== 'enrollment-pending').length);
    assert.equal(track.ratchets.length, 26);
    assert.ok(html.includes('A first record needs 361,618 or less.') && html.includes('A first record needs 38,336 or less.'));
  }
  // Records handed over with a non-live status are not drawn.
  const one = ledger('keccak24', 'and_gates', 38400, 64, [[38000, 1]]);
  const stale = ratchetFigureMarkup(ratchetSeries([one.target], {keccak24:one.items}), {status:'unavailable', now:opened + 2 * dayMs, opened});
  assert.ok(!stale.includes('38,000') && stale.includes('<strong>38,400</strong>'));
  assert.equal(ratchetFigureMarkup(null), '');
});

test('a live ledger with no record says so, and each accepted record steps the line down', () => {
  const falcon = ledger('ethfalcon-ntt64-norm-evm', 'exec_gas', 365268, 3650, [[341000, 3], [322500, 9]]);
  const whir = ledger('whir-pcs-fold-evm', 'exec_gas', 127842, 1280, []);
  const series = ratchetSeries([falcon.target, whir.target], {[falcon.target.id]:falcon.items, [whir.target.id]:whir.items});
  assert.deepEqual(series.map(row => [row.best, row.records.length]), [[322500, 2], [127842, 0]]);
  const html = ratchetFigureMarkup(series, {status:'live', now:opened + 12 * dayMs, opened});
  assert.ok(html.includes('<strong>322,500</strong> gas <span>11.7% below the 365,268 reference</span>'));
  assert.ok(html.includes('Next record needs 318,850 or less.'));
  assert.ok(html.includes('<strong>127,842</strong> gas <span>The reference, no record yet</span>') && html.includes('A first record needs 126,562 or less.'));
  // Two records: the line starts at the reference, steps at a quarter and three quarters of the span, and runs to now.
  const line = /<path class="ratchet-line" d="([^"]+)"/.exec(html)[1];
  assert.match(line, /^M0 10H24V[0-9.]+H72V[0-9.]+H96$/);
  const drops = [...line.matchAll(/V([0-9.]+)/g)].map(found => Number(found[1]));
  assert.ok(drops[0] > 10 && drops[1] > drops[0] && drops[1] < 90);
  assert.equal(html.split('class="ratchet-dot"').length - 1, 2);
  assert.ok(html.includes('title="341,000 gas, 9 Dec 2026"'));
  assert.ok(html.includes('href="#/contributions/pq-ratchets/pr-2-ethfalcon-ntt64-norm-evm">322,500</a>'));
  assert.ok(html.includes('Opened 6 Dec 2026') && html.includes('the bottom edge is 85% of it'));
  assert.ok(!html.includes('NaN') && !html.includes('undefined'));
});

test('a ledger state that does not add up is not drawn', () => {
  const good = ledger('keccak24', 'and_gates', 38400, 64, [[38000, 1], [37800, 2]]);
  const series = (target, items) => ratchetSeries([target], {keccak24:items});
  assert.ok(series(good.target, good.items));
  assert.ok(series({...good.target, best_metric:'37800', improvements_count:'2'}, good.items.map(item => ({...item, metric_value:String(item.metric_value), previous_best:String(item.previous_best), at:String(item.at)}))));
  assert.equal(series({...good.target, best_metric:37000}, good.items), null, 'best does not match the history');
  assert.equal(series({...good.target, improvements_count:3}, good.items), null, 'a record is missing');
  assert.equal(series(good.target, [good.items[0], {...good.items[1], metric_value:37990, previous_best:38000}]), null, 'a step smaller than the minimum');
  assert.equal(series(good.target, [good.items[1], good.items[0]]), null, 'out of order');
  assert.equal(series({...good.target, metric:'bytes'}, good.items), null, 'unknown metric');
  assert.equal(series(good.target, [{...good.items[0], record:undefined}, good.items[1]]), null, 'no record id');
});

test('ledger text is escaped in the figure', () => {
  const evil = ledger('x"><img src=x>', 'exec_gas', 1000, 10, [[900, 1]]);
  evil.items[0].record = 'pr-1-<b>';
  const html = ratchetFigureMarkup(ratchetSeries([evil.target], {[evil.target.id]:evil.items}), {status:'live', now:opened + 2 * dayMs, opened});
  assert.ok(html.includes('x&quot;&gt;&lt;img src=x&gt;') && !html.includes('<img') && !html.includes('<b>'));
});

test('the ratchet track page carries the figure slot and the app fills it from the ledger', () => {
  const page = fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8');
  assert.match(page, /<section class="track-ratchets" data-track-details="pq-ratchets" hidden>[\s\S]*?<div id="ratchet-records"><\/div>/);
  const app = fs.readFileSync(new URL('../public/open/app.mjs', import.meta.url), 'utf8');
  for (const call of ["readTrack('list_ratchets')", "readTrack('get_ratchet_history', [target.id, offset, 64])", "renderRatchets(series, 'live')", "renderRatchets(published, 'unavailable')"]) assert.ok(app.includes(call), call);
});
