import test from 'node:test';
import assert from 'node:assert/strict';
import {CONTINUOUS_JURY_LEDGER_HASH,FAST_JURY_LEDGER_HASH,reviewedLedgerBytes,sha256} from '../src/open-research.mjs';
import {runContinuousCanary} from '../github/jury-coordinator.mjs';
import {canaryDeployment,inspectRoster} from '../github/jury-canary.mjs';
import {juryResources} from '../github/jury-resources.mjs';
import {config,fixture as journal} from './jury-store-fixture.mjs';
import {fixture} from './jury-outbox-fixture.mjs';

function runFixture(ids='abcdefghijkl'){
 const f=fixture(ids),db=journal(),maxClaims=ids.length;
 const {claims,reports,options,hooks}=f;
 const cfg={...config,continuous:true,maxClaims,pool:null};
 const state={enabled:true};
 const armed=[],checked=[],released=[];
 const cutover=()=>{
  const records=[...f.rows.values()].map(r=>r.record);
  return {enabled:state.enabled,records:500+records.length,indexed_records:500,
   credits:190+records.filter(r=>r.status==='credited').length,indexed_credits:190,
   pending:records.filter(r=>!['credited','rejected','expired'].includes(r.status)).length};
 };
 const run=async(extra={})=>{
  const store=await db.open({pool:null,continuous:true,maxClaims});
  const clients=juryResources(options.clients,cfg.ledger);
  const queue={
   take:async({ahead,limit})=>structuredClone(claims.slice(ahead.length,ahead.length+limit)),
   stop:()=>{state.stopped=true;}
  };
  return runContinuousCanary({config:cfg,store,clients,queue,current:async()=>assert.ok(db.hooks.locked),
   view:(a,m,...args)=>m==='jury_cutover'?cutover():options.view(a,m,...args),
   arm:async(entry,pin)=>{
    const {id,evidenceJSON}=entry;
    assert.equal(reports.has(id),false);
    armed.push(id);
    reports.set(id,{id,juryCanary:pin,evidenceJSON,transactions:{}});
    await hooks.afterArm?.(entry);
   },
   checkEntry:async(entry,report,pin)=>{
    assert.equal(report.juryCanary,pin);
    assert.equal(report.evidenceJSON,entry.evidenceJSON);
    checked.push(entry.id);
    await hooks.check?.(entry);
   },
   disarm:async(entry,pin)=>{
    const r=reports.get(entry.id);
    if(!r?.juryCanary)return;
    assert.equal(r.juryCanary,pin);
    delete r.juryCanary;
    released.push(entry.id);
    await hooks.afterDisarm?.(entry);
   },
   readReport:options.readReport,finish:options.finish,verifyIndex:options.verifyIndex,...extra});
 };
 return {...f,db,state,run,armed,checked,released,cutover};
}

test('continuous deployment requires a reviewed source, depth and bounded manifest',async()=>{
 const ledger='0x10092e065ea4cdbc29be45fc832e987b12192899',repository='MuncleUscles/verified-ethereum';
 const {juries,verifier,executor,protocolSha,policy}=config;
 const deployment={contract:ledger,branch:'research',protocolVersion:6,chainId:61999,codeHash:CONTINUOUS_JURY_LEDGER_HASH,
  repository,protocolCommit:protocolSha,policyHash:policy,verifier,executor,upgrader:'0x'+'9'.repeat(40)};
 assert.equal(sha256(reviewedLedgerBytes(deployment,process.cwd())),CONTINUOUS_JURY_LEDGER_HASH);
 const problem={deployment,policyHash:policy,descriptor:{protocol:{commit:protocolSha}}};
 const manifest={version:2,depth:2,maxClaims:12,ledger,pool:null,juries,policy,protocolSha};
 const cfg=canaryDeployment(problem,manifest);
 assert.equal(cfg.maxClaims,12);
 for(const changes of [{depth:3},{maxClaims:33},{maxClaims:1},{version:1},{claims:['x']}]){
  assert.throws(()=>canaryDeployment(problem,{...manifest,...changes}));
 }
 assert.throws(()=>canaryDeployment({...problem,deployment:{...deployment,codeHash:FAST_JURY_LEDGER_HASH}},manifest));
 const capacity={depth:2,pendingLimit:32,active:Object.fromEntries(juries.map(j=>[j,[]]))};
 const methods={jury_config:{juries},jury_capacity:capacity,jury_serial_holds:{held:{},blocked:''},
  binding:{ledger,executor},jury_cutover:{enabled:true,configured:true,pending:8}};
 const inspect=()=>inspectRoster({config:cfg,ledgerHash:deployment.codeHash,
  view:async(_,method)=>methods[method],code:async a=>a===ledger?deployment.codeHash:
    '1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4'});
 assert.equal((await inspect()).pending,8);
 capacity.depth=3;
 await assert.rejects(inspect(),/capacity/);
});

