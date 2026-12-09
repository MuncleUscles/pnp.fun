import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {judgedByMarkup} from '../public/open/judged-by.mjs';
import {selectedResultMarkup} from '../public/open/results-map.mjs';
import {renderInspectorHtml} from '../public/open/bricks-library.mjs';
import {publishInitiativePages} from '../scripts/initiative-pages.mjs';
import selected from '../public/open/selected-results.json' with {type:'json'};
import bricks from '../public/open/bricks.json' with {type:'json'};

const id = 'pr-34-0123456789ab-ba9876543210';
const line = `Judged by <a href="/#/contributions/keccak-proving/${id}">GenLayer validators</a>`;

test('a result says who judged it only when it has a ledger record, and never says GenLayer verified it', () => {
  assert.equal(judgedByMarkup('keccak-proving', id), line);
  for (const [track, record] of [['keccak-proving', undefined], ['keccak-proving', ''], ['keccak-proving', 'pr-34'], ['keccak-proving', id + '"><script>'], ['keccak-proving', 'pr-0-0123456789ab-ba9876543210'],
    ['', id], [undefined, id], ['Keccak', id], ['a/b', id], ['"><script>', id], [7, id], ['keccak-proving', 34]])
    assert.equal(judgedByMarkup(track, record), '', JSON.stringify([track, record]));
});

test('each proved statement on the research page links to the record that holds its verdict', () => {
  const result = selected.results.find(item => item.id === 'packing-width');
  const lookup = (track, pr) => track === 'keccak-proving' && pr === 34 ? id : undefined;
  const html = selectedResultMarkup(result, {lookup});
  assert.equal(html.split('Judged by').length - 1, 1);
  assert.ok(html.includes(`keccak-proving#34</a> · @${result.statements.find(s => s.pr === 34).by} · ${line}</p>`));
  assert.ok(!selectedResultMarkup(result).includes('Judged by') && !selectedResultMarkup(result, {lookup: () => '"><script>'}).includes('script'));

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-judged-'));
  publishInitiativePages(out, 'abc123', undefined, true, undefined, lookup, {redirected:false});
  const research = fs.readFileSync(path.join(out, 'ethpq/research/index.html'), 'utf8');
  // The page points site links at its own app, so the address is matched by its record path.
  assert.match(research, new RegExp(`Judged by <a href="[^"]*#/contributions/keccak-proving/${id}">GenLayer validators</a>`));
  assert.doesNotMatch(research, /Verified by GenLayer/i);
});

test('the selected proof in the library says who judged it', () => {
  const brick = bricks.bricks[0], byId = new Map(bricks.bricks.map(item => [item.id, item]));
  const html = renderInspectorHtml(brick, byId, {});
  assert.ok(html.includes(`<p class="brick-judged">Judged by <a href="/#/contributions/${brick.track}/${brick.id}">GenLayer validators</a></p>`));
  assert.ok(!renderInspectorHtml({...brick, id: 'x"><script>'}, byId, {}).includes('Judged by'));
  assert.ok(!renderInspectorHtml({...brick, track: 'a/b'}, byId, {}).includes('Judged by'));
  // On ethpq.org the app is served under /app/; a panel redrawn in the browser is told where, and takes no other address.
  assert.ok(renderInspectorHtml(brick, byId, {appBase: '../app/'}).includes(`href="../app/#/contributions/${brick.track}/${brick.id}"`));
  for (const base of ['', 'javascript:', '//evil.example/', 'http://x/', '"><script>', 7])
    assert.ok(renderInspectorHtml(brick, byId, {appBase: base}).includes(`href="/#/contributions/${brick.track}/${brick.id}"`), String(base));
});

test('a submission row is judged only once a merit verdict is agreed, credited or rejected', async () => {
  const {rowIsJudged} = await import('../public/open/judged-by.mjs');
  assert.equal(rowIsJudged({status:'credited', hasVerdict:true}), true);
  assert.equal(rowIsJudged({status:'rejected', hasVerdict:true}), true);
  assert.equal(rowIsJudged({status:'submitted', hasVerdict:false}), false);
  assert.equal(rowIsJudged({status:'expired', hasVerdict:false}, {verdict:{}}), false);
  // A row of the first ledger has no flag of its own: its native record decides.
  assert.equal(rowIsJudged({status:'credited'}, {verdict:{reason:'x'}}), true);
  assert.equal(rowIsJudged({status:'submitted'}, {verdict:null}), false);
  for (const row of [undefined, null, {}, {hasVerdict:'yes'}]) assert.equal(rowIsJudged(row), false);
  const app = fs.readFileSync(new URL('../public/open/app.mjs', import.meta.url), 'utf8');
  // The stamp names GenLayer with its own mark, links to the row's decision, and is drawn only for a judged row.
  assert.ok(app.includes("if(judged){const by=link('',detailUrl(c.id,c.track),'verdict-judge'),mark=el('img');mark.src=siteFile('./assets/genlayer-logo-white.svg');mark.alt='GenLayer';"));
  assert.ok(app.includes("by.append(el('span','Judged by'),mark);") && fs.existsSync(new URL('../public/open/assets/genlayer-logo-white.svg', import.meta.url)));
  assert.doesNotMatch(app, /Verified by GenLayer/);
});
