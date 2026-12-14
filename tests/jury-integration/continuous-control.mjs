// Disposable single-ledger V6 control. The caller restricts destinations,
// serializes broadcasts per signer and supplies only finalized contract views.
import assert from 'node:assert/strict';
import {digest} from '../../src/security.mjs';
import {validateOpenClaim} from '../../src/open-research.mjs';
import {journaledTransaction} from '../../github/journaled-transaction.mjs';
import {claimHistoryBound,requireOpenRecord,WINDOW_MARGIN_MS} from '../../github/open-worker.mjs';
import {shortReceipt} from '../../github/receipt-form.mjs';
import {planJuryGroups} from '../../github/jury-pipeline.mjs';

const active=new Set();
const zero=n=>n===0||n==='0';
const mergeFor=id=>digest('merge:'+id).slice(0,40);

function validateInputs(ledger,claims){
  assert.equal(claims.length,6);
  const {problem,policy,protocol_commit:commit}=claims[0].claim;
  const deployment={contract:ledger,branch:'research',chainId:61999,repository:'fixture/open-research',problem,origin:'jury.localhost'};
  const directions=new Set();
  for(const {claim,evidenceJSON} of claims){
    const e=JSON.parse(evidenceJSON),now=Date.parse(e.claim_comment_created_at);
    assert.ok(Number.isSafeInteger(now));
    validateOpenClaim(claim,{deployment,policyHash:policy,descriptor:{protocol:{commit}}},{now});
    assert.deepEqual([e.protocol_commit,e.worker_commit,e.dependencies,e.verified_dependencies,e.verified_trunk_dependencies??[]],
      [commit,commit,[],[],[]]);
    for(const field of ['repository','branch','problem','policy','wallet','pr','head','base'])assert.equal(e[field],claim[field]);
    assert.ok(typeof e.research_direction==='string'&&e.research_direction.trim());
    directions.add(e.research_direction);
  }
  assert.equal(directions.size,claims.length);
  assert.equal(new Set(claims.map(c=>c.claim.wallet.toLowerCase())).size,claims.length);
  assert.equal(new Set(claims.map(c=>c.claim.pr)).size,claims.length);
  assert.deepEqual(planJuryGroups({ledger,pool:null,claims}).held,[]);
}

function reviewed(record,evidenceJSON){
  requireOpenRecord(record,evidenceJSON,{protocolVersion:6});
  assert.ok([record.round,record.adjudication_started_round,record.adjudication_finished_round].every(zero));
  assert.deepEqual([record.challenges,record.challenge_reviews],[[],[]]);
  assert.ok(!record.superseded);
  assert.equal(typeof record.verdict.accept,'boolean');
  for(const field of ['novelty','significance','reusability'])
    assert.ok([0,1,2,3,'0','1','2','3'].includes(record.verdict[field]));
  const deadline=Number(record.deadline)*1000;
  assert.ok(Number.isSafeInteger(deadline)&&deadline>0);
  return record;
}

