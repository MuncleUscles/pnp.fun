// Rolling pipeline: a claim's pass ends while its challenge window runs, and the
// drain starts the next claim and merges each one as its window closes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
 PIPELINE_MAX_DEPTH,PIPELINE_MERGE_ALLOWANCE_MS,PIPELINE_PREVERIFY_IDLE_MS,PIPELINE_START_ALLOWANCE_MS,
 drainOpenClaimPipeline,pipelineCandidateKeys,pipelineClaimKeys,pipelineConflict,
} from '../github/open-batch-drain.mjs';
import {HISTORY_BOUND_MARGIN_MS,WINDOW_DEFER_MIN_MS,claimHistoryBound,deferOpenChallengeWindow,formatOpenTrackingComment,inFlightAcceptedIds,noteOpenInFlightAtAdjudication,
 openIndexEntry,openPipelineEnabled,runOpenV6Decision} from '../github/open-worker.mjs';

const MIN=60_000,WINDOW=300_000;
const deployment={protocolVersion:6,repository:'Owner/problem',chainId:61999,contract:'0x'+'9'.repeat(40),windowSeconds:300};
const problem={deployment,policy:{version:8}};
const scope={repository:deployment.repository,chainId:deployment.chainId,contract:deployment.contract};
const quiet={log(){},warn(){}};
const temporary=message=>Object.assign(Error(message),{code:'RESEARCH_NETWORK'});

// ---------------------------------------------------------------- worker deferral

function decisionHarness({status='submitted',accept=true,deadlineMs,clock=1_000_000_000}={}){
 const id='pr-7-aaaaaaaaaaaa-bbbbbbbbbbbb';
 const state={record:{status,round:0,verdict:status==='provisional'?{accept}:undefined,
  deadline:deadlineMs===undefined?undefined:Math.floor(deadlineMs/1000),evidence:{}}};
 const calls=[],report={evidenceJSON:'{"id":"x"}',transactions:{}};
 const tx=async(stage,method,args,recoverOnly=false)=>{
  calls.push(`${method}${recoverOnly?':recover':''}`);
  if(recoverOnly)return '0x'+'1'.repeat(64);
  if(method==='begin_adjudication')return '0x'+'3'.repeat(64);
  if(method==='adjudicate')Object.assign(state.record,{status:'provisional',verdict:{accept},round:Number(args[1]),deadline:Math.floor((clock+WINDOW)/1000)});
  else if(method==='finalize')state.record.status='rejected';
  return '0x'+'2'.repeat(64);
 };
 const waits=[],noted=[];
 const run=(overrides={})=>runOpenV6Decision({id,report,claim:{pr:7,head:'a'.repeat(40)},tx,now:()=>clock,
  native:async()=>assert.fail('no ratchet read expected'),
  recordState:async()=>structuredClone(state.record),
  waitWindow:async record=>{waits.push(record.deadline);},
  github:{pr:async()=>({merged:false,head:{sha:'a'.repeat(40)}})},
  expireIfStale:async()=>false,
  mergeAccepted:async()=>{calls.push('merge');state.record.status='credited';return {status:'credited'};},
  reconcileImpact:async()=>({deferred:false}),
  beforeAdjudicate:async record=>{noted.push(Number(record.round));},
  ...overrides});
 return {state,calls,waits,noted,run,advance:ms=>{clock+=ms;},id};
}

test('with deferral on, a fresh review ends the pass at the verified provisional record without sleeping or merging',async()=>{
 const h=decisionHarness();
 const outcome=await h.run({deferWindow:true});
 assert.equal(outcome.windowDeferred,true);
 assert.equal(outcome.record.status,'provisional');
 // The finalized review receipt is re-verified (recover-only) before the pass ends.
 assert.deepEqual(h.calls,['adjudicate','adjudicate:recover']);
 assert.deepEqual(h.waits,[]);
 assert.deepEqual(h.noted,[0]);

 // The later pass resumes at provisional after the deadline and merges.
 h.advance(WINDOW+2000);
 const resumed=await h.run({deferWindow:true});
 assert.equal(resumed.windowDeferred,undefined);
 assert.equal(resumed.record.status,'credited');
 assert.deepEqual(h.calls,['adjudicate','adjudicate:recover','adjudicate:recover','merge']);
 assert.equal(h.waits.length,1);
 assert.deepEqual(h.noted,[0],'a resumed provisional record is not noted again');
});

test('without the flag the pass waits out the window exactly as before',async()=>{
 const h=decisionHarness();
 const outcome=await h.run();
 assert.equal(outcome.windowDeferred,undefined);
 assert.equal(outcome.record.status,'credited');
 assert.deepEqual(h.calls,['adjudicate','adjudicate:recover','merge']);
 assert.equal(h.waits.length,1);
});

test('a window with only seconds left is waited out instead of deferred',async()=>{
 const clock=1_000_000_000;
 const h=decisionHarness({status:'provisional',deadlineMs:clock+WINDOW_DEFER_MIN_MS-2000,clock});
 const outcome=await h.run({deferWindow:true});
 assert.equal(outcome.record.status,'credited');
 assert.equal(h.waits.length,1);
 const open=decisionHarness({status:'provisional',deadlineMs:clock+WINDOW_DEFER_MIN_MS+2000,clock});
 assert.equal((await open.run({deferWindow:true})).windowDeferred,true);
 assert.deepEqual(open.calls,['adjudicate:recover']);
});

test('a rejected verdict is finalized by the pass that resumes after the window',async()=>{
 const h=decisionHarness({accept:false});
 assert.equal((await h.run({deferWindow:true})).windowDeferred,true);
 h.advance(WINDOW+2000);
 const outcome=await h.run({deferWindow:true});
 assert.equal(outcome.rejected,true);
 assert.deepEqual(h.calls.slice(-2),['adjudicate:recover','finalize']);
 assert.equal(h.calls.includes('merge'),false);
});

test('a claim challenged during its window is reviewed again by the resuming pass and deferred with its new window',async()=>{
 const h=decisionHarness();
 await h.run({deferWindow:true});
 h.advance(WINDOW+2000);
 Object.assign(h.state.record,{status:'challenged',round:1});
 const outcome=await h.run({deferWindow:true});
 assert.equal(outcome.windowDeferred,true);
 assert.equal(outcome.record.round,1);
 assert.deepEqual(h.calls.slice(2),['begin_adjudication','adjudicate','adjudicate:recover']);
 assert.deepEqual(h.noted,[0,1]);
 assert.equal(h.calls.includes('merge'),false);
});