test('refill, import, credit, reject and replay twelve claims through the locked coordinator',async()=>{
 const f=runFixture();
 f.hooks.reject='b';
 const first=await f.run();
 assert.equal(first.unresolved,0);
 assert.equal(first.count,12);
 assert.deepEqual(first.counts.closed,{credited:11,rejected:1,expired:0});
 assert.equal(first.counts.newDecisions,12);
 assert.deepEqual(first.completed.sort(),[...'abcdefghijkl']);
 assert.deepEqual(f.cutover(),{enabled:true,records:512,indexed_records:500,credits:201,indexed_credits:190,pending:0});
 assert.deepEqual(f.armed,f.checked);
 assert.equal(f.state.stopped,true);
 const sent=f.calls.length,edits=f.db.writes.length;
 const second=await f.run();
 assert.equal(second.pending,0);
 assert.deepEqual(second.counts.closed,first.counts.closed);
 assert.equal(second.counts.newDecisions,0);
 assert.deepEqual(second.counts.recoveredThisRun,{credited:0,rejected:0,expired:0});
 assert.equal(f.calls.length,sent);
 assert.equal(f.db.writes.length,edits);
 assert.equal(f.finishes.length,12);
 await assert.rejects(f.db.open(),/deployment changed/);
});

test('a changed head before registration cannot bypass admission or leave an unsigned client stuck on restart',async()=>{
 const f=runFixture('abc');
 f.hooks.check=()=>{throw Error('head moved');};
 await assert.rejects(f.run(),/head moved/);
 assert.equal(f.calls.length,0);
 delete f.hooks.check;
 assert.equal((await f.run()).completed.length,3);
 assert.deepEqual(f.armed,[...'abc']);
 assert.equal(f.calls.filter(c=>c.method==='register_and_assign').length,1);
});

test('cold pause fences a partially armed group durably before disarming, including on restart',async()=>{
 const f=runFixture('abcd');
 f.hooks.afterArm=entry=>{if(entry.id==='b')throw Error('interrupted arm');};
 await assert.rejects(f.run(),/interrupted arm/);
 f.state.enabled=false;
 f.hooks.afterDisarm=()=>{throw Error('interrupted release');};
 await assert.rejects(f.run(),/interrupted release/);
 delete f.hooks.afterDisarm;
 assert.deepEqual((await f.run()).retired,[...'abcd']);
 assert.deepEqual(f.released,[...'ab']);
 f.state.enabled=true;
 await assert.rejects(f.run(),/Pause and drain/);
 assert.equal(f.calls.length,0);
});

test('a deferred impact or appeal stays out of completed totals and resumes with no repeat judge',async()=>{
 const f=runFixture('abc');
 f.hooks.finish=entry=>entry.id==='b'?{id:'b',complete:false,due:Date.now()+120000}:undefined;
 const first=await f.run();
 assert.equal(first.pending,1);
 assert.equal(first.counts.newDecisions,2);
 assert.deepEqual(first.completed.sort(),['a','c']);
 delete f.hooks.finish;
 const sent=f.calls.length;
 const next=await f.run();
 assert.equal(next.completed.length,3);
 assert.equal(next.counts.newDecisions,1);
 assert.equal(f.calls.length,sent);
});

test('a busy response during selection releases leases and retries only after cooling off',async()=>{
 const f=runFixture('ab'),delays=[],released=[];
 let busy=false,attempt=0;
 const clients={...juryResources(f.options.clients,config.ledger),
  admissionOpen:()=>!busy,pressure:()=>({remainingMs:busy?2000:0,fenced:false})};
 const queue={stop(){},take:()=>{
  assert.equal(busy,false);
  busy=++attempt===1;
  return f.claims;
 },release:ids=>released.push(...ids)};
 const result=await f.run({clients,queue,wait:ms=>{
  assert.equal(f.calls.length,0);
  assert.deepEqual(released,['a','b']);
  busy=false;
  delays.push(ms);
 }});
 assert.deepEqual(delays,[2000]);
 assert.equal(result.counts.newDecisions,2);
 assert.equal(attempt,2);
});

test('idle retries are finite and never skip an empty or fenced prefix',async()=>{
 const f=runFixture('ab'),delays=[];
 const queue={stop(){},take:()=>[],rescanDelay:()=>60000};
 const result=await f.run({queue,wait:ms=>delays.push(ms)});
 assert.equal(result.count,0);
 assert.deepEqual(delays,[60000,60000]);
 assert.equal(f.calls.length,0);
});

test('staggered challenge windows drain beyond four wakeups within the workflow budget',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1_900_000_000_000});
 const f=runFixture('abcdef'),start=Date.now(),delays=[];
 f.hooks.finish=({id})=>{
  const due=start+10000*(id.charCodeAt(0)-96);
  if(due>Date.now())return {id,complete:false,due};
 };
 const result=await f.run({wait:ms=>{delays.push(ms);t.mock.timers.tick(ms);}});
 assert.deepEqual(delays,Array(6).fill(10000));
 assert.equal(result.counts.newDecisions,6);
 assert.equal(result.pending,0);
});

test('a finalized vote without agreement stays pinned through recovery and does not block a sibling',async()=>{
 const f=runFixture('ab');
 const client=f.options.clients.executor;
 const original=client.getTransaction;
 client.getTransaction=async args=>{
  const tx=f.calls.find(t=>t.hash===args.hash);
  const receipt=await original(args);
  if(tx.method==='judge'&&tx.args[0]==='a'){
   f.rows.get('a').result={};
   Object.assign(receipt,{result:7,result_name:'MAJORITY_DISAGREE'});
  }
  return receipt;
 };
 for(let attempt=0;attempt<2;attempt++){
  const result=await f.run();
  assert.equal(result.unresolved,1);
  assert.equal(result.held[0].id,'a');
  assert.ok(result.held[0].reason);
  assert.deepEqual(result.completed,['b']);
  assert.equal(f.calls.filter(t=>t.method==='judge'&&t.args[0]==='a').length,1);
  assert.deepEqual(f.imports(),['b']);
 }
});
