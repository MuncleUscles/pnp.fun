// Waves: several claims served by one batch call (ResearchV6 pipeline only). Two kinds:
// register (register_batch, stage `register`) and confirm (confirm_merge_batch, stage `merge`).
//
// A wave is saved once on the evidence branch as reports/wave-<kind>-<16 hex>.json, named
// by a hash of what it sends, so the same set always means the same file and the same call.
// The order of writes is what keeps one claim from being served twice:
//   1. the wave file, 2. a pointer and a placeholder in every member's report,
//   3. `sealedAt` in the wave file. Only a sealed wave may be sent.
// A member leaves the wave for its own single call ("single") only once the wave can no
// longer serve it: the wave was never sent and is marked void first, or its call finalized
// and did not serve this claim.
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {canonical} from '../src/security.mjs';
import {readEvidenceFile,serializeEvidenceFile} from './evidence-file.mjs';
import {journaledTransaction} from './journaled-transaction.mjs';
import {clean,FinalizedExecutionError} from './runtime.mjs';
import {batchCall,batchFailureReason,batchItemHash,compactBatchReceipt,failureCurrent,readBatchItem,readConfirmItem,readRegisterItem,registerApplied} from './batch-ledger.mjs';

export const WAVE_FILE=/^reports\/wave-(register|confirm|finalize)-([0-9a-f]{16})\.json$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const HASH64=/^[0-9a-f]{64}$/;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const sameRef=(value,{file,index})=>plain(value)&&value.file===file&&value.index===index;

// What differs between the kinds. `stage`: the member's journal stage the placeholder holds;
// `pointer`: its key under report.wave; `idOf`: the claim id an input names; `inputOf`: the
// exact input this member's report says it sends, or a reason it cannot join.
const KINDS={
 register:{label:'Register',stage:'register',pointer:'register',single:'register',
  idOf:input=>{try{return JSON.parse(input)?.id;}catch{return undefined;}},
  inputOf:report=>typeof report.evidenceJSON==='string'?report.evidenceJSON:null},
 confirm:{label:'Confirm',stage:'merge',pointer:'merge',single:'confirm_merge',
  idOf:input=>Array.isArray(input)?input[0]:undefined,
  // A confirm member is a merged claim whose confirm_merge was deferred for exactly this head and merge.
  inputOf:report=>{
   const deferred=report.confirmDeferred;
   if(!plain(deferred)||typeof deferred.head!=='string'||typeof deferred.mergeCommit!=='string'||
    report.mergeCommit!==deferred.mergeCommit)return null;
   return [report.id,deferred.head,deferred.mergeCommit];
  }},
};
const kindOf=kind=>{if(!Object.hasOwn(KINDS,kind))throw Error('Unknown wave kind '+kind);return KINDS[kind];};

// Receipt recovery reads operator history back to here; the margin absorbs clock skew
// between this runner and Studio (as claimHistoryBound does for a claim).
const HISTORY_MARGIN_MS=60*60_000;
export function waveHistoryBound(createdAt){
 const created=Date.parse(createdAt??'');
 return Number.isFinite(created)&&created>HISTORY_MARGIN_MS?Math.floor(created)-HISTORY_MARGIN_MS:undefined;
}

/** File name of the wave that sends `items` ([{id, sha256}], in order) for this deployment. */
export function waveFileName({kind,deployment:d,items}){
 const identity=canonical({kind,contract:d.contract,chainId:d.chainId,repository:d.repository,
  items:items.map(({id,sha256})=>({id,sha256}))});
 return `reports/wave-${kind}-${createHash('sha256').update(identity).digest('hex').slice(0,16)}.json`;
}

/**
 * A new wave for `members` ([{id, commentId, input}]). input: the exact evidence string
 * (register) or [id, head, merge commit] (confirm).
 */
export function composeWave({kind='register',deployment:d,members,now=Date.now}){
 kindOf(kind);
 if(!Array.isArray(members)||members.length<2)throw Error('A wave needs at least two members');
 if(new Set(members.map(member=>member.id)).size!==members.length)throw Error('A wave holds each claim once');
 const inputs=members.map(member=>member.input);
 const items=members.map(({id,commentId,input})=>({id,commentId,sha256:batchItemHash(kind,input)}));
 const at=new Date(now()).toISOString();
 const wave={version:1,kind,contract:d.contract,chainId:d.chainId,repository:d.repository,createdAt:at,updatedAt:at,
  items,call:batchCall(kind,inputs),transactions:{}};
 const file=waveFileName({kind,deployment:d,items});
 validateWave(wave,{file,kind,deployment:d});
 return {file,wave};
}