test('the pipeline flag and the in-flight log read only what they should',()=>{
 for(const value of ['1','true','on','TRUE',' 1 '])assert.equal(openPipelineEnabled({OPEN_WORKER_PIPELINE:value}),true,value);
 for(const value of ['','0','false','off','yes',undefined])assert.equal(openPipelineEnabled({OPEN_WORKER_PIPELINE:value}),false,String(value));
 const entries=[
  {id:'a',status:'provisional',...scope},{id:'b',status:'approved',...scope},{id:'self',status:'provisional',...scope},
  {id:'c',status:'credited',...scope},{id:'d',status:'submitted',...scope},{id:'e',status:'provisional',...scope,contract:'0x'+'8'.repeat(40)},
 ];
 assert.deepEqual(inFlightAcceptedIds(entries,deployment,'self'),['a','b']);
 assert.deepEqual(inFlightAcceptedIds(undefined,deployment,'self'),[]);
});

test('a deferred report stays resumable, records no failure, and its tracker still describes the open window',async()=>{
 const claim={pr:7,head:'a'.repeat(40),wallet:'0x'+'4'.repeat(40),policy:'p',protocol_commit:'c'.repeat(40)};
 const record={status:'provisional',deadline:1_800_000_300,round:0,award_budget:'400',evidence:{dependencies:[]}};
 const report={id:'pr-7-x',status:'provisional',record,transactions:{register:{hash:'0x'+'1'.repeat(64)},'adjudicate-r0':{hash:'0x'+'2'.repeat(64)}},
  attestation:{evidence:{evidence_kind:'formal'}},error:'fetch failed',temporaryFailure:true,blockedConsensus:true};
 let saves=0;
 const deferred=await deferOpenChallengeWindow({report,record,save:async()=>{saves++;},now:()=>Date.UTC(2026,11,11)});
 assert.deepEqual(deferred,{deadline:1_800_000_300});
 assert.equal(saves,1);
 assert.equal(report.windowDeferredAt,'2026-12-11T00:00:00.000Z');
 for(const key of ['error','temporaryFailure','blockedConsensus','completedAt'])assert.equal(Object.hasOwn(report,key),false,key);
 const entry=openIndexEntry({report,problem:{deployment:{...deployment,branch:'research'}},claim,id:report.id,commentId:55});
 assert.equal(entry.status,'provisional');
 assert.equal(entry.needsResume,true);
 const body=formatOpenTrackingComment({report,problem:{deployment:{...deployment,branch:'research'}},candidate:{claim,commentId:55}});
 assert.match(body,/Accepted provisionally \(400 pts budget\)/);
 assert.match(body,/Waiting out the \*\*5-minute\*\* challenge window/);
 for(const bad of [{status:'credited',deadline:5},{status:'provisional'},undefined])
  await assert.rejects(deferOpenChallengeWindow({report,record:bad,save:async()=>assert.fail('no save')}),/Only an open challenge window/);
});

test('each review logs the accepted claims its jury could not see, once per review transaction',async()=>{
 const entries=[{id:'a',status:'provisional',...scope},{id:'b',status:'credited',...scope},{id:'self',status:'submitted',...scope}];
 let reads=0;
 const readIndex=async()=>{reads++;return {entries};};
 const report={transactions:{}},now=()=>Date.UTC(2026,11,11);
 const note=(extra={})=>noteOpenInFlightAtAdjudication({report,record:{round:0},deployment,id:'self',readIndex,now,...extra});
 assert.equal(await note(),true);
 assert.deepEqual(report.inFlightAtAdjudication,{'adjudicate-r0':{at:'2026-12-11T00:00:00.000Z',ids:['a']}});
 // Recovering the same broadcast review keeps the snapshot taken when it was sent.
 report.transactions['adjudicate-r0']={hash:'0x'+'2'.repeat(64)};
 entries[0].status='credited';
 assert.equal(await note(),false);
 assert.equal(reads,1);
 // A wallet-requested retry is a new review and a new snapshot; so is the next round.
 assert.equal(await note({retry:'0x'+'2'.repeat(64)}),true);
 assert.deepEqual(report.inFlightAtAdjudication['adjudicate-r0'].ids,[]);
 entries.push({id:'z',status:'approved',...scope});
 assert.equal(await noteOpenInFlightAtAdjudication({report,record:{round:1},deployment,id:'self',readIndex,now}),true);
 assert.deepEqual(report.inFlightAtAdjudication['adjudicate-r1'].ids,['z']);
 assert.deepEqual(Object.keys(report.inFlightAtAdjudication),['adjudicate-r0','adjudicate-r1']);
});

test('the history bound is one hour before the signed comment, never after it',()=>{
 const created='2026-12-11T16:43:38.866Z',at=Date.parse(created);
 assert.equal(HISTORY_BOUND_MARGIN_MS,60*60_000);
 assert.equal(claimHistoryBound(created),at-HISTORY_BOUND_MARGIN_MS);
 assert.ok(claimHistoryBound(created)<at);
 assert.equal(claimHistoryBound('2026-12-11T16:43:38.866611+00:00'),at-HISTORY_BOUND_MARGIN_MS);
 // No usable comment time means no bound: the scan reads the whole history.
 for(const bad of [undefined,null,'','not a date','1970-01-01T00:10:00Z'])assert.equal(claimHistoryBound(bad),undefined,String(bad));
});

test('an unreadable evidence index is logged as unknown and does not fail the review',async()=>{
 const report={transactions:{}};
 assert.equal(await noteOpenInFlightAtAdjudication({report,record:{round:0},deployment,id:'self',now:()=>Date.UTC(2026,11,11),
  readIndex:async()=>{throw Error('GitHub unavailable');}}),true);
 assert.deepEqual(report.inFlightAtAdjudication,{'adjudicate-r0':{at:'2026-12-11T00:00:00.000Z',unavailable:true}});
});

// ---------------------------------------------------------------- conflict keys

