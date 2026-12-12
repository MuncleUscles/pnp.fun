// Register waves (github/wave.mjs): the wave file, the pointers, and the routing of a
// member's register stage, on a scripted Studio and an in-memory evidence branch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {abi} from 'genlayer-js';
import {composeRegisterWave,composeWave,openWaveSize,releaseWaveInternalHold,routeWaveRegister,validateWave,waveFileName,writeWavePointer} from '../github/wave.mjs';
import {batchItemHash,compactBatchReceipt} from '../github/batch-ledger.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {temporaryResearchFailure} from '../github/research-recovery.mjs';
import {digest} from '../src/security.mjs';

const deployment={contract:'0x'+'9'.repeat(40),chainId:61999,repository:'Owner/problem'};
const VERIFIER='0x'+'a'.repeat(40);
const BATCH='0x'+'5'.repeat(64);
const ids=['pr-1-aaaaaaaaaaaa-111111111111','pr-2-bbbbbbbbbbbb-222222222222','pr-3-cccccccccccc-333333333333'];
const evidenceOf=id=>JSON.stringify({id,claim:'fixture '+id});
const members=ids.map((id,index)=>({id,commentId:100+index,evidenceJSON:evidenceOf(id)}));

// The evidence branch: reports and wave files, with every write logged in order.
function branch(){
 const files=new Map(),writes=[];
 for(const member of members)files.set(`reports/${member.id}.json`,{id:member.id,commentId:member.commentId,
  evidenceJSON:member.evidenceJSON,transactions:{},status:'verifying',updatedAt:'2026-12-12T00:00:00.000Z'});
 return {files,writes,
  getFile:async file=>files.has(file)?{sha:'1'.repeat(40),data:structuredClone(files.get(file))}:null,
  putFile:async(file,data)=>{writes.push(file);files.set(file,structuredClone(data));}};
}

// Studio: one batch transaction. outcome: 'registered' (every item), a map id -> failure entry,
// or 'none' (nothing applied, nothing held). status: FINALIZED, failed (whole call), UNDETERMINED, PENDING.
function studio(){
 const state={writes:[],status:'FINALIZED',applied:new Set(),failures:new Map(),internal:new Set(),call:null};
 const receipt=()=>{
  const failed=state.status==='failed';
  return {hash:BATCH,from_address:VERIFIER,to_address:deployment.contract,statusName:failed?'FINALIZED':state.status,result:6,result_name:'MAJORITY_AGREE',
   leader_only:false,data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method:state.call.method,args:state.call.args}))]}},
   consensus_data:{leader_receipt:[failed?{execution_result:'ERROR',result:{status:'rollback',payload:'batch evidence exceeds 262144 bytes'}}:{execution_result:'SUCCESS'}],validators:[]},
   big:'x'.repeat(10_000)};
 };
 const client={account:{address:VERIFIER},readOperatorHistory:async()=>[],
  getTransaction:async({hash})=>{assert.equal(hash,BATCH);return receipt();},
  writeContract:async call=>{state.writes.push(call.functionName);state.call={method:call.functionName,args:call.args};return BATCH;}};
 const native=async(method,args)=>{
  if(method==='get_batch_records'){
   const [id]=args[0];
   const finished=state.call&&state.status==='FINALIZED';
   return [{id,record:finished&&state.applied.has(id)?{digest:digest(evidenceOf(id))}:null,failures:{}}];
  }
  if(method==='get_batch_failure'){
   const id=ids.find(item=>'sha256:'+batchItemHash('register',evidenceOf(item))===args[1]);
   const reason=state.failures.get(id);
   return reason?{method:'register',lookup:args[1],input_hash:args[1].slice(7),error:reason,internal:state.internal.has(id),at:1}:{};
  }
  assert.fail(method);
 };
 return {state,client,native};
}

async function composed(world=branch()){
 const file=await composeRegisterWave({getFile:world.getFile,putFile:world.putFile,deployment,members,now:()=>Date.parse('2026-12-12T01:00:00Z')});
 return {...world,file};
}

