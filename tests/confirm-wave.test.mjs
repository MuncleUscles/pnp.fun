// Confirm waves (github/wave.mjs, kind confirm): the adapter read-back, the wave file, the
// pointers, and the routing of a member's merge stage, on a scripted Studio and an in-memory
// evidence branch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {composeConfirmWave,openWaveConfirm,releaseWaveInternalHold,routeWaveConfirm,validateWave,writeWavePointer} from '../github/wave.mjs';
import {batchItemHash,compactBatchReceipt,readConfirmItem} from '../github/batch-ledger.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {temporaryResearchFailure} from '../github/research-recovery.mjs';

const deployment={contract:'0x'+'9'.repeat(40),chainId:61999,repository:'Owner/problem'};
const EXECUTOR='0x'+'e'.repeat(40);
const BATCH='0x'+'6'.repeat(64);
const ids=['pr-1-aaaaaaaaaaaa-111111111111','pr-2-bbbbbbbbbbbb-222222222222','pr-3-cccccccccccc-333333333333'];
const head=index=>String(index+1).repeat(40);
const merge=index=>'abcdef'[index].repeat(40);
const members=ids.map((id,index)=>({id,commentId:100+index,head:head(index),mergeCommit:merge(index)}));
const argsOf=index=>[ids[index],head(index),merge(index)];

function branch(){
 const files=new Map(),writes=[];
 for(const [index,member] of members.entries())files.set(`reports/${member.id}.json`,{id:member.id,commentId:member.commentId,
  evidenceJSON:'{}',transactions:{register:{hash:'0x'+'1'.repeat(64)}},status:'provisional',mergeCommit:merge(index),
  confirmDeferred:{head:head(index),mergeCommit:merge(index),at:'2026-12-12T00:00:00.000Z'},updatedAt:'2026-12-12T00:00:00.000Z'});
 return {files,writes,
  getFile:async file=>files.has(file)?{sha:'1'.repeat(40),data:structuredClone(files.get(file))}:null,
  putFile:async(file,data)=>{writes.push(file);files.set(file,structuredClone(data));}};
}

// Studio: one confirm batch. `credited`: ids whose record the batch credited. `failures`: id -> held entry.
// `rejected`: ids the batch settled as a rejection (duplicate or superseded ratchet).
function studio(){
 const state={writes:[],status:'FINALIZED',credited:new Set(),rejected:new Set(),failures:new Map(),call:null,deadline:1000};
 const receipt=()=>{
  const failed=state.status==='failed';
  return {hash:BATCH,from_address:EXECUTOR,to_address:deployment.contract,statusName:failed?'FINALIZED':state.status,result:6,result_name:'MAJORITY_AGREE',
   leader_only:false,data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method:state.call.method,args:state.call.args}))]}},
   consensus_data:{leader_receipt:[failed?{execution_result:'ERROR',result:{status:'rollback',payload:'not executor'}}:{execution_result:'SUCCESS'}],validators:[]}};
 };
 const client={account:{address:EXECUTOR},readOperatorHistory:async()=>[],
  getTransaction:async({hash})=>{assert.equal(hash,BATCH);return receipt();},
  writeContract:async call=>{state.writes.push(call.functionName);state.call={method:call.functionName,args:call.args};return BATCH;}};
 const native=async(method,args)=>{
  assert.equal(method,'get_batch_records');
  const [id]=args[0],index=ids.indexOf(id);
  const finished=state.call&&state.status==='FINALIZED';
  const credited=finished&&state.credited.has(id),rejected=finished&&state.rejected.has(id);
  const failure=state.failures.get(id);
  // The contract keeps no merge commit for a settlement rejection.
  return [{id,record:rejected?{status:'rejected',superseded:true,verdict:{accept:false,award:'0',settlement_reason:'superseded'},evidence:{head:head(index)},deadline:state.deadline}
   :{status:credited?'credited':'provisional',merge_commit:credited?merge(index):null,evidence:{head:head(index)},deadline:state.deadline},
   failures:failure?{confirm_merge:failure}:{}}];
 };
 return {state,client,native};
}

async function composed(world=branch()){
 const file=await composeConfirmWave({getFile:world.getFile,putFile:world.putFile,deployment,members,now:()=>Date.parse('2026-12-12T01:00:00Z')});
 return {...world,file};
}

function route(world,s,index,extra={}){
 const id=ids[index],reportPath=`reports/${id}.json`,report=structuredClone(world.files.get(reportPath));
 const logs=[];
 return {report,logs,run:()=>routeWaveConfirm({report,id,args:argsOf(index),deployment,getFile:world.getFile,putFile:world.putFile,
  save:async()=>world.putFile(reportPath,report),native:s.native,client:s.client,sender:EXECUTOR,log:{log:line=>logs.push(line)},...extra})};
}