const keys=(id,{author=1,ratchet,dependencies=[],slug=id,evidence=true}={})=>pipelineClaimKeys({id,authorId:author,
 claim:{submission_path:`research/submissions/${slug}.json`},
 evidence:evidence?{artifact_path:`research/artifacts/${slug}.json`,...(ratchet?{ratchet:{id:ratchet}}:{}),submission:{dependencies:dependencies.map(dep=>({id:dep}))}}:undefined});

test('conflict keys mirror the rules that would fail a valid claim',()=>{
 const flight=[keys('a',{author:1,ratchet:'keccak24'})];
 assert.equal(pipelineConflict(keys('b',{author:2}),flight),null);
 assert.equal(pipelineConflict(keys('b',{author:2}),[]),null);
 assert.match(pipelineConflict(keys('b',{author:1}),flight),/same GitHub author as a/);
 assert.match(pipelineConflict(keys('b',{author:2,ratchet:'keccak24'}),flight),/same ratchet as a/);
 assert.equal(pipelineConflict(keys('b',{author:2,ratchet:'other'}),flight),null);
 assert.match(pipelineConflict(keys('b',{author:2,dependencies:['a']}),flight),/depends on a/);
 assert.match(pipelineConflict(keys('b',{author:2,slug:'a'}),flight),/same submission or artifact path as a/);
 // Unknown evidence on either side never overlaps.
 assert.match(pipelineConflict(keys('b',{author:2,evidence:false}),flight),/not known yet/);
 assert.match(pipelineConflict(keys('b',{author:2}),[{id:'a',known:false}]),/not known yet/);
 assert.equal(keys('b',{author:2,evidence:false}).known,false);
 assert.equal(pipelineClaimKeys({id:'x',claim:{submission_path:'elsewhere.json'},evidence:{},authorId:3}).known,false);
});

test('candidate keys come from the saved attestation, else the signed pre-verification, else stay unknown',async()=>{
 const selected={id:'pr-1',commentId:5,claim:{pr:1,submission_path:'research/submissions/s.json'}};
 const evidence={github_author_id:42,artifact_path:'research/artifacts/s.json',ratchet:{id:'r1'},submission:{dependencies:[{id:'dep'}]}};
 const github={pr:async()=>({user:{id:42}})};
 let fetched=0;
 const fetchPreverify=async()=>{fetched++;return {ok:true,attestation:{evidence}};};
 const saved=await pipelineCandidateKeys({github,problem,selected,fetchPreverify,
  readEvidence:async()=>({status:'submitted',attestation:{evidence}})});
 assert.equal(fetched,0);
 assert.deepEqual([saved.author,saved.ratchet,saved.dependencies,saved.known,saved.savedStatus],[42,'r1',['dep'],true,'submitted']);
 const cached=await pipelineCandidateKeys({github,problem,selected,fetchPreverify,readEvidence:async()=>null});
 assert.equal(fetched,1);
 assert.deepEqual([cached.author,cached.ratchet,cached.known],[42,'r1',true]);
 const unknown=await pipelineCandidateKeys({github,problem,selected,fetchPreverify:async()=>null,readEvidence:async()=>null});
 assert.equal(unknown.known,false);
 assert.deepEqual([saved.rejected,cached.rejected,unknown.rejected],[false,false,false]);
});

test('a signed rejection marks a claim with nothing saved as rejected; its evidence stays unknown',async()=>{
 const selected={id:'pr-1',commentId:5,claim:{pr:1,submission_path:'research/submissions/s.json'}};
 const github={pr:async()=>({user:{id:42}})};
 const fetchPreverify=async()=>({ok:false,error:'Proof verifier rejected: invalid import'});
 const fresh=await pipelineCandidateKeys({github,problem,selected,fetchPreverify,readEvidence:async()=>null});
 assert.deepEqual([fresh.rejected,fresh.known,fresh.author],[true,false,42]);
 // A saved report resumes from its own journal, whatever the cache says.
 const journaled=await pipelineCandidateKeys({github,problem,selected,fetchPreverify,readEvidence:async()=>({status:'registration-pending'})});
 assert.deepEqual([journaled.rejected,journaled.known,journaled.savedStatus],[false,false,'registration-pending']);
});

// ---------------------------------------------------------------- scheduler

