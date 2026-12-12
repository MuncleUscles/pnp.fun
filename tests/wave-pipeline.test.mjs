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
 const index=[],reports=new Map(),events=[],waves=new Map(),composed=[],calls=[];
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
   const next=claims.find(c=>!excludeCommentIds.has(c.commentId)&&!c.done&&!settled(c));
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
  executeClaim:async({commentId,candidate,prepareWave})=>{
   assert.equal(running,false,'claim steps must never overlap');
   running=true;
   calls.push({commentId,prepareWave:prepareWave===true});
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
    events.push(['merge',c.id,clock]);
    clock+=c.mergeMs;
    Object.assign(entry,{status:'credited',needsResume:false,updatedAt:iso(clock)});
    reports.get(c.id).status='credited';
    return {status:'credited'};
   }finally{running=false;}
  },
 };
 return {claims,index,events,options,composed,calls,now:()=>clock,maxOpen:()=>maxOpen,maxAhead:()=>maxAhead,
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
