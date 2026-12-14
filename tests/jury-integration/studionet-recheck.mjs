// Re-read finality and four records in each arm. Never instantiate a signer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {getAddress} from 'viem';
import {digest} from '../../src/security.mjs';
import {rpcRateLimit} from '../../src/rpc-errors.mjs';
import {createStudioClient,decodeStudioCalldata} from '../../src/studio-client.mjs';
import {verifyFinalizedOutcome,verifyReceipt} from '../../src/studio.mjs';
import {requireOpenRecord} from '../../github/open-worker.mjs';
import {verifyJuryRegistration} from '../../github/jury-expiry.mjs';
import {verifyFinalizedJuryDecision} from '../../github/jury-authority.mjs';
import {retry} from '../../github/runtime.mjs';
import {report} from './studionet-report.mjs';

assert.equal(process.argv.length,3,'Pass one events.jsonl path');
const events=fs.readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
const stats=report(events);
const client=createStudioClient({endpoint:'https://studio.genlayer.com/api'});
let pauses=0;
async function readOnly(fn){
  for(;;){
    try{return await retry(fn);}
    catch(error){
      const limit=rpcRateLimit(error);
      if(!limit||limit.window||!(limit.retryAfterSeconds<=60)||++pauses>6)throw error;
      const seconds=Math.max(15,limit.retryAfterSeconds+1);
      console.log(JSON.stringify({event:'readback-backoff',seconds}));
      await wait(seconds*1000);
    }
  }
}
assert.equal(await readOnly(()=>client.getChainId()),61999);
const select=type=>events.filter(e=>e.event===type);
const ledger=select('deployed').find(e=>e.name==='ledger').address;
const control=select('deployed').find(e=>e.name==='serial').address;
const records=new Map();
const receipts=new Map();
const operations=new Map();
const payloads=new Map();
let readCount=0;
for(const {label,receipt:stamp} of select('finalized')){
  assert.match(stamp.hash,/^0x[0-9a-f]{64}$/i);
  await wait(600);
  const tx=await readOnly(()=>{
    ++readCount;
    return client.getTransaction({hash:stamp.hash});
  });
  assert.equal(tx.hash,stamp.hash);
  assert.equal(tx.to_address.toLowerCase(),stamp.to_address.toLowerCase());
  assert.equal(tx.from_address.toLowerCase(),stamp.from_address.toLowerCase());
  const rollback=tx.hash===stats.rollback;
  verifyFinalizedOutcome(tx,{execution:rollback?'ERROR':'SUCCESS'});
  if(label.startsWith('deploy-'))continue;
  const call=decodeStudioCalldata(Uint8Array.from(tx.data.calldata.raw),{jsonSafe:true});
  assert.equal(call.method??call[''],label);
  if(rollback){
    const [witnesses]=call.args;
    assert.equal(witnesses.length,4);
    assert.equal(JSON.parse(witnesses[3]).artifact_hash,JSON.parse(witnesses[0]).artifact_hash);
    continue;
  }
  receipts.set(tx.hash,tx);
  if(['configure_juries','register_and_assign','accept_batch'].includes(label))
    operations.set(label,{hash:tx.hash,method:label,args:call.args});
  if(!['judge','adjudicate'].includes(label))continue;
  const isSerial=label==='adjudicate',target=isSerial?control:ledger;
  const [id]=call.args,raw=call.args.at(-1),e=JSON.parse(raw);
  assert.equal(e.contract,target);
  assert.equal(e.id,id);
  assert.equal(e.repository,'fixture/open-research');
  assert.equal(e.bundle_hash,digest(e.proof));
  assert.equal(Buffer.byteLength(raw),stats.sizes[Number(id[1])-1]);
  const key=target+'/'+id;
  assert.ok(!records.has(key));
  const body={statement:e.statement_hash,bundle:e.bundle_hash,artifact:e.artifact_hash};
  if(isSerial)payloads.set(id,body);
  else assert.deepEqual(body,payloads.get(id));
  verifyReceipt(tx,{hash:stamp.hash,address:stamp.to_address,method:label,
    args:isSerial?[id,0,raw]:[id,raw],independent:true});
  records.set(key,{target,id,raw,hash:tx.hash});
}
assert.equal(records.size,8);
async function view(address,functionName,...args){
  return readOnly(async()=>{
    await wait(3500);
    ++readCount;
    return client.readContract({address:getAddress(address),functionName,args,transactionHashVariant:'latest-final'});
  });
}
for(const {target,id,raw} of records.values()){
  const record=requireOpenRecord(await view(target,'get',id),raw,{protocolVersion:6});
  const arm=select('measured').find(e=>e.ledger===target);
  assert.equal(record.verdict.accept,arm.decisions[Number(id[1])-1]);
  if(arm.bands){
    const {novelty,significance,reusability}=record.verdict;
    assert.deepEqual({novelty,significance,reusability},arm.bands[Number(id[1])-1]);
  }
  assert.equal(record.status,'provisional');
  assert.equal(record.credited_points,'0');
}
const cutover=await view(ledger,'jury_cutover');
assert.equal(cutover.enabled,false);
assert.equal(Number(cutover.records),4);
assert.equal(Number(cutover.credits),0);
console.log(JSON.stringify({variant:stats.variant,readCount,finalized:select('finalized').length,
  independentReviews:records.size,matchingPayloads:payloads.size,credits:Number(cutover.credits),intake:cutover.enabled}));