test('the confirm switch: 1, true or on; anything else is off',()=>{
 for(const value of ['1','true','on','ON',' on '])assert.equal(openWaveConfirm({OPEN_WORKER_WAVE_CONFIRM:value}),true,value);
 for(const value of [undefined,'','0','off','yes','2'])assert.equal(openWaveConfirm({OPEN_WORKER_WAVE_CONFIRM:value}),false,String(value));
});

test('readConfirmItem: applied only for a credited record with this merge commit; a held failure otherwise',async()=>{
 const answer=entry=>async()=>[{id:ids[0],...entry}];
 const read=entry=>readConfirmItem(answer(entry),ids[0],{head:head(0),mergeCommit:merge(0)});
 assert.equal((await read({record:{status:'credited',merge_commit:merge(0),evidence:{head:head(0)}}})).applied,true);
 assert.equal((await read({record:{status:'credited',merge_commit:merge(1),evidence:{head:head(0)}}})).applied,false,'another merge commit');
 assert.equal((await read({record:{status:'credited',merge_commit:merge(0),evidence:{head:head(1)}}})).applied,false,'another head');
 assert.equal((await read({record:{status:'provisional',merge_commit:null}})).applied,false);
 assert.equal((await read({record:null})).applied,false);
 const own={error:'challenge window still open',at:5,input_hash:batchItemHash('confirm',argsOf(0))};
 const held=await read({record:{status:'provisional'},failures:{confirm_merge:own}});
 assert.deepEqual(held.failure,{...own,internal:false});
 assert.equal((await read({record:{status:'provisional'},failures:{confirm_merge:{...own,internal:true}}})).failure.internal,true);
 assert.equal((await read({record:{status:'provisional'},failures:{confirm_merge:{...own,input_hash:'0'.repeat(64)}}})).failure,null,'held for other arguments');
 assert.equal((await read({record:{status:'provisional'},failures:{confirm_merge:{}}})).failure,null);
 await assert.rejects(read({record:{status:'provisional'},failures:{confirm_merge:{at:1}}}),/Malformed held confirm_merge/);
 await assert.rejects(readConfirmItem(async()=>[{id:'other',record:null}],ids[0],{head:head(0),mergeCommit:merge(0)}),/Malformed batch record/);
});

test('compose writes the confirm wave file, then every pointer, then the seal',async()=>{
 const world=await composed();
 assert.match(world.file,/^reports\/wave-confirm-[0-9a-f]{16}\.json$/);
 const wave=world.files.get(world.file);
 assert.deepEqual(wave.call,{method:'confirm_merge_batch',args:[[argsOf(0),argsOf(1),argsOf(2)]]});
 assert.deepEqual(wave.items.map(item=>item.sha256),[0,1,2].map(index=>batchItemHash('confirm',argsOf(index))));
 validateWave(wave,{file:world.file,kind:'confirm',deployment});
 assert.ok(wave.sealedAt);
 assert.deepEqual(world.writes,[world.file,...ids.map(id=>`reports/${id}.json`),world.file]);
 for(const [index,id] of ids.entries()){
  const report=world.files.get(`reports/${id}.json`);
  assert.deepEqual(report.wave.merge,{file:world.file,index});
  assert.deepEqual(report.transactions.merge,{wave:{file:world.file,index}});
  assert.ok(report.transactions.register,'other stages are untouched');
 }
 // Composing the same set again changes nothing.
 const writes=world.writes.length;
 await composeConfirmWave({getFile:world.getFile,putFile:world.putFile,deployment,members});
 assert.equal(world.writes.length,writes);
 // An item whose id is not the claim it names is invalid.
 const bad=structuredClone(wave);bad.call.args[0][0][0]=ids[1];
 assert.throws(()=>validateWave(bad,{file:world.file,kind:'confirm',deployment}),/invalid/);
});

test('a confirm pointer needs the deferred merge it sends, and no merge transaction',async()=>{
 const file='reports/wave-confirm-0000000000000000.json',sha256=batchItemHash('confirm',argsOf(0));
 const world=branch();
 // Another merge commit than the deferred one.
 await assert.rejects(writeWavePointer({...world,kind:'confirm',id:ids[0],file,index:0,sha256:batchItemHash('confirm',[ids[0],head(0),merge(1)])}),/another input/);
 // No deferral saved.
 delete world.files.get(`reports/${ids[0]}.json`).confirmDeferred;
 await assert.rejects(writeWavePointer({...world,kind:'confirm',id:ids[0],file,index:0,sha256}),/cannot join a confirm wave/);
 // A report that already has a merge transaction.
 const other=branch();
 other.files.get(`reports/${ids[0]}.json`).transactions.merge={hash:'0x'+'2'.repeat(64)};
 await assert.rejects(writeWavePointer({...other,kind:'confirm',id:ids[0],file,index:0,sha256}),/already has a merge transaction/);
 assert.equal(world.writes.length+other.writes.length,0);
});

