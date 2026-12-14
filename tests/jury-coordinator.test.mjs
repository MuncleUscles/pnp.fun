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

// Model an atomic rollback. The harness must never install even the first
// witness from this group, and the reader can disagree with the signer.
function failedTail(ids='abcd'){
 const f=runFixture(ids);
 const signer=f.options.clients.verifier,original=signer.getTransaction;
 const first=ids[Math.floor((ids.length-1)/4)*4];
 signer.getTransaction=async ({hash})=>{
  const tx=f.calls.find(t=>t.hash===hash);
  if(tx.method!=='register_and_assign'||JSON.parse(tx.args[0][0]).id!==first)return original({hash});
  tx.final=true;
  return {hash,from_address:config.verifier,to_address:config.ledger,statusName:'FINALIZED',result:1,
   result_name:'MAJORITY_AGREE',leader_only:false,txExecutionResult:2,txExecutionResultName:'FINISHED_WITH_ERROR',
   lifecycle:{state:'finalized',outcome:'accepted'},data:{calldata:{raw:[...tx.bytes]}},
   consensus_data:{leader_receipt:[{execution_result:'ERROR',result:{status:'rollback'}}],
    validators:[{mode:'validator',vote:'agree',execution_result:'ERROR'}]}};
 };
 return f;
}

test('only a paused drained rollback retires the exact failed tail, with restart after partial disarm',async()=>{
 const f=failedTail('abcdef');
 await assert.rejects(f.run(),/Finalized execution failed/);
 assert.deepEqual([...f.rows.keys()],[...'abcd']);
 const failed=f.calls.find(t=>t.method==='register_and_assign'&&t.args[0].length===2);
 const sent=f.calls.length;
 await assert.rejects(f.run(),/Finalized execution failed/);
 assert.deepEqual(f.released,[]);
 f.state.enabled=false;
 f.hooks.afterDisarm=()=>{throw Error('interrupted disarm');};
 await assert.rejects(f.run(),/interrupted disarm/);
 const marker=f.db.writes.at(-1).doc.value;
 assert.equal(marker.failedRegistration.hash,failed.hash);
 assert.equal(marker.failedRegistration.receipt.method,'register_and_assign');
 assert.deepEqual(f.released,['e']);
 delete f.hooks.afterDisarm;
 f.hooks.receipt=r=>{r.consensus_data.validators=[];};
 await assert.rejects(f.run(),/Unverified atomic/);
 assert.deepEqual(f.released,['e']);
 delete f.hooks.receipt;
 assert.deepEqual((await f.run()).retired,['e','f']);
 assert.deepEqual((await f.run()).retired,['e','f']);
 assert.deepEqual(f.released,['e','f']);
 assert.equal(f.calls.length,sent);
 assert.equal(f.finishes.length,4);
 assert.equal(f.db.writes.at(-1).doc.value,marker);
 f.state.enabled=true;
 await assert.rejects(f.run(),/Pause and drain/);
});

test('a saved failure cannot retire without the exact independent finalized rollback',async()=>{
 const f=failedTail();
 await assert.rejects(f.run(),/Finalized execution failed/);
 f.state.enabled=false;
 for(const change of [
  r=>{r.statusName='ACCEPTED';},r=>{r.from_address=config.executor;},
  r=>{r.chainId=1;},r=>{r.hash='0x'+'b'.repeat(64);},r=>{r.result_name='MAJORITY_DISAGREE';},
  r=>{r.data.calldata.raw.push(0);},r=>{r.consensus_data.validators[0].vote='disagree';},
  r=>{r.consensus_data.leader_receipt[0].execution_result='SUCCESS';},
 ]){
  f.hooks.receipt=change;
  await assert.rejects(f.run());
  assert.deepEqual(f.released,[]);
  assert.equal(f.db.writes.some(w=>w.doc.key.endsWith(':retired:v1')),false);
 }
 delete f.hooks.receipt;
 assert.deepEqual((await f.run()).retired,[...'abcd']);
 assert.equal(f.calls.length,1);
});

test('check every slot and the entire failed group before retiring or disarming its first report',async()=>{
 const f=failedTail();
 await assert.rejects(f.run(),/Finalized execution failed/);
 f.state.enabled=false;
 const view=f.options.view;
 for(const changed of ['jury_enrolled','jury_assignment','jury_capacity','jury_cutover']){
  f.options.view=async (a,m,...args)=>{
   if(changed===m&&args[0]==='d')return m==='jury_enrolled'?true:{status:'assigned'};
   const response=await view(a,m,...args);
   if(changed===m&&m==='jury_capacity')response.active[config.juries[0]].push('d');
   return response;
  };
  await assert.rejects(f.run(changed==='jury_cutover'?{view:(a,m,...args)=>m==='jury_cutover'?
   {...f.cutover(),pending:1}:view(a,m,...args)}:{}));
  assert.deepEqual(f.released,[]);
  assert.equal(f.db.writes.some(w=>w.doc.key.endsWith(':retired:v1')),false);
 }
 assert.equal(f.calls.length,1);
});

