// Two jobs and a crash in between, for both wave kinds. Job one composes a wave of three and
// its first member sends the batch call; it crashes at one of the points below. Job two then
// runs (i) this code with the wave switches on, (ii) this code with them off, or (iii) the
// rule main's code applies: it does not know the {wave} placeholder, and the journal check
// that refuses it is unchanged from main (github/journaled-transaction.mjs, "does not match
// its exact transaction intent"). In every cell: no batch is sent twice, no single call is
// sent for an item a batch applied, the crash causes no contributor rejection, and each claim
// ends as in an uncrashed run or stays parked with an operator-visible reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {abi} from 'genlayer-js';
import {composeConfirmWave,composeRegisterWave,routeWaveConfirm,routeWaveRegister} from '../github/wave.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {digest} from '../src/security.mjs';

const deployment={contract:'0x'+'9'.repeat(40),chainId:61999,repository:'Owner/problem'};
const SENDER='0x'+'a'.repeat(40);
const ids=['pr-1-aaaaaaaaaaaa-111111111111','pr-2-bbbbbbbbbbbb-222222222222','pr-3-cccccccccccc-333333333333'];
const head=index=>String(index+1).repeat(40),merge=index=>'abc'[index].repeat(40);
const evidenceOf=id=>JSON.stringify({id,claim:'fixture '+id});
const CRASH=Object.freeze({crash:true});
const quiet={log(){}};

const KINDS={
 register:{stage:'register',pointer:'register',single:'register',
  report:(id,index)=>({id,commentId:100+index,evidenceJSON:evidenceOf(id),transactions:{},status:'verifying'}),
  args:index=>[evidenceOf(ids[index])],
  compose:(store,indexes)=>composeRegisterWave({...store,deployment,members:indexes.map(index=>({id:ids[index],commentId:100+index,evidenceJSON:evidenceOf(ids[index])}))}),
  route:(extra)=>routeWaveRegister({...extra,evidenceJSON:extra.report.evidenceJSON})},
 confirm:{stage:'merge',pointer:'merge',single:'confirm_merge',
  report:(id,index)=>({id,commentId:100+index,evidenceJSON:'{}',transactions:{register:{hash:'0x'+'1'.repeat(64)}},status:'provisional',
   mergeCommit:merge(index),confirmDeferred:{head:head(index),mergeCommit:merge(index),at:'2026-12-12T00:00:00.000Z'}}),
  args:index=>[ids[index],head(index),merge(index)],
  compose:(store,indexes)=>composeConfirmWave({...store,deployment,members:indexes.map(index=>({id:ids[index],commentId:100+index,head:head(index),mergeCommit:merge(index)}))}),
  route:(extra)=>routeWaveConfirm(extra)},
};

// Studio and the contract: a batch applies every item at once; a single register of a known id
// fails as a duplicate (a contributor rejection); a single confirm_merge of a credited record replays.
function chain(kind){
 const state={records:new Map(),txs:new Map(),sends:[],singles:[],rejections:[],singleOnApplied:[]};
 if(kind==='confirm')ids.forEach((id,index)=>state.records.set(id,{status:'provisional',evidence:{head:head(index)}}));
 const applied=id=>kind==='register'?state.records.has(id):state.records.get(id).status==='credited';
 const receipt=hash=>{const t=state.txs.get(hash);
  return {hash,from_address:SENDER,to_address:deployment.contract,statusName:'FINALIZED',result:6,result_name:'MAJORITY_AGREE',leader_only:false,
   data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method:t.method,args:t.args}))]}},consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],validators:[]}};};
 const client={account:{address:SENDER},readOperatorHistory:async()=>[],getTransactionCount:async()=>0,
  getTransaction:async({hash})=>{assert.ok(state.txs.has(hash),'unknown '+hash);return receipt(hash);},
  writeContract:async call=>{
   const hash='0x'+createHash('sha256').update(call.functionName+JSON.stringify(call.args)).digest('hex');
   state.sends.push(hash);state.txs.set(hash,{method:call.functionName,args:call.args});
   for(const item of call.args[0]){
    if(kind==='register'){const id=JSON.parse(item).id;if(!state.records.has(id))state.records.set(id,{digest:digest(item)});}
    else{const [id,h,m]=item;if(state.records.get(id).status!=='credited')state.records.set(id,{status:'credited',merge_commit:m,evidence:{head:h}});}
   }
   return hash;
  }};
 const native=async(method,args)=>{
  if(method==='get_batch_records')return [{id:args[0][0],record:state.records.get(args[0][0])??null,failures:{}}];
  if(method==='get_batch_failure')return {};
  assert.fail(method);
 };
 // Today's single call, as the claim's own pass sends it once it has left (or never joined) a wave.
 function single(index){
  const id=ids[index];
  state.singles.push(id);
  if(applied(id))state.singleOnApplied.push(id);
  if(kind==='register'){if(state.records.has(id))state.rejections.push(id);else state.records.set(id,{digest:digest(evidenceOf(id))});}
  else if(state.records.get(id).status!=='credited')state.records.set(id,{status:'credited',merge_commit:merge(index),evidence:{head:head(index)}});
  return {single:true};
 }
 return {state,client,native,single,applied};
}