/** Throws a plain Error unless `wave` is exactly the wave its file name and deployment say. */
export function validateWave(wave,{file,kind,deployment:d}){
 const fail=reason=>{throw Error(`Wave ${file} is invalid: ${reason}`);};
 const spec=kindOf(kind);
 const named=typeof file==='string'&&file.match(WAVE_FILE);
 if(!named||named[1]!==kind)fail('file name');
 if(!plain(wave)||wave.version!==1||wave.kind!==kind)fail('version or kind');
 if(wave.contract!==d.contract||wave.chainId!==d.chainId||wave.repository!==d.repository)fail('deployment');
 if(!Array.isArray(wave.items)||!wave.items.length)fail('items');
 for(const item of wave.items){
  if(!plain(item)||!ID.test(item.id??'')||!Number.isSafeInteger(item.commentId)||item.commentId<1||!HASH64.test(item.sha256??''))fail('item shape');
 }
 if(!plain(wave.call)||!Array.isArray(wave.call.args)||!Array.isArray(wave.call.args[0]))fail('call');
 const inputs=wave.call.args[0];
 if(inputs.length!==wave.items.length)fail('call and items differ in length');
 let expected;
 try{expected=batchCall(kind,inputs);}catch(error){fail(error.message);}
 if(!isDeepStrictEqual(wave.call,expected))fail('call');
 wave.items.forEach((item,index)=>{
  if(item.sha256!==batchItemHash(kind,inputs[index]))fail(`item ${index} hash`);
  if(spec.idOf(inputs[index])!==item.id)fail(`item ${index} id`);
 });
 if(waveFileName({kind,deployment:d,items:wave.items})!==file)fail('file name does not match its items');
 if(!plain(wave.transactions))fail('journal');
 if(wave.void!==undefined&&(!plain(wave.void)||typeof wave.void.reason!=='string'))fail('void mark');
 return wave;
}

/** getFile/putFile on the evidence branch, as the worker writes it (read, then PUT with the blob sha). */
export function evidenceStore(github,{message='Record batch wave'}={}){
 const getFile=file=>readEvidenceFile(github,file);
 const putFile=async(file,data)=>{
  const old=await getFile(file);
  return github.request(`/contents/${file}`,{method:'PUT',body:{message,branch:'evidence',
   content:serializeEvidenceFile(file,clean(data)).toString('base64'),...(old?{sha:old.sha}:{})}});
 };
 return {getFile,putFile};
}

/**
 * Write one member's pointer and placeholder: `wave.<register|merge> = {file, index}` and
 * `transactions.<register|merge> = {wave: {file, index}}`. The placeholder keeps every "is
 * this stage started" check true, and older workers refuse it instead of sending the single
 * call. Refuses a report that already has either, except this same pointer (a compose that
 * stopped half way and runs again), and a report whose own input differs from the wave item.
 * updatedAt is left alone: the index entry does not change, since it holds no transaction fields.
 */
export async function writeWavePointer({getFile,putFile,kind='register',id,file,index,sha256}){
 const spec=kindOf(kind),reportPath=`reports/${id}.json`;
 const report=(await getFile(reportPath))?.data;
 const input=plain(report)?spec.inputOf(report):null;
 if(!plain(report)||report.id!==id||!plain(report.transactions)||input===null)throw Error(`Report ${reportPath} cannot join a ${kind} wave`);
 if((sha256!==undefined||kind!=='register')&&batchItemHash(kind,input)!==sha256)throw Error(`Report ${reportPath} has another input than its wave item`);
 const ref={file,index},key=spec.pointer;
 if(report.wave?.[key]!==undefined||Object.hasOwn(report.transactions,spec.stage)){
  if(sameRef(report.wave?.[key],ref)&&!report.wave[key].single&&isDeepStrictEqual(report.transactions[spec.stage],{wave:ref}))return false;
  throw Error(`Report ${reportPath} already has a ${spec.stage} transaction or a wave pointer`);
 }
 report.wave={...(plain(report.wave)?report.wave:{}),[key]:{...ref}};
 report.transactions[spec.stage]={wave:{...ref}};
 await putFile(reportPath,report);
 return true;
}

