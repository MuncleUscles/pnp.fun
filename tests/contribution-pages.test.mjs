import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveRows,contributionPage,withContributionHistory} from '../public/open/contribution-pages.mjs';
import {activityMarkup,collectInitiativeActivity,initiativeIds,initiativeTotals} from '../public/open/initiative-activity.mjs';
import {collectContributionArchive} from '../scripts/contribution-archive.mjs';
import {readTrackPage} from '../public/open/problem-directory.mjs';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};

test('contribution pages partition filtered records and clamp either boundary',()=>{
  const rows = Array.from({length:27},(_,i)=>i);
  assert.deepEqual([1,2,3].flatMap(n=>contributionPage(rows,n).items),rows);
  assert.deepEqual(contributionPage(rows.filter(i=>i%2),3).items,[21,23,25]);
  assert.equal(contributionPage(rows,0).number,1);
  assert.equal(contributionPage([],3).pages,0);
});

const id = 'yang-mills', checkedAt = '2026-12-03T08:00:00Z';
const saved = rows => ({version:1,tracks:{[id]:{...deployments[id],checkedAt,rows}}});

test('older results are scoped to their ledger and the live version wins on overlap',()=>{
  const old = [{id:'a',status:'approved'},{id:'b',status:'approved'}];
  const activity = new Map([[id,{count:'2',rows:[{id:'b',status:'credited'}]}]]);
  assert.deepEqual(withContributionHistory(activity,saved(old)).get(id).rows,[old[0],{id:'b',status:'credited'}]);
  const wrong = saved(old);
  wrong.tracks[id].ledger = deployments['p-vs-np'].ledger;
  assert.deepEqual(archiveRows(wrong,id),[]);
  assert.equal(withContributionHistory(activity,saved([...old,{id:'c'}])).get(id),activity.get(id));
});

test('a warm archive checks native page membership and retains dated history on interruption',async()=>{
  const summary={count:'2',offset:1,points:Object.fromEntries(['total_awarded','total_initial_points','total_impact_points','total_note_points','total_returned_points','total_award_budgets','total_reserved_points'].map(key=>[key,'0']))};
  const row={id:'a',evidence:{},status:'rejected'};
  const previous=saved([row]);
  const read=async(method,args)=>{assert.equal(method,'list_contributions');assert.deepEqual(args,[0,1]);return {items:['a'],total:2};};
  const archive=await collectContributionArchive({[id]:summary},{},{[id]:read},previous);
  assert.deepEqual(archiveRows(archive,id),[row]);
  const waits=[],wait=async ms=>{waits.push(ms);};
  let offline=0;
  const fallback=await collectContributionArchive({[id]:summary},{},{[id]:async()=>{offline++;throw Error('offline');}},previous,{wait});
  assert.deepEqual(fallback.tracks[id],previous.tracks[id]);
  // The read was tried three times, further apart each time, before the older history was kept.
  assert.equal(offline,3);
  assert.deepEqual(waits,[3000,6000]);
  // One failed read does not cost the track its fresh history.
  let calls=0;
  const flaky=async(method,args)=>{if(++calls===1)throw Error('An unknown RPC error occurred.');return read(method,args);};
  const recovered=await collectContributionArchive({[id]:summary},{},{[id]:flaky},previous,{wait});
  assert.deepEqual(archiveRows(recovered,id),[row]);
  assert.notEqual(recovered.tracks[id].checkedAt,checkedAt);
  await assert.rejects(readTrackPage(id,async()=>({items:['a'],total:3}),summary,1),/Ledger changed/);
  // The ledger gained a record after the newest page was read: the history below it is unchanged
  // and is still saved, so the published history meets the published newest page.
  const grownRead=async(method,args)=>{assert.equal(method,'list_contributions');assert.deepEqual(args,[0,1]);return {items:['a'],total:3};};
  const grown=await collectContributionArchive({[id]:summary},{},{[id]:grownRead},previous,{wait});
  assert.deepEqual(archiveRows(grown,id),[row]);
  assert.notEqual(grown.tracks[id].checkedAt,checkedAt);
  // A ledger with fewer records than the newest page counted is another ledger.
  const shrunk=await collectContributionArchive({[id]:summary},{},{[id]:async()=>({items:['a'],total:1})},previous,{wait});
  assert.deepEqual(shrunk.tracks[id],previous.tracks[id]);
  await assert.rejects(readTrackPage(id,async()=>({items:['a'],total:1}),summary,1,{grown:true}),/Ledger changed/);
});

function metricsFixture() {
  const calls = new Map();
  const readers = Object.fromEntries(initiativeIds.map((id,i)=>[id,async(method,args)=>{
    const count = [101,1,0,0,0][i];
    if(method==='list_contributions')return {total:count,items:Array.from({length:count},(_,n)=>'key-'+n).slice(args[0],args[0]+args[1])};
    const key=args[0], index=Number(key.slice(4));
    calls.set(id+key,(calls.get(id+key)??0)+1);
    return {status:index===2?'submitted':index===3?'rejected':'credited',evidence:{id:key,repository:'MuncleUscles/'+id,
      problem:id,branch:'research',contract:deployments[id].ledger,policy:deployments[id].policy,
      evidence_kind:index===1?'research-note':'formal',verification:index===1?'not-formal':'verified',github_author_id:String(1+index%4)}};
  }]));
  return {calls,readers};
}

test('initiative counts deduplicate people across ledgers, traverse all pages and recheck unsettled submissions',async()=>{
  const {calls,readers}=metricsFixture();
  const first=await collectInitiativeActivity(readers);
  assert.equal(first.version,2);
  assert.equal(initiativeTotals({...first,version:1}),null);
  assert.deepEqual(initiativeTotals(first),{submissions:102,contributors:4,proofs:99});
  assert.match(activityMarkup(first),/credited Lean proofs/);
  // Counts the page knows apart from the ledgers come first.
  assert.match(activityMarkup(first,[[17,'solved problem']]),/<dl[^>]*><div><dt>solved problems<\/dt><dd>17<\/dd><\/div><div><dt>credited Lean proof/);
  const next=await collectInitiativeActivity(readers,first);
  assert.deepEqual(initiativeTotals(next),initiativeTotals(first));
  assert.equal(calls.get(initiativeIds[0]+'key-2'),2);
  assert.equal(calls.get(initiativeIds[0]+'key-0'),1);
  await assert.rejects(collectInitiativeActivity({...readers,[initiativeIds[0]]:async()=>({total:null,items:[]})},first),/Incomplete/);
  delete first.tracks[initiativeIds[2]];
  assert.equal(activityMarkup(first),'');
});