// A simulated track. Starting a claim costs reviewMs and opens a five-minute window;
// the merge pass costs mergeMs. The clock moves only through steps and waits.
function world(specs,{clock=0,inFlight=[]}={}){
 const claims=specs.map((spec,index)=>({commentId:100+index,id:spec.id??`c${index+1}`,author:index+1,reviewMs:2*MIN,mergeMs:MIN,...spec}));
 const index=[],reports=new Map(),events=[],reads={index:0,reports:0},expected=[];
 let running=false,maxOpen=0;
 const iso=ms=>new Date(Date.UTC(2026,11,11)+ms).toISOString();
 const evidenceOf=c=>c.unknownEvidence?undefined:{github_author_id:c.author,artifact_path:`research/artifacts/${c.slug??c.id}.json`,
  ...(c.ratchet?{ratchet:{id:c.ratchet}}:{}),...(c.statement?{statement_hash:c.statement}:{}),
  submission:{dependencies:(c.dependencies??[]).map(id=>({id}))}};
 function openWindow(c,deadlineMs){
  const entry=index.find(e=>e.id===c.id)??index[index.push({id:c.id,commentId:c.commentId,...scope})-1];
  Object.assign(entry,{status:'provisional',needsResume:true,updatedAt:iso(clock)});
  reports.set(c.id,{id:c.id,commentId:c.commentId,...scope,status:'provisional',record:{status:'provisional',deadline:Math.floor(deadlineMs/1000)},
   claim:{claim:{pr:c.commentId,submission_path:`research/submissions/${c.slug??c.id}.json`}},attestation:{evidence:evidenceOf(c)}});
 }
 for(const [position,deadlineMs] of inFlight)openWindow(claims[position],deadlineMs);
 const settle=(c,status)=>{Object.assign(index.find(e=>e.id===c.id),{status,needsResume:false,updatedAt:iso(clock)});reports.get(c.id).status=status;};
 const open=()=>index.filter(e=>e.status==='provisional'&&e.needsResume).length;
 const options={
  github:{},problem,intake:undefined,log:quiet,jobStartMs:clock,budgetMs:60*MIN,strictBranch:async()=>false,
  now:()=>clock,
  wait:async ms=>{assert.ok(ms>0);clock+=ms;},
  readEvidence:async file=>{
   if(file==='index.json'){reads.index++;return {entries:structuredClone(index)};}
   reads.reports++;
   return structuredClone(reports.get(file.slice('reports/'.length,-'.json'.length))??null);
  },
  selectClaim:async({excludeCommentIds,eventName})=>{
   assert.equal(eventName,'schedule');
   // Like the real selector, an open window is still selectable (it needs a resume): only the
   // scheduler's exclusion keeps an in-flight claim from being started a second time.
   const settled=c=>index.some(e=>e.id===c.id&&e.needsResume!==true);
   const next=claims.find(c=>!excludeCommentIds.has(c.commentId)&&!c.done&&!settled(c));
   return next?{commentId:next.commentId,id:next.id,...(next.releaseOnly?{recoveryOnly:true}:{}),claim:{pr:next.commentId,submission_path:`research/submissions/${next.slug??next.id}.json`}}:null;
  },
  planBuild:async({selected})=>claims.find(c=>c.id===selected.id).needsDocker?{needs_lean:true}:{needs_lean:false},
  claimKeys:async({selected})=>{
   const c=claims.find(item=>item.id===selected.id);
   return {...pipelineClaimKeys({id:c.id,claim:selected.claim,evidence:evidenceOf(c),authorId:c.author}),savedStatus:c.savedStatus,rejected:c.signedRejection===true};
  },
  executeClaim:async({commentId,candidate,expectPreverifyRejection})=>{
   if(expectPreverifyRejection!==undefined)expected.push([commentId,expectPreverifyRejection]);
   assert.equal(running,false,'claim steps must never overlap');
   running=true;
   try{
    const c=claims.find(item=>item.commentId===commentId),entry=index.find(e=>e.id===c.id);
    assert.equal(Boolean(candidate),!entry,'a start carries its selected candidate; a merge pass never does');
    if(!entry){
     events.push(['start',c.id,clock,open()]);
     clock+=c.reviewMs;
     if(c.failStart)throw c.failStart;
     if(c.endsAtStart){c.done=true;return {status:c.endsAtStart};}
     openWindow(c,clock+WINDOW);
     maxOpen=Math.max(maxOpen,open());
     return {status:'provisional',windowDeferred:true};
    }
    const deadlineMs=reports.get(c.id).record.deadline*1000;
    assert.ok(clock>=deadlineMs+1500,'a merge pass only starts after the window closed');
    events.push(['merge',c.id,clock,clock-deadlineMs]);
    clock+=c.mergeMs;
    if(c.failMerge)throw c.failMerge;
    if(c.challengedOnce){c.challengedOnce=false;openWindow(c,clock+WINDOW);return {status:'provisional',windowDeferred:true};}
    settle(c,c.verdict==='reject'?'rejected':'credited');
    return {status:'credited'};
   }finally{running=false;}
  },
 };
 return {claims,index,events,reads,expected,options,now:()=>clock,maxOpen:()=>maxOpen,
  order:()=>events.map(([kind,id])=>`${kind} ${id}`),statuses:()=>Object.fromEntries(index.map(e=>[e.id,e.status]))};
}