test('a credited sibling with an outstanding reserve blocks failed admission retirement',async()=>{
 const f=failedTail('abcde');
 f.hooks.finish=({id})=>id==='a'?{id,complete:false,due:Date.now()+100000}:undefined;
 await assert.rejects(f.run(),/Finalized execution failed/);
 Object.assign(f.rows.get('a').record,{status:'credited',reserve_settled:false});
 f.state.enabled=false;
 assert.equal(f.cutover().pending,0);
 await assert.rejects(f.run(),/Finalized execution failed/);
 assert.equal(f.db.writes.some(w=>w.doc.key.endsWith(':retired:v1')),false);
 assert.deepEqual(f.released,[]);
});

test('a completed outbox cannot override a changed native reserve or erase a signed rollback',async()=>{
 const f=failedTail('abcde');
 await assert.rejects(f.run(),/Finalized execution failed/);
 f.state.enabled=false;
 f.rows.get('a').record.reserve_settled=false;
 await assert.rejects(f.run(),/Unsettled jury claim/);
 assert.deepEqual(f.released,[]);
 const store=await f.db.open({pool:null,continuous:true,maxClaims:5});
 const key=config.ledger+':cycle:register:4';
 const registration=await store.load(key);
 delete registration.transactions.operation.failedReceipt;
 await assert.rejects(store.save(key,registration),/Changed finalized atomic failure/);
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
 const f=runFixture('ab'),delays=[],released=[],refills=[];
 let busy=false,attempt=0;
 const clients={...juryResources(f.options.clients,config.ledger),
  admissionOpen:()=>!busy,pressure:()=>({remainingMs:busy?2000:0,fenced:false})};
 const queue={stop(){},take:()=>{
  assert.equal(busy,false);
  busy=++attempt===1;
  return f.claims;
 },release:ids=>released.push(...ids)};
 const result=await f.run({clients,queue,observeRefill:e=>refills.push(e),wait:ms=>{
  assert.equal(f.calls.length,0);
  assert.deepEqual(released,['a','b']);
  busy=false;
  delays.push(ms);
 }});
 assert.deepEqual(delays,[2000]);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(refills.map(e=>[e.taken,e.hold]),[[0,'studio-pressure'],[2,undefined]]);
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
 let firstHash;
 client.getTransaction=async args=>{
  const tx=f.calls.find(t=>t.hash===args.hash);
  const receipt=await original(args);
  if(tx.method==='judge'&&tx.args[0]==='a'&&(!firstHash||firstHash===args.hash)){
   if(!firstHash)f.rows.get('a').result={};
   firstHash=args.hash;
   Object.assign(receipt,{result:2,result_name:'MAJORITY_DISAGREE',
    lifecycle:{state:'finalized',outcome:'undetermined'}});
  }
  return receipt;
 };
 for(let attempt=0;attempt<2;attempt++){
  const result=await f.run({authorizeJuryRetry:async()=>false});
  assert.equal(result.unresolved,1);
  assert.equal(result.held[0].id,'a');
  assert.ok(result.held[0].reason);
  assert.deepEqual(result.completed,['b']);
  assert.equal(f.calls.filter(t=>t.method==='judge'&&t.args[0]==='a').length,1);
  assert.deepEqual(f.imports(),['b']);
 }
 let checked=0;
 const authorizeJuryRetry=async({id,jury,hash,evidenceJSON},entry)=>{
  checked++;
  assert.equal(id,'a');
  assert.equal(hash,firstHash);
  assert.equal(jury,f.rows.get(id).assignment.jury);
  assert.equal(entry.evidenceJSON,evidenceJSON);
  return true;
 };
 f.hooks.check=()=>{throw Error('moved head');};
 const stale=await f.run({authorizeJuryRetry});
 assert.equal(stale.unresolved,1);
 assert.match(stale.held[0].reason,/moved head/);
 assert.deepEqual(f.imports(),['b']);
 delete f.hooks.check;
 const funded=await f.run({authorizeJuryRetry});
 assert.deepEqual(funded.held,[]);
 assert.equal(funded.counts.newDecisions,1);
 assert.deepEqual(f.imports(),['b','a']);
 assert.equal((await f.run({authorizeJuryRetry})).counts.newDecisions,0);
 assert.equal(checked,2);
 assert.equal(f.calls.filter(t=>t.method==='judge'&&t.args[0]==='a').length,2);
 assert.equal(f.calls.filter(t=>t.method==='register_and_assign').length,1);
});
