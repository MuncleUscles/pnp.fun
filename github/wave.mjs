// Register waves: several claims registered by one batch call (ResearchV6 pipeline only).
//
// A wave is saved once on the evidence branch as reports/wave-register-<16 hex>.json, named
// by a hash of what it registers, so the same set always means the same file and the same
// call. The order of writes is what keeps one claim from being registered twice:
//   1. the wave file, 2. a pointer and a placeholder in every member's report,
//   3. `sealedAt` in the wave file. Only a sealed wave may be sent.
// A member leaves the wave for its own single register call ("single") only once the wave
// can no longer register it: the wave was never sent and is marked void first, or its call
// finalized and did not register this claim.
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {canonical} from '../src/security.mjs';
import {readEvidenceFile,serializeEvidenceFile} from './evidence-file.mjs';
import {journaledTransaction} from './journaled-transaction.mjs';
import {clean,FinalizedExecutionError} from './runtime.mjs';
import {batchCall,batchFailureReason,batchItemHash,compactBatchReceipt,readRegisterItem} from './batch-ledger.mjs';

export const WAVE_FILE=/^reports\/wave-(register|confirm|finalize)-([0-9a-f]{16})\.json$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const HASH64=/^[0-9a-f]{64}$/;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const sameRef=(value,{file,index})=>plain(value)&&value.file===file&&value.index===index;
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

/** A new wave for `members` ([{id, commentId, input}], input = the exact evidence string). */
export function composeWave({kind='register',deployment:d,members,now=Date.now}){
 if(kind!=='register')throw Error('Only register waves exist');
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
  let parsed;
  try{parsed=JSON.parse(inputs[index]);}catch{}
  if(parsed?.id!==item.id)fail(`item ${index} id`);
 });
 if(waveFileName({kind,deployment:d,items:wave.items})!==file)fail('file name does not match its items');
 if(!plain(wave.transactions))fail('journal');
 if(wave.void!==undefined&&(!plain(wave.void)||typeof wave.void.reason!=='string'))fail('void mark');
 return wave;
}

/** getFile/putFile on the evidence branch, as the worker writes it (read, then PUT with the blob sha). */
export function evidenceStore(github,{message='Record register wave'}={}){
 const getFile=file=>readEvidenceFile(github,file);
 const putFile=async(file,data)=>{
  const old=await getFile(file);
  return github.request(`/contents/${file}`,{method:'PUT',body:{message,branch:'evidence',
   content:serializeEvidenceFile(file,clean(data)).toString('base64'),...(old?{sha:old.sha}:{})}});
 };
 return {getFile,putFile};
}

/**
 * Write one member's pointer and placeholder: `wave.register = {file, index}` and
 * `transactions.register = {wave: {file, index}}`. The placeholder keeps every "is this
 * claim registered" check true, and older workers refuse it instead of sending a second
 * register. Refuses a report that already has either, except this same pointer (a compose
 * that stopped half way and runs again). updatedAt is left alone: the index entry does not
 * change, since it holds no transaction fields.
 */
export async function writeWavePointer({getFile,putFile,id,file,index,sha256}){
 const reportPath=`reports/${id}.json`;
 const report=(await getFile(reportPath))?.data;
 if(!plain(report)||report.id!==id||!plain(report.transactions)||typeof report.evidenceJSON!=='string')
  throw Error(`Report ${reportPath} cannot join a wave`);
 if(sha256!==undefined&&batchItemHash('register',report.evidenceJSON)!==sha256)throw Error(`Report ${reportPath} has other evidence than its wave item`);
 const ref={file,index};
 if(report.wave?.register!==undefined||Object.hasOwn(report.transactions,'register')){
  if(sameRef(report.wave?.register,ref)&&!report.wave.register.single&&isDeepStrictEqual(report.transactions.register,{wave:ref}))return false;
  throw Error(`Report ${reportPath} already has a registration or a wave pointer`);
 }
 report.wave={...(plain(report.wave)?report.wave:{}),register:{...ref}};
 report.transactions.register={wave:{...ref}};
 await putFile(reportPath,report);
 return true;
}

/**
 * Compose a register wave for `members` ([{id, commentId, evidenceJSON}]): the wave file,
 * then every pointer, then the seal. Returns the file name. A file that already exists for
 * the same set (a compose that stopped half way) is reused as it is, never rewritten.
 */