test('independent claims overlap their windows and each merges after its own window',async()=>{
 const w=world([{},{},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(w.order(),['start c1','start c2','start c3','merge c1','merge c2','merge c3']);
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited'});
 // c2 and c3 started while earlier windows were open.
 assert.deepEqual(w.events.slice(0,3).map(event=>event[3]),[0,1,2]);
 // Starts at 0, 2 and 4 min; windows close at 7, 9 and 11; the last merge ends at 12.
 // One at a time this takes 3 x (2 + 5 + 1) = 24 minutes.
 assert.ok(w.now()<=12.5*MIN,`took ${w.now()/MIN} minutes`);
 assert.deepEqual(result.outcomes.map(o=>[o.id,o.kind,o.status]),[
  ['c1','start','window-open'],['c2','start','window-open'],['c3','start','window-open'],
  ['c1','merge','completed'],['c2','merge','completed'],['c3','merge','completed']]);
});

test('a closed window is merged before any new claim starts, and a late merge is still accepted',async()=>{
 // c1's review outlasts nothing, but c2's review (7 min) keeps the lock past c1's deadline.
 const w=world([{},{reviewMs:7*MIN},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2','merge c1','start c3','merge c2','merge c3']);
 const lateBy=w.events.find(([kind,id])=>kind==='merge'&&id==='c1')[3];
 assert.ok(lateBy>=MIN,'c1 merged about two minutes after its deadline');
});

for(const [name,second,reason] of [
 ['the same GitHub author',{author:1},/same GitHub author/],
 ['the same ratchet',{ratchet:'keccak24'},/same ratchet/],
 ['a dependency in flight',{dependencies:['c1']},/depends on c1/],
 ['the same submission slug',{slug:'c1'},/same submission or artifact path/],
]){
 test(`a claim with ${name} waits until the earlier claim leaves the flight, and an independent claim passes it`,async()=>{
  const w=world([{ratchet:'keccak24'},second,{}]);
  const held=[];
  await drainOpenClaimPipeline({...w.options,log:{log:line=>{if(/holds claim/.test(line))held.push(line);},warn(){}}});
  assert.deepEqual(w.order(),['start c1','start c3','merge c1','start c2','merge c3','merge c2']);
  assert.ok(held.length>=1);
  assert.match(held[0],reason);
  const startC2=w.events.find(([kind,id])=>kind==='start'&&id==='c2')[2];
  const mergeC1=w.events.find(([kind,id])=>kind==='merge'&&id==='c1')[2];
  assert.ok(startC2>mergeC1);
 });
}

test('a claim whose evidence is unknown starts only when no window is open, and nothing passes it',async()=>{
 const w=world([{},{unknownEvidence:true},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1','start c2','merge c2','start c3','merge c3']);
});

// First run with the pipeline flag (post-quantum-signatures 48894910300, 12 Dec 2026): pr-734
// carried a signed rejection. It was held as unknown, held pr-737 and pr-778 behind it, was
// refused in 13 s once the window closed, and the pass then ended with both still waiting.
test('a claim with a signed rejection starts beside an open window and holds back no later claim',async()=>{
 const rejected={unknownEvidence:true,signedRejection:true,reviewMs:13_000,failStart:Error('Proof verifier rejected: invalid import')};
 const w=world([{},rejected,{},{}]);
 const lines=[];
 const result=await drainOpenClaimPipeline({...w.options,log:{log:line=>lines.push(line),warn(){}}});
 assert.deepEqual(w.order(),['start c1','start c2','start c3','start c4','merge c1','merge c3','merge c4']);
 // c2 was refused with c1's window open, and c3 and c4 overlapped c1 right after it.
 assert.deepEqual(w.events.slice(1,4).map(event=>event[3]),[1,1,2]);
 assert.ok(lines.some(line=>/starts claim 101 \(c2\) beside open windows/.test(line)));
 // Only that start tells the worker to expect the rejection.
 assert.deepEqual(w.expected,[[101,true]]);
 assert.ok(!lines.some(line=>/holds claim/.test(line)));
 assert.deepEqual(w.statuses(),{c1:'credited',c3:'credited',c4:'credited'});
 assert.deepEqual(result.outcomes.filter(o=>o.status==='claim-error').map(o=>o.id),['c2']);
 assert.equal(result.stopReason,'queue-empty');
});

test('a claim with a signed rejection that starts with no window open carries no expectation',async()=>{
 const w=world([{unknownEvidence:true,signedRejection:true,reviewMs:13_000,failStart:Error('Proof verifier rejected')},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2','merge c2']);
 assert.deepEqual(w.expected,[]);
});

test('a changed result on a rejection start stops the pass like any temporary failure and leaves the window resumable',async()=>{
 const changed={unknownEvidence:true,signedRejection:true,reviewMs:5_000,failStart:temporary('Pre-verification result changed after the pipeline judged this claim; retrying')};
 const w=world([{},changed,{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2']);
 assert.equal(result.stopReason,'temporary-failure');
 assert.equal(w.statuses().c1,'provisional');
});

test('without a signed rejection an unknown claim still holds back every later claim',async()=>{
 const w=world([{},{unknownEvidence:true,reviewMs:13_000,failStart:Error('Proof verifier rejected')},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1','start c2','start c3','merge c3']);
});

test('after a start that opens no window the pass scans again at once instead of ending',async()=>{
 // Each refusal takes 13 s, less than the scan throttle, and leaves the flight empty.
 const quick={reviewMs:13_000,failStart:Error('Proof verifier rejected')};
 const w=world([quick,quick,{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2','start c3','merge c3']);
 assert.deepEqual(w.events.slice(0,3).map(event=>event[2]),[0,13_000,26_000]);
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(w.statuses(),{c3:'credited'});
});

test('a quick release-only step is followed by the next claim in the same pass',async()=>{
 const w=world([{releaseOnly:true,reviewMs:5_000,endsAtStart:'released'},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2','merge c2']);
 assert.equal(result.stopReason,'queue-empty');
});

test('a later claim never passes a held claim it competes with',async()=>{
 // c2 is held behind c1 (same author). c3 targets c2's ratchet: started first it would take
 // the rung c2 was queued for. c4 competes with nobody and may pass both.
 const w=world([{ratchet:'r1'},{author:1,ratchet:'r2'},{ratchet:'r2'},{}]);
 const held=[];
 await drainOpenClaimPipeline({...w.options,log:{log:line=>{if(/holds claim/.test(line))held.push(line);},warn(){}}});
 const order=w.order(),at=step=>order.indexOf(step);
 assert.deepEqual(order.slice(0,2),['start c1','start c4']);
 assert.ok(at('start c2')>at('merge c1'));
 assert.ok(at('start c3')>at('merge c2'),`c3 must wait for c2: ${order.join(', ')}`);
 assert.ok(held.some(line=>/\(c3\).*same ratchet as c2/.test(line)));
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited',c4:'credited'});
});

test('claims on the same statement or bundle never overlap',async()=>{
 const w=world([{statement:'0x'+'a'.repeat(64)},{statement:'0x'+'a'.repeat(64)},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c3','merge c1','start c2','merge c3','merge c2']);
 const a=pipelineClaimKeys({id:'a',authorId:1,claim:{submission_path:'research/submissions/a.json'},evidence:{bundle_hash:'0xb'}});
 const b=pipelineClaimKeys({id:'b',authorId:2,claim:{submission_path:'research/submissions/b.json'},evidence:{bundle_hash:'0xb',statement_hash:'0xs'}});
 assert.match(pipelineConflict(b,[a]),/same statement or bundle as a/);
});

test('a branch that requires up-to-date pull requests keeps one window open at a time',async()=>{
 const w=world([{},{},{}]);
 const lines=[];
 const result=await drainOpenClaimPipeline({...w.options,strictBranch:async()=>true,log:{log:line=>lines.push(line),warn(){}}});
 assert.deepEqual(w.order(),['start c1','merge c1','start c2','merge c2','start c3','merge c3']);
 assert.equal(w.maxOpen(),1);
 assert.equal(result.stopReason,'queue-empty');
 assert.ok(lines.some(line=>/requires up-to-date pull requests/.test(line)));
 // The default reads the branch rules; a failed read is not treated as "not strict".
 const rules=world([{}]);
 await assert.rejects(drainOpenClaimPipeline({...rules.options,strictBranch:undefined,
  github:{request:async url=>{assert.match(url,/^\/rules\/branches\//);throw Error('rules unavailable');}}}),/rules unavailable/);
 const strict=world([{},{}]);
 await drainOpenClaimPipeline({...strict.options,strictBranch:undefined,
  github:{request:async()=>[{type:'required_status_checks',parameters:{strict_required_status_checks_policy:true}}]}});
 assert.equal(strict.maxOpen(),1);
});

test('a merge pass starts only with its allowance of job budget left',async()=>{
 // Three closed windows and budget for two merge passes: the third stays for the next job.
 const w=world([{},{},{}],{clock:20*MIN,inFlight:[[0,3*MIN],[1,2*MIN],[2,4*MIN]]});
 const result=await drainOpenClaimPipeline({...w.options,jobStartMs:0,budgetMs:20*MIN+PIPELINE_MERGE_ALLOWANCE_MS+MIN+1000});
 assert.deepEqual(w.order(),['merge c2','merge c1']);
 assert.equal(result.stopReason,'time-budget');
 assert.equal(w.statuses().c3,'provisional');
});

test('a merged claim that only needs its impact window settled is not started while windows are open',async()=>{
 const w=world([{},{savedStatus:'credited',endsAtStart:'credited'}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1','start c2']);
});

test('a release-only claim runs at once as a single action, even next to an open window of the same author',async()=>{
 // c2 is a registered claim whose PR can no longer use it: its pass only releases the slot.
 const w=world([{},{author:1,releaseOnly:true,endsAtStart:'expired',reviewMs:30_000},{}]);
 let keysAsked=0;
 const claimKeys=w.options.claimKeys;
 const result=await drainOpenClaimPipeline({...w.options,claimKeys:async args=>{if(args.selected.id==='c2')keysAsked++;return claimKeys(args);}});
 assert.deepEqual(w.order(),['start c1','start c2','start c3','merge c1','merge c3']);
 assert.equal(keysAsked,0);
 assert.deepEqual(result.outcomes.find(o=>o.id==='c2'),{commentId:101,id:'c2',kind:'start',status:'completed'});
 assert.equal(w.maxOpen(),2,'the release opened no window');
});

test('at most three windows are open at once',async()=>{
 const w=world(Array.from({length:6},()=>({reviewMs:30_000})));
 const result=await drainOpenClaimPipeline(w.options);
 assert.equal(PIPELINE_MAX_DEPTH,3);
 assert.equal(w.maxOpen(),3);
 assert.equal(result.stopReason,'queue-empty');
 assert.equal(Object.values(w.statuses()).filter(status=>status==='credited').length,6);
 // The fourth claim starts only after a merge freed a slot; closed windows still go first.
 assert.deepEqual(w.order().slice(0,4),['start c1','start c2','start c3','merge c1']);
 assert.ok(w.order().indexOf('start c4')>w.order().indexOf('merge c1'));
});

test('a pass that starts after a crash merges the open windows it finds before anything else',async()=>{
 // Three claims were left provisional by an earlier job; their windows closed long ago.
 const w=world([{},{},{},{}],{clock:20*MIN,inFlight:[[0,3*MIN],[1,2*MIN],[2,4*MIN]]});
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['merge c2','merge c1','merge c3','start c4','merge c4']);
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(result.processedIds,[103]);
});

test('an open window left by an earlier job is never started again as a new claim',async()=>{
 // c1 was reviewed by a job that ended; its window is still open and this pass never started it.
 const w=world([{},{}],{clock:3*MIN,inFlight:[[0,7*MIN]]});
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c2','merge c1','merge c2']);
 assert.deepEqual(result.processedIds,[101]);
});

test('the primary claim deferred by the worker step is merged here and never started again',async()=>{
 const w=world([{},{}],{clock:3*MIN,inFlight:[[0,7*MIN]]});
 const result=await drainOpenClaimPipeline({...w.options,primaryCommentId:100});
 assert.deepEqual(w.order(),['start c2','merge c1','merge c2']);
 assert.deepEqual(result.processedIds,[100,101]);
});

test('starting stops when the job budget cannot cover a review, a window and the merges',async()=>{
 const reserve=WINDOW+PIPELINE_START_ALLOWANCE_MS+PIPELINE_MAX_DEPTH*PIPELINE_MERGE_ALLOWANCE_MS;
 // Budget leaves room to start c1 only; c2 would begin inside the reserve.
 const w=world([{},{}]);
 const result=await drainOpenClaimPipeline({...w.options,budgetMs:reserve+MIN});
 assert.deepEqual(w.order(),['start c1','merge c1']);
 assert.equal(result.stopReason,'time-budget');
 assert.equal(w.statuses().c1,'credited');
 assert.equal(w.statuses().c2,undefined,'c2 stays queued for the next job');
});

test('a pass without the budget to wait and merge leaves the window open for the next job',async()=>{
 const w=world([{}],{clock:10*MIN,inFlight:[[0,14*MIN]]});
 const result=await drainOpenClaimPipeline({...w.options,jobStartMs:0,budgetMs:15*MIN});
 assert.deepEqual(w.order(),[]);
 assert.equal(result.stopReason,'time-budget');
 assert.equal(w.statuses().c1,'provisional');
 const spent=world([{}],{clock:10*MIN,inFlight:[[0,2*MIN]]});
 assert.equal((await drainOpenClaimPipeline({...spent.options,jobStartMs:0,budgetMs:10*MIN})).stopReason,'time-budget');
 assert.deepEqual(spent.order(),[]);
});

test('a temporary service failure stops the pass at once and leaves open windows resumable',async()=>{
 const w=world([{},{failStart:temporary('fetch failed')},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2']);
 assert.equal(result.stopReason,'temporary-failure');
 assert.deepEqual(result.outcomes.map(o=>o.status),['window-open','temporary-error']);
 assert.equal(w.statuses().c1,'provisional');
 assert.equal(w.index.find(e=>e.id==='c1').needsResume,true);
});

test('a claim failure does not stop the pass, and a failed merge pass is not repeated in the same job',async()=>{
 const w=world([{failMerge:Error('GitHub refused the merge')},{failStart:Error('Proof verifier rejected')},{author:1},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 // c2 fails before registration; c3 shares c1's author and stays held because c1 never leaves the flight.
 assert.deepEqual(w.order(),['start c1','start c2','start c4','merge c1','merge c4']);
 assert.equal(w.events.filter(([kind,id])=>kind==='merge'&&id==='c1').length,1);
 assert.equal(w.statuses().c1,'provisional');
 assert.equal(w.statuses().c4,'credited');
 assert.equal(w.statuses().c3,undefined);
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(result.outcomes.filter(o=>o.status==='claim-error').map(o=>o.id),['c2','c1']);
});

test('a fatal configuration error propagates',async()=>{
 const w=world([{failStart:Error('Wrong enrolled operator')}]);
 await assert.rejects(drainOpenClaimPipeline(w.options),/Wrong enrolled operator/);
});

test('a claim that needs a Docker build ends new starts; open windows are still merged',async()=>{
 const w=world([{},{needsDocker:true},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1']);
 assert.equal(result.stopReason,'needs-docker');
});

test('a claim reviewed again after a challenge gets a merge pass for its new window',async()=>{
 const w=world([{challengedOnce:true}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1','merge c1']);
 assert.equal(w.statuses().c1,'credited');
 assert.deepEqual(result.outcomes.map(o=>o.status),['window-open','window-open','completed']);
});

test('the per-job claim limit and the ResearchV6 requirement hold',async()=>{
 const w=world(Array.from({length:4},()=>({reviewMs:30_000})));
 const result=await drainOpenClaimPipeline({...w.options,maxClaims:2});
 assert.deepEqual(w.order(),['start c1','start c2','merge c1','merge c2']);
 assert.equal(result.stopReason,'batch-limit');
 await assert.rejects(drainOpenClaimPipeline({...w.options,problem:{...problem,deployment:{...deployment,protocolVersion:5}}}),/requires a ResearchV6 deployment/);
 await assert.rejects(drainOpenClaimPipeline({...w.options,executeClaim:undefined}),/executor callback required/);
});

test('waiting reads the evidence index sparingly and each open report once per change',async()=>{
 const w=world([{}]);
 await drainOpenClaimPipeline(w.options);
 // One window: the report is read when the window opens, never again while waiting.
 assert.equal(w.reads.reports,1);
 assert.ok(w.reads.index<=10,`index reads: ${w.reads.index}`);
});

// ---------------------------------------------------------------- pre-verification pending

// Adds a signing time (claim minutes after a fixed origin) and a mutable Docker/pending state to a world.
function preverifyWorld(specs,{signed,docker=[],pending=[],clock}={}){
 const w=world(specs,{clock});
 const state={docker:new Set(docker),pending:new Set(pending)};
 const log=[];
 const select=w.options.selectClaim;
 const createdAt=id=>new Date(Date.UTC(2026,11,7)+(signed?.[id]??Number(id.slice(1)))*MIN).toISOString();
 Object.assign(w.options,{
  selectClaim:async args=>{const next=await select(args);return next&&{...next,createdAt:createdAt(next.id)};},
  planBuild:async({selected})=>{log.push(`plan:${selected.id}`);return state.docker.has(selected.id)?{needs_lean:true}:{needs_lean:false};},
  preverifyPending:async selected=>{log.push(`pending:${selected.id}`);return state.pending.has(selected.id);},
 });
 return {...w,state,log};
}

test('a pending Docker claim is skipped, an earlier-signed ready claim starts, and a later-signed ready claim is held behind it',async()=>{
 const w=preverifyWorld([{},{},{}],{signed:{c1:5,c2:0,c3:9},docker:['c1'],pending:['c1']});
 const held=[];
 const result=await drainOpenClaimPipeline({...w.options,log:{log:line=>{if(/holds claim|skips claim/.test(line))held.push(line);},warn(){}}});
 assert.deepEqual(w.order(),['start c2','merge c2']);
 assert.equal(result.stopReason,'preverify-pending');
 assert.ok(held.some(line=>/skips claim 100 \(c1\)/.test(line)));
 assert.ok(held.some(line=>/holds claim 102 \(c3\) behind claim 100/.test(line)));
 assert.deepEqual(w.statuses(),{c2:'credited'});
 // After c2's merge nothing is open, so the pass idles for its whole allowance before ending.
 assert.ok(w.now()>=PIPELINE_PREVERIFY_IDLE_MS);
});

test('a later-signed ready claim is held behind a pending claim even when no window is open',async()=>{
 const w=preverifyWorld([{},{}],{signed:{c1:0,c2:5},docker:['c1'],pending:['c1']});
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),[]);
 assert.equal(result.stopReason,'preverify-pending');
 assert.deepEqual(result.processedIds,[]);
 // With no window open the pass idled for exactly its allowance before giving up.
 assert.equal(PIPELINE_PREVERIFY_IDLE_MS,10*MIN);
 assert.equal(w.now(),PIPELINE_PREVERIFY_IDLE_MS);
});

test('a pending claim is re-judged on every scan: once its plan needs no Docker it starts in the same pass',async()=>{
 const w=preverifyWorld([{},{}],{signed:{c1:5,c2:0},docker:['c1'],pending:['c1']});
 const execute=w.options.executeClaim;
 w.options.executeClaim=async args=>{
  const result=await execute(args);
  // c1's artifact arrives while c2 reviews.
  if(args.commentId===101&&args.candidate)w.state.docker.delete('c1');
  return result;
 };
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c2','start c1','merge c2','merge c1']);
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited'});
});

test('a pending claim whose run ended without a result stops new starts with needs-docker on the next scan',async()=>{
 const w=preverifyWorld([{},{}],{signed:{c1:5,c2:0},docker:['c1'],pending:['c1']});
 const execute=w.options.executeClaim;
 w.options.executeClaim=async args=>{
  const result=await execute(args);
  if(args.commentId===101&&args.candidate)w.state.pending.delete('c1');
  return result;
 };
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c2','merge c2']);
 assert.equal(result.stopReason,'needs-docker');
});

test('a Docker claim that is not pending still ends starting with needs-docker',async()=>{
 const w=preverifyWorld([{},{needsDocker:true},{}],{docker:['c2']});
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1']);
 assert.equal(result.stopReason,'needs-docker');
});

test('without a preverifyPending callback a Docker claim ends starting as before',async()=>{
 const w=world([{},{needsDocker:true}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.equal(result.stopReason,'needs-docker');
});

test('the pipeline reads the run list before the plan for each claim it judges',async()=>{
 const w=preverifyWorld([{},{}],{signed:{c1:5,c2:0},docker:['c1'],pending:['c1']});
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.log.slice(0,4),['pending:c1','plan:c1','pending:c2','plan:c2']);
 for(let index=0;index<w.log.length;index+=2){
  assert.match(w.log[index],/^pending:/);
  assert.equal(w.log[index+1],w.log[index].replace('pending:','plan:'));
 }
});

test('a not-pending claim with a no-Docker plan starts as usual',async()=>{
 const w=preverifyWorld([{},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','start c2','merge c1','merge c2']);
 assert.equal(result.stopReason,'queue-empty');
});

// ---------------------------------------------------------------- pre-verification: holds, bounds, idle

const countLog=(log,entry)=>log.filter(line=>line===entry).length;

test('with awaitingPreverify true the pre-verification holds are kept between scans and their claims are not planned again',async()=>{
 const run=async awaiting=>{
  const w=preverifyWorld([{},{},{}],{signed:{c1:5,c2:0,c3:9},docker:['c1'],pending:['c1']});
  const result=await drainOpenClaimPipeline({...w.options,preverifyIdleMs:0,...(awaiting?{awaitingPreverify:async()=>true}:{})});
  return {w,result};
 };
 const kept=await run(true),rejudged=await run(false);
 assert.deepEqual(kept.w.order(),['start c2','merge c2']);
 assert.deepEqual(rejudged.w.order(),['start c2','merge c2']);
assert.ok(countLog(kept.w.log,'plan:c3')<=countLog(rejudged.w.log,'plan:c3'));
 assert.ok(countLog(kept.w.log,'plan:c1')<countLog(rejudged.w.log,'plan:c1'),'c1 is not planned on every rescan while awaiting');
 assert.equal(kept.result.stopReason,'preverify-pending');
});

test('when awaitingPreverify turns false all pre-verification holds are dropped and judged again, so an arrived claim starts beside an open window',async()=>{
 const w=preverifyWorld([{},{}],{signed:{c1:5,c2:0},docker:['c1'],pending:['c1']});
 let waits=0,arrived=false;
 const wait=w.options.wait;
 w.options.wait=async ms=>{await wait(ms);waits++;if(waits===2){arrived=true;w.state.docker.delete('c1');}};
 const result=await drainOpenClaimPipeline({...w.options,awaitingPreverify:async()=>!arrived});
 assert.deepEqual(w.order(),['start c2','start c1','merge c2','merge c1']);
 assert.equal(result.stopReason,'queue-empty');
});

test('conflict holds are bounded at six per scan when no claim waits on pre-verification',async()=>{
 const w=preverifyWorld(Array.from({length:12},()=>({author:1})),{});
 let selects=0,atStart,atFirstWait;
 const select=w.options.selectClaim,execute=w.options.executeClaim,wait=w.options.wait;
 w.options.selectClaim=async args=>{selects++;return select(args);};
 w.options.executeClaim=async args=>{if(atStart===undefined&&args.candidate)atStart=selects;return execute(args);};
 w.options.wait=async ms=>{if(atFirstWait===undefined)atFirstWait=selects;return wait(ms);};
 await drainOpenClaimPipeline({...w.options,preverifyIdleMs:0});
 // One select started c1; the scan that followed held six conflicting claims and no more.
 assert.equal(atFirstWait-atStart,6);
});

test('eight pre-verification holds end the scan without needs-docker',async()=>{
 const ids=Array.from({length:10},(_,i)=>'c'+(i+1));
 const w=preverifyWorld(ids.map(()=>({})),{docker:ids,pending:ids});
 let selects=0;
 const select=w.options.selectClaim;
 w.options.selectClaim=async args=>{selects++;return select(args);};
 const result=await drainOpenClaimPipeline({...w.options,preverifyIdleMs:0});
 assert.equal(result.stopReason,'preverify-pending');
 assert.equal(selects,8);
 assert.deepEqual(w.order(),[]);
});

test('an unreadable run list behaves like not pending in the pipeline',async()=>{
 const w=preverifyWorld([{},{}],{signed:{c1:5,c2:0},docker:['c1']});
 w.options.preverifyPending=async()=>null;
 const result=await drainOpenClaimPipeline(w.options);
 assert.equal(result.stopReason,'needs-docker');
 assert.deepEqual(w.order(),[],'c1 is first in the queue and nothing passes it');
 assert.equal(w.now(),0,'an unreadable list never idles');
});

test('idle: a claim whose artifact arrives while the pass idles is started in the same pass',async()=>{
 const w=preverifyWorld([{}],{docker:['c1'],pending:['c1']});
 let waits=0;
 const wait=w.options.wait;
 w.options.wait=async ms=>{await wait(ms);if(++waits===3)w.state.docker.delete('c1');};
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['start c1','merge c1']);
 assert.ok(waits>=3);
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(w.statuses(),{c1:'credited'});
});

test('idle: the allowance runs out and the pass ends preverify-pending, never idling longer than the allowance',async()=>{
 const w=preverifyWorld([{}],{docker:['c1'],pending:['c1']});
 const waited=[];
 const wait=w.options.wait;
 w.options.wait=async ms=>{waited.push(ms);return wait(ms);};
 const result=await drainOpenClaimPipeline({...w.options,preverifyIdleMs:5*MIN});
 assert.equal(result.stopReason,'preverify-pending');
 assert.deepEqual(w.order(),[]);
 assert.ok(waited.length>1,'it rescanned while idling');
 assert.ok(waited.every(ms=>ms>=250&&ms<=60_000));
 const total=waited.reduce((sum,ms)=>sum+ms,0);
 assert.ok(total<=5*MIN,`idled ${total}`);
 assert.ok(total>=5*MIN-250,`idled ${total}`);
});

test('idle: a zero allowance ends the pass at once without waiting',async()=>{
 const w=preverifyWorld([{}],{docker:['c1'],pending:['c1']});
 let waits=0;
 const wait=w.options.wait;
 w.options.wait=async ms=>{waits++;return wait(ms);};
 const result=await drainOpenClaimPipeline({...w.options,preverifyIdleMs:0});
 assert.equal(result.stopReason,'preverify-pending');
 assert.equal(waits,0);
 assert.equal(w.now(),0);
});

test('idle: the pass stops idling when the job budget no longer allows starting a claim',async()=>{
 const reserve=WINDOW+PIPELINE_START_ALLOWANCE_MS+PIPELINE_MAX_DEPTH*PIPELINE_MERGE_ALLOWANCE_MS;
 const w=preverifyWorld([{}],{docker:['c1'],pending:['c1']});
 const result=await drainOpenClaimPipeline({...w.options,budgetMs:reserve+3*MIN});
 assert.equal(result.stopReason,'time-budget');
 assert.deepEqual(w.order(),[]);
 assert.ok(w.now()>=3*MIN&&w.now()<PIPELINE_PREVERIFY_IDLE_MS,`stopped at ${w.now()/MIN} minutes`);
});

test('idle: nothing idles when no claim waits on pre-verification',async()=>{
 const w=preverifyWorld([{needsDocker:true}],{docker:['c1']});
 const result=await drainOpenClaimPipeline(w.options);
 assert.equal(result.stopReason,'needs-docker');
 assert.equal(w.now(),0);
 const empty=preverifyWorld([]);
 assert.equal((await drainOpenClaimPipeline(empty.options)).stopReason,'queue-empty');
 assert.equal(empty.now(),0);
});
