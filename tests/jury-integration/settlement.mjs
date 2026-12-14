// Loopback Studio only. GitHub is an in-memory protected-branch fixture.
import assert from 'node:assert/strict';
import {StudioAuthority} from '../../src/studio.mjs';
import {settleJuryDecision} from '../../github/jury-settlement.mjs';
import {journaledTransaction} from '../../github/journaled-transaction.mjs';
import {shortReceipt} from '../../github/receipt-form.mjs';

export async function settleLocal({event,ledger,pool,juries,client,executor,journal,merge,log}) {
  const {claim,id,evidenceJSON} = event.claim;
  const {repository,pr,head,base,branch,policy} = claim;
  assert.equal(repository,'fixture/open-research');
  const appId = 101, verifierAppId = 102, chainId = 61999;
  const sender = executor.account.address.toLowerCase();
  const key = 'fixture-settlement:' + id;
  const evidence = {id:34,name:'open-mathematics/evidence',app:{id:verifierAppId},head_sha:head,
    status:'completed',conclusion:'success',external_id:'fixture-' + id};
  const report = {id,repository,chainId,contract:ledger,head,base,pr,evidenceJSON,claim:{claim},transactions:{},
    evidenceCheck:{id:evidence.id,head,conclusion:'success',externalId:evidence.external_id}};
  const save = () => journal.save(key,report);
  let merged = false, final;
  const github = {
    repository,
    async request(path,{method,body}) {
      assert.equal(path,'/check-runs');
      assert.equal(method,'POST');
      assert.equal(body.output.summary,event.record.verdict.reason_excerpt);
      assert.equal(body.external_id,event.review.judgeTx);
      return final = {...body,id:35,app:{id:appId}};
    },
    pr:async number => {
      assert.equal(number,pr);
      return {state:merged?'closed':'open',head:{sha:head},base:{ref:branch,sha:base},mergeable:true,
        mergeable_state:'clean',merged,merge_commit_sha:merged?merge:null};
    },
    branchHead:async () => base,
    protection:async () => ({enforce_admins:{enabled:true},required_status_checks:{strict:true,checks:[
      {context:evidence.name,app_id:verifierAppId},{context:'open-mathematics/finalized',app_id:appId}]}}),
    checks:async (_,name) => [name===evidence.name?evidence:final],
    merge:async (number,sha) => {
      assert.equal(merged,false);
      assert.equal(number,pr);
      assert.equal(sha,head);
      assert.equal(journal.load(key).mergeIntent.head,head);
      merged = true;
      return {sha:merge,merged};
    },
    commit:async sha => ({sha,tree:{sha:head},parents:sha===head?[{sha:base}]:[{sha:base},{sha:head}]}),
    canonicalMerge:async (ref,sha) => merged && ref===branch && sha===merge,
  };
  const publisher = new StudioAuthority({github,appId});
  const reads = {};
  const reader = {...client,readContract:async req => {
    reads[req.functionName] = (reads[req.functionName] || 0) + 1;
    return client.readContract(req);
  }};
  const outcome = await settleJuryDecision({event,ledger,pool,juries,sender,policy,chainId,client:reader,
    github,appId,verifierAppId,report,save,publishFinalCheck:d => publisher.publishFinalCheck(d),
    waitWindow:async () => {},expireIfStale:async () => false,
    async tx(stage,method,args,recoverOnly) {
      assert.deepEqual([stage,method,args,recoverOnly],['merge','confirm_merge',[id,head,merge],false]);
      const {hash,receipt} = await journaledTransaction({address:ledger,sender,client:executor,stage,method,args,
        transactions:report.transactions,save,recoverOnly,receiptForm:shortReceipt});
      log('finalized',{label:method,ids:[id],stage,receipt:shortReceipt(receipt)});
      return hash;
    },
  });
  assert.equal(outcome.record.status,'credited');
  assert.equal(outcome.deferred,false);
  const saved = journal.load(key);
  assert.equal(saved.impact.status,'settled');
  assert.equal(saved.record.merge_commit,merge);
  assert.equal(saved.finalizedCheck.receiptHash,event.review.judgeTx);
  assert.ok(reads.jury_settlement>1);
  assert.equal(reads.get,undefined);
  log('verified-worker-settlement',{id,github:'fixture',impact:saved.impact.status,reads});
}