test('the first member sends the confirm batch once; the others resolve from their credited records',async()=>{
 const world=await composed(),s=studio();
 for(const id of ids)s.state.credited.add(id);
 for(const index of [0,1,2]){
  assert.deepEqual(await route(world,s,index,{recoverOnly:index>0}).run(),{routed:true,hash:BATCH});
  const saved=world.files.get(`reports/${ids[index]}.json`).transactions.merge;
  assert.deepEqual(saved,{wave:{file:world.file,index},hash:BATCH,receipt:compactBatchReceipt(saved.receipt)});
 }
 assert.deepEqual(s.state.writes,['confirm_merge_batch']);
 assert.deepEqual(s.state.call.args,[[argsOf(0),argsOf(1),argsOf(2)]]);
});

test('an item the batch did not confirm leaves the wave for a single confirm_merge; the held failure\'s age is logged',async()=>{
 const world=await composed(),s=studio();
 s.state.credited.add(ids[0]);
 s.state.failures.set(ids[1],{error:'pull request not merged',at:999,input_hash:batchItemHash('confirm',argsOf(1))});
 assert.deepEqual(await route(world,s,0).run(),{routed:true,hash:BATCH});
 const second=route(world,s,1);
 assert.deepEqual(await second.run(),{routed:false});
 const report=world.files.get(`reports/${ids[1]}.json`);
 assert.equal(report.wave.merge.single.reason,'pull request not merged');
 assert.equal(Object.hasOwn(report.transactions,'merge'),false,'the placeholder is gone');
 assert.ok(second.logs.some(line=>/held failure .* seen before the deadline/.test(line)));
 assert.ok(second.logs.some(line=>/leaves confirm wave .* single confirm_merge call/.test(line)));
 // Nothing held, not credited.
 assert.deepEqual(await route(world,s,2).run(),{routed:false});
 assert.equal(world.files.get(`reports/${ids[2]}.json`).wave.merge.single.reason,'not applied by the batch call');
 assert.deepEqual(s.state.writes,['confirm_merge_batch']);
});

test('a whole confirm batch that failed sends every member to a single call',async()=>{
 const world=await composed(),s=studio();
 s.state.status='failed';
 assert.deepEqual(await route(world,s,0).run(),{routed:false});
 assert.match(world.files.get(`reports/${ids[0]}.json`).wave.merge.single.reason,/^batch call failed: /);
 assert.deepEqual(await route(world,s,1).run(),{routed:false});
 assert.deepEqual(s.state.writes,['confirm_merge_batch']);
});

test('an internal confirm error keeps the pointer and sends nothing more',async()=>{
 const world=await composed(),s=studio();
 s.state.failures.set(ids[0],{error:'internal check error: KeyError',internal:true,at:1001});
 const error=await route(world,s,0).run().then(()=>null,caught=>caught);
 assert.match(error.message,/^Confirm wave .* An operator must look before it is sent again/);
 assert.equal(temporaryResearchFailure(error),false);
 const report=world.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.merge.internal.reason,'internal check error: KeyError');
 assert.deepEqual(report.transactions.merge,{wave:{file:world.file,index:0}});
 await assert.rejects(route(world,s,0).run(),/operator must look/);
 assert.deepEqual(s.state.writes,['confirm_merge_batch']);
});

test('an internal confirm error stays parked after its entry is evicted; only applied or an operator release ends it',async()=>{
 const world=await composed(),s=studio();
 s.state.failures.set(ids[0],{error:'internal check error: KeyError',internal:true,at:1001});
 await assert.rejects(route(world,s,0).run(),/operator must look/);
 s.state.failures.delete(ids[0]);
 const writes=world.writes.length;
 for(let pass=0;pass<3;pass++)await assert.rejects(route(world,s,0,{recoverOnly:pass>0}).run(),/operator must look.*internal check error: KeyError/);
 const report=world.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.merge.single,undefined);
 assert.deepEqual(report.transactions.merge,{wave:{file:world.file,index:0}});
 assert.equal(world.writes.length,writes);
 // The operator releases it: the claim leaves the wave as a void wave leaves it.
 const path=`reports/${ids[0]}.json`,held=structuredClone(world.files.get(path));
 assert.deepEqual(await releaseWaveInternalHold({kind:'confirm',report:held,id:ids[0],deployment:{...deployment,verifier:'0x'+'a'.repeat(40),executor:EXECUTOR},
  getFile:world.getFile,putFile:world.putFile,save:async()=>world.putFile(path,held),native:s.native,client:s.client,log:{log(){}}}),{routed:false});
 const left=world.files.get(path);
 assert.match(left.wave.merge.single.reason,/^operator released an internal hold/);
 assert.equal(Object.hasOwn(left.transactions,'merge'),false);
 assert.deepEqual(left.confirmDeferred,report.confirmDeferred,'the deferred merge stays for the single confirm_merge');
 // Applied ends the hold too.
 const other=await composed(),t=studio();
 t.state.failures.set(ids[1],{error:'internal check error: KeyError',internal:true,at:1001});
 await assert.rejects(route(other,t,1).run(),/operator must look/);
 t.state.failures.delete(ids[1]);t.state.credited.add(ids[1]);
 assert.deepEqual(await route(other,t,1).run(),{routed:true,hash:BATCH});
 assert.equal(other.files.get(`reports/${ids[1]}.json`).wave.merge.internal,undefined);
 assert.deepEqual([s.state.writes,t.state.writes],[['confirm_merge_batch'],['confirm_merge_batch']]);
});

