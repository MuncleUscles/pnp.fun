// Explicit pilot entry point. The production worker does not call this module.
import {isDeepStrictEqual} from 'node:util';
import {contributionPathPair} from '../src/canonical-ancestor.mjs';
import {digest} from '../src/security.mjs';
import {journaledTransaction} from './journaled-transaction.mjs';
import {pipelineClaimKeys,pipelineConflict} from './open-batch-drain.mjs';
import {requireOpenRecord,safeError} from './open-worker.mjs';
import {shortReceipt} from './receipt-form.mjs';
import {read} from './runtime.mjs';

const hash=/^[a-f0-9]{64}$/;
const bands=['novelty','significance','reusability'];
const band=value=>[0,1,2,3,'0','1','2','3'].includes(value);
const activeSenders=new Set();
const empty=value=>isDeepStrictEqual(value,{});
const zero=value=>value===0||value==='0';
function requireThat(ok,message){if(!ok)throw Error(message);}
function address(value){
 requireThat(typeof value==='string'&&/^0x[0-9a-f]{40}$/i.test(value)&&!/^0x0{40}$/i.test(value),'Nonzero pilot address required');
 return value.toLowerCase();
}

// A rejected job must not poison the next lock holder.
function serial(){
 let tail=Promise.resolve();
 return job=>{
  const result=tail.then(job);
  tail=result.catch(()=>{});
  return result;
 };
}

export function juryCandidate({id,claim,evidenceJSON},ledger,pool){
 requireThat(typeof evidenceJSON==='string'&&Buffer.byteLength(evidenceJSON)<=65536,'Exact registered evidenceJSON required');
 const e=JSON.parse(evidenceJSON);
 requireThat(e.id===id&&address(e.contract)===ledger&&address(claim.contract)===ledger&&claim.chainId===61999&&
  e.claim_digest===digest(claim)&&e.submission_hash===claim.submission_hash,'Wrong signed claim or ledger');
 requireThat(e.evidence_kind==='formal'&&e.verification==='verified'&&!e.ratchet,'Only verified formal claims can enter this pilot');
 const keys=pipelineClaimKeys({id,claim,evidence:e});
 requireThat(keys.known&&contributionPathPair([claim.submission_path,e.artifact_path])&&
  Array.isArray(e.dependencies)&&e.dependencies.every(dep=>typeof dep==='string'&&dep)&&
  [e.statement_hash,e.bundle_hash,e.artifact_hash,e.proposition_hash].every(h=>typeof h==='string'&&hash.test(h)),
  'Incomplete conflict keys');
 keys.artifact=e.artifact_hash;
 keys.proposition=e.proposition_hash;
 const binding={ledger,...(pool===null?{}:{pool}),key:id,digest:digest(evidenceJSON)};
 const reservation={...binding,statement_hash:e.statement_hash,bundle_hash:e.bundle_hash,artifact_hash:e.artifact_hash};
 return {id,keys,binding,reservation,args:[id,evidenceJSON]};
}

function assignmentOf(value,binding,juries){
 const {jury,context,round,status,...identity}=value;
 requireThat(isDeepStrictEqual(identity,binding)&&juries.includes(jury)&&zero(round)&&
  typeof context==='string'&&hash.test(context)&&['assigned','consumed','closed'].includes(status),
  'Unbound jury assignment');
 return {route:{...binding,jury,context,round:0},status};
}

function verdictOf(value,route){
 const {verdict,round,...identity}=value;
 requireThat(zero(round)&&isDeepStrictEqual({...identity,round:0},route)&&typeof verdict?.accept==='boolean'&&
  bands.every(field=>band(verdict[field]))&&
  typeof verdict.reason==='string'&&Array.isArray(verdict.evidence_refs)&&verdict.evidence_refs.includes(route.key),
  'Jury result does not match the finalized assignment');
 return verdict;
}

/**
 * Run one ordered pass on one ledger. Caller holds the executor lock across processes,
 * supplies all outstanding assignments and earlier unresolved claims, and has verified
 * wallet intake, claim signatures, eligibility and registration. Never signs a retry.
 *
 * claims: [{id, claim, evidenceJSON}] with the signed claim and exact registered witness.
 * io.client: runtime.clientFor executor; io.load(key) returns a journal or null/undefined.
 * io.save(key, snapshot) must durably replace that one journal before resolving.
 * Results stay in input order. 'pending' requires reconciliation, never merge/credit.
 */