// The evidence branch. `crashAt(file,data)` makes the matching write land and then crash the job.
function branch(kind){
 const files=new Map();
 ids.forEach((id,index)=>files.set(`reports/${id}.json`,KINDS[kind].report(id,index)));
 const world={files,crashAt:null,
  getFile:async file=>files.has(file)?{data:structuredClone(files.get(file))}:null,
  putFile:async(file,data)=>{files.set(file,structuredClone(data));if(world.crashAt?.(file,data)){world.crashAt=null;throw CRASH;}}};
 return world;
}

const isWave=file=>/^reports\/wave-/.test(file);
const POINTS={
 'after the wave file write':(file,data)=>isWave(file)&&!data.sealedAt&&!data.transactions.call,
 ...Object.fromEntries(ids.map((id,index)=>[`after member ${index}'s pointer`,file=>file===`reports/${id}.json`])),
 'after the seal':(file,data)=>isWave(file)&&data.sealedAt&&!data.transactions.call,
 'after the batch hash is journaled':(file,data)=>isWave(file)&&typeof data.transactions.call?.hash==='string'&&!data.transactions.call.receipt,
 'after FINALIZED, before members read it back':(file,data)=>isWave(file)&&Boolean(data.transactions.call?.receipt),
};

// One member's pass: through its wave while it has a pointer, else today's single call.
async function pass(kind,world,c,index){
 const spec=KINDS[kind],reportPath=`reports/${ids[index]}.json`,report=structuredClone(world.files.get(reportPath));
 const save=async()=>world.putFile(reportPath,report);
 if(Object.hasOwn(report.transactions,spec.stage)&&report.transactions[spec.stage].single)return 'done';
 if(report.wave?.[spec.pointer]&&!report.wave[spec.pointer].single){
  const routed=await spec.route({report,id:ids[index],args:spec.args(index),deployment,getFile:world.getFile,putFile:world.putFile,save,
   native:c.native,client:c.client,sender:SENDER,log:quiet});
  if(routed.routed)return 'wave';
 }
 report.transactions[spec.stage]=c.single(index);
 await save();
 return 'single';
}

// Job one: compose, then the first member's pass sends; the other members follow unless it crashed.
async function jobOne(kind,world,c,crashAt){
 world.crashAt=crashAt;
 try{
  await KINDS[kind].compose(world,[0,1,2]);
  for(const index of [0,1,2])await pass(kind,world,c,index);
  return false;
 }catch(error){if(error!==CRASH)throw error;return true;}
}

// Job two on this code: members with a pointer take their pass; claims without one are fresh,
// and with the switches on two or more of them are composed into a wave again.
async function jobTwo(kind,world,c,{switches}){
 const spec=KINDS[kind];
 const fresh=[0,1,2].filter(index=>world.files.get(`reports/${ids[index]}.json`).wave?.[spec.pointer]===undefined);
 for(const index of [0,1,2])if(!fresh.includes(index))await pass(kind,world,c,index);
 if(switches&&fresh.length>=2)await spec.compose(world,fresh);
 for(const index of fresh)await pass(kind,world,c,index);
}

const view=(kind,report)=>{
 const spec=KINDS[kind],pointer=report.wave?.[spec.pointer];
 return {stage:report.transactions[spec.stage],pointer:pointer&&{...pointer,single:pointer.single&&{...pointer.single,at:undefined}}};
};

