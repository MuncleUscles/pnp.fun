import test from 'node:test';
import fs from 'node:fs';
import {submissionsPath,submissionsScope,extendTrackFeed} from '../public/open/problem-directory.mjs';
import assert from 'node:assert/strict';
import {detailPath,parseDetailPath,graphFromRows,trackStandings,trackParticipation,trackFeedStatus} from '../public/open/track-views.mjs';

test('the same local ID in different ledgers has separate evidence routes and graph edges',()=>{
 for(const track of ['p-vs-np','yang-mills','post-quantum-signatures']){
  assert.deepEqual(parseDetailPath(detailPath(track,'pr-1').slice(1)),{track,id:'pr-1'});
 }
 assert.deepEqual(parseDetailPath('/contributions/pr-1'),{track:'p-vs-np',id:'pr-1'});
 for(const path of ['/contributions/other/pr-1','/contributions/yang-mills/%2f','/contributions/x/y/z'])assert.equal(parseDetailPath(path),null);
 const rows=[{id:'pr-1',title:'Local contribution',status:'credited',edges:[{source:'pr-1',target:'prior'}]}];
 assert.deepEqual(graphFromRows(rows).nodes.map(n=>[n.id,n.loaded]),[['pr-1',true],['prior',false]]);
 assert.deepEqual(graphFromRows([]),{nodes:[],edges:[]});
});

function scope(track,amounts) {
 const identity={track},sum=String(amounts.reduce((total,[,n])=>total+BigInt(n),0n));
 const research={identity,count:1,points:{total_awarded:sum,total_initial_points:sum,total_impact_points:'0',total_award_budgets:sum,total_reserved_points:'0',total_returned_points:'0'}};
 const rows=amounts.map(([id,points])=>({github_author_id:id,points,initial_points:points,impact_points:'0',unclaimed_points:'0'}));
 const attribution={identity,state:{research_records:1,total_points:sum,total_initial_points:sum,total_impact_points:'0',total_award_budgets:sum,total_reserved_points:'0',total_returned_points:'0'},accounts:{rows,offset:0,total:rows.length},accountsReconciled:true};
 return {track,research,attribution};
}
test('combined ranks add stable accounts across reconciled ledgers, preserving exact amounts and ties',()=>{
 const large='9007199254740993';
 const scopes=[scope('p-vs-np',[['12',large],['13','4']]),scope('yang-mills',[['13',large]]),scope('post-quantum-signatures',[['12','4'],['14','2']])];
 const {rows,missing}=trackStandings(scopes);
 assert.deepEqual(missing,[]);
 assert.deepEqual(rows.map(r=>[r.id,r.points,r.rank]),[['12',9007199254740997n,1],['13',9007199254740997n,1],['14',2n,3]]);
 scopes[1].research.count=2;
 assert.deepEqual(trackStandings(scopes),{rows:[],missing:['yang-mills']});
 assert.equal(trackStandings([scopes[0]]).rows[0].points,BigInt(large));
 scopes[2].attribution=null;
 assert.deepEqual(trackStandings(scopes).missing,['yang-mills','post-quantum-signatures']);
});


test('track list links can be shared without changing existing evidence routes', () => {
 for (const track of ['p-vs-np','yang-mills','post-quantum-signatures']) {
  assert.equal(submissionsScope(submissionsPath(track).slice(1)),track);
  assert.equal(submissionsScope(detailPath(track,'proof-1').slice(1)),null);
 }
 assert.equal(submissionsScope('/contributions/pr-7'),null);
 assert.equal(submissionsScope('/contributions?track=constructor'),'all');
 assert.equal(submissionsPath('unknown'),'#/contributions');
});

test('track progress counts distinct submitter accounts and only credited formal proofs', () => {
 const rows = [
  {githubAuthorId:'11',status:'credited',evidenceKind:'formal'},
  {githubAuthorId:'11',status:'credited',evidenceKind:'research-note'},
  {githubAuthorId:'12',status:'rejected',evidenceKind:'formal'},
 ];
 const value={rows,count:'3',earned:'400'};
 assert.deepEqual(trackParticipation(value).map(m=>m.value),['3','1','2','400']);
 assert.equal(trackParticipation(value)[2].lowerBound,false);
 assert.equal(trackParticipation({...value,count:'12'})[1].lowerBound,true);
 assert.equal(trackParticipation({...value,rows:[...rows,{status:'submitted'}],count:'4'})[2].lowerBound,true);
 assert.deepEqual(trackParticipation({rows:[],count:'0',earned:'0'}),[{label:'submissions',value:'0'}]);
 assert.deepEqual(trackParticipation(undefined),[]);
});

