// Register waves in the rolling pipeline (drainOpenClaimPipeline): gathering prepared claims,
// composing a wave, and starting its members one per turn. A simulated track as in
// open-pipeline.test.mjs: the clock moves only through claim steps and waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PIPELINE_MERGE_ALLOWANCE_MS,PIPELINE_START_ALLOWANCE_MS,drainOpenClaimPipeline,pipelineClaimKeys} from '../github/open-batch-drain.mjs';

const MIN=60_000,WINDOW=300_000;
const deployment={protocolVersion:6,repository:'Owner/problem',chainId:61999,contract:'0x'+'9'.repeat(40),windowSeconds:300};
const problem={deployment,policy:{version:8}};
const scope={repository:deployment.repository,chainId:deployment.chainId,contract:deployment.contract};
const quiet={log(){},warn(){}};
const LIMITS={maxItems:12,maxRegisterBytes:262144};

function world(specs,{clock=0,inFlight=[]}={}){
 const claims=specs.map((spec,index)=>({commentId:100+index,id:spec.id??`c${index+1}`,author:index+1,reviewMs:2*MIN,mergeMs:MIN,
  prepareMs:MIN,bytes:1000,...spec}));
 const index=[],reports=new Map(),events=[],waves=new Map(),composed=[],calls=[],confirmWaves=new Map(),confirmComposed=[];
 let running=false,maxOpen=0,maxAhead=0;
 const iso=ms=>new Date(Date.UTC(2026,11,11)+ms).toISOString();
 const evidenceOf=c=>({github_author_id:c.author,artifact_path:`research/artifacts/${c.id}.json`,submission:{dependencies:[]}});
 function openWindow(c,deadlineMs){
  const entry=index.find(e=>e.id===c.id)??index[index.push({id:c.id,commentId:c.commentId,...scope})-1];
  Object.assign(entry,{status:'provisional',needsResume:true,updatedAt:iso(clock)});
  reports.set(c.id,{id:c.id,commentId:c.commentId,...scope,status:'provisional',record:{status:'provisional',deadline:Math.floor(deadlineMs/1000)},
   claim:{claim:{pr:c.commentId,submission_path:`research/submissions/${c.id}.json`}},attestation:{evidence:evidenceOf(c)}});
 }
 for(const [position,deadlineMs] of inFlight)openWindow(claims[position],deadlineMs);
 const open=()=>index.filter(e=>e.status==='provisional'&&e.needsResume).length;
 // Windows open plus members prepared or queued: what the depth limit bounds.
 const ahead=()=>open()+claims.filter(c=>(c.prepared||c.wave)&&!index.some(e=>e.id===c.id)&&!c.failed).length;
 const options={
  github:{},problem,intake:undefined,log:quiet,jobStartMs:clock,budgetMs:60*MIN,strictBranch:async()=>false,
  wave:3,batchLimits:LIMITS,
  now:()=>clock,
  wait:async ms=>{assert.ok(ms>0);clock+=ms;},
  readEvidence:async file=>{
   if(file==='index.json')return {entries:structuredClone(index)};
   return structuredClone(reports.get(file.slice('reports/'.length,-'.json'.length))??null);
  },
  selectClaim:async({excludeCommentIds})=>{
   const settled=c=>index.some(e=>e.id===c.id&&e.needsResume!==true);
   const next=claims.find(c=>!excludeCommentIds.has(c.commentId)&&!c.done&&!settled(c)&&!(clock<(c.arrivesAt??0)));
   return next?{commentId:next.commentId,id:next.id,claim:{pr:next.commentId,submission_path:`research/submissions/${next.id}.json`}}:null;
  },
  planBuild:async()=>({needs_lean:false}),
  claimKeys:async({selected})=>{
   const c=claims.find(item=>item.id===selected.id);
   return {...pipelineClaimKeys({id:c.id,claim:selected.claim,evidence:evidenceOf(c),authorId:c.author}),rejected:false};
  },
  composeWave:async members=>{
   assert.equal(running,false);
   const file=`reports/wave-register-${String(composed.length).padStart(16,'0')}.json`;
   composed.push(members.map(member=>member.id));
   for(const member of members){
    const c=claims.find(item=>item.id===member.id);
    assert.equal(member.evidenceJSON,'x'.repeat(c.bytes),'the exact prepared evidence reaches the wave');
    c.wave=file;
   }
   waves.set(file,{sent:false});
   events.push(['compose',members.map(member=>member.id).join('+'),clock]);
   return file;
  },
  composeConfirmWave:async members=>{
   assert.equal(running,false);
   const file=`reports/wave-confirm-${String(confirmComposed.length).padStart(16,'0')}.json`;
   confirmComposed.push(members.map(member=>member.id));
   for(const member of members){
    const c=claims.find(item=>item.id===member.id);
    assert.deepEqual({head:member.head,mergeCommit:member.mergeCommit,commentId:member.commentId},{head:'h-'+c.id,mergeCommit:'m-'+c.id,commentId:c.commentId});
    assert.equal(c.deferred,true,'only a deferred claim joins a confirm wave');
    c.confirmWave=file;
   }
   confirmWaves.set(file,{sent:false,members:members.map(member=>member.id)});
   events.push(['compose-confirm',members.map(member=>member.id).join('+'),clock]);
   return file;
  },
  executeClaim:async({commentId,candidate,prepareWave,deferConfirm})=>{
   assert.equal(running,false,'claim steps must never overlap');
   running=true;
   calls.push({commentId,prepareWave:prepareWave===true,...(deferConfirm!==undefined?{deferConfirm}:{})});
   try{
    const c=claims.find(item=>item.commentId===commentId),entry=index.find(e=>e.id===c.id);
    if(!entry){
     assert.ok(candidate,'a start carries its selected candidate');
     // A claim with a wave pointer is not prepared again: its pass is a normal start.
     if(prepareWave&&!c.wave&&!c.registered){
      events.push(['prepare',c.id,clock]);
      clock+=c.prepareMs;
      c.prepared=true;
      maxAhead=Math.max(maxAhead,ahead());
      return {id:c.id,commentId,status:'verifying',prepared:true,evidenceJSON:'x'.repeat(c.bytes)};
     }
     events.push(['start',c.id,clock,open()]);
     if(c.failStart){const error=c.failStart;delete c.failStart;throw error;}
     if(c.wave&&!waves.get(c.wave).sent){waves.get(c.wave).sent=true;events.push(['batch',c.wave,clock]);clock+=40_000;}
     c.registered=true;
     clock+=c.reviewMs;
     openWindow(c,clock+WINDOW);
     maxOpen=Math.max(maxOpen,open());
     maxAhead=Math.max(maxAhead,ahead());
     return {status:'provisional',windowDeferred:true};
    }
    const deadlineMs=reports.get(c.id).record.deadline*1000;
    assert.ok(clock>=deadlineMs+1500,'a merge pass only starts after the window closed');
    if(c.failMerge){const error=c.failMerge;delete c.failMerge;events.push(['merge-failed',c.id,clock]);throw error;}
    // The worker defers only a claim with no merge journal and no confirm wave pointer.
    if(deferConfirm===true&&!c.confirmWave){
     events.push(['merge-deferred',c.id,clock]);
     clock+=c.deferMs??30_000;
     c.deferred=true;
     return {id:c.id,commentId,status:'provisional',confirmDeferred:true,head:'h-'+c.id,mergeCommit:'m-'+c.id};
    }
    if(c.confirmWave&&!confirmWaves.get(c.confirmWave).sent){
     confirmWaves.get(c.confirmWave).sent=true;
     events.push(['confirm-batch',c.confirmWave,clock]);
     clock+=40_000;
    }
    events.push(['merge',c.id,clock]);
    clock+=c.mergeMs;
    Object.assign(entry,{status:'credited',needsResume:false,updatedAt:iso(clock)});
    reports.get(c.id).status='credited';
    return {status:'credited'};
   }finally{running=false;}
  },
 };
 return {claims,index,events,options,composed,calls,confirmComposed,now:()=>clock,
  confirmBatches:()=>events.filter(([kind])=>kind==='confirm-batch').length,maxOpen:()=>maxOpen,maxAhead:()=>maxAhead,
  order:()=>events.map(([kind,id])=>`${kind} ${id}`),batches:()=>events.filter(([kind])=>kind==='batch').length,
  statuses:()=>Object.fromEntries(index.map(e=>[e.id,e.status]))};
}

