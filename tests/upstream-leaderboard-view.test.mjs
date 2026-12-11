import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {readUpstreamBoard, showsUpstreamBoard, upstreamAsOf} from '../public/open/upstream-board-view.mjs';
import {initiativeIds} from '../public/open/initiative-activity.mjs';
import {initiativeScope, trackNames} from '../public/open/problem-directory.mjs';

const html = fs.readFileSync(new URL('../public/open/index.html', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../public/open/app.mjs', import.meta.url), 'utf8');
const board = {version: 1, asOf: '2026-12-10', register: 'https://ethpq.org/research/#upstream', results: 46, credited: 46,
 rows: [{rank: 1, github: 'using-system', results: 11}, {rank: 2, github: 'acastellana', results: 5}, {rank: 2, github: 'zuoji-dev', results: 5}]};

test('the leaderboard page carries a hidden upstream board between the points table and the credit note', () => {
 const view = html.slice(html.indexOf('<section id="leaderboard-view"'), html.indexOf('</section>\n<section id="submit-view"'));
 const section = view.match(/<section id="upstream-leaderboard"[^>]*>[\s\S]*?<\/section>/)?.[0];
 assert.ok(section, 'the board is inside #leaderboard-view');
 assert.match(section, /^<section id="upstream-leaderboard"[^>]*\shidden[\s>]/);
 assert.match(section, /<h3[^>]*>Changed upstream<\/h3>/);
 assert.match(section, /<caption class="sr-only">/);
 assert.match(section, /<th scope="col">Rank<\/th><th scope="col">GitHub contributor<\/th><th scope="col" class="numeric">Results<\/th>/);
 assert.ok(view.indexOf('GitHub display names') < view.indexOf('id="upstream-leaderboard"'));
 assert.ok(view.indexOf('id="upstream-leaderboard"') < view.indexOf('class="credit-note"'));
 assert.doesNotMatch(section, /points|eyebrow|royalt|payout|management fee|Wave|Season|co-sponsor|used by|adopted|partner|LEGO|—/i);
 assert.doesNotMatch(app.slice(app.indexOf('function renderUpstreamBoard('), app.indexOf('function renderLeaderboard(')), /innerHTML|points|royalt|payout|adopted|partner|—/i);
});

test('the app loads the board beside standings.json', () => {
 assert.match(app, /fetch\(siteFile\('\.\/upstream-board\.json'\),\{cache:'no-cache',signal:AbortSignal\.timeout\(8000\)\}\)/);
});

test('a well-formed file keeps its rows, date and register link', () => {
 const read = readUpstreamBoard(board);
 assert.deepEqual(read.rows, board.rows);
 assert.equal(read.asOf, '2026-12-10');
 assert.equal(read.results, 46);
 assert.equal(read.register, 'https://ethpq.org/research/#upstream');
 assert.equal(upstreamAsOf(read.asOf), '10 Dec 2026');
});

test('the built file passes when present', () => {
 const built = new URL('../dist/open-preview/upstream-board.json', import.meta.url);
 if (!fs.existsSync(built)) return;
 const read = readUpstreamBoard(JSON.parse(fs.readFileSync(built, 'utf8')));
 assert.ok(read && read.rows.length > 0);
});

test('missing, malformed or empty files draw nothing', () => {
 for (const json of [null, undefined, 'x', [], {}, {...board, version: 2}, {...board, rows: 'x'}, {...board, rows: []},
  {...board, rows: [{rank: 1, github: '-bad', results: 2}]}]) assert.equal(readUpstreamBoard(json), null);
});

test('bad rows are dropped and the rest kept', () => {
 const rows = [
  {rank: 1, github: 'ok-name', results: 3},
  {rank: 0, github: 'zero-rank', results: 3},
  {rank: 1, github: 'zero', results: 0},
  {rank: 1.5, github: 'frac', results: 1},
  {rank: 1, github: 'big', results: 2 ** 53},
  {rank: 1, github: 'a'.repeat(40), results: 1},
  {rank: 1, github: '<script>', results: 1},
  {rank: '1', github: 'string-rank', results: 1},
  null,
 ];
 assert.deepEqual(readUpstreamBoard({...board, rows}).rows, [{rank: 1, github: 'ok-name', results: 3}]);
});

test('the register link is kept only on https ethpq.org or pnp.fun', () => {
 for (const register of ['https://pnp.fun/x', 'https://ethpq.org/research/#upstream']) assert.equal(readUpstreamBoard({...board, register}).register, register);
 for (const register of ['http://ethpq.org/', 'https://evil.example/', 'https://ethpq.org.evil.example/', 'javascript:alert(1)', 'https://user@ethpq.org/', 42, undefined])
  assert.equal(readUpstreamBoard({...board, register}).register, null);
 assert.ok(readUpstreamBoard({...board, register: 'https://evil.example/'}).rows.length, 'a bad link leaves the table');
});

test('the board shows for the post-quantum selections only', () => {
 assert.equal(showsUpstreamBoard('all'), true);
 assert.equal(showsUpstreamBoard(initiativeScope), true);
 for (const id of initiativeIds) assert.equal(showsUpstreamBoard(id), true, id);
 const others = Object.keys(trackNames).filter(id => !initiativeIds.includes(id));
 assert.ok(others.includes('p-vs-np') && others.includes('yang-mills'));
 for (const id of others) assert.equal(showsUpstreamBoard(id), false, id);
});
