import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileOpenImpact} from '../github/open-worker.mjs';

const id='pr-1-aaaaaaaaaaaa-111111111111';
const otherId='pr-2-bbbbbbbbbbbb-222222222222';

function paidNote(){
 const mergeCommit='b'.repeat(40);
 const record={evidence:{id,evidence_kind:'research-note',verified_dependencies:[]},
  status:'credited',merge_commit:mergeCommit,verdict:{accept:true,award:'300'},
  award_budget:'300',initial_paid:'300',credited_points:'300',impact_reserve:'0',
  reserve_returned:'0',reserve_settled:true};
 const report={outcome:{status:'credited',mergeCommit},transactions:{merge:{}}};
 const impact={downstream:id,status:'not-requested'};
 const native=async(method,args)=>{
  assert.deepEqual(args,[id]);
  if(method==='get_impact')return impact;
  throw Error('Route proposal failed in Studio');
 };
 return {id,record,report,impact,native,tx:()=>assert.fail('Unexpected transaction')};
}

test('a fully paid note finishes from finalized state even if the routing view is unavailable',async()=>{
 const input=paidNote();
 await reconcileOpenImpact(input);
 assert.deepEqual(input.report.impact,{downstream:id,status:'not-requested'});
 await reconcileOpenImpact(input);
});

test('completing a note requires the exact native merge, paid budget and empty review',async()=>{
 for(const delta of [{status:'approved'},{merge_commit:'f'.repeat(40)},{initial_paid:'240'},
   {award_budget:undefined},{credited_points:'240'},{impact_reserve:'60'},
   {reserve_returned:'1'},{reserve_settled:false},{verdict:{accept:false,award:'300'}},
   {verdict:{accept:true,award:'400'}},{evidence:{id,evidence_kind:'research-note',verified_dependencies:[otherId]}}]){
  const input=paidNote();
  Object.assign(input.record,delta);
  await assert.rejects(reconcileOpenImpact(input),/fully paid award/);
 }
 for(const change of [i=>i.impact.downstream=otherId,i=>i.impact.round=1,i=>i.report.impact={downstream:id,status:'provisional'}]){
  const input=paidNote();
  change(input);
  await assert.rejects(reconcileOpenImpact(input),/fully paid award/);
 }
});

test('formal work and existing impact intents still require the native review',async()=>{
 for(const change of [i=>i.record.evidence.evidence_kind='formal',
   i=>i.report.transactions['impact-r0']={intent:{}},i=>i.report.transactions['settle-impact-r0']={intent:{}}]){
  const input=paidNote();
  change(input);
  await assert.rejects(reconcileOpenImpact(input),/Route proposal failed/);
 }
});

test('a previously reviewed note recovers its original impact receipt',async()=>{
 const input=paidNote(),calls=[];
 const settled={status:'settled',round:0,eligible:[],downstream:id};
 await reconcileOpenImpact({...input,native:async()=>settled,save:async()=>{},
  tx:async(...args)=>calls.push(args),recordState:async({settledImpact})=>assert.equal(settledImpact,settled)});
 assert.deepEqual(calls,[['impact-r0','review_impact',[id,0],true]]);
});
