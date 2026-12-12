// scripts/release-wave-hold.mjs: the operator command that releases a claim a wave holds for
// an internal contract error. It reads Studio, writes only the claim's report, and sends nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {abi} from 'genlayer-js';
import {releaseWaveHold,run} from '../scripts/release-wave-hold.mjs';
import {composeRegisterWave} from '../github/wave.mjs';
import {batchItemHash} from '../github/batch-ledger.mjs';

const VERIFIER='0x'+'a'.repeat(40),EXECUTOR='0x'+'e'.repeat(40);
const deployment={contract:'0x'+'9'.repeat(40),chainId:61999,repository:'Owner/problem',verifier:VERIFIER,executor:EXECUTOR};
const BATCH='0x'+'5'.repeat(64);
const ids=['pr-1-aaaaaaaaaaaa-111111111111','pr-2-bbbbbbbbbbbb-222222222222'];
const evidenceOf=id=>JSON.stringify({id,claim:'fixture '+id});
const quiet={log(){}};

// The evidence branch behind the GitHub contents API, as readEvidenceFile and evidenceStore use it.
function github(){
 const files=new Map(),puts=[];
 for(const [index,id] of ids.entries())files.set(`reports/${id}.json`,{id,commentId:100+index,evidenceJSON:evidenceOf(id),transactions:{},status:'verifying'});
 const blob=data=>{
  const bytes=Buffer.from(JSON.stringify(data)+'\n');
  return {type:'file',sha:createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),size:bytes.length,encoding:'base64',content:bytes.toString('base64')};
 };
 return {files,puts,request:async(endpoint,options={})=>{
  const read=endpoint.match(/^\/contents\/(.+?)\?ref=evidence$/),write=options.method==='PUT'&&endpoint.match(/^\/contents\/(.+)$/);
  if(read){if(!files.has(read[1]))throw Error('GitHub 404');return {...blob(files.get(read[1])),path:read[1]};}
  if(write){assert.equal(options.body.branch,'evidence');puts.push(write[1]);files.set(write[1],JSON.parse(Buffer.from(options.body.content,'base64').toString()));return {};}
  assert.fail(endpoint);
 }};
}

// A FINALIZED register batch whose item for ids[0] hit an internal error (since evicted) and that applied nothing.
function studio(){
 const state={call:null,applied:false,writes:[]};
 const client={account:{address:VERIFIER},readOperatorHistory:async()=>[],
  writeContract:async call=>{state.writes.push(call.functionName);state.call={method:call.functionName,args:call.args};return BATCH;},
  getTransaction:async({hash})=>{assert.equal(hash,BATCH);return {hash:BATCH,from_address:VERIFIER,to_address:deployment.contract,statusName:'FINALIZED',result:6,
   result_name:'MAJORITY_AGREE',leader_only:false,data:{calldata:{raw:[...Buffer.from(abi.calldata.encode(state.call))]}},consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],validators:[]}};}};
 const native=async(method,args)=>{
  if(method==='get_batch_records')return [{id:args[0][0],record:state.applied?{digest:batchItemHash('register',evidenceOf(args[0][0]))}:null,failures:{}}];
  if(method==='get_batch_failure')return {};
  assert.fail(method);
 };
 return {state,client,native};
}

// The state the worker leaves: wave sent and FINALIZED, ids[0] held with `internal` on its pointer.
async function held(){
 const g=github(),s=studio();
 const store={getFile:async file=>g.files.has(file)?{data:structuredClone(g.files.get(file))}:null,putFile:async(file,data)=>{g.files.set(file,structuredClone(data));}};
 const file=await composeRegisterWave({...store,deployment,members:ids.map((id,index)=>({id,commentId:100+index,evidenceJSON:evidenceOf(id)}))});
 const wave=g.files.get(file);
 s.state.call=wave.call;
 wave.transactions.call={hash:BATCH,receipt:{hash:BATCH,statusName:'FINALIZED'}};
 g.files.get(`reports/${ids[0]}.json`).wave.register.internal={reason:'internal check error: KeyError',at:'2026-12-12T01:00:00.000Z',hash:BATCH};
 return {g,s,file};
}

test('preview checks everything and writes nothing; --send leaves the wave the void way',async()=>{
 const {g,s,file}=await held();
 const before=structuredClone(g.files.get(`reports/${ids[0]}.json`));
 const lines=[];
 const preview=await releaseWaveHold({id:ids[0],kind:'register',deployment,github:g,client:s.client,native:s.native,log:{log:line=>lines.push(line)}});
 assert.match(preview.left.reason,/^operator released an internal hold \(internal check error: KeyError\)$/);
 assert.deepEqual(g.puts,[]);
 assert.deepEqual(g.files.get(`reports/${ids[0]}.json`),before);
 assert.equal(JSON.parse(lines.at(-1)).written,false);
 await releaseWaveHold({id:ids[0],kind:'register',send:true,deployment,github:g,client:s.client,native:s.native,log:quiet});
 assert.deepEqual(g.puts,[`reports/${ids[0]}.json`],'only the claim report is written');
 const report=g.files.get(`reports/${ids[0]}.json`);
 assert.equal(report.wave.register.file,file);
 assert.match(report.wave.register.single.reason,/^operator released/);
 assert.equal(report.wave.register.internal,undefined);
 assert.equal(Object.hasOwn(report.transactions,'register'),false);
 assert.deepEqual(s.state.writes,[],'no transaction is sent');
});

test('refused: no internal pointer, an applied item, and bad arguments',async()=>{
 const {g,s}=await held();
 await assert.rejects(releaseWaveHold({id:ids[1],kind:'register',send:true,deployment,github:g,client:s.client,native:s.native,log:quiet}),/holds no internal register wave error/);
 await assert.rejects(releaseWaveHold({id:ids[0],kind:'confirm',send:true,deployment,github:g,client:s.client,native:s.native,log:quiet}),/cannot hold a confirm wave|holds no internal confirm/);
 s.state.applied=true;
 await assert.rejects(releaseWaveHold({id:ids[0],kind:'register',send:true,deployment,github:g,client:s.client,native:s.native,log:quiet}),/applied claim/);
 await assert.rejects(releaseWaveHold({id:'../x',kind:'register',deployment,github:g,client:s.client,native:s.native,log:quiet}),/Claim id and wave kind/);
 assert.deepEqual(g.puts,[]);
 await assert.rejects(run(['dir',ids[0]],{}),/Usage/);
 await assert.rejects(run(['dir',ids[0],'register','--force'],{}),/Usage/);
 await assert.rejects(run(['dir',ids[0],'register'],{}),/GITHUB_TOKEN/);
});
