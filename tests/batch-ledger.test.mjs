// The batch adapter (github/batch-ledger.mjs) and the journal's receiptForm option.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {abi} from 'genlayer-js';
import {batchCall,batchFailureReason,batchItemHash,compactBatchReceipt,failureCurrent,readBatchItem,readBatchLimits,
 readRegisterItem,registerApplied} from '../github/batch-ledger.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {digest} from '../src/security.mjs';

const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');
const evidence=JSON.stringify({id:'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb',note:'Grüße'});
const id='pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb';

test('batch limits: a good answer, a throwing read and malformed answers',async()=>{
 const calls=[];
 assert.deepEqual(await readBatchLimits(async(method,args)=>{calls.push([method,args]);return {max_items:12,max_register_bytes:262144,failure_slots:64};}),
  {maxItems:12,maxRegisterBytes:262144});
 assert.deepEqual(calls,[['get_batch_limits',[]]]);
 // Studio may answer native integers as decimal strings.
 assert.deepEqual(await readBatchLimits(async()=>({max_items:'12',max_register_bytes:'262144'})),{maxItems:12,maxRegisterBytes:262144});
 assert.equal(await readBatchLimits(async()=>{throw Error('Unknown method get_batch_limits');}),null);
 for(const bad of [null,[],'x',{},{max_items:0,max_register_bytes:1},{max_items:12},{max_items:'twelve',max_register_bytes:1},{max_items:1.5,max_register_bytes:1}])
  assert.equal(await readBatchLimits(async()=>bad),null,JSON.stringify(bad));
});

test('batch calls have the exact method names and argument shapes',()=>{
 assert.deepEqual(batchCall('register',['a','b']),{method:'register_batch',args:[['a','b']]});
 const head='1'.repeat(40),merge='2'.repeat(40);
 assert.deepEqual(batchCall('confirm',[[id,head,merge]]),{method:'confirm_merge_batch',args:[[[id,head,merge]]]});
 assert.deepEqual(batchCall('finalize',[[id,2]]),{method:'finalize_batch',args:[[[id,2]]]});
 assert.throws(()=>batchCall('register',[]),/at least one/);
 assert.throws(()=>batchCall('register',['']),/Malformed register/);
 assert.throws(()=>batchCall('confirm',[[id,head]]),/Malformed confirm/);
 assert.throws(()=>batchCall('finalize',[[id,-1]]),/Malformed finalize/);
 assert.throws(()=>batchCall('other',['a']),/Unknown batch kind/);
 // The call encodes as list arguments.
 assert.doesNotThrow(()=>abi.calldata.encode(batchCall('register',['a','b']).args));
});

test('item hashes: register is the evidence hash (the record digest); confirm and finalize hash the item JSON',()=>{
 assert.equal(batchItemHash('register',evidence),sha(evidence));
 assert.equal(batchItemHash('register',evidence),digest(evidence));
 const head='1'.repeat(40),merge='2'.repeat(40);
 assert.equal(batchItemHash('confirm',[id,head,merge]),sha(`["${id}","${head}","${merge}"]`));
 assert.equal(batchItemHash('finalize',[id,3]),sha(`["${id}",3]`));
});

test('readBatchItem checks the shape of get_batch_records',async()=>{
 const record={digest:digest(evidence)};
 const calls=[];
 const item=await readBatchItem(async(method,args)=>{calls.push([method,args]);return [{id,record,failures:{}}];},id);
 assert.deepEqual(calls,[['get_batch_records',[[id]]]]);
 assert.deepEqual(item,{record,failures:{}});
 assert.deepEqual(await readBatchItem(async()=>[{id,record:null}],id),{record:null,failures:{}});
 for(const bad of [[],[{id:'other',record:null}],[{id,record:null},{id,record:null}],{id},[{id,record:'x'}],[{id,record:null,failures:[]}]])
  await assert.rejects(readBatchItem(async()=>bad,id),/Malformed batch record read/,JSON.stringify(bad));
});

test('registerApplied binds the record digest to these exact evidence bytes',()=>{
 assert.equal(registerApplied({record:{digest:digest(evidence)}},evidence),true);
 assert.equal(registerApplied({record:{digest:digest(evidence+' ')}},evidence),false);
 assert.equal(registerApplied({record:null},evidence),false);
});

test('readRegisterItem: applied, a held failure keyed by the evidence hash, and nothing held',async()=>{
 const lookups=[];
 const native=answers=>async(method,args)=>{lookups.push([method,args]);return answers[method];};
 assert.deepEqual(await readRegisterItem(native({get_batch_records:[{id,record:{digest:digest(evidence)},failures:{}}]}),id,evidence),
  {applied:true,record:{digest:digest(evidence)},failure:null});
 assert.equal(lookups.length,1,'an applied item needs one read');
 lookups.length=0;
 const held={method:'register',lookup:'sha256:'+sha(evidence),input_hash:sha(evidence),error:'unknown ratchet',internal:false,at:1700000000};
 const failed=await readRegisterItem(native({get_batch_records:[{id,record:null,failures:{}}],get_batch_failure:held}),id,evidence);
 assert.deepEqual(lookups[1],['get_batch_failure',['register','sha256:'+sha(evidence)]]);
 assert.equal(failed.applied,false);
 assert.equal(failed.failure.at,1700000000,'the observation time is kept');
 assert.equal(batchFailureReason(failed,'register'),'unknown ratchet');
 // An older deployment without `at` or `internal`.
 const old=await readRegisterItem(native({get_batch_records:[{id,record:null}],get_batch_failure:{error:'unknown ratchet'}}),id,evidence);
 assert.equal(old.failure.internal,false);
 const internal=await readRegisterItem(native({get_batch_records:[{id,record:null}],get_batch_failure:{...held,internal:true,error:'internal check error: KeyError'}}),id,evidence);
 assert.equal(internal.failure.internal,true);
 const none=await readRegisterItem(native({get_batch_records:[{id,record:null}],get_batch_failure:{}}),id,evidence);
 assert.deepEqual(none,{applied:false,record:null,failure:null});
 assert.equal(batchFailureReason(none,'register'),null);
 await assert.rejects(readRegisterItem(native({get_batch_records:[{id,record:null}],get_batch_failure:{...held,input_hash:'0'.repeat(64)}}),id,evidence),/other evidence/);
 await assert.rejects(readRegisterItem(native({get_batch_records:[{id,record:null}],get_batch_failure:{internal:true}}),id,evidence),/Malformed held/);
});