function route(world,s,id,extra={}){
 const reportPath=`reports/${id}.json`,report=structuredClone(world.files.get(reportPath));
 return {report,run:()=>routeWaveRegister({report,id,evidenceJSON:report.evidenceJSON,deployment,getFile:world.getFile,putFile:world.putFile,
  save:async()=>world.putFile(reportPath,report),native:s.native,client:s.client,sender:VERIFIER,log:{log(){}},...extra})};
}

test('the switch: 2..12 is a wave size, anything else is off',()=>{
 for(const [value,size] of [['2',2],['12',12],[' 5 ',5]])assert.equal(openWaveSize({OPEN_WORKER_WAVE:value}),size);
 for(const value of [undefined,'','0','1','13','02','3.0','x','-3'])assert.equal(openWaveSize({OPEN_WORKER_WAVE:value}),0,String(value));
});

test('a wave file is named by what it sends: same set, same file; another order or deployment, another file',()=>{
 const items=members.map(m=>({id:m.id,sha256:batchItemHash('register',m.evidenceJSON)}));
 const file=waveFileName({kind:'register',deployment,items});
 assert.match(file,/^reports\/wave-register-[0-9a-f]{16}\.json$/);
 assert.equal(waveFileName({kind:'register',deployment,items:structuredClone(items)}),file);
 assert.notEqual(waveFileName({kind:'register',deployment,items:[...items].reverse()}),file);
 assert.notEqual(waveFileName({kind:'register',deployment:{...deployment,chainId:1},items}),file);
 const a=composeWave({deployment,members:members.map(m=>({...m,input:m.evidenceJSON})),now:()=>1});
 const b=composeWave({deployment,members:members.map(m=>({...m,input:m.evidenceJSON})),now:()=>2e12});
 assert.equal(a.file,file);assert.equal(b.file,file,'creation time is not part of the name');
 assert.deepEqual(a.wave.call,{method:'register_batch',args:[members.map(m=>m.evidenceJSON)]});
 assert.throws(()=>composeWave({deployment,members:[{...members[0],input:members[0].evidenceJSON}]}),/at least two/);
 assert.throws(()=>composeWave({deployment,members:[members[0],members[0]].map(m=>({...m,input:m.evidenceJSON}))}),/each claim once/);
});

test('validateWave refuses a wave that is not exactly what its name and deployment say',()=>{
 const {file,wave}=composeWave({deployment,members:members.map(m=>({...m,input:m.evidenceJSON}))});
 assert.equal(validateWave(structuredClone(wave),{file,kind:'register',deployment}).kind,'register');
 const bad=(change,pattern,options={})=>{const copy=structuredClone(wave);change(copy);
  assert.throws(()=>validateWave(copy,{file,kind:'register',deployment,...options}),pattern);};
 bad(w=>{w.call.args[0][1]=evidenceOf('pr-9-dddddddddddd-999999999999');},/item 1 hash/);
 bad(w=>{w.call.method='register';},/call/);
 bad(w=>{w.items[0].sha256='0'.repeat(64);},/item 0 hash/);
 bad(w=>{w.items[0].id=ids[1];},/item 0 id/);
 bad(w=>{w.contract='0x'+'8'.repeat(40);},/deployment/);
 bad(w=>{w.items.pop();w.call.args[0].pop();},/file name does not match/);
 bad(()=>{},/file name/,{file:'reports/wave-register-0000000000000000.json'});
 bad(()=>{},/file name/,{file:'reports/other.json'});
 bad(w=>{w.void='yes';},/void mark/);
});

test('compose writes the wave file, then every pointer, then the seal',async()=>{
 const world=await composed();
 const pointers=ids.map(id=>`reports/${id}.json`);
 assert.deepEqual(world.writes,[world.file,...pointers,world.file]);
 const wave=world.files.get(world.file);
 assert.ok(wave.sealedAt);
 assert.deepEqual(wave.transactions,{});
 ids.forEach((id,index)=>{
  const report=world.files.get(`reports/${id}.json`);
  assert.deepEqual(report.wave,{register:{file:world.file,index}});
  assert.deepEqual(report.transactions,{register:{wave:{file:world.file,index}}});
  assert.equal(report.updatedAt,'2026-12-12T00:00:00.000Z','the index entry stays exact');
 });
 // A compose that stopped half way runs again: same file, nothing rewritten but the seal it lacked.
 const again=branch();
 for(const [file,data] of world.files)again.files.set(file,structuredClone(data));
 delete again.files.get(world.file).sealedAt;
 const file=await composeRegisterWave({getFile:again.getFile,putFile:again.putFile,deployment,members});
 assert.equal(file,world.file);
 assert.deepEqual(again.writes,[world.file]);
 // A void wave is never used again.
 again.files.get(world.file).void={at:'x',reason:'test'};
 await assert.rejects(composeRegisterWave({getFile:again.getFile,putFile:again.putFile,deployment,members}),/void/);
});