/**
 * Compose a wave: the wave file, then every pointer, then the seal. Returns the file name.
 * A file that already exists for the same set (a compose that stopped half way) is reused
 * as it is, never rewritten.
 */
async function composeWaveFile({kind,getFile,putFile,deployment,members,now=Date.now}){
 const {file,wave}=composeWave({kind,deployment,now,members});
 let current=(await getFile(file))?.data;
 if(current){
  validateWave(current,{file,kind,deployment});
  if(current.void)throw Error(`Wave ${file} is void and cannot be used again`);
  if(!isDeepStrictEqual(current.items,wave.items))throw Error(`Wave ${file} holds other members`);
 }else{
  await putFile(file,wave);
  current=wave;
 }
 for(const [index,item] of current.items.entries())
  await writeWavePointer({getFile,putFile,kind,id:item.id,file,index,sha256:item.sha256});
 if(!current.sealedAt){
  current.sealedAt=current.updatedAt=new Date(now()).toISOString();
  await putFile(file,current);
 }
 return file;
}

/** A register wave for `members` ([{id, commentId, evidenceJSON}]). */
export function composeRegisterWave({members,...rest}){
 return composeWaveFile({...rest,kind:'register',members:members.map(({id,commentId,evidenceJSON})=>({id,commentId,input:evidenceJSON}))});
}

/** A confirm wave for `members` ([{id, commentId, head, mergeCommit}]): merged claims whose confirm was deferred. */
export function composeConfirmWave({members,...rest}){
 return composeWaveFile({...rest,kind:'confirm',members:members.map(({id,commentId,head,mergeCommit})=>({id,commentId,input:[id,head,mergeCommit]}))});
}

/** The error a member keeps from the contract's internal check error until it is applied or released. */
export function waveInternalError(file,id,reason,kind='register'){
 return Error(`${kindOf(kind).label} wave ${file}: the contract hit an internal check error on claim ${id}. An operator must look before it is sent again. Contract reason: ${reason}`);
}

/**
 * The stage of a claim that has a wave pointer. Returns {routed:true, hash} when the wave
 * served this claim, or {routed:false} once the claim has left the wave ("single": the
 * caller then sends today's single call). Any other outcome throws and leaves the pointer:
 * nothing is sent on another path while the wave may still serve it. A batch call is always
 * waited for until FINALIZED.
 *
 * `release` is the operator's way out of an internal hold (releaseWaveInternalHold): it only
 * reads, and leaves the wave through the same `single` step as every other way out.
 */
