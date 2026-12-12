// The one place that knows the ResearchV6 batch methods: their names, argument shapes and
// how their results read. The interface may still change after the contract review, so
// every other module goes through these functions and never names a batch method itself.
import {createHash} from 'node:crypto';
import {digest} from '../src/security.mjs';
import {normalize,verifyFinalizedOutcome,verifyReceipt} from '../src/studio.mjs';
import {decodeStudioCalldata} from '../src/studio-client.mjs';

const METHODS={register:'register_batch',confirm:'confirm_merge_batch',finalize:'finalize_batch'};
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const SHA40=/^[0-9a-f]{40}$/;
const sha256=text=>createHash('sha256').update(text,'utf8').digest('hex');
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
// Studio may hand native integers back as decimal strings.
const integer=value=>typeof value==='number'?value:typeof value==='string'&&/^[0-9]{1,15}$/.test(value)?Number(value):NaN;

/** Batch size and register byte limits, or null when the contract has no batch methods or answers oddly. */
export async function readBatchLimits(native){
 let limits;
 try{limits=await native('get_batch_limits',[]);}catch{return null;}
 if(!plain(limits))return null;
 const maxItems=integer(limits.max_items),maxRegisterBytes=integer(limits.max_register_bytes);
 if(!Number.isSafeInteger(maxItems)||maxItems<1||maxItems>64||!Number.isSafeInteger(maxRegisterBytes)||maxRegisterBytes<1)return null;
 return {maxItems,maxRegisterBytes};
}

function requireItem(kind,item){
 const ok=kind==='register'?typeof item==='string'&&item.length>0:
  kind==='confirm'?Array.isArray(item)&&item.length===3&&ID.test(item[0])&&SHA40.test(item[1])&&SHA40.test(item[2]):
  kind==='finalize'?Array.isArray(item)&&item.length===2&&ID.test(item[0])&&Number.isSafeInteger(item[1])&&item[1]>=0:false;
 if(!ok)throw Error(`Malformed ${kind} batch item`);
}

/** The exact contract call for a batch of `kind` ('register', 'confirm' or 'finalize'). */
export function batchCall(kind,items){
 if(!Object.hasOwn(METHODS,kind))throw Error('Unknown batch kind '+kind);
 if(!Array.isArray(items)||!items.length)throw Error('A batch needs at least one item');
 for(const item of items)requireItem(kind,item);
 return {method:METHODS[kind],args:kind==='register'?[[...items]]:[items.map(item=>[...item])]};
}

// The contract's own item digest for confirm and finalize: sorted, compact JSON with
// non-ASCII characters escaped, as Python's json.dumps writes it. Items here are plain
// arrays of ids, hex and integers, so this matches it byte for byte.
const pythonJSON=value=>JSON.stringify(value).replace(/[\u007f-￿]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));

/**
 * sha256 hex of one item. For register it is the contract's evidence hash (of the exact
 * utf-8 bytes sent), the same value a record's digest holds once it is registered.
 */
export function batchItemHash(kind,item){
 requireItem(kind,item);
 return kind==='register'?sha256(item):sha256(pythonJSON(item));
}

/** One claim's batch view: its record (or null) and the held confirm_merge / finalize failures. */
export async function readBatchItem(native,id){
 const answer=await native('get_batch_records',[[id]]);
 const entry=Array.isArray(answer)&&answer.length===1?answer[0]:undefined;
 if(!plain(entry)||entry.id!==id||!(entry.record===null||plain(entry.record))||
  (entry.failures!==undefined&&!plain(entry.failures)))throw Error('Malformed batch record read for '+id);
 return {record:entry.record,failures:entry.failures??{}};
}

// A held failure entry. `at` (contract time, seconds) is kept when the contract sends it;
// an older deployment may not. A register failure is looked up by the hash of the exact
// evidence bytes sent, never by claim id (a malformed item has no trustworthy id).
function failureEntry(entry,method){
 if(!plain(entry))throw Error(`Malformed held ${method} batch failure`);
 if(!Object.keys(entry).length)return null;
 if(typeof entry.error!=='string')throw Error(`Malformed held ${method} batch failure`);
 return {...entry,internal:entry.internal===true};
}

/**
 * Whether the batch registered this exact evidence: a record exists and its digest binds
 * these bytes (the comparison requireOpenRecord makes).
 */
export function registerApplied(item,evidenceJSON){
 return plain(item?.record)&&item.record.digest===digest(evidenceJSON);
}

/**
 * After a FINALIZED register batch: did it register this claim's evidence, and if not, the
 * contract's held failure for exactly these bytes (or null: never seen, or aged out of the
 * failure ring; both mean the claim may be sent again). Two reads at most.
 */