test('a pointer is refused for a report that already registers or points elsewhere',async()=>{
 const world=branch();
 const path=`reports/${ids[0]}.json`;
 world.files.get(path).transactions.register={hash:'0x'+'1'.repeat(64)};
 await assert.rejects(writeWavePointer({...world,id:ids[0],file:'reports/wave-register-0000000000000000.json',index:0}),/already has/);
 const other=branch();
 other.files.get(path).wave={register:{file:'reports/wave-register-1111111111111111.json',index:0}};
 await assert.rejects(writeWavePointer({...other,id:ids[0],file:'reports/wave-register-0000000000000000.json',index:0}),/already has/);
 await assert.rejects(writeWavePointer({...branch(),id:ids[0],file:'reports/wave-register-0000000000000000.json',index:0,sha256:'0'.repeat(64)}),/another input/);
 assert.equal(world.writes.length+other.writes.length,0);
});

test('the first member sends the batch call once; later members only verify it and read their item',async()=>{
 const world=await composed(),s=studio();
 for(const id of ids)s.state.applied.add(id);
 for(const id of ids){
  const member=route(world,s,id);
  assert.deepEqual(await member.run(),{routed:true,hash:BATCH});
  const saved=world.files.get(`reports/${id}.json`).transactions.register;
  assert.deepEqual(saved,{wave:{file:world.file,index:ids.indexOf(id)},hash:BATCH,receipt:compactBatchReceipt(saved.receipt)});
  assert.equal(saved.receipt.big,undefined,'the stored receipt is the compact form');
 }
 assert.deepEqual(s.state.writes,['register_batch']);
 const wave=world.files.get(world.file);
 assert.equal(wave.transactions.call.hash,BATCH);
 assert.deepEqual(Object.keys(wave.transactions.call.receipt).sort(),['from_address','hash','result_name','statusName','to_address']);
 // A member that resumes after its register was saved changes nothing.
 const writes=world.writes.length;
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:true,hash:BATCH});
 assert.equal(world.writes.length,writes);
});

test('an item the finalized batch did not register leaves the wave with the contract reason',async()=>{
 const world=await composed(),s=studio();
 s.state.applied.add(ids[0]);
 s.state.failures.set(ids[1],'unknown ratchet');
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:true,hash:BATCH});
 const second=route(world,s,ids[1]);
 assert.deepEqual(await second.run(),{routed:false});
 const report=world.files.get(`reports/${ids[1]}.json`);
 assert.equal(report.wave.register.single.reason,'unknown ratchet');
 assert.equal(report.wave.register.single.hash,BATCH);
 assert.equal(Object.hasOwn(report.transactions,'register'),false,'the placeholder is gone, so the single call may start');
 // Nothing held and no record: "never seen or aged out" also leaves for a single call.
 const third=route(world,s,ids[2]);
 assert.deepEqual(await third.run(),{routed:false});
 assert.equal(world.files.get(`reports/${ids[2]}.json`).wave.register.single.reason,'not applied by the batch call');
 // A member that has left is not routed again.
 assert.deepEqual(await route(world,s,ids[1]).run(),{routed:false});
 assert.deepEqual(s.state.writes,['register_batch']);
});

test('a batch call that finalized as failed as a whole sends every member to a single call',async()=>{
 const world=await composed(),s=studio();
 s.state.status='failed';
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:false});
 assert.match(world.files.get(`reports/${ids[0]}.json`).wave.register.single.reason,/^batch call failed: /);
 assert.deepEqual(await route(world,s,ids[1]).run(),{routed:false});
 assert.deepEqual(s.state.writes,['register_batch']);
 assert.equal(world.files.get(world.file).transactions.call.failedReceipt.hash,BATCH);
});