async function routeWave({kind,report,id,input,deployment:d,getFile,putFile,save,native,client,sender,
 recoverOnly=false,release=false,timing,transact=journaledTransaction,now=Date.now,log=console}){
 const spec=kindOf(kind),stage=spec.stage,label=spec.label;
 const pointer=report.wave?.[spec.pointer];
 if(release&&!plain(pointer?.internal))throw Error(`Claim ${id} holds no internal ${kind} wave error to release`);
 if(!plain(pointer)||pointer.single)return {routed:false};
 const {file,index}=pointer;
 if(!sameRef(report.transactions?.[stage]?.wave,{file,index}))throw Error(`${label} wave pointer of ${id} and its placeholder disagree`);
 const wave=(await getFile(file))?.data;
 if(!wave)throw Error(`${label} wave ${file} of ${id} is missing`);
 validateWave(wave,{file,kind,deployment:d});
 const member=wave.items[index];
 if(!member||member.id!==id||member.commentId!==report.commentId||member.sha256!==batchItemHash(kind,input))
  throw Error(`${label} wave ${file} does not hold this claim at ${index}`);
 const at=()=>new Date(now()).toISOString();
 const loadedAt=wave.updatedAt;
 async function saveWave(){wave.updatedAt=at();await putFile(file,wave);}
 // `voided`: the claim leaves because its wave was never sent. A misjudged dropped broadcast
 // can void a wave that did land after all, so such a claim reads its record before it
 // takes a failed single register as a rejection (registeredAfterVoid).
 async function single(reason,hash,{voided=false}={}){
  pointer.single={reason:String(reason).slice(0,500),at:at(),...(hash?{hash}:{}),...(voided?{void:true}:{})};
  delete pointer.internal;
  delete report.transactions[stage];
  await save();
  log.log(`Claim ${id} leaves ${kind} wave ${file} for a single ${spec.single} call: ${pointer.single.reason}`);
  return {routed:false};
 }
 // Releasing needs the call FINALIZED and its receipt saved: nothing below may send.
 if(release&&(wave.void||typeof wave.transactions.call?.hash!=='string'||!plain(wave.transactions.call.receipt)))
  throw Error(`${label} wave ${file} has no finalized batch call to release ${id} from`);
 if(wave.void)return single('wave void: '+wave.void.reason,undefined,{voided:true});
 // Void only while the wave's own journal is empty: nothing of it can have been sent.
 if(!Object.hasOwn(wave.transactions,'call')&&(recoverOnly||!wave.sealedAt)){
  wave.void={at:at(),reason:recoverOnly?'a recovery-only pass found the wave unsent':'the wave was never sealed'};
  await saveWave();
  return single('wave void: '+wave.void.reason,undefined,{voided:true});
 }
 let entry;
 try{
  entry=await transact({client,address:d.contract,sender,method:wave.call.method,args:wave.call.args,independent:false,
   // A release only verifies the saved call: the operator's command writes no wave file.
   transactions:wave.transactions,stage:'call',save:release?async()=>{}:saveWave,recoverOnly:recoverOnly||release,staleIntentAt:loadedAt,
   notBefore:waveHistoryBound(wave.createdAt),timing,receiptForm:compactBatchReceipt});
 }catch(error){
  // The whole batch finalized as failed: it wrote nothing.
  if(error instanceof FinalizedExecutionError&&!release)return single('batch call failed: '+(error.reason??error.message),error.hash);
  throw error;
 }
 const item=kind==='register'?await readRegisterItem(native,id,input)
  :await readConfirmItem(native,id,{head:input[1],mergeCommit:input[2]});
 if(release){
  if(item.applied)throw Error(`${label} wave ${file} applied claim ${id}; there is no hold to release, its next pass resolves it`);
  return single(`operator released an internal hold (${pointer.internal.reason})`,entry.hash);
 }
 if(item.applied){
  const served={wave:{file,index},hash:entry.hash,receipt:entry.receipt};
  if(!isDeepStrictEqual(report.transactions[stage],served)||pointer.internal){
   report.transactions[stage]=served;
   delete pointer.internal;
   await save();
  }
  return {routed:true,hash:entry.hash};
 }
 const reason=batchFailureReason(item,kind);
 if(item.failure?.internal){
  // An operator alert, not a contributor's rejection: the single call would run the same
  // check and turn it into one. Nothing more is sent until the item is applied or an
  // operator releases the claim.
  if(pointer.internal?.reason!==reason||pointer.internal?.hash!==entry.hash){
   pointer.internal={reason,at:at(),hash:entry.hash};
   await save();
  }
  throw waveInternalError(file,id,reason,kind);
 }
 // Once held, the claim stays held when the contract's entry is gone: its 64 failure slots
 // are shared and evict the oldest, and nothing about this item has changed since.
 if(plain(pointer.internal))throw waveInternalError(file,id,pointer.internal.reason,kind);
 // A confirm failure was seen at `at`; a reason tied to the window may have passed since.
 if(kind==='confirm'&&item.failure)
  log.log(`Confirm wave ${file}: the held failure for ${id} was ${failureCurrent(item.failure,{deadline:item.record?.deadline})?'current':'seen before the deadline and may be stale'}.`);
 return single(reason??`not applied by the batch call`,entry.hash);
}

/** The register stage of a claim with a register wave pointer (see routeWave). */
export function routeWaveRegister({evidenceJSON,...rest}){
 return routeWave({...rest,kind:'register',input:evidenceJSON});
}

/** The merge stage (confirm_merge [id, head, merge]) of a claim with a confirm wave pointer (see routeWave). */
export function routeWaveConfirm({args,...rest}){
 return routeWave({...rest,kind:'confirm',input:args});
}

/**
 * Operator command behind scripts/release-wave-hold.mjs. Refuses unless the member's pointer
 * carries `internal`, its wave's batch call is saved and verifies as FINALIZED, and the item
 * was not applied; then the claim leaves the wave exactly as a void wave leaves it, and its
 * next pass sends today's single call. Only reads Studio. kind: 'register' or 'confirm'.
 */