test('three independent claims with wave=3: one wave, one batch call, three start steps',async()=>{
 const w=world([{},{},{}]);
 const result=await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['prepare c1','prepare c2','prepare c3','compose c1+c2+c3',
  'start c1','batch reports/wave-register-0000000000000000.json','start c2','start c3','merge c1','merge c2','merge c3']);
 assert.deepEqual(w.composed,[['c1','c2','c3']]);
 assert.equal(w.batches(),1);
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited'});
 assert.equal(result.stopReason,'queue-empty');
 assert.deepEqual(result.outcomes.map(o=>`${o.kind} ${o.id} ${o.status}`),['prepare c1 prepared','prepare c2 prepared','prepare c3 prepared',
  'start c1 window-open','start c2 window-open','start c3 window-open','merge c1 completed','merge c2 completed','merge c3 completed']);
 assert.equal(new Set(result.processedIds).size,3);
});

test('claims of the same GitHub author never share a wave',async()=>{
 const w=world([{},{author:1},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.composed,[['c1','c3']]);
 // c2 waits until c1 is merged, then starts on its own.
 const at=label=>w.order().indexOf(label);
 assert.ok(at('merge c1')<at('prepare c2'));
 assert.ok(at('prepare c2')<at('start c2'));
 assert.deepEqual(w.statuses(),{c1:'credited',c3:'credited',c2:'credited'});
});

test('one startable claim makes no wave: it is prepared, then started with a single call',async()=>{
 const w=world([{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.order(),['prepare c1','start c1','merge c1']);
 assert.deepEqual(w.composed,[]);
 assert.equal(w.batches(),0);
});

test('with no batch methods on the contract the pipeline runs exactly as with waves off',async()=>{
 const run=async extra=>{
  const w=world([{},{},{},{author:1}]);
  const result=await drainOpenClaimPipeline({...w.options,...extra});
  return {order:w.order(),outcomes:result.outcomes,stopReason:result.stopReason,now:w.now(),calls:w.calls};
 };
 const off=await run({wave:0,batchLimits:null});
 const noMethods=await run({batchLimits:null});
 assert.deepEqual(noMethods,off);
 assert.ok(off.calls.every(call=>call.prepareWave===false),'no prepare step is asked for');
 assert.deepEqual(off.order.slice(0,3),['start c1','start c2','start c3']);
 // A wave of one, or a strict branch (one window), is off too.
 assert.deepEqual(await run({wave:1}),off);
 const strict=world([{},{}]);
 await drainOpenClaimPipeline({...strict.options,strictBranch:async()=>true});
 assert.deepEqual(strict.composed,[]);
});

test('a wave stops at the byte limit; the claim that would pass it waits for the next wave',async()=>{
 const w=world([{},{},{},{}]);
 await drainOpenClaimPipeline({...w.options,wave:4,batchLimits:{maxItems:12,maxRegisterBytes:2500}});
 assert.deepEqual(w.composed,[['c1','c2'],['c3','c4']]);
 assert.equal(w.batches(),2);
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited',c4:'credited'});
});

test('the contract item limit caps the wave size',async()=>{
 const w=world([{},{},{},{}]);
 await drainOpenClaimPipeline({...w.options,wave:4,batchLimits:{maxItems:2,maxRegisterBytes:262144}});
 assert.deepEqual(w.composed,[['c1','c2'],['c3','c4']]);
});

test('open windows and waiting members stay within max(3, min(12, 2 x wave))',async()=>{
 const w=world(Array.from({length:9},()=>({reviewMs:20_000})));
 await drainOpenClaimPipeline({...w.options,wave:2});
 assert.ok(w.maxAhead()<=4,`ahead ${w.maxAhead()}`);
 assert.ok(w.maxAhead()>3,'waves use more depth than the plain pipeline');
 assert.ok(w.composed.every(ids=>ids.length<=2));
 assert.ok(w.composed.length>=2);
 assert.equal(Object.values(w.statuses()).filter(status=>status==='credited').length,9);
});

test('the reserve before a start grows with the depth that waves allow',async()=>{
 // wave=3 gives depth 6: 5 + 4 + 6 x 2.5 = 24 minutes. With 23 minutes left nothing starts.
 const reserve=WINDOW+PIPELINE_START_ALLOWANCE_MS+6*PIPELINE_MERGE_ALLOWANCE_MS;
 assert.equal(reserve,24*MIN);
 const w=world([{},{}],{clock:0});
 const result=await drainOpenClaimPipeline({...w.options,budgetMs:reserve-MIN});
 assert.deepEqual(w.order(),[]);
 assert.equal(result.stopReason,'time-budget');
 const plain=world([{},{}]);
 await drainOpenClaimPipeline({...plain.options,wave:0,budgetMs:reserve-MIN});
 assert.ok(plain.order().length>0,'without waves the same budget still starts claims');
});

test('a window that comes due merges between the starts of a wave\'s members',async()=>{
 // c4 is in flight; its window closes while the wave's members are being started.
 const w=world([{reviewMs:3*MIN},{reviewMs:3*MIN},{reviewMs:3*MIN},{}],{inFlight:[[3,4*MIN]]});
 await drainOpenClaimPipeline(w.options);
 const order=w.order();
 assert.deepEqual(w.composed,[['c1','c2','c3']]);
 const at=label=>order.indexOf(label);
 assert.ok(at('start c1')<at('merge c4')&&at('merge c4')<at('start c3'),order.join(', '));
});

test('a job that stops with queued members loses nothing: a later job starts them by ordinary selection',async()=>{
 const network=Object.assign(Error('Studio unreachable'),{code:'RESEARCH_NETWORK'});
 const w=world([{failStart:network},{},{}]);
 const first=await drainOpenClaimPipeline(w.options);
 assert.equal(first.stopReason,'temporary-failure');
 assert.deepEqual(w.composed,[['c1','c2','c3']]);
 assert.equal(w.batches(),0,'the first member failed before sending');
 // The next job, with the switch off: the members keep their pointers and start normally.
 const second=await drainOpenClaimPipeline({...w.options,wave:0,batchLimits:null,jobStartMs:w.now()});
 assert.equal(second.stopReason,'queue-empty');
 assert.equal(w.batches(),1,'the first member of the next job sends the batch call');
 assert.deepEqual(w.composed.length,1,'nothing is composed again');
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited'});
});

test('every member counts once toward the claim limit; gathering ends at the limit and the wave still runs',async()=>{
 const w=world([{},{},{}]);
 const result=await drainOpenClaimPipeline({...w.options,maxClaims:2});
 assert.deepEqual(w.composed,[['c1','c2']]);
 assert.deepEqual(w.order(),['prepare c1','prepare c2','compose c1+c2','start c1','batch reports/wave-register-0000000000000000.json','start c2','merge c1','merge c2']);
 assert.equal(result.stopReason,'batch-limit');
 assert.equal(result.processedIds.length,2);
});

test('a claim that cannot join a wave runs as a normal start inside its prepare step',async()=>{
 const w=world([{registered:true},{},{}]);
 await drainOpenClaimPipeline(w.options);
 assert.deepEqual(w.composed,[['c2','c3']]);
 assert.equal(w.order()[0],'start c1');
});

test('a wave that cannot be composed lets each member start on its own',async()=>{
 const w=world([{},{}]);
 const warnings=[];
 await drainOpenClaimPipeline({...w.options,log:{log(){},warn:line=>warnings.push(line)},composeWave:async()=>{throw Error('GitHub 502');}});
 assert.match(warnings.join('\n'),/could not compose a wave of 2 claims/);
 assert.deepEqual(w.order(),['prepare c1','prepare c2','start c1','start c2','merge c1','merge c2']);
 assert.equal(w.batches(),0);
});

test('register waves: after an end reason the members of a composed wave still start; prepared claims without a wave do not',async()=>{
 const ending=after=>{let calls=0;return async()=>++calls>=after?'config-changed':null;};
 const long={longRun:true,endCheckMs:0,idleMs:0};
 // The reason comes after compose: every member is started, and their windows settled.
 const composed=world([{},{},{}]);
 const first=await drainOpenClaimPipeline({...composed.options,...long,endEarly:ending(5)});
 assert.deepEqual(composed.composed,[['c1','c2','c3']]);
 assert.deepEqual(composed.order().filter(label=>/^start/.test(label)),['start c1','start c2','start c3']);
 assert.equal(composed.batches(),1);
 assert.equal(first.stopReason,'config-changed');
 assert.deepEqual(composed.statuses(),{c1:'credited',c2:'credited',c3:'credited'});
 // The reason comes while a wave is gathered: the prepared claim is never composed or started.
 const gathering=world([{},{},{}]);
 await drainOpenClaimPipeline({...gathering.options,...long,endEarly:ending(2)});
 assert.deepEqual(gathering.order(),['prepare c1']);
 assert.deepEqual(gathering.composed,[]);
 // A lone prepared claim queued without a wave file is not started after the reason either.
 const lone=world([{},{author:1}]);
 await drainOpenClaimPipeline({...lone.options,...long,endEarly:ending(3)});
 assert.deepEqual(lone.order(),['prepare c1']);
});

// Confirm waves. Windows are put in flight directly so their closing times are exact; a
// window is due 1.5 s after its deadline.
const confirmOn={waveConfirm:true};

test('confirm waves: two windows due together make one compose, one batch call and two merge steps',async()=>{
 const w=world([{},{}],{inFlight:[[0,MIN],[1,MIN+30_000]]});
 const result=await drainOpenClaimPipeline({...w.options,...confirmOn});
 assert.deepEqual(w.order(),['merge-deferred c1','merge-deferred c2','compose-confirm c1+c2',
  'confirm-batch reports/wave-confirm-0000000000000000.json','merge c1','merge c2']);
 assert.equal(w.confirmBatches(),1);
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited'});
 assert.deepEqual(result.outcomes.map(o=>`${o.kind} ${o.id} ${o.status}`),
  ['merge c1 confirm-deferred','merge c2 confirm-deferred','merge c1 completed','merge c2 completed']);
 // Flush steps carry no deferral.
 assert.deepEqual(w.calls.map(call=>call.deferConfirm),[true,true,undefined,undefined]);
});

test('confirm waves: one window due and none soon runs today\'s merge step',async()=>{
 const w=world([{},{}],{inFlight:[[0,MIN],[1,MIN+3*MIN]]});
 await drainOpenClaimPipeline({...w.options,...confirmOn});
 assert.deepEqual(w.order(),['merge c1','merge c2']);
 assert.deepEqual(w.calls.map(call=>call.deferConfirm),[undefined,undefined]);
 assert.deepEqual(w.confirmComposed,[]);
});

test('confirm waves: with the switch off or no batch limits the steps are exactly today\'s',async()=>{
 const run=async extra=>{
  const w=world([{},{},{},{author:1}],{inFlight:[[0,MIN],[1,MIN+10_000],[2,MIN+20_000]]});
  const result=await drainOpenClaimPipeline({...w.options,...extra});
  return {order:w.order(),outcomes:result.outcomes,stopReason:result.stopReason,now:w.now(),calls:w.calls,confirm:w.confirmComposed};
 };
 const today=await run({});
 assert.ok(today.calls.every(call=>call.deferConfirm===undefined));
 assert.deepEqual(await run({waveConfirm:false}),today);
 assert.deepEqual(await run({waveConfirm:'1'}),today,'only the boolean true turns it on');
 const plain=await run({wave:0,batchLimits:null});
 assert.deepEqual(await run({...confirmOn,wave:0,batchLimits:null}),plain);
 assert.deepEqual(await run({...confirmOn,batchLimits:null}),plain);
});

test('confirm waves: the cap flushes a full wave; a later window goes on alone',async()=>{
 const w=world([{},{},{}],{inFlight:[[0,MIN],[1,MIN],[2,MIN]]});
 const lines=[];
 await drainOpenClaimPipeline({...w.options,...confirmOn,wave:2,log:{log:line=>lines.push(line),warn(){}}});
 assert.deepEqual(w.order(),['merge-deferred c1','merge-deferred c2','compose-confirm c1+c2',
  'confirm-batch reports/wave-confirm-0000000000000000.json','merge c1','merge c2','merge c3']);
 assert.match(lines.join('\n'),/gathered into reports\/wave-confirm-0000000000000000\.json \(the wave is full\)/);
});

test('confirm waves: the oldest waiting claim is flushed at the max wait',async()=>{
 // Each window closes within the gather time of the last, so only the max wait ends the wave.
 const w=world([{},{},{},{}],{inFlight:[[0,MIN],[1,2*MIN],[2,3*MIN],[3,4*MIN]]});
 const lines=[];
 await drainOpenClaimPipeline({...w.options,...confirmOn,wave:6,confirmMaxWaitMs:150_000,log:{log:line=>lines.push(line),warn(){}}});
 assert.deepEqual(w.confirmComposed,[['c1','c2','c3']]);
 assert.match(lines.join('\n'),/\(the oldest has waited the longest allowed\)/);
 const order=w.order();
 assert.ok(order.indexOf('merge c3')<order.indexOf('merge-deferred c4')||order.indexOf('merge c3')<order.indexOf('merge c4'));
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited',c4:'credited'});
});

test('confirm waves: a claim held back by a waiting merged claim flushes it at once',async()=>{
 // c3 (same author as c1) shows up after c1's confirm was deferred and is held on c1.
 const w=world([{},{},{author:1,arrivesAt:MIN+20_000}],{inFlight:[[0,MIN],[1,MIN+90_000]]});
 const lines=[];
 await drainOpenClaimPipeline({...w.options,...confirmOn,rescanMs:10_000,log:{log:line=>lines.push(line),warn(){}}});
 const order=w.order();
 assert.equal(order[0],'merge-deferred c1');
 assert.match(lines.join('\n'),/only claim 100 \(c1\) waits \(a held claim waits on one of them\)/);
 assert.ok(order.indexOf('merge c1')<order.indexOf('merge-deferred c2')||order.indexOf('merge c1')<order.indexOf('merge c2'),order.join(', '));
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited'});
});

test('confirm waves: a window a held claim waits on is never deferred',async()=>{
 // c3 is held on c1 from the first scan; c2's window closes right after c1's.
 const w=world([{},{},{author:1}],{inFlight:[[0,MIN],[1,MIN+10_000]]});
 await drainOpenClaimPipeline({...w.options,...confirmOn});
 assert.equal(w.order()[0],'merge c1');
 assert.equal(w.calls[0].deferConfirm,undefined);
});

test('confirm waves: an end reason flushes the waiting claims, and nothing is deferred after it',async()=>{
 const w=world([{},{},{}],{inFlight:[[0,MIN],[1,MIN+60_000],[2,MIN+90_000]]});
 const lines=[];
 let ended=false;
 const result=await drainOpenClaimPipeline({...w.options,...confirmOn,longRun:true,endCheckMs:0,idleMs:0,
  endEarly:async()=>ended||(ended=w.order().includes('merge-deferred c1'))?'config-changed':null,log:{log:line=>lines.push(line),warn(){}}});
 assert.deepEqual(w.order().slice(0,2),['merge-deferred c1','merge c1']);
 assert.match(lines.join('\n'),/only claim 100 \(c1\) waits \(the job is ending\)/);
 assert.ok(!w.order().includes('merge-deferred c2')&&!w.order().includes('merge-deferred c3'));
 assert.equal(result.stopReason,'config-changed');
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited'});
});

test('confirm waves: no deferral without the budget to flush; the job never ends with claims waiting',async()=>{
 // 6 minutes left at the first window: a deferral needs two merge passes (5 m) plus the wait.
 const short=world([{},{}],{inFlight:[[0,MIN],[1,MIN+90_000]]});
 await drainOpenClaimPipeline({...short.options,...confirmOn,budgetMs:7*MIN+1500});
 assert.equal(short.calls[0].deferConfirm,undefined);
 // A deferred claim is flushed while the budget still covers its merge pass, even with another window about to close.
 const tight=world([{},{mergeMs:90_000},{}],{inFlight:[[0,MIN],[1,2*MIN],[2,2*MIN+100_000]]});
 const lines=[];
 await drainOpenClaimPipeline({...tight.options,...confirmOn,budgetMs:7*MIN+1500,log:{log:line=>lines.push(line),warn(){}}});
 assert.deepEqual(tight.order(),['merge-deferred c1','merge c2','merge c1','merge c3']);
 assert.match(lines.join('\n'),/only claim 100 \(c1\) waits \(the job budget is running out\)/);
 // Whatever ends the loop, a deferred claim is confirmed before it ends.
 for(const spacing of [0,30_000,60_000,119_000]){
  const w=world([{},{},{}],{inFlight:[[0,MIN],[1,MIN+spacing],[2,MIN+2*spacing]]});
  await drainOpenClaimPipeline({...w.options,...confirmOn});
  assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited',c3:'credited'},String(spacing));
 }
});

test('confirm waves: a wave that cannot be composed lets each member confirm on its own',async()=>{
 const w=world([{},{}],{inFlight:[[0,MIN],[1,MIN]]});
 const warnings=[];
 await drainOpenClaimPipeline({...w.options,...confirmOn,log:{log(){},warn:line=>warnings.push(line)},composeConfirmWave:async()=>{throw Error('GitHub 502');}});
 assert.match(warnings.join('\n'),/could not compose a wave of 2 claims; each confirms on its own/);
 assert.deepEqual(w.order(),['merge-deferred c1','merge-deferred c2','merge c1','merge c2']);
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited'});
});

test('confirm waves: a long job never takes a waiting merged claim as due again',async()=>{
 // A long job retries a window that stayed provisional after mergeRetryMs; a deferred one is not retried.
 const w=world([{},{}],{inFlight:[[0,MIN],[1,MIN+100_000]]});
 await drainOpenClaimPipeline({...w.options,...confirmOn,longRun:true,idleMs:0,mergeRetryMs:10_000});
 assert.deepEqual(w.order(),['merge-deferred c1','merge-deferred c2','compose-confirm c1+c2',
  'confirm-batch reports/wave-confirm-0000000000000000.json','merge c1','merge c2']);
});

test('confirm waves: a temporary failure ends the job at once; waiting claims are left for the next job, not batched into the outage',async()=>{
 const network=Object.assign(Error('Studio unreachable'),{code:'RESEARCH_NETWORK'});
 const w=world([{},{failMerge:network}],{inFlight:[[0,MIN],[1,MIN+30_000]]});
 const first=await drainOpenClaimPipeline({...w.options,...confirmOn});
 assert.equal(first.stopReason,'temporary-failure');
 assert.deepEqual(w.order(),['merge-deferred c1','merge-failed c2']);
 assert.deepEqual(w.confirmComposed,[],'no confirm wave is composed after the failure');
 assert.equal(w.confirmBatches(),0);
 assert.deepEqual(w.statuses(),{c1:'provisional',c2:'provisional'},'both stay in flight for the next job');
 // The next job resumes both: they are due together again and confirmed by one batch call.
 const second=await drainOpenClaimPipeline({...w.options,...confirmOn,jobStartMs:w.now()});
 assert.equal(second.stopReason,'queue-empty');
 assert.deepEqual(w.statuses(),{c1:'credited',c2:'credited'});
});