export async function controlArm({ledger,verifier,executor,clients,store,view,claims,log,wait}){
  assert.ok(!active.has(ledger),'Control ledger already active');
  active.add(ledger);
  try{
    claims=structuredClone(claims);
    validateInputs(ledger,claims);
    assert.equal(new Set([ledger,verifier,executor]).size,3);
    for(const [role,expected] of [['verifier',verifier],['executor',executor]]){
      const client=clients[role];
      assert.equal((client.account?.address??client.account)?.toLowerCase(),expected);
      assert.equal(typeof client.writeContractWithIntent,'function');
    }
    assert.equal(await clients.reader.getChainId(),61999);
    const key=ledger+':control:v1',identity={ledger,verifier,executor,claims:digest(claims)};
    const head=store.load(key)??{identity,startedAt:Date.now()};
    assert.deepEqual(head.identity,identity);
    assert.ok(Number.isSafeInteger(head.startedAt)&&head.startedAt<=Date.now());

    async function run(replay){
      const pending=[],outcomes=new Array(claims.length);
      let writer=Promise.resolve(),failure;
      // Observe all started receipts even when a sibling fails during admission.
      function track(task){
        const joined=task.catch(error=>{failure??=error;});
        pending.push(joined);
        return joined;
      }
      for(const [index,entry] of claims.entries()){
        if(failure)break;
        const {id,claim,evidenceJSON}=entry;
        const rowKey=ledger+':control:'+id;
        let row;
        const notBefore=claimHistoryBound(JSON.parse(evidenceJSON).claim_comment_created_at);
        function save(){
          assert.ok(!replay,'Unexpected journal mutation on replay');
          store.save(rowKey,structuredClone(row));
        }
        async function tx(stage,method,args,{early=false,observed=false}={}){
          const register=method==='register';
          const recoverOnly=replay||observed||!!row.completedAt||Object.hasOwn(row.transactions,stage);
          return journaledTransaction({address:ledger,sender:register?verifier:executor,client:register?clients.verifier:clients.executor,
            method,args,stage,independent:method==='adjudicate',transactions:row.transactions,save,notBefore,
            recoverOnly,receiptForm:shortReceipt,acceptAccepted:early&&!recoverOnly});
        }
        async function release(stage,method,args){
          const first=await tx(stage,method,args,{early:true});
          // Do not return the finality promise directly: that would block the
          // next registration on finality instead of majority acceptance.
          return {final:first.receipt?first:track(tx(stage,method,args,{observed:true}))};
        }
        const read=async()=>reviewed(await view(ledger,'get',id),evidenceJSON);
        async function settle(before){
          const current=await read();
          assert.deepEqual(current.verdict,before.verdict);
          assert.equal(current.deadline,before.deadline);
          const {accept,novelty,significance,reusability}=current.verdict;
          const status=accept?'credited':'rejected',merge=mergeFor(id);
          assert.ok(current.status==='provisional'||current.status===status);
          assert.ok(Date.now()>=Number(current.deadline)*1000+WINDOW_MARGIN_MS);
          const observed=current.status===status;
          const terminal=accept?await tx('merge','confirm_merge',[id,claim.head,merge],{observed}):
            await tx('finalize-r0','finalize',[id,0],{observed});
          assert.ok(terminal.receipt);
          const record=await read();
          assert.equal(record.status,status);
          assert.deepEqual(record.verdict,current.verdict);
          const points=record.credited_points;
          if(accept){
            const impact=await view(ledger,'get_impact',id);
            assert.ok(impact);
            requireOpenRecord(record,evidenceJSON,{protocolVersion:6,settledImpact:impact});
            assert.equal(record.merge_commit,merge);
            assert.equal(record.reserve_returned,record.impact_reserve);
            assert.deepEqual([impact.eligible,impact.allocations,impact.recipient_allocations,impact.paid_points],[[],[],[],'0']);
            assert.equal(BigInt(record.initial_paid)+BigInt(record.reserve_returned),BigInt(record.award_budget));
            assert.equal(points,record.award_budget);
          }else assert.equal(points,'0');
          assert.equal((await view(ledger,'get_points',claim.wallet)).points,points);
          const report={id,status,completedAt:row.completedAt??new Date().toISOString(),terminalTx:terminal.hash,points};
          if(!row.completedAt){row.completedAt=report.completedAt;save();}
          outcomes[index]={report,decision:accept,band:{novelty,significance,reusability}};
        }
        try{
          row=store.load(rowKey)??{pin:digest(entry),transactions:{}};
          assert.equal(row.pin,digest(entry));
          if(replay)assert.ok(Number.isFinite(Date.parse(row.completedAt)));
          const registration=await release('register','register',[evidenceJSON]);
          if(failure)break;
          const vote=await release('adjudicate-r0','adjudicate',[id,0,evidenceJSON]);
          track((async()=>{
            const pair=await Promise.all([registration.final,vote.final]);
            if(failure)return;
            assert.ok(pair.every(tx=>tx?.receipt));
            const before=await read();
            const remaining=Number(before.deadline)*1000+WINDOW_MARGIN_MS+100-Date.now();
            assert.ok(remaining<=15*60_000,'Unexpected control deadline');
            if(remaining>0)await wait(remaining);
            // Join only due terminal calls. Waiting for a challenge deadline
            // never holds the settlement writer or the next independent pair.
            writer=writer.then(()=>failure?undefined:settle(before));
            await writer;
          })());
        }catch(error){failure??=error;break;}
      }
      await Promise.all(pending);
      if(failure)throw failure;
      return {decisions:outcomes.map(r=>r.decision),bands:outcomes.map(r=>r.band),reports:outcomes.map(r=>r.report)};
    }

    if(head.elapsedMs===undefined){
      store.save(key,head);
      const measured=await run(false);
      head.elapsedMs=Date.now()-head.startedAt;
      head.summary=digest(measured);
      store.save(key,head);
      log('control-complete',{elapsedMs:head.elapsedMs,...measured});
    }
    const replay=await run(true);
    assert.equal(digest(replay),head.summary);
    log('control-replay',{completed:replay.reports.length});
    return {elapsedMs:head.elapsedMs,...replay};
  }finally{active.delete(ledger);}
}