test('batchFailureReason reads confirm_merge and finalize failures per claim',()=>{
 const item={record:null,failures:{confirm_merge:{error:'window open',at:5},finalize:{error:'not provisional'}}};
 assert.equal(batchFailureReason(item,'confirm'),'window open');
 assert.equal(batchFailureReason(item,'finalize'),'not provisional');
 assert.equal(batchFailureReason({failures:{}},'confirm'),null);
});

test('failureCurrent: a failure seen before the deadline may be stale; unknown times count as current',()=>{
 assert.equal(failureCurrent({at:99},{deadline:100}),false);
 assert.equal(failureCurrent({at:100},{deadline:100}),true);
 assert.equal(failureCurrent({at:'101'},{deadline:'100'}),true);
 assert.equal(failureCurrent({},{deadline:100}),true);
 assert.equal(failureCurrent({at:99},{}),true);
 assert.equal(failureCurrent(null),true);
});

test('compactBatchReceipt keeps a few scalar fields and stays small',()=>{
 const big={hash:'0x'+'a'.repeat(64),status:'FINALIZED',statusName:'FINALIZED',result_name:'MAJORITY_AGREE',from_address:'0x'+'1'.repeat(40),
  to_address:'0x'+'2'.repeat(40),created_at:'2026-12-12T00:00:00Z',nonce:7,data:{calldata:{raw:Array(1_000_000).fill(7)}},
  consensus_data:{leader_receipt:[{execution_result:'SUCCESS',result:'x'.repeat(100000)}]},extra:{nested:true}};
 const small=compactBatchReceipt(big);
 assert.deepEqual(Object.keys(small).sort(),['created_at','from_address','hash','nonce','result_name','status','statusName','to_address']);
 assert.ok(JSON.stringify(small).length<500);
 assert.ok(JSON.stringify(big).length>2_000_000);
});

// The journal's receiptForm option, on a minimal scripted Studio.
const address='0x'+'1'.repeat(40),sender='0x'+'a'.repeat(40),hash='0x'+'c'.repeat(64);
const method='register_batch',args=[['one','two']];
const encode=()=>Buffer.from(abi.calldata.encode({method,args}));
const receiptOf=(changes={})=>({hash,from_address:sender,to_address:address,statusName:'FINALIZED',result:6,result_name:'MAJORITY_AGREE',leader_only:false,
 data:{calldata:{raw:[...encode()]}},consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],validators:[]},...changes});
function journal(transactions={}){
 const state={receipt:receiptOf(),calls:[],saves:0};
 const client={account:{address:sender},readOperatorHistory:async()=>{state.calls.push('history');return [];},
  getTransaction:async()=>{state.calls.push('receipt');return state.receipt;},
  writeContract:async()=>{state.calls.push('write');return hash;}};
 const run=(extra={})=>journaledTransaction({client,address,sender,method,args,transactions,stage:'call',
  save:async()=>{state.saves++;state.calls.push('save');},...extra});
 return {state,transactions,run};
}

test('receiptForm: the stored receipt is the compact form, and an unchanged resume saves nothing',async()=>{
 const j=journal();
 const entry=await j.run({receiptForm:compactBatchReceipt});
 assert.deepEqual(entry.receipt,compactBatchReceipt(receiptOf()));
 assert.equal(entry.receipt.data,undefined);
 const saves=j.state.saves;
 j.state.calls.length=0;
 await j.run({receiptForm:compactBatchReceipt});
 assert.deepEqual(j.state.calls,['receipt'],'a resume only reads the receipt again');
 assert.equal(j.state.saves,saves);
 // Verification still uses the full receipt: a full receipt with the wrong call fails.
 j.state.receipt=receiptOf({data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method:'register',args:[['one','two']]}))]}}});
 await assert.rejects(j.run({receiptForm:compactBatchReceipt}),/Wrong contract method/);
});

test('receiptForm: a failed receipt is stored in its compact form once',async()=>{
 const j=journal();
 j.state.receipt=receiptOf({consensus_data:{leader_receipt:[{execution_result:'ERROR',result:{status:'contract_error',payload:'batch evidence exceeds 262144 bytes'}}],validators:[]}});
 await assert.rejects(j.run({receiptForm:compactBatchReceipt}),/Finalized execution failed/);
 const stored=j.transactions.call.failedReceipt;
 assert.deepEqual(Object.keys(stored).sort(),['from_address','hash','result_name','statusName','to_address']);
 const saves=j.state.saves;
 await assert.rejects(j.run({receiptForm:compactBatchReceipt}),/Finalized execution failed/);
 assert.equal(j.state.saves,saves,'the same failure is not saved again');
});

test('receiptForm: the default stores the whole receipt as before',async()=>{
 const j=journal();
 const entry=await j.run();
 assert.equal(entry.receipt.data.calldata.raw.length,encode().length);
 await assert.rejects(j.run({receiptForm:'compact'}),/exact transaction/);
});
