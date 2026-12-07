import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};
import {initiativeIds, SEASON_1_CUTOFF} from '../public/open/initiative-activity.mjs';
import {submissionTracks, initiativeScope} from '../public/open/problem-directory.mjs';
import {trackStandings} from '../public/open/track-views.mjs';
import {season1Summary, initiativeTrackScope, selectionStandings, usablePublishedStandings} from '../public/open/standings.mjs';
import {publishedStandings, writePublishedStandings} from '../scripts/published-standings.mjs';

const after = minutes => new Date(Date.parse(SEASON_1_CUTOFF) + minutes * 60000).toISOString();
const row = (id, author, points, extra = {}) => ({id, status:'credited', githubAuthorId:String(author), authorPoints:String(points), reservePoints:'10', returnedPoints:'0', settledImpactPoints:'0', edges:[], submittedAt:after(5), title:id, ...extra});
// One newest page per initiative track, complete (as many rows as the ledger counts).
const feed = (track, rows, checkedAt = after(60)) => ({ledger:deployments[track].ledger, count:String(rows.length), offset:0, checkedAt, rows});
const site = feeds => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pnp-standings-'));
  fs.writeFileSync(path.join(directory, 'problem.json'), JSON.stringify({deployment:{contract:'0x' + '1'.repeat(40)}, trackActivity:feeds, trackProblems:{}}));
  return directory;
};
const everyTrack = fill => Object.fromEntries(initiativeIds.map((track, index) => [track, feed(track, fill(track, index))]));

test('the build publishes the standings the page would work out, and only for selections that reconcile', () => {
  const [first, second] = initiativeIds;
  const feeds = everyTrack((track, index) => track === first
    ? [row('a', 1, 300), row('b', 2, 100, {edges:[{target:'a', settledPoints:'40'}]}), row('c', 3, 0, {status:'rejected'})]
    : track === second ? [row('d', 2, 240), row('e', 4, 340)] : [row('x' + index, 9, 5)]);
  const directory = site(feeds);
  const published = publishedStandings(directory, {now:() => 'now'});
  assert.equal(published.version, 1);
  assert.equal(published.generatedAt, 'now');
  for (const track of initiativeIds) assert.equal(published.ledgers[track], deployments[track].ledger);
  // The initiative as one selection: credit is added across tracks, impact goes to the cited author,
  // equal totals share a rank, and a rejected row earns nothing.
  const combined = published.selections[initiativeScope];
  assert.deepEqual(combined.tracks.map(track => track.id), submissionTracks(initiativeScope));
  assert.deepEqual(combined.rows.slice(0, 3), [
    {id:'1', rank:1, initial_points:'300', impact_points:'40', points:'340', unclaimed_points:'0'},
    {id:'2', rank:1, initial_points:'340', impact_points:'0', points:'340', unclaimed_points:'0'},
    {id:'4', rank:1, initial_points:'340', impact_points:'0', points:'340', unclaimed_points:'0'},
  ]);
  assert.equal(combined.rows[3].rank, 4);
  assert.ok(!combined.rows.some(entry => entry.id === '3'));
  assert.equal(combined.asOf, after(60));
  assert.equal(combined.reserved, String(10 * (2 + 2 + (initiativeIds.length - 2))));
  // The same rows, in the same order, as the page's own calculation on the same values.
  const scopes = initiativeIds.map(track => initiativeTrackScope(track, season1Summary(track, feeds[track], undefined, false)));
  assert.deepEqual(combined.rows.map(entry => [entry.id, entry.rank, entry.points]), trackStandings(scopes).rows.map(entry => [entry.id, entry.rank, String(entry.points)]));
  assert.deepEqual(selectionStandings(scopes).rows, combined.rows);
  // One track alone, and no "all": the tracks outside the initiative published nothing here.
  assert.deepEqual(published.selections[first].rows.map(entry => entry.id), ['1', '2']);
  assert.equal(published.selections.all, undefined);
  fs.rmSync(directory, {recursive:true, force:true});
});

test('a track whose rows are not all published keeps its selections out of the file', () => {
  const [first] = initiativeIds;
  const feeds = everyTrack(() => [row('a', 1, 10)]);
  feeds[first] = {...feeds[first], count:'3'};   // the ledger holds three, one is published and no history fills the gap
  const directory = site(feeds);
  const published = publishedStandings(directory);
  assert.equal(published.selections[initiativeScope], undefined);
  assert.equal(published.selections[first], undefined);
  assert.ok(published.selections[initiativeIds[1]]);
  // A feed read from another ledger is not this track's.
  feeds[first] = {...feed(first, [row('a', 1, 10)]), ledger:'0x' + '2'.repeat(40)};
  fs.writeFileSync(path.join(directory, 'problem.json'), JSON.stringify({deployment:{contract:'0x1'}, trackActivity:feeds, trackProblems:{}}));
  assert.equal(publishedStandings(directory).selections[first], undefined);
  fs.rmSync(directory, {recursive:true, force:true});
});