export async function dispatchParallelJuries({ledger,pool,sender,juries,claims,io}){
 ledger=address(ledger);pool=address(pool);sender=address(sender);
 juries=juries.map(address);
 requireThat(juries.length>=2&&juries.length<=4&&new Set([ledger,pool,sender,...juries]).size===juries.length+3,
  'Two to four distinct pilot juries required');
 requireThat(Array.isArray(claims)&&claims.every(c=>typeof c?.id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(c.id))&&
  new Set(claims.map(c=>c.id)).size===claims.length,'Unique claim IDs required');
 requireThat(typeof io.load==='function'&&typeof io.save==='function'&&typeof io.client.writeContractWithIntent==='function',
  'Durable journal and intent-aware executor required');
 requireThat(address(io.client.account?.address??io.client.account)===sender,'Wrong pilot signing account');
 requireThat(!activeSenders.has(sender),'Pilot executor already in use');
 activeSenders.add(sender);
 try{
  requireThat(await io.client.getChainId()===61999,'Wrong pilot chain');
  return await runPass({ledger,pool,sender,juries,claims,io});
 }finally{activeSenders.delete(sender);}
}

async function runPass({ledger,pool,sender,juries,claims,io}){
 const writePool=serial(),writeLedger=serial(),broadcast=serial();
 const client=Object.create(io.client);
 // The signer chooses its nonce inside writeContractWithIntent. Release this lock
 // as soon as the hash returns; native polling of judge must overlap its peer.
 client.writeContractWithIntent=(...args)=>broadcast(()=>io.client.writeContractWithIntent(...args));
 const view=(address,method,...args)=>read(client,address,method,args);
 requireThat(isDeepStrictEqual(await view(ledger,'jury_config'),{pool,juries})&&await view(pool,'get_executor')===sender,
  'Unexpected finalized jury configuration or pool executor');
 const assigned=id=>view(ledger,'jury_assignment',id);
 const held=[],fresh=[],ahead=[],results=[],busy=new Set();
 let unavailable=0;

 for(const claim of claims){
  const row={id:claim.id,status:'blocked'};
  results.push(row);
  let task;
  try{task=juryCandidate(claim,ledger,pool);}
  catch(error){
   row.reason=safeError(error);
   ahead.push({id:claim.id,known:false});
   continue;
  }
  const conflict=pipelineConflict(task.keys,ahead);
  const related=ahead.find(k=>k.artifact===task.keys.artifact||k.proposition===task.keys.proposition);
  ahead.push(task.keys); // Includes earlier blocked claims, even in a chain of conflicts.
  task.row=row;
  row.reason='All jury slots are held';
  let observed=false;
  try{
   // A previous run may have lost the assignment hash. Recover occupied slots
   // first, even when their claims occur later in this pass.
   const native=await assigned(task.id);
   if(!empty(native))task.assignment=assignmentOf(native,task.binding,juries);
   task.occupied=task.assignment?.status==='assigned';
   observed=true;
   if(conflict||related){
    if(task.occupied)unavailable++;
    row.reason=conflict??`same artifact or proposition as ${related.id}`;
    continue;
   }
   task.key=ledger+':'+task.id+':r0';
   const identity={...task.binding,round:0,sender,juries};
   task.journal=structuredClone(await io.load(task.key)??{identity,transactions:{}});
   const {transactions}=task.journal;
   requireThat(isDeepStrictEqual(task.journal.identity,identity)&&transactions&&typeof transactions==='object'&&!Array.isArray(transactions),
    'Wrong claim, round, evidence or deployment in journal');
   if(!task.assignment&&Object.hasOwn(transactions,'assign_jury'))task.occupied=true;
   (task.occupied?held:fresh).push(task);
  }catch(error){
   if(!observed||task.occupied)unavailable++;
   Object.assign(row,{status:'pending',reason:safeError(error)});
  }
 }

 async function processClaim(task){
  const {id,args,binding,reservation,row,key,journal}=task;
  const {transactions}=journal;
  const save=()=>io.save(key,structuredClone(journal));
  const tx=(address,method,values,observed)=>journaledTransaction({
   client,address,sender,method,args:values,transactions,stage:method,save,receiptForm:shortReceipt,
   independent:method==='judge',recoverOnly:observed||Object.hasOwn(transactions,method),
  });
  const record=async()=>requireOpenRecord(await view(ledger,'get',id),args[1],{protocolVersion:6});

  // Keep the reservation order, but let the next pool reservation finalize
  // while the preceding assignment (on another contract) is awaiting finality.
  await writePool(async()=>{
   const state=await record();
   if(task.assignment?.status==='closed'){
    row.status='closed';
    return;
   }
   if(task.assignment?.status!=='consumed'){
    requireThat(state.status==='submitted'&&zero(state.round)&&zero(state.adjudication_started_round)&&
     [-1,'-1'].includes(state.adjudication_finished_round),'Only submitted round zero can be assigned');
   }
   const reserved=()=>view(pool,'reservation',ledger,id);
   const before=await reserved();
   requireThat(empty(before)||isDeepStrictEqual(before,reservation),'Wrong pool reservation');
   await tx(pool,'reserve',[ledger,id],!empty(before)||!!task.assignment||!!transactions.assign_jury);
   requireThat(isDeepStrictEqual(await reserved(),reservation),'Missing finalized pool reservation');
  });
  if(row.status==='closed')return;
  const route=await writeLedger(async()=>{
   task.occupied=task.assignment?.status!=='consumed';
   await tx(ledger,'assign_jury',args,!!task.assignment||!!journal.route);
   const current=assignmentOf(await assigned(id),binding,juries);
   requireThat(current.status!=='closed'&&(!task.assignment||isDeepStrictEqual(task.assignment.route,current.route))&&
    (task.assignment?.status!=='consumed'||current.status==='consumed')&&
    (!journal.route||isDeepStrictEqual(journal.route,current.route)),'Jury assignment changed');
   task.assignment=current;
   task.occupied=current.status==='assigned';
   row.jury=current.route.jury;
   if(task.occupied){
    requireThat(!busy.has(row.jury),'Jury already in use');
    busy.add(row.jury);
   }
   if(!journal.route){journal.route=current.route;await save();}
   return current.route;
  });

  const result=()=>view(route.jury,'result',id);
  const existing=await result();
  if(!empty(existing))verdictOf(existing,route);
  await tx(route.jury,'judge',args,!empty(existing)||!task.occupied||!!transactions.accept_jury);
  const verdict=verdictOf(await result(),route);

  await writeLedger(async()=>{
   const current=assignmentOf(await assigned(id),binding,juries);
   requireThat((task.occupied?current.status!=='closed':current.status==='consumed')&&isDeepStrictEqual(current.route,route),
    'Jury assignment changed before import');
   await tx(ledger,'accept_jury',args,current.status==='consumed');
   const after=assignmentOf(await assigned(id),binding,juries);
   requireThat(after.status==='consumed'&&isDeepStrictEqual(after.route,route),'Jury result was not consumed');
   const state=await record();
   if(zero(state.round)&&state.status==='provisional'){
    requireThat(zero(state.adjudication_finished_round)&&state.verdict?.accept===verdict.accept&&
     bands.every(field=>band(state.verdict[field])&&String(state.verdict[field])===String(verdict[field])),'Ledger verdict differs from jury result');
    row.status='provisional';
   }else{
    // An official appeal or settlement can supersede round zero after a crash.
    requireThat(['challenged','approved','rejected','credited','expired'].includes(state.status)||
     (state.status==='provisional'&&[1,2,'1','2'].includes(state.round)),'Missing provisional decision');
    row.status='closed';
   }
   if(task.occupied)busy.delete(route.jury);
   task.occupied=false;
  });
 }

 const queue=[...held,...fresh];
 async function worker(){
  while(queue.length){
   const task=queue.shift();
   delete task.row.reason;
   try{await processClaim(task);}
   catch(error){
    Object.assign(task.row,{status:'pending',reason:safeError(error)});
    if(task.occupied)return; // This lane may still have a live assignment.
   }
  }
 }
 await Promise.all(juries.slice(unavailable).map(worker));
 return results;
}