const feedRows=(from,to,mark='')=>Array.from({length:to-from},(_,index)=>({id:'pr-'+(from+index),title:mark+(from+index),status:'credited',reservePoints:'0',evidence:{}}));
const feed=(offset,count,mark)=>({ledger:'0xledger',count:String(count),checkedAt:'2026-12-07T10:00:00Z',offset,rows:feedRows(offset,count,mark)});
test('a live page keeps the published rows it no longer covers, so the feed still meets the archive',()=>{
 // The site published records 158–169. One record later the ledger's newest page is 159–170.
 const merged=extendTrackFeed(feed(158,170,'published '),feed(159,171,'live '));
 assert.equal(merged.offset,158);assert.equal(merged.count,'171');
 assert.deepEqual(merged.rows.map(row=>row.id),feedRows(158,171).map(row=>row.id));
 // The record only the published copy holds stays; every record the live page holds is the live one.
 assert.deepEqual(merged.rows.map(row=>row.title.split(' ')[0]),['published',...Array(12).fill('live')]);
 // Earlier pages already loaded stay too, and a page that starts where the held rows end joins them.
 assert.equal(extendTrackFeed(feed(100,170),feed(159,171)).rows.length,71);
 assert.equal(extendTrackFeed(feed(158,170),feed(170,182)).rows.length,24);
});
test('a live page stands alone when it cannot be joined to the rows already held',()=>{
 const live=feed(170,182);
 assert.equal(extendTrackFeed(undefined,live),live);
 assert.equal(extendTrackFeed(feed(140,152),live),live,'a gap between the two');
 assert.equal(extendTrackFeed({...feed(158,170),ledger:'0xother'},live),live,'another ledger');
 const same=feed(158,170);
 assert.equal(extendTrackFeed(feed(158,170),same),same,'nothing new');
 const shorter=feed(150,162);
 assert.equal(extendTrackFeed(feed(158,170),shorter),shorter,'a ledger that lost records is not joined');
 const truncated=feed(160,168);
 assert.equal(extendTrackFeed(feed(158,170),truncated),truncated,'a page that ends before the held rows do');
 const renamed={...feed(159,171),rows:feedRows(159,171).map((row,index)=>index===0?{...row,id:'pr-other'}:row)};
 assert.equal(extendTrackFeed(feed(158,170),renamed),renamed,'the rows both hold must be the same records');
 assert.equal(extendTrackFeed({...feed(158,170),offset:undefined},live),live);
 // A row that was still open when it was read may have changed since, so it is never carried under a new date.
 const next=feed(160,172);
 for(const open of [{status:'provisional'},{status:'submitted'},{status:'credited',reservePoints:'120'},{evidence:undefined}]){
  const held=feed(158,170);
  held.rows[1]={...held.rows[1],...open};
  assert.equal(extendTrackFeed(held,next),next);
  // The same open row is no obstacle once the new page covers it.
  assert.equal(extendTrackFeed(held,feed(159,171)).rows.length,13);
 }
 const rejected=feed(158,170);rejected.rows[0]={...rejected.rows[0],status:'rejected',reservePoints:undefined};
 assert.equal(extendTrackFeed(rejected,next).rows.length,14);
 const expired=feed(158,170);expired.rows[0]={...expired.rows[0],status:'expired',reservePoints:undefined};
 assert.equal(extendTrackFeed(expired,next).rows.length,14);
});
test('a track page says whether it shows the published copy or a live read, and whether a read is running',()=>{
 const when='Dec 7, 2026, 10:13 AM';
 assert.equal(trackFeedStatus(when),'Published view as of '+when);
 assert.equal(trackFeedStatus(when,{pending:true}),'Published view as of '+when+' · reading the live ledger…');
 assert.equal(trackFeedStatus(when,{failed:true}),'Published view as of '+when+' · live ledger unavailable');
 assert.equal(trackFeedStatus(when,{live:true}),'Ledger checked '+when);
 // A later refresh that fails or is still running does not undate a live read already shown.
 assert.equal(trackFeedStatus(when,{live:true,pending:true}),'Ledger checked '+when);
 assert.equal(trackFeedStatus(when,{live:true,failed:true}),'Ledger checked '+when);
});

// app.mjs runs against the page on import, so what it does with these is read from its source.
test('a track page shows the published copy at once and is drawn again when the archive arrives',()=>{
 const app=fs.readFileSync(new URL('../public/open/app.mjs',import.meta.url),'utf8');
 const css=fs.readFileSync(new URL('../public/open/style.css',import.meta.url),'utf8');
 const arrived=app.slice(app.indexOf("publishedArchive(siteFile('./contribution-archive.json')"));
 const handler=arrived.slice(0,arrived.indexOf('followInitiativeActivity('));
 assert.match(handler,/contributionArchive = archive; archiveSettled = true;/);
 assert.match(handler,/for \(const id of Object\.keys\(otherTrackContracts\)\) renderActivity\(id, attempted\.get\(id\)\?\.failed\);\s*updateTrackViews\(\);/);
 // No track waits for the archive with nothing on the page: the newest rows show under their date.
 // The Season 1 view is worked out in standings.mjs, which the build shares.
 const standings=fs.readFileSync(new URL('../public/open/standings.mjs',import.meta.url),'utf8');
 assert.ok(!/archiveLoaded && track === 'post-quantum-signatures'\) return undefined/.test(app+standings));
 assert.match(standings,/totalsPending: true/);
 assert.match(app,/return season1Summary\(track, rawValue,/);
 // The live read offers the shown page back and keeps the rows the new page no longer covers.
 assert.match(app,/readTrackFeed\(id, trackReads\[id\], \{unchangedPage: held\?\.rows\}\)/);
 assert.match(app,/activity\.set\(id, extendTrackFeed\(activity\.get\(id\), value\)\); liveFeeds\.add\(id\);/);
 assert.match(app,/trackFeedStatus\(/);
 // A track without an attribution snapshot is neither fetched nor captured.
 assert.match(app,/if\(!problem\|\|problem\.federation!==true\|\|refreshingAttribution\.has\(track\)\)return;/);
 // With the totals hidden, the board keeps its distance from the hero.
 assert.match(css,/#track-hero:has\(> \.track-totals\[hidden\]\) \{ margin-bottom: [^;]+; \}/);
});