export async function composeRegisterWave({getFile,putFile,deployment,members,now=Date.now}){
 const {file,wave}=composeWave({kind:'register',deployment,now,
  members:members.map(({id,commentId,evidenceJSON})=>({id,commentId,input:evidenceJSON}))});
 let current=(await getFile(file))?.data;
 if(current){
  validateWave(current,{file,kind:'register',deployment});
  if(current.void)throw Error(`Wave ${file} is void and cannot be used again`);
  if(!isDeepStrictEqual(current.items,wave.items))throw Error(`Wave ${file} holds other members`);
 }else{
  await putFile(file,wave);
  current=wave;
 }
 for(const [index,item] of current.items.entries())
  await writeWavePointer({getFile,putFile,id:item.id,file,index,sha256:item.sha256});
 if(!current.sealedAt){
  current.sealedAt=current.updatedAt=new Date(now()).toISOString();
  await putFile(file,current);
 }
 return file;
}

/** The error a member keeps while the contract reports an internal check error for it. */
export function waveInternalError(file,id,reason){
 return Error(`Register wave ${file}: the contract hit an internal check error on claim ${id}. An operator must look before it is sent again. Contract reason: ${reason}`);
}

/**
 * The register stage of a claim that has a wave pointer. Returns {routed:true, hash} when
 * the wave registered this claim, or {routed:false} once the claim has left the wave
 * ("single": the caller then sends today's single register call). Any other outcome throws
 * and leaves the pointer: nothing is sent on another path while the wave may still register it.
 * A batch call is always waited for until FINALIZED.
 */
export async function routeWaveRegister({report,id,evidenceJSON,deployment:d,getFile,putFile,save,native,client,sender,
 recoverOnly=false,timing,transact=journaledTransaction,now=Date.now,log=console}){
 const pointer=report.wave?.register;
 if(!plain(pointer)||pointer.single)return {routed:false};
 const {file,index}=pointer;
 if(!sameRef(report.transactions?.register?.wave,{file,index}))throw Error(`Register wave pointer of ${id} and its placeholder disagree`);
 const wave=(await getFile(file))?.data;
 if(!wave)throw Error(`Register wave ${file} of ${id} is missing`);
 validateWave(wave,{file,kind:'register',deployment:d});
 const member=wave.items[index];
 if(!member||member.id!==id||member.commentId!==report.commentId||member.sha256!==batchItemHash('register',evidenceJSON))
  throw Error(`Register wave ${file} does not hold this claim at ${index}`);
 const at=()=>new Date(now()).toISOString();
 const loadedAt=wave.updatedAt;
 async function saveWave(){wave.updatedAt=at();await putFile(file,wave);}
 async function single(reason,hash){
  pointer.single={reason:String(reason).slice(0,500),at:at(),...(hash?{hash}:{})};
  delete pointer.internal;
  delete report.transactions.register;
  await save();
  log.log(`Claim ${id} leaves register wave ${file} for a single register call: ${pointer.single.reason}`);
  return {routed:false};
 }
 if(wave.void)return single('wave void: '+wave.void.reason);
 // Void only while the wave's own journal is empty: nothing of it can have been sent.
 if(!Object.hasOwn(wave.transactions,'call')&&(recoverOnly||!wave.sealedAt)){
  wave.void={at:at(),reason:recoverOnly?'a recovery-only pass found the wave unsent':'the wave was never sealed'};
  await saveWave();
  return single('wave void: '+wave.void.reason);
 }
 let entry;
 try{
  entry=await transact({client,address:d.contract,sender,method:wave.call.method,args:wave.call.args,independent:false,
   transactions:wave.transactions,stage:'call',save:saveWave,recoverOnly,staleIntentAt:loadedAt,
   notBefore:waveHistoryBound(wave.createdAt),timing,receiptForm:compactBatchReceipt});
 }catch(error){
  // The whole batch finalized as failed: it wrote nothing.
  if(error instanceof FinalizedExecutionError)return single('batch call failed: '+(error.reason??error.message),error.hash);
  throw error;
 }
 const item=await readRegisterItem(native,id,evidenceJSON);
 if(item.applied){
  const registered={wave:{file,index},hash:entry.hash,receipt:entry.receipt};
  if(!isDeepStrictEqual(report.transactions.register,registered)||pointer.internal){
   report.transactions.register=registered;
   delete pointer.internal;
   await save();
  }
  return {routed:true,hash:entry.hash};
 }
 if(item.failure?.internal){
  // An operator alert, not a contributor's rejection: the single call would run the same
  // check and turn it into one. Nothing more is sent until the contract stops reporting it.
  const reason=batchFailureReason(item,'register');
  if(pointer.internal?.reason!==reason||pointer.internal?.hash!==entry.hash){
   pointer.internal={reason,at:at(),hash:entry.hash};
   await save();
  }
  throw waveInternalError(file,id,reason);
 }
 return single(batchFailureReason(item,'register')??'not applied by the batch call',entry.hash);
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