export async function readRegisterItem(native,id,evidenceJSON){
 const item=await readBatchItem(native,id);
 if(registerApplied(item,evidenceJSON))return {applied:true,record:item.record,failure:null};
 const hash=batchItemHash('register',evidenceJSON);
 const failure=failureEntry(await native('get_batch_failure',['register','sha256:'+hash]),'register');
 if(failure&&failure.input_hash!==undefined&&failure.input_hash!==hash)throw Error('Held register failure is for other evidence');
 return {applied:false,record:item.record,failure};
}

/**
 * After a FINALIZED confirm batch: did it settle this claim's merge, and if not, the held
 * confirm_merge failure for this claim, or null. One read. Settled means what a single
 * confirm_merge with these arguments would answer without failing: the record is credited
 * with this merge commit (the field reconcileOpenImpact reads), or it is a settlement
 * rejection of this head (duplicate or superseded ratchet: status rejected and `superseded`;
 * the contract keeps no merge commit for it and replays it as done). A held confirm failure
 * is keyed by claim id for a well-formed item and vanishes once the record's status or round moved on.
 */
export async function readConfirmItem(native,id,{head,mergeCommit}){
 const item=await readBatchItem(native,id);
 const record=item.record;
 const credited=plain(record)&&record.status==='credited'&&record.merge_commit===mergeCommit&&
  (record.evidence?.head===undefined||record.evidence.head===head);
 const settled=plain(record)&&record.status==='rejected'&&record.superseded===true&&record.evidence?.head===head;
 const applied=credited||settled;
 const held=item.failures.confirm_merge;
 const failure=applied||held===undefined?null:failureEntry(held,'confirm_merge');
 // A failure held for other arguments (another head or merge commit) is not this item's.
 if(failure?.input_hash!==undefined&&failure.input_hash!==batchItemHash('confirm',[id,head,mergeCommit]))return {applied,record,failure:null};
 return {applied,record,failure};
}

/** The contract's stored reason for `kind` on this item, or null. */
export function batchFailureReason(item,kind){
 // A read-back (readRegisterItem, readConfirmItem) carries `failure`; a raw readBatchItem carries `failures`.
 const entry=item?.failure??(kind==='register'?undefined:item?.failures?.[kind==='confirm'?'confirm_merge':'finalize']);
 return plain(entry)&&typeof entry.error==='string'&&entry.error?entry.error:null;
}

/**
 * A held failure is what the contract saw at `at`. A reason tied to time (an open dispute
 * window) may no longer hold after the claim's deadline. False only when both are known
 * and the failure was seen before the deadline.
 */
export function failureCurrent(entry,{deadline}={}){
 const at=integer(entry?.at),due=integer(deadline);
 if(!Number.isSafeInteger(at)||!Number.isSafeInteger(due))return true;
 return at>=due;
}

/**
 * Checks that `receipt` (read again from Studio) is a FINALIZED, successful call that carried
 * confirm_merge(id, head, mergeCommit): a single confirm_merge call, or, when `wave` is set
 * ({file, index} as a confirm wave member's report keeps it), the item at wave.index of a
 * confirm_merge_batch call, which must be exactly [id, head, mergeCommit]. Throws otherwise.
 * The record's own state shows whether that item was applied; this only binds the transaction.
 */
export function verifyConfirmMergeReceipt(receipt,{hash,address,id,head,mergeCommit,wave}){
 const args=[id,head,mergeCommit];
 if(wave===undefined||wave===null)return verifyReceipt(receipt,{hash,address,method:'confirm_merge',args});
 if(!plain(wave)||!Number.isSafeInteger(wave.index)||wave.index<0)throw Error('Malformed confirm wave reference');
 verifyFinalizedOutcome(receipt);
 const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
 if(!same(receipt.hash,hash)||!same(receipt.to_address,address))throw Error('Invalid finalized execution receipt');
 let call;
 try{call=normalize(decodeStudioCalldata(Uint8Array.from(receipt.data?.calldata?.raw||[])));}catch{throw Error('Invalid calldata');}
 const items=call?.args?.[0];
 if((call?.method??call?.[''])!==METHODS.confirm||!Array.isArray(call.args)||call.args.length!==1||!Array.isArray(items)||
  !Array.isArray(items[wave.index])||items[wave.index].length!==3||items[wave.index].some((value,at)=>value!==args[at]))
  throw Error('Wrong contract method or contribution');
 return true;
}

// Scalar receipt fields worth keeping. A full register receipt is about 1.4 MB for 37 KB of
// evidence; a batch receipt would be N times that and soon pass the 8 MiB evidence limit.
const RECEIPT_FIELDS=['hash','status','status_name','statusName','result_name','resultName','from_address','to_address','created_at','nonce'];
/** The small form of a batch receipt kept in a wave file and in each member's report. */
export function compactBatchReceipt(receipt){
 if(!plain(receipt))return receipt;
 return Object.fromEntries(RECEIPT_FIELDS.filter(key=>Object.hasOwn(receipt,key)&&
  ['string','number','boolean'].includes(typeof receipt[key])).map(key=>[key,receipt[key]]));
}