export function releaseWaveInternalHold({kind,report,id,deployment:d,...rest}){
 const spec=kindOf(kind);
 const input=plain(report)&&report.id===id?spec.inputOf(report):null;
 if(input===null)throw Error(`Report of ${id} cannot hold a ${kind} wave`);
 return routeWave({...rest,kind,report,id,input,deployment:d,sender:kind==='register'?d.verifier:d.executor,release:true});
}

/**
 * The register stage of a claim that left its register wave because the wave was void.
 * A void wave may have landed after all (a dropped broadcast misjudged), and then a single
 * register fails as a duplicate. Returns null when no record holds this claim's evidence
 * (today's single call goes ahead), else the hash the stage is bound to: the void wave's
 * batch call found in operator history, or else a single register found there
 * (`recoverSingle`, the recovered-registration path; only while no single call is saved).
 * Registered with neither found, it throws for an operator and sends nothing.
 */
export async function registeredAfterVoid({report,id,evidenceJSON,deployment:d,getFile,save,native,client,sender,
 recoverSingle,timing,transact=journaledTransaction}){
 const pointer=report.wave?.register;
 if(!plain(pointer?.single)||pointer.single.void!==true)throw Error(`Claim ${id} did not leave a void register wave`);
 if(!registerApplied(await readBatchItem(native,id),evidenceJSON))return null;
 const {file,index}=pointer;
 const wave=(await getFile(file))?.data;
 if(!wave)throw Error(`Register wave ${file} of ${id} is missing`);
 validateWave(wave,{file,kind:'register',deployment:d});
 if(wave.items[index]?.id!==id||wave.items[index].sha256!==batchItemHash('register',evidenceJSON))
  throw Error(`Register wave ${file} does not hold this claim at ${index}`);
 const saved=report.transactions.register;
 // The void wave keeps its empty journal: its call is looked for in a copy, by its exact intent.
 const scratch=sameRef(saved?.wave,{file,index})&&typeof saved.hash==='string'?{call:{hash:saved.hash}}:{};
 let entry=null;
 try{
  entry=await transact({client,address:d.contract,sender,method:wave.call.method,args:wave.call.args,independent:false,
   transactions:scratch,stage:'call',save:async()=>{},recoverOnly:true,notBefore:waveHistoryBound(wave.createdAt),timing,
   receiptForm:compactBatchReceipt});
 }catch(error){
  if(error?.code!=='RECOVERY_STAGE_MISSING'&&!(error instanceof FinalizedExecutionError))throw error;
 }
 if(entry?.receipt){
  const served={wave:{file,index},hash:entry.hash,receipt:entry.receipt};
  if(!isDeepStrictEqual(saved,served)){
   // A single register that failed as a duplicate is kept as a note, not as the stage.
   if(typeof saved?.hash==='string'&&!saved.wave)pointer.single.duplicateSingle={hash:saved.hash};
   report.transactions.register=served;
   await save();
  }
  return entry.hash;
 }
 if(!Object.hasOwn(report.transactions,'register')&&typeof recoverSingle==='function'){
  const hash=await recoverSingle();
  if(hash)return hash;
 }
 throw Error(`Claim ${id} is registered with this evidence, but neither its void register wave ${file} nor a single register call was found in operator history. An operator must look; nothing is sent.`);
}

/**
 * OPEN_WORKER_WAVE: the most claims one register batch call may hold, 2 to 12. Anything
 * else (unset, 0, 1, 13, text) is off. Only gathering new waves depends on it: a claim
 * that already has a wave pointer follows it with the switch on or off.
 */
export function openWaveSize(env=process.env){
 const text=String(env?.OPEN_WORKER_WAVE??'').trim();
 return /^(?:[2-9]|1[0-2])$/.test(text)?Number(text):0;
}

/**
 * OPEN_WORKER_WAVE_CONFIRM: 1, true or on also gathers merged claims into confirm waves
 * (same size and limits as OPEN_WORKER_WAVE, which it needs). Anything else is off.
 */
export const openWaveConfirm=(env=process.env)=>/^(1|true|on)$/i.test(String(env?.OPEN_WORKER_WAVE_CONFIRM??'').trim());
