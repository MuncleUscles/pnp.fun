import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {juryWriter} from '../github/jury-pipeline.mjs';
import {createJuryOutbox} from '../github/jury-outbox.mjs';
import {shortReceipt} from '../github/receipt-form.mjs';
import {harness,ledger,juries} from './jury-stream-fixture.mjs';
import {config,entries} from './jury-store-fixture.mjs';

const {executor,verifier} = config;
const pinFor = entry => digest({ledger,entry});
const copy = structuredClone;

// Use the actual operation journal, signing-intent boundary and calldata.
// The only network and settlement callbacks here are in-memory fixtures.
export function fixture(ids='ab',{dependencies=false}={}) {
  const claims = entries(ids).map(entry=>{
    const claim = {...entry.claim,wallet:'0x'+digest(entry.id).slice(0,40)};
    return {id:entry.id,claim,evidenceJSON:JSON.stringify({...JSON.parse(entry.evidenceJSON),
      wallet:claim.wallet,claim_digest:digest(claim),research_direction:entry.id,
      ...(dependencies?{dependencies:['prior'],verified_dependencies:[{id:'prior'}]}:{})})};
  });
  const h = harness(claims);
  Object.assign(h.hooks,{atomic:true,continuous:true,enrolled:()=>true});
  const {clients,load,save} = h.options;
  const reports = new Map(), receipts = new Map(), impacts = new Map(), finishes = [], votes = [];
  const write = juryWriter({...h.options,pool:null,compatible:true});
  async function register(first,count) {
    const group = claims.slice(first,first+count);
    const call = {method:'register_and_assign',args:[group.map(c=>c.evidenceJSON)]};
    const {hash} = await write({...call,stage:'register:'+first,address:ledger,ids:group.map(c=>c.id)});
    for (const [i,claim] of group.entries()) {
      const index = first+i, {id,evidenceJSON} = claim;
      reports.set(id,{id,juryCanary:pinFor(claim),evidenceJSON,transactions:{}});
      const {status,...route} = h.rows.get(id).assignment;
      const tx = await write({stage:'judge:'+index+':'+id,ids:[id],address:route.jury,method:'judge',args:[id,evidenceJSON]});
      votes[index] = {claim,index,registration:{...call,hash},route,judgeTx:tx.hash};
    }
  }
  const client = {
    getChainId:async()=>61999,
    async getTransaction({hash}) {
      const tx = h.calls.find(t=>t.hash===hash);
      const source = tx?.sender===verifier ? clients.verifier : clients.executor;
      const r = receipts.has(hash) ? copy(receipts.get(hash)) : await source.getTransaction({hash});
      h.hooks.receipt?.(r,tx);
      return r;
    },
  };
  function complete(entry,event) {
    const {id} = entry, report = reports.get(id), {record} = h.rows.get(id);
    const expired = h.hooks.expire===id, credited = !expired && record.verdict.accept;
    record.adjudication_started_round=record.adjudication_finished_round=record.round;
    const merge = 'd'.repeat(40);
    if (expired) {
      Object.assign(record,{status:'expired',credited_points:'0',expiration_reason:'The signed pull request was closed.'});
      report.juryExpiry={pin:{review:event.review},reason:record.expiration_reason};
    } else if (credited) {
      // A 25-point prior-art holdback and a 45-point reserve split between
      // upstream credit and unused points returned to the contributor.
      Object.assign(record,{status:'credited',milestone_bonus:'100',initial_paid:'255',prior_art_paid:'25',award_budget:'325',
        impact_reserve:'45',reserve_settled:true,reserve_returned:'15',credited_points:'270',merge_commit:merge});
      if(!dependencies)Object.assign(record,{reserve_returned:'45',credited_points:'300'});
      const impact = {status:'settled',downstream:id,source_digest:record.digest,budget:45,
        round:0,band_points:15,returned_points:record.reserve_returned,paid_points:dependencies?'30':'0',
        eligible:dependencies?[{id:'prior'}]:[],allocations:dependencies?[{id:'prior',points:'30',band:2}]:[],
        recipient_allocations:dependencies?[{id:'prior',points:'30'}]:[]};
      impacts.set(id,impact);
      Object.assign(report,{mergeCommit:merge,prCreditedPoints:record.credited_points,prAwardBudget:'325',impact:copy(impact)});
    } else Object.assign(record,{status:'rejected',credited_points:'0'});
    function stage(name,method,args) {
      const hash = '0x'+digest(method+id);
      const receipt = {hash,from_address:executor,to_address:ledger,statusName:'FINALIZED',result:6,
        result_name:'MAJORITY_AGREE',leader_only:false,data:{calldata:{raw:abi.calldata.encode({method,args})}},
        consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
          validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}};
      receipts.set(hash,receipt);
      report.transactions[name] = {hash,receipt:shortReceipt(receipt)};
    }
    if (record.round) stage('adjudicate-r'+record.round,'adjudicate',[id,Number(record.round),entry.evidenceJSON]);
    if (credited) stage('merge','confirm_merge',[id,entry.claim.head,merge]);
    else if (!expired) stage('finalize-r'+record.round,'finalize',[id,Number(record.round)]);
    else if (record.round) stage('expire','release_jury_unmerged',[id,Number(record.round),record.expiration_reason]);
    else stage('expire','release_unmerged',[id,record.expiration_reason]);
    if(credited&&dependencies){
      stage('impact-r0','review_impact',[id,0,entry.evidenceJSON]);
      stage('settle-impact-r0','settle_impact',[id,0]);
    }
    Object.assign(report,{status:record.status,record:copy(record),completedAt:new Date().toISOString(),
      juryRegistration:event.registration,...(record.round?{juryOrigin:event.review}:{jurySettlement:{review:event.review}})});
    h.hooks.completed?.(report,record,impacts.get(id));
    return {id,complete:true,status:record.status};
  }
  const options = {ledger,juries,verifier,executor,client,clients:{...clients,reader:client},getClaims:()=>claims,load,save,write,pinFor,
    view:(address,method,...args)=>method==='get_upgrade_state'?{current_code_hash:CONTINUOUS_JURY_LEDGER_HASH}:
      method==='get_impact'?copy(impacts.get(args[0])):h.options.view(address,method,...args),
    readReport:entry=>copy(reports.get(entry.id)),
    verifyIndex:async report=>h.hooks.verifyIndex ? h.hooks.verifyIndex(report) : true,
    async finish(entry,pin,event) {
      finishes.push(entry.id);
      assert.equal(pin,reports.get(entry.id).juryCanary);
      assert.equal(event.registration.args[0][event.index],entry.evidenceJSON);
      assert.deepEqual(event.review.importCall,{method:'accept_batch',args:[[entry.id],[entry.evidenceJSON]]});
      assert.equal(h.rows.get(entry.id).assignment.status,'consumed');
      return await h.hooks.finish?.(entry,event) ?? complete(entry,event);
    },
  };
  async function open(changes={}) {
    const box = createJuryOutbox({...options,...changes});
    await box.resume();
    return box;
  }
  const imports = () => h.calls.filter(t=>t.method==='accept_batch').map(t=>t.args[0][0]);
  return {...h,options,open,votes,finishes,reports,receipts,claims,register,imports};
}