test('a selection the build cannot work out keeps the last deploy’s standings, for the same tracks on the same ledgers', () => {
  const [first, second] = initiativeIds;
  const complete = site(everyTrack(() => [row('a', 1, 10)]));
  const earlier = publishedStandings(complete, {now:() => 'earlier'});
  assert.ok(earlier.selections[initiativeScope] && earlier.selections[first]);
  // One hour on, the first track's newest page has moved past its saved history.
  const feeds = everyTrack(() => [row('a', 1, 10), row('b', 2, 20, {submittedAt:after(90)})]);
  feeds[first] = {...feeds[first], count:'5'};
  const directory = site(feeds);
  assert.equal(publishedStandings(directory).selections[initiativeScope], undefined);
  const published = publishedStandings(directory, {now:() => 'later', previous:earlier});
  assert.equal(published.generatedAt, 'later');
  // Carried over as published, under their own time; what can be worked out is worked out afresh.
  assert.deepEqual(published.selections[initiativeScope], earlier.selections[initiativeScope]);
  assert.deepEqual(published.selections[first], earlier.selections[first]);
  assert.deepEqual(published.selections[second].rows.map(entry => entry.points), ['20', '10']);
  // Not from another ledger, not for another set of tracks, and not a malformed file.
  const elsewhere = {...earlier, ledgers:{...earlier.ledgers, [first]:'0x' + '4'.repeat(40)}};
  assert.equal(publishedStandings(directory, {previous:elsewhere}).selections[first], undefined);
  const fewer = structuredClone(earlier);
  fewer.selections[initiativeScope].tracks.pop();
  assert.equal(publishedStandings(directory, {previous:fewer}).selections[initiativeScope], undefined);
  const broken = structuredClone(earlier);
  broken.selections[first].rows[0].points = 'ten';
  assert.equal(publishedStandings(directory, {previous:broken}).selections[first], undefined);
  for (const previous of [null, 'x', {version:2}]) assert.equal(publishedStandings(directory, {previous}).selections[first], undefined);
  // The file on disk takes the same carry-over.
  assert.deepEqual(writePublishedStandings(directory, {previous:earlier}).selections[first], earlier.selections[first]);
  for (const made of [complete, directory]) fs.rmSync(made, {recursive:true, force:true});
});

test('the file is written when there is something to publish and removed when there is not', () => {
  const directory = site(everyTrack(() => [row('a', 1, 10)]));
  const file = path.join(directory, 'standings.json');
  assert.ok(writePublishedStandings(directory));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).selections[initiativeScope].rows[0].points, String(10 * initiativeIds.length));
  fs.writeFileSync(path.join(directory, 'problem.json'), JSON.stringify({deployment:{}, trackActivity:{}, trackProblems:{}}));
  assert.equal(writePublishedStandings(directory), null);
  assert.ok(!fs.existsSync(file));
  fs.rmSync(path.join(directory, 'problem.json'));
  assert.equal(writePublishedStandings(directory), null);
  fs.rmSync(directory, {recursive:true, force:true});
});

test('the page draws a published selection only when it is well formed and from the ledgers the page reads', () => {
  const directory = site(everyTrack(() => [row('a', 1, 10)]));
  const published = publishedStandings(directory);
  const ledgerOf = track => deployments[track]?.ledger;
  const usable = usablePublishedStandings(published, initiativeScope, ledgerOf);
  assert.equal(usable.rows[0].points, BigInt(10 * initiativeIds.length));
  assert.equal(usable.reserved, BigInt(10 * initiativeIds.length));
  assert.equal(usablePublishedStandings(published, 'all', ledgerOf), null);
  assert.equal(usablePublishedStandings(published, initiativeScope, () => '0x' + '3'.repeat(40)), null);
  assert.equal(usablePublishedStandings({...published, version:2}, initiativeScope, ledgerOf), null);
  assert.equal(usablePublishedStandings(null, initiativeScope, ledgerOf), null);
  const broken = structuredClone(published);
  broken.selections[initiativeScope].rows[0].id = '<img src=x>';
  assert.equal(usablePublishedStandings(broken, initiativeScope, ledgerOf), null);
  broken.selections[initiativeScope].rows[0] = {...published.selections[initiativeScope].rows[0], points:'ten'};
  assert.equal(usablePublishedStandings(broken, initiativeScope, ledgerOf), null);
  fs.rmSync(directory, {recursive:true, force:true});
});

test('the page asks for the standings beside its configuration and prefers its own calculation', () => {
  const app = fs.readFileSync(new URL('../public/open/app.mjs', import.meta.url), 'utf8');
  assert.ok(app.indexOf("fetch(siteFile('./standings.json')") < app.indexOf("fetch(siteFile('./problem.json'))"));
  assert.ok(app.includes("const saved=own.missing.length&&!rankedHere.has(selected)?usablePublishedStandings(publishedRanks,selected,ledgerOf):null;"));
  assert.ok(app.includes("'Published standings as of '"));
  // Published copies are revalidated, not downloaded again on every visit.
  for (const file of ['./ledger-snapshot.json', './github-accounts-snapshot.json']) assert.ok(app.includes("fetch(siteFile('" + file + "'),{cache:'no-cache'"));
  const build = fs.readFileSync(new URL('../scripts/build-open-site.mjs', import.meta.url), 'utf8');
  assert.ok(build.indexOf('writePublishedStandings(destination,{previous:previousStandings});') > build.indexOf("path.join(destination,'problem.json')"));
  // Both kinds of build hand over what the last deploy published.
  assert.ok(build.includes("path.join(published,'standings.json')") && build.includes("fetch('https://pnp.fun/standings.json'"));
});
