// The only producer of fresh work is a verified prepared queue. The worker
// owns one bounded append-only run under the existing research-executor lock.
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from '../src/security.mjs';
import {claimHistoryBound} from './open-worker.mjs';
import {juryWriter} from './jury-pipeline.mjs';
import {runContinuousJury} from './jury-continuous.mjs';
import {createJuryOutbox} from './jury-outbox.mjs';
import {PIPELINE_RESCAN_MS} from './open-batch-drain.mjs';

const active=new Set();
function need(condition,message){if(!condition)throw Error(message);}

export async function runContinuousCanary({config,clients,store,view,queue,readReport,current,arm,
 checkEntry,finish,reject,disarm,wait,signal,verifyIndex}){
 const {ledger,pool,juries,verifier,executor,maxClaims}=config;
 need(config.continuous===true&&pool===null&&config.chainId===61999&&
  Number.isSafeInteger(maxClaims)&&maxClaims>=2&&maxClaims<=32&&!active.has(ledger)&&
  [current,arm,checkEntry,finish,readReport,view,queue?.take,queue?.stop,store?.load,store?.save].every(f=>typeof f==='function'),
  'Expected one locked, bounded single-ledger coordinator');
 for(const [role,address] of [['verifier',verifier],['executor',executor]]){
  const signer=clients[role]?.account;
  need((signer?.address??signer)?.toLowerCase()===address,'Unexpected jury signing account');
 }
 active.add(ledger);
 try{
  return await run({config,ledger,juries,verifier,executor,maxClaims,clients,store,view,queue,
   readReport,current,arm,checkEntry,finish,reject,disarm,wait,signal,verifyIndex});
 }finally{
  active.delete(ledger);
  queue.stop();
 }
}