for(const kind of ['register','confirm']){
 // The uncrashed run every cell is compared with.
 const baseline=async()=>{const world=branch(kind),c=chain(kind);assert.equal(await jobOne(kind,world,c,null),false);return world;};

 for(const [point,crashAt] of Object.entries(POINTS)){
  for(const switches of [true,false]){
   test(`${kind} wave, crash ${point}; job two on this code with the switches ${switches?'on':'off'}`,async()=>{
    const world=branch(kind),c=chain(kind);
    assert.equal(await jobOne(kind,world,c,crashAt),true,'job one crashed');
    await jobTwo(kind,world,c,{switches});
    // No batch sent twice, no single call for an applied item, no rejection the crash caused.
    assert.equal(new Set(c.state.sends).size,c.state.sends.length,'a batch call is sent at most once');
    assert.ok(c.state.sends.length<=1);
    assert.deepEqual(c.state.singleOnApplied,[]);
    assert.deepEqual(c.state.rejections,[]);
    // Every claim is registered or confirmed exactly as it should be.
    for(const id of ids)assert.ok(c.applied(id),id+' is settled');
    if(kind==='register')ids.forEach(id=>assert.equal(c.state.records.get(id).digest,digest(evidenceOf(id))));
    else ids.forEach((id,index)=>assert.equal(c.state.records.get(id).merge_commit,merge(index)));
    // Same final report as the uncrashed run whenever the same batch call served the claim;
    // otherwise it left the wave the void way (never sent) and used its single call.
    const base=await baseline();
    for(const id of ids){
     const report=world.files.get(`reports/${id}.json`),stage=report.transactions[KINDS[kind].stage];
     if(stage.single){
      assert.equal(c.state.sends.some(hash=>c.state.txs.get(hash).args[0].some(item=>kind==='register'?JSON.parse(item).id===id:item[0]===id)),false,
       'a claim on a single call was in no sent batch');
      if(report.wave)assert.match(report.wave[KINDS[kind].pointer].single.reason,/^wave void: /);
     }else{
      const own=base.files.get(`reports/${id}.json`);
      // Job two may compose the claims that never got a pointer into another wave: served by that one batch call.
      if(stage.wave.file===own.transactions[KINDS[kind].stage].wave.file)assert.deepEqual(view(kind,report),view(kind,own));
      else assert.ok(c.state.sends.includes(stage.hash)&&!report.wave[KINDS[kind].pointer].single,'served by the one batch job two sent');
     }
    }
    // A run that crashed only after the wave was sealed ends exactly as the uncrashed one.
    if(/seal|batch hash|FINALIZED/.test(point))assert.deepEqual(ids.map(id=>view(kind,world.files.get(`reports/${id}.json`))),
     ids.map(id=>view(kind,base.files.get(`reports/${id}.json`))));
   });
  }

  test(`${kind} wave, crash ${point}; job two on main's routing fails closed on every pointer`,async()=>{
   const world=branch(kind),c=chain(kind);
   assert.equal(await jobOne(kind,world,c,crashAt),true);
   const spec=KINDS[kind],sendsBefore=c.state.sends.length;
   for(const [index,id] of ids.entries()){
    const report=structuredClone(world.files.get(`reports/${id}.json`));
    if(Object.hasOwn(report.transactions,spec.stage)){
     // main's tx() hands this stage to the journal as a single call: refused, nothing sent.
     await assert.rejects(journaledTransaction({client:c.client,address:deployment.contract,sender:SENDER,method:spec.single,args:spec.args(index),
      transactions:report.transactions,stage:spec.stage,save:async()=>{}}),/does not match its exact transaction intent|Wrong contract method|Invalid calldata/);
    }else if(kind==='register'){
     // No pointer: main sends a single register. Safe only if no sent batch can hold it.
     assert.equal(c.state.records.has(id),false,`${id} has no pointer, so no batch registered it`);
    }
   }
   assert.equal(c.state.sends.length,sendsBefore,'main sends nothing for a member with a pointer');
   assert.deepEqual(c.state.rejections,[]);
  });
 }
}

for(const kind of ['register','confirm'])test(`${kind} wave: main's journal also refuses a member whose stage the batch receipt already resolved`,async()=>{
 const world=branch(kind),c=chain(kind),spec=KINDS[kind];
 assert.equal(await jobOne(kind,world,c,null),false);
 const sends=c.state.sends.length;
 for(const [index,id] of ids.entries()){
  const report=structuredClone(world.files.get(`reports/${id}.json`));
  assert.deepEqual(Object.keys(report.transactions[spec.stage]).sort(),['hash','receipt','wave']);
  // The entry has a hash and no intent, so main verifies its receipt as a single call: the batch method does not match.
  await assert.rejects(journaledTransaction({client:c.client,address:deployment.contract,sender:SENDER,method:spec.single,args:spec.args(index),
   transactions:report.transactions,stage:spec.stage,save:async()=>{}}),/Wrong contract method or contribution/);
 }
 assert.equal(c.state.sends.length,sends);
});
