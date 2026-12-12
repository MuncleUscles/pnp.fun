// The ledger tools (freeze-ledger, import-snapshot, import-legacy) verify a credited record's
// merge-confirmation receipt: today's single confirm_merge, or the member's item of a confirm
// wave's confirm_merge_batch, bound by its index (github/batch-ledger.mjs names the method).
import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {verifyConfirmMergeReceipt} from '../github/batch-ledger.mjs';
import {verifyMergeReceipt} from '../scripts/freeze-ledger.mjs';
import {verifyProvenanceReceipt} from '../scripts/import-snapshot.mjs';
import {verifyArchivedMergeReceipt} from '../scripts/import-legacy.mjs';

const contract='0x'+'9'.repeat(40),HASH='0x'+'6'.repeat(64);
const id='pr-1-aaaaaaaaaaaa-111111111111',head='1'.repeat(40),merge='a'.repeat(40);
const other=['pr-2-bbbbbbbbbbbb-222222222222','2'.repeat(40),'b'.repeat(40)];
const record={status:'credited',evidence:{head},merge_commit:merge};
const receiptOf=(method,args,changes={})=>({hash:HASH,from_address:'0x'+'e'.repeat(40),to_address:contract,statusName:'FINALIZED',result:6,
 result_name:'MAJORITY_AGREE',leader_only:false,data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method,args}))]}},
 consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],validators:[]},...changes});
const single=receiptOf('confirm_merge',[id,head,merge]);
const batch=receiptOf('confirm_merge_batch',[[other,[id,head,merge]]]);

// Each tool's own entry point, given the receipt and where the member sits in its wave (index, or none).
const tools={
 'freeze-ledger':(receipt,index)=>verifyMergeReceipt(receipt,{id,record,report:{contract,transactions:{merge:{hash:HASH,
  ...(index===undefined?{}:{wave:{file:'reports/wave-confirm-0000000000000000.json',index}})}}}}),
 'import-snapshot':(receipt,index)=>verifyProvenanceReceipt(receipt,{id,record,provenance:{sourceContract:contract,mergeTransaction:HASH,
  ...(index===undefined?{}:{mergeWaveIndex:index})}}),
 'import-legacy':(receipt,index)=>verifyArchivedMergeReceipt(receipt,{id,record,address:contract,merge:{hash:HASH,
  ...(index===undefined?{}:{wave:{file:'reports/wave-confirm-0000000000000000.json',index}})}}),
};

for(const [name,verify] of Object.entries(tools)){
 test(`${name}: a single confirm_merge still verifies; a wave member verifies at its index; anything else is refused`,()=>{
  assert.equal(verify(single),true);
  assert.equal(verify(batch,1),true);
  assert.throws(()=>verify(batch,0),/Wrong contract method or contribution/,'another member\'s item');
  assert.throws(()=>verify(batch,2),/Wrong contract method or contribution/,'past the end');
  assert.throws(()=>verify(batch),/Wrong contract method or contribution/,'a batch is not a single call');
  assert.throws(()=>verify(single,0),/Wrong contract method or contribution/,'a single call is not a batch');
  assert.throws(()=>verify(receiptOf('confirm_merge_batch',[[other,[id,head,other[2]]]]),1),/Wrong contract method or contribution/,'another merge commit');
  assert.throws(()=>verify(receiptOf('confirm_merge_batch',[[other,[id,other[1],merge]]]),1),/Wrong contract method or contribution/,'another head');
  assert.throws(()=>verify(receiptOf('finalize_batch',[[other,[id,head,merge]]]),1),/Wrong contract method or contribution/,'another batch method');
  assert.throws(()=>verify(receiptOf('confirm_merge_batch',[[other,[id,head,merge,'x']]]),1),/Wrong contract method or contribution/,'an item with extra fields');
  assert.throws(()=>verify({...batch,statusName:'ACCEPTED'},1),/Invalid finalized consensus outcome/);
  assert.throws(()=>verify({...batch,to_address:'0x'+'8'.repeat(40)},1),/Invalid finalized execution receipt/);
 });
}

test('a malformed wave index is refused before any decoding',()=>{
 for(const wave of [{index:-1},{index:'1'},{index:1.5},'1'])
  assert.throws(()=>verifyConfirmMergeReceipt(batch,{hash:HASH,address:contract,id,head,mergeCommit:merge,wave}),/Malformed confirm wave reference/);
});