test('an internal contract check error keeps the pointer, sends nothing more, and clears when the record appears',async()=>{
 const world=await composed(),s=studio();
 s.state.failures.set(ids[0],'internal check error: KeyError');
 s.state.internal.add(ids[0]);
 const first=route(world,s,ids[0]);
 const error=await first.run().then(()=>null,caught=>caught);
 assert.match(error.message,/An operator must look before it is sent again\. Contract reason: internal check error: KeyError/);
 assert.equal(temporaryResearchFailure(error),false,'never retried in a loop');
 let report=world.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.register.internal.reason,'internal check error: KeyError');
 assert.equal(report.wave.register.single,undefined);
 assert.deepEqual(report.transactions.register,{wave:{file:world.file,index:0}});
 // A later pass reads again and throws again without a send or a save.
 const writes=world.writes.length;
 await assert.rejects(route(world,s,ids[0]).run(),/operator must look/);
 assert.equal(world.writes.length,writes);
 assert.deepEqual(s.state.writes,['register_batch']);
 // The failure cleared and a record now binds the evidence: applied.
 s.state.failures.delete(ids[0]);s.state.internal.delete(ids[0]);s.state.applied.add(ids[0]);
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:true,hash:BATCH});
 report=world.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.register.internal,undefined);
 assert.equal(report.transactions.register.hash,BATCH);
 assert.deepEqual(s.state.writes,['register_batch']);
});

test('an internal error that clears with no record left keeps the claim parked: never a single call',async()=>{
 const world=await composed(),s=studio();
 s.state.failures.set(ids[0],'internal check error: KeyError');s.state.internal.add(ids[0]);
 await assert.rejects(route(world,s,ids[0]).run(),/operator must look/);
 // 64 later failures evicted the entry: the contract now answers {} for it.
 s.state.failures.delete(ids[0]);s.state.internal.delete(ids[0]);
 const writes=world.writes.length;
 for(let pass=0;pass<3;pass++){
  const error=await route(world,s,ids[0]).run().then(()=>null,caught=>caught);
  assert.match(error?.message,/An operator must look before it is sent again\. Contract reason: internal check error: KeyError/);
  assert.equal(temporaryResearchFailure(error),false);
 }
 const report=world.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.register.single,undefined,'it never leaves the wave by itself');
 assert.equal(report.wave.register.internal.reason,'internal check error: KeyError');
 assert.deepEqual(report.transactions.register,{wave:{file:world.file,index:0}},'the placeholder still fences the single call');
 assert.equal(world.writes.length,writes,'parked passes only read');
 assert.deepEqual(s.state.writes,['register_batch']);
 // Another held failure that is not internal does not release it either.
 s.state.failures.set(ids[0],'unknown ratchet');
 await assert.rejects(route(world,s,ids[0]).run(),/operator must look/);
 assert.equal(world.files.get(`reports/${ids[0]}.json`).wave.register.single,undefined);
});

test('after eviction an applied item still ends the hold',async()=>{
 const world=await composed(),s=studio();
 s.state.failures.set(ids[0],'internal check error: KeyError');s.state.internal.add(ids[0]);
 await assert.rejects(route(world,s,ids[0]).run(),/operator must look/);
 s.state.failures.delete(ids[0]);s.state.internal.delete(ids[0]);
 await assert.rejects(route(world,s,ids[0]).run(),/operator must look/);
 s.state.applied.add(ids[0]);
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:true,hash:BATCH});
 const report=world.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.register.internal,undefined);
 assert.equal(report.transactions.register.hash,BATCH);
 assert.deepEqual(s.state.writes,['register_batch']);
});

function release(world,s,id,extra={}){
 const reportPath=`reports/${id}.json`,report=structuredClone(world.files.get(reportPath));
 return {report,run:()=>releaseWaveInternalHold({kind:'register',report,id,deployment:{...deployment,verifier:VERIFIER,executor:'0x'+'e'.repeat(40)},
  getFile:world.getFile,putFile:world.putFile,save:async()=>world.putFile(reportPath,report),native:s.native,client:s.client,log:{log(){}},...extra})};
}