test('a settlement rejection the batch applied reads as applied: the member resolves from the batch receipt, no single call',async()=>{
 const answer=entry=>async()=>[{id:ids[0],failures:{},...entry}];
 const read=record=>readConfirmItem(answer({record}),ids[0],{head:head(0),mergeCommit:merge(0)});
 const rejected={status:'rejected',superseded:true,evidence:{head:head(0)}};
 assert.equal((await read(rejected)).applied,true);
 assert.equal((await read({...rejected,evidence:{head:head(1)}})).applied,false,'another head is not this item');
 assert.equal((await read({...rejected,superseded:undefined})).applied,false,'a merit rejection is not a settled merge');
 const world=await composed(),s=studio();
 s.state.credited.add(ids[0]);s.state.rejected.add(ids[1]);
 assert.deepEqual(await route(world,s,0).run(),{routed:true,hash:BATCH});
 assert.deepEqual(await route(world,s,1,{recoverOnly:true}).run(),{routed:true,hash:BATCH});
 const report=world.files.get(`reports/${ids[1]}.json`);
 assert.equal(report.wave.merge.single,undefined);
 assert.deepEqual(report.transactions.merge,{wave:{file:world.file,index:1},hash:BATCH,receipt:compactBatchReceipt(report.transactions.merge.receipt)});
 assert.deepEqual(s.state.writes,['confirm_merge_batch']);
});

test('an unclear confirm batch throws and keeps the pointer; a void wave sends nothing',async()=>{
 const world=await composed(),s=studio();
 s.state.status='UNDETERMINED';
 await assert.rejects(route(world,s,0).run(),/Transaction UNDETERMINED/);
 assert.deepEqual(world.files.get(`reports/${ids[0]}.json`).transactions.merge,{wave:{file:world.file,index:0}});
 assert.deepEqual(s.state.writes,['confirm_merge_batch']);
 // Recovery-only on an unsent wave: void first, then single.
 const fresh=await composed(),t=studio();
 assert.deepEqual(await route(fresh,t,0,{recoverOnly:true}).run(),{routed:false});
 assert.match(fresh.files.get(fresh.file).void.reason,/recovery-only/);
 const unsealed=await composed();delete unsealed.files.get(unsealed.file).sealedAt;
 assert.deepEqual(await route(unsealed,t,1).run(),{routed:false});
 assert.match(unsealed.files.get(unsealed.file).void.reason,/never sealed/);
 assert.deepEqual(t.state.writes,[]);
});

test('a confirm batch is never returned at ACCEPTED: the journal is asked to wait for FINALIZED',async()=>{
 const world=await composed(),s=studio();
 s.state.credited.add(ids[0]);
 const calls=[];
 const transact=args=>{calls.push(args);return journaledTransaction(args);};
 assert.deepEqual(await route(world,s,0,{transact}).run(),{routed:true,hash:BATCH});
 assert.equal(calls.length,1);
 assert.equal(calls[0].acceptAccepted,undefined);
 assert.equal(calls[0].independent,false);
 assert.equal(calls[0].method,'confirm_merge_batch');
 assert.equal(calls[0].receiptForm,compactBatchReceipt);
});

test('rollback: a worker without confirm waves refuses the merge placeholder instead of sending confirm_merge',async()=>{
 const world=await composed(),s=studio();
 const report=structuredClone(world.files.get(`reports/${ids[0]}.json`));
 // The merge stage exactly as the pre-wave tx() runs it.
 await assert.rejects(journaledTransaction({client:s.client,address:deployment.contract,sender:EXECUTOR,method:'confirm_merge',
  args:argsOf(0),transactions:report.transactions,stage:'merge',save:async()=>{}}),
  /Journal stage merge does not match its exact transaction intent/);
 assert.deepEqual(s.state.writes,[]);
});