// Fixture v2 has no signatures, auth material or real PRs. The first run's
// events recorded generation time to within a second of the Python subprocess.
// Match that fixture's millisecond timestamp exactly against its commitment.
function fixtureClaim(start,e,index){
  if(start.claims)return start.claims[index];
  const claim=Object.fromEntries(['problem','repository','pr','head','base','branch','contract','policy',
    'submission_hash','wallet'].map(name=>[name,e[name]]));
  Object.assign(claim,{version:2,chainId:61999,domain:'jury.localhost',nonce:digest(e.wallet+e.id).slice(0,32),
    submission_path:'research/submissions/'+e.id+'.json'});
  for(let offset=0;offset<=1000;offset++){
    claim.expires=Date.parse(start.at)+300000-offset;
    if(digest(claim)===e.claim_digest)return claim;
  }
  throw Error('Unmatched synthetic fixture timestamp');
}

if(stats.variant==='single-ledger'){
  const {args:[juries]}=operations.get('configure_juries');
  const registration=operations.get('register_and_assign');
  const {hash:importTx,method,args}=operations.get('accept_batch');
  const {executor:sender,verifier,policy}=await view(ledger,'get_config');
  const start=select('start').find(e=>e.ledger===ledger);
  const readonly={
    getChainId:()=>readOnly(()=>client.getChainId()),
    getTransaction:({hash})=>receipts.get(hash),
    readContract:({address,functionName,args})=>view(address,functionName,...args),
  };
  const shared={ledger,pool:null,juries,sender,verifier,policy,client:readonly,chainId:61999};
  for(const [index,id] of ['s1','s2','s3','s4'].entries()){
    const {raw:evidenceJSON,hash:judgeTx}=records.get(ledger+'/'+id);
    const claim=fixtureClaim(start,JSON.parse(evidenceJSON),index);
    const {status,round,...route}=await view(ledger,'jury_assignment',id);
    assert.ok(status==='consumed'&&Number(round)===0);
    const review={route:{...route,round:0},judgeTx,importTx,importCall:{method,args}};
    const entry={id,claim,evidenceJSON};
    const event={claim:entry,registration,review,jury:juries[index],index};
    await verifyJuryRegistration({...shared,event});
    const result=await verifyFinalizedJuryDecision({...shared,...entry,...review});
    assert.equal(result.accept,select('measured').find(e=>e.ledger===ledger).decisions[index]);
    console.log(JSON.stringify({id,registrationVerified:true,reviewVerified:true,accept:result.accept}));
  }
}