test('the operator release leaves the wave exactly as the void path does; the next pass may send a single call',async()=>{
 const world=await composed(),s=studio();
 s.state.failures.set(ids[0],'internal check error: KeyError');s.state.internal.add(ids[0]);
 await assert.rejects(route(world,s,ids[0]).run(),/operator must look/);
 s.state.failures.delete(ids[0]);s.state.internal.delete(ids[0]);
 assert.deepEqual(await release(world,s,ids[0]).run(),{routed:false});
 const report=world.files.get(`reports/${ids[0]}.json`);
 assert.match(report.wave.register.single.reason,/^operator released an internal hold \(internal check error: KeyError\)$/);
 assert.equal(report.wave.register.single.hash,BATCH);
 assert.equal(report.wave.register.internal,undefined);
 assert.equal(Object.hasOwn(report.transactions,'register'),false,'the placeholder is gone, so the single call may start');
 // The same shape a void wave leaves (apart from the reason and the void mark).
 const voided=await composed(),t=studio();
 await route(voided,t,ids[0],{recoverOnly:true}).run();
 const left=voided.files.get(`reports/${ids[0]}.json`);
 assert.deepEqual(Object.keys(left.wave.register).sort(),Object.keys(report.wave.register).sort());
 assert.deepEqual(Object.keys(left.transactions),Object.keys(report.transactions));
 // Its next pass is routed nowhere: today's single register goes ahead.
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:false});
 assert.deepEqual(s.state.writes,['register_batch']);
});

test('the operator release refuses without an internal pointer, without a finalized call, and for an applied item',async()=>{
 const world=await composed(),s=studio();
 // No internal pointer: nothing to release, nothing written.
 await assert.rejects(release(world,s,ids[0]).run(),/holds no internal register wave error/);
 s.state.failures.set(ids[1],'unknown ratchet');
 const sent=await composed(),u=studio();
 u.state.failures.set(ids[1],'unknown ratchet');
 await route(sent,u,ids[0]).run().catch(()=>{});
 await assert.rejects(release(sent,u,ids[1]).run(),/holds no internal register wave error/);
 assert.equal(sent.files.get(`reports/${ids[1]}.json`).wave.register.single,undefined);
 // An internal pointer, but the wave's call is not saved as FINALIZED: refused before any read of Studio.
 const unsent=await composed(),v=studio();
 const path=`reports/${ids[0]}.json`;
 unsent.files.get(path).wave.register.internal={reason:'internal check error: KeyError',at:'x',hash:BATCH};
 const before=unsent.writes.length;
 await assert.rejects(release(unsent,v,ids[0]).run(),/no finalized batch call/);
 assert.equal(unsent.writes.length,before);
 assert.equal(unsent.files.get(unsent.file).void,undefined,'a release never voids a wave');
 // The call is not FINALIZED in Studio (only its hash is saved): refused.
 const pending=await composed(),p=studio();
 pending.files.get(pending.file).transactions.call={hash:BATCH,receipt:{hash:BATCH}};
 pending.files.get(path).wave.register.internal={reason:'internal check error: KeyError',at:'x',hash:BATCH};
 p.state.call={method:'register_batch',args:pending.files.get(pending.file).call.args};p.state.status='UNDETERMINED';
 await assert.rejects(release(pending,p,ids[0]).run(),/UNDETERMINED/);
 assert.equal(pending.files.get(path).wave.register.single,undefined);
 // Applied after all: refused, and the claim's own pass resolves it.
 const applied=await composed(),a=studio();
 a.state.failures.set(ids[0],'internal check error: KeyError');a.state.internal.add(ids[0]);
 await assert.rejects(route(applied,a,ids[0]).run(),/operator must look/);
 a.state.failures.delete(ids[0]);a.state.applied.add(ids[0]);
 await assert.rejects(release(applied,a,ids[0]).run(),/applied claim/);
 assert.equal(applied.files.get(path).wave.register.single,undefined);
 assert.deepEqual([s.state.writes,v.state.writes,p.state.writes,a.state.writes],[[],[],[],['register_batch']]);
});