async function run({config,ledger,juries,verifier,executor,maxClaims,clients,store,view,queue,
 readReport,current,arm,checkEntry,finish,reject,disarm,wait,signal,verifyIndex}){
 const {load,save}=store;
 // Leave the tail of the 90 minute workflow for final receipts and handoff.
 const intakeUntil=Date.now()+65*60_000,drainUntil=intakeUntil+15*60_000;
 const key=ledger+':continuous:v1',historyBounds=new Map();
 const pinFor=entry=>digest({config,entry});
 const state=()=>view(ledger,'jury_cutover');
 const getClaims=async()=> (await load(key))?.claims??[];
 function remember(entries){
  for(const entry of entries)
   historyBounds.set(entry.id,claimHistoryBound(JSON.parse(entry.evidenceJSON).claim_comment_created_at));
 }
 await current();
 const initial=await state(),prior=await getClaims();
 // Index cursors describe pre-cutover history, and advance only while drained.
 // On recovery verify that the entire delta can be explained by this prefix.
 const delta=Number(initial.records)-Number(initial.indexed_records);
 const awards=Number(initial.credits)-Number(initial.indexed_credits);
 need(typeof initial.enabled==='boolean'&&Number.isSafeInteger(Number(initial.pending))&&
  Number(initial.pending)>=0&&Number(initial.pending)<=prior.length&&
  Number.isSafeInteger(delta)&&delta>=0&&delta<=prior.length&&
  Number.isSafeInteger(awards)&&awards>=0&&awards<=delta,
  'Unaccounted pending jury claims or incomplete history');
 const retiredKey=ledger+':retired:v1';
 async function release(marker){
  const head=await load(key);
  const entries=prior.slice(-marker.ids.length);
  need(!initial.enabled&&Number(initial.pending)===0&&typeof disarm==='function'&&
   marker.snapshot===digest(head)&&head.steps.at(-1)?.op==='register'&&
   same(marker.ids,head.steps.at(-1).ids)&&same(marker.ids,entries.map(e=>e.id)),
   'Pause and drain before releasing retired jury claims');
  for(const entry of entries){
   need(await view(ledger,'jury_enrolled',entry.id)===false&&same(await view(ledger,'jury_assignment',entry.id),{}),
    'Jury assignment appeared during unsigned recovery');
   await disarm(entry,pinFor(entry));
  }
  return {count:prior.length,retired:marker.ids,pending:0,unresolved:0};
 }
 const retired=await load(retiredKey);
 if(retired)return release(retired);
 remember(prior);
 const write=juryWriter({ledger,pool:null,juries,clients,compatible:true,historyBounds,load,save});
 const outbox=createJuryOutbox({ledger,juries,verifier,executor,client:clients.reader,
  getClaims,load,save,view,write,pinFor,readReport,verifyIndex,
  finish:async(...args)=>{await current();return finish(...args);}});
 const beforeRegistration=async(ids,entries)=>{
  need(same(entries.map(e=>e.id),ids),'Changed admission IDs');
  await current();
  need((await state()).enabled===true,'Jury intake paused');
  for(const entry of entries){
   const pin=pinFor(entry),report=await readReport(entry);
   if(!report?.juryCanary)await arm(entry,pin);
   else need(report.juryCanary===pin,'Wrong reserved claim report');
  }
  for(const entry of entries)await checkEntry(entry,await readReport(entry),pinFor(entry));
  await current();
  need((await state()).enabled===true,'Jury paused during admission');
 };
 let rejected=0,cleanup=Promise.resolve(),failure,idleRetries=0;
 const closing=()=>failure||signal?.aborted||Date.now()>=intakeUntil;
 async function whenIdle(){
  const pressure=clients.pressure?.();
  if(!wait||closing()||pressure?.fenced||idleRetries>=2)return false;
  const delay=pressure?.remainingMs||queue.rescanDelay?.();
  if(!Number.isSafeInteger(delay)||delay<=0||delay>PIPELINE_RESCAN_MS||Date.now()+delay>=intakeUntil)return false;
  idleRetries++;
  await wait(delay);
  if(closing())return false;
  await current();
  return true;
 }
 const take=async request=>{
  if(closing()||clients.admissionOpen?.()===false)return [];
  const group=await queue.take(request);
  if(closing()||clients.admissionOpen?.()===false){
   if(group.length)queue.release(group.map(entry=>entry.id));
   return [];
  }
  if(reject&&rejected<maxClaims&&!failure){
   const batch=queue.drainRejectionHints({limit:Math.min(4,maxClaims-rejected)});
   rejected+=batch.length;
   cleanup=cleanup.then(async()=>{
    for(const item of batch){
     if(signal?.aborted||failure||clients.admissionOpen?.()===false)break;
     await current();
     const result=await reject(item);
     need(result?.id===item.id&&result.status==='invalid','Unconfirmed signed rejection');
    }
   }).catch(error=>{failure??=error;});
  }
  if(group.length)idleRetries=0;
  remember(group);
  return group;
 };
 await outbox.resume();
 let result;
 try{
  result=await runContinuousJury({ledger,juries,write,view,load,save,beforeRegistration,take,maxClaims,
   enabled:initial.enabled,signal,onVote:outbox.enqueue,waitForSlot:outbox.waitForSlot,whenIdle});
 }catch(error){failure??=error;}
 // Join already-started work before handing off the executor even on failure.
 queue.stop();
 let progress;
 try{progress=await outbox.flush();}catch(error){failure??=error;}
 await cleanup;
 if(failure)throw failure;
 const claims=await getClaims();
 const unresolved=result.rows.filter(r=>r.status!=='voted');
 if(unresolved.length&&!initial.enabled&&disarm&&!progress.pending&&Number(initial.pending)===0){
  const plan=await load(key);
  // A paused final group may have been pinned and armed but never signed.
  // Never release any group containing a saved intent, enrollment or assignment.
  const unissued=claims.filter(c=>unresolved.some(r=>r.id===c.id&&r.reason==='Paused before registration'));
  const last=plan?.steps.at(-1);
  if(unissued.length===unresolved.length&&last?.op==='register'&&same(unissued.map(c=>c.id),last.ids)&&
      !await load(ledger+':cycle:register:'+(claims.length-unissued.length))){
   await current();
   need((await state()).enabled===false,'Re-enabled during unsigned jury recovery');
   const marker={ids:last.ids,snapshot:digest(plan)};
   await save(retiredKey,marker);
   return release(marker);
  }
 }
 for(let pass=0;wait&&progress.pending&&progress.due!==null&&!signal?.aborted&&pass<maxClaims*4;pass++){
  const delay=progress.due-Date.now();
  if(!Number.isSafeInteger(delay)||delay>15*60_000||Date.now()+Math.max(1000,delay)>=drainUntil)break;
  await wait(Math.max(1000,delay));
  await current();
  progress=await outbox.flush();
 }
 const end=await state();
 need(Number(end.pending)<=progress.pending+unresolved.length&&
  progress.completed.length+progress.pending+unresolved.length===claims.length,
  'Unreconciled continuous jury outcomes');
 return {...progress,count:claims.length,unresolved:unresolved.length,
  held:unresolved.map(({id,reason})=>({id,reason})),
  pressure:clients.pressure?.()??null};
}