test('an unsent wave met by a recovery-only pass is voided first, then every member goes single',async()=>{
 const world=await composed(),s=studio();
 assert.deepEqual(await route(world,s,ids[0],{recoverOnly:true}).run(),{routed:false});
 const wave=world.files.get(world.file);
 assert.match(wave.void.reason,/recovery-only/);
 const at=name=>world.writes.lastIndexOf(name);
 assert.ok(at(world.file)<at(`reports/${ids[0]}.json`),'the wave is void before the member leaves it');
 // A later member that could send finds the void wave and sends nothing on the batch path.
 assert.deepEqual(await route(world,s,ids[1]).run(),{routed:false});
 assert.match(world.files.get(`reports/${ids[1]}.json`).wave.register.single.reason,/wave void/);
 assert.deepEqual(s.state.writes,[]);
});

test('a wave that was never sealed is voided before anything is sent',async()=>{
 const world=await composed(),s=studio();
 delete world.files.get(world.file).sealedAt;
 assert.deepEqual(await route(world,s,ids[0]).run(),{routed:false});
 assert.match(world.files.get(world.file).void.reason,/never sealed/);
 assert.deepEqual(s.state.writes,[]);
});

// The exact intent the journal saves for this wave's call.
function waveIntent(wave){
 return {address:deployment.contract.toLowerCase(),sender:VERIFIER.toLowerCase(),method:wave.call.method,
  argsSha256:createHash('sha256').update(abi.calldata.encode(wave.call.args)).digest('hex'),independent:false};
}

test('a wave with a saved intent is never voided: an unclear broadcast throws and keeps every pointer',async()=>{
 const world=await composed(),s=studio();
 const wave=world.files.get(world.file);
 wave.transactions.call={intent:waveIntent(wave),signedAt:new Date().toISOString()};
 for(const recoverOnly of [false,true]){
  await assert.rejects(route(world,s,ids[0],{recoverOnly}).run(),/Ambiguous broadcast for journal stage call/);
  assert.equal(world.files.get(world.file).void,undefined);
  assert.deepEqual(world.files.get(`reports/${ids[0]}.json`).transactions.register,{wave:{file:world.file,index:0}});
 }
 assert.deepEqual(s.state.writes,[]);
});

test('a batch call that does not finalize throws and keeps the pointer; nothing else is sent',async()=>{
 const world=await composed(),s=studio();
 s.state.status='UNDETERMINED';
 await assert.rejects(route(world,s,ids[0]).run(),/Transaction UNDETERMINED/);
 assert.deepEqual(world.files.get(`reports/${ids[0]}.json`).transactions.register,{wave:{file:world.file,index:0}});
 await assert.rejects(route(world,s,ids[1]).run(),/Transaction UNDETERMINED/);
 assert.deepEqual(s.state.writes,['register_batch']);
});

test('a member that is not the wave item at its index is refused',async()=>{
 const world=await composed(),s=studio();
 const member=route(world,s,ids[0]);
 member.report.wave.register.index=1;member.report.transactions.register.wave.index=1;
 await assert.rejects(member.run(),/does not hold this claim/);
 const other=route(world,s,ids[0]);
 other.report.evidenceJSON+=' ';
 await assert.rejects(routeWaveRegister({report:other.report,id:ids[0],evidenceJSON:other.report.evidenceJSON,deployment,getFile:world.getFile,
  putFile:world.putFile,save:async()=>{},native:s.native,client:s.client,sender:VERIFIER}),/does not hold this claim/);
 assert.deepEqual(s.state.writes,[]);
});

test('rollback: a worker without waves refuses the placeholder instead of sending a second register',async()=>{
 const world=await composed(),s=studio();
 const report=structuredClone(world.files.get(`reports/${ids[0]}.json`));
 // The register stage exactly as the pre-wave tx() runs it, on the unmodified journal validation.
 await assert.rejects(journaledTransaction({client:s.client,address:deployment.contract,sender:VERIFIER,method:'register',
  args:[report.evidenceJSON],transactions:report.transactions,stage:'register',save:async()=>{}}),
  /Journal stage register does not match its exact transaction intent/);
 assert.deepEqual(s.state.writes,[]);
});
