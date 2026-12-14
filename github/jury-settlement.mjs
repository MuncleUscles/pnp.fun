// Explicit compatible-pilot entry point. The production worker does not call it.
import {isDeepStrictEqual as same} from 'node:util';
import {executeDecision,latestCheck} from '../src/github.mjs';
import {normalize,verifyReceipt} from '../src/studio.mjs';
import {verifyFinalizedJuryDecision} from './jury-authority.mjs';
import {reconcileOpenImpact,requireOpenRecord,runOpenV6Decision,WINDOW_MARGIN_MS} from './open-worker.mjs';

const active = new Set();
const positive = n => Number.isSafeInteger(n) && n>0;
const commit = s => typeof s==='string' && /^[a-f0-9]{40}$/.test(s) && !/^0+$/.test(s);
const evidenceCheck = 'open-mathematics/evidence';
function check(ok,message) { if (!ok) throw Error(message); }
function elapsed(record) {
  const end = Number(record.deadline)*1000+WINDOW_MARGIN_MS;
  check(positive(end) && Date.now()>end,'Challenge window has not elapsed');
}

/**
 * Caller holds the executor lock, authenticates the wallet, signed claim,
 * deployment and independent evidence check, and supplies the durable report.
 * event is the stream's onProvisional event. Its record is never authority.
 * save() persists report. tx(stage,method,args,recoverOnly) is the existing
 * journaled V6 executor callback, including independent impact review. A true
 * recovery flag must never sign. expireIfStale may only use release_unmerged
 * after verifying the original jury registration. Native appeals and retries
 * remain separate. A deferred window, credit or impact needs another pass.
 */
export async function settleJuryDecision({event,client,chainId,ledger,ledgerHash,pool,juries,sender,policy,
  appId,verifierAppId,github,report,save,publishFinalCheck,expireIfStale,tx,waitWindow,deferWindow=true,wait}) {
  const entry = structuredClone(event.claim);
  const {id,claim,evidenceJSON} = entry;
  const {route,judgeTx,importTx,importCall} = structuredClone(event.review);
  const review = {route,judgeTx,importTx,importCall};
  check(positive(appId) && positive(verifierAppId) && positive(claim.pr) && commit(claim.head) && commit(claim.base) &&
    github.repository===claim.repository && chainId===61999 && ledger===claim.contract.toLowerCase() &&
    [save,publishFinalCheck,expireIfStale,tx,waitWindow].every(fn => typeof fn==='function'),
    'Expected the reviewed pilot deployment, publishers and durable settlement callbacks');
  const binding = {id,chainId,repository:claim.repository,pr:claim.pr,head:claim.head,base:claim.base,evidenceJSON};
  const pin = structuredClone({review,ledger,pool,juries,sender,policy,appId,verifierAppId});
  const marker = structuredClone(report.evidenceCheck);
  const planned = Object.hasOwn(report,'juryConfirmation');
  const journaled = Object.hasOwn(report.transactions,'merge');
  const savedStage = structuredClone(report.transactions.merge);
  let confirmed = false, rejected = false, pinned = Object.hasOwn(report,'jurySettlement');
  function unchanged() {
    check(typeof report.contract==='string' && report.contract.toLowerCase()===ledger &&
      Object.entries(binding).every(([k,v]) => report[k]===v) && report.transactions &&
      typeof report.transactions==='object' && !Array.isArray(report.transactions) &&
      (!report.claim || same(report.claim.claim,claim)) && !report.recordAcceptedOnly &&
      !Object.keys(report.transactions).some(s => /^(begin-)?adjudicate-|^expire$/.test(s)),
      'Wrong or incompatible jury settlement report');
    check(same(event.claim,entry) && same(event.review,review) && same(juries,pin.juries) &&
      (event.jury===undefined || event.jury===route.jury) && github.repository===claim.repository &&
      same(report.evidenceCheck,marker) && (pinned ? same(report.jurySettlement,pin) :
        !(report.jurySettlement || report.mergeIntent || report.mergeCommit || report.juryConfirmation || report.transactions.merge)),
      'Changed jury settlement identity or unknown merge history');
  }
  unchanged();
  const proofInput = {chainId,ledger,ledgerHash,pool,juries:pin.juries,sender,policy,id,claim,evidenceJSON,...review};

  // Immutable calls are cached only for this pass. A failed verification
  // exits the pass. Configuration, assignment, enrollment, the record and
  // impact state always come from a fresh finalized read.
  const cache = new Map();
  async function once(key,read) {
    if (!cache.has(key)) cache.set(key,structuredClone(await read()));
    return cache.get(key);
  }

  // Capture the exact mutable record examined by the verifier. A separate
  // second get could already belong to a newer round.
  async function verified() {
    let record;
    const reader = {
      getChainId:() => client.getChainId(),
      getTransaction:({hash}) => once(hash,() => client.getTransaction({hash})),
      readContract:async req => {
        if (['result','reservation','binding','get_executor','members'].includes(req.functionName)) {
          return once(JSON.stringify([req.address,req.functionName,req.args]),() => client.readContract(req));
        }
        const value = await client.readContract(req);
        if (req.functionName==='jury_settlement') record = normalize(value)?.get;
        return value;
      },
    };
    await verifyFinalizedJuryDecision({client:reader,...proofInput});
    unchanged();
    return record;
  }
  async function allowed() {
    const record = await verified();
    check(record.verdict.accept===true && ['provisional','approved','credited'].includes(record.status),
      'Positive finalized jury decision required');
    elapsed(record);
    return record;
  }
  async function checkedWindow(record) {
    await waitWindow(structuredClone(record));
    elapsed(record);
  }
  const native = async (functionName,args) => normalize(await client.readContract({
    address:ledger,functionName,args,transactionHashVariant:'latest-final',
  }));
  async function recordState({settledImpact}={}) {
    const record = await verified();
    requireOpenRecord(record,evidenceJSON,{protocolVersion:6,settledImpact});
    if (!pinned) {
      report.jurySettlement = structuredClone(pin);
      pinned = true;
    }
    if (record.status==='rejected' && !rejected) {
      // The previous run may have lost the response after finalizing a
      // rejection. Require the exact existing call before recording closure.
      await tx('finalize-r0','finalize',[id,0],true);
      unchanged();
      rejected = true;
    }
    if (record.status==='credited') {
      check(commit(report.mergeCommit) && record.merge_commit===report.mergeCommit && report.juryConfirmation,
        'Unknown native jury credit');
      // Keep an observed credit out of the report until its exact merge
      // receipt has been recovered and the canonical commit revalidated.
      if (!confirmed) return record;
    }
    report.record = structuredClone(record);
    report.status = record.status;
    if (settledImpact) report.impact = settledImpact;
    await save();
    return record;
  }

  // runOpenV6Decision asks to recover its review before waiting. A jury
  // review requires both original calls and never creates an adjudicate tx.
  async function decisionTx(stage,method,args,recoverOnly) {
    if (method==='adjudicate') {
      check(stage==='adjudicate-r0' && recoverOnly===true && same(args,[id,0,evidenceJSON]),
        'No serial review or appeal on the jury settlement path');
      return verified();
    }
    check(method==='finalize' && stage==='finalize-r0' && same(args,[id,0]),'Unexpected jury settlement operation');
    const current = await verified();
    elapsed(current);
    check(current.status==='provisional' && current.verdict.accept===false,'Only negative jury decisions may finalize here');
    const result = await tx(stage,method,args,Object.hasOwn(report.transactions,stage));
    rejected = true;
    return result;
  }

  async function impactTx(stage,method,args,recoverOnly=false) {
    if (!recoverOnly) {
      const current = await allowed();
      check(confirmed && current.status==='credited' && current.merge_commit===report.mergeCommit,
        'Current verified credit required before impact settlement');
    }
    return tx(stage,method,args,recoverOnly);
  }

  async function evidenceVisible() {
    const current = latestCheck(await github.checks(claim.head,evidenceCheck),
      {head:claim.head,name:evidenceCheck,appId:verifierAppId});
    check(positive(marker?.id) && marker.head===claim.head && marker.conclusion==='success' &&
      typeof marker.externalId==='string' && marker.externalId && current?.id===marker.id &&
      current.external_id===marker.externalId && current.status==='completed' && current.conclusion==='success',
      'Current verifier-published evidence check required');
  }
  const owns = pr => pr.merged===true && pr.head?.sha===claim.head && pr.base?.ref===claim.branch &&
    report.mergeIntent?.head===claim.head && report.mergeIntent.base===claim.base &&
    (!report.mergeCommit || pr.merge_commit_sha===report.mergeCommit);
  const journal = {
    ownsMerge:(_,pr) => owns(pr),
    async finalizedCheck(value) { report.finalizedCheck = value; await save(); },
    async beforeMerge() {
      report.mergeIntent = {head:claim.head,base:claim.base,at:new Date().toISOString()};
      await save();
    },
    async record(key,merge) {
      check(key===id && commit(merge) && (!report.mergeCommit || report.mergeCommit===merge),'Changed canonical merge');
      report.mergeCommit = merge;
      await save();
    },
  };
  async function confirmMerge(key,head,merge) {
    const args = [id,claim.head,merge];
    check(key===id && head===claim.head && report.mergeCommit===merge,'Wrong jury merge confirmation');
    await evidenceVisible();
    let current = await allowed();
    if (!planned) {
      check(current.status!=='credited' && !journaled && !Object.hasOwn(report,'juryConfirmation') &&
        !Object.hasOwn(report.transactions,'merge'),'Unknown merge transaction');
      report.juryConfirmation = [...args];
      await save();
      current = await allowed();
    }
    // A previous pass can stop after recording the canonical commit but
    // before the journal saves a signing intent. Reconfirm this exact PR on
    // resume. Any existing journal or native credit permits recovery only.
    if (planned && !journaled && current.status!=='credited') {
      const pr = await github.pr(claim.pr);
      check(owns(pr) && pr.merge_commit_sha===merge,'Changed canonical jury merge');
      current = await allowed();
    }
    const saved = report.transactions.merge;
    check(same(report.juryConfirmation,args) && report.mergeCommit===merge &&
      Object.hasOwn(report.transactions,'merge')===journaled && same(saved,savedStage) &&
      (planned || current.status!=='credited'),'Changed jury confirmation intent');
    if (!saved?.receipt) {
      const result = await tx('merge','confirm_merge',[...args],journaled || current.status==='credited');
      unchanged();
      if (result?.creditPending===true) {
        check(report.transactions.merge?.hash,'Missing pending confirmation hash');
        return result;
      }
      check(typeof result==='string' && report.transactions.merge?.hash===result,'Missing journaled confirmation hash');
    }
    const hash = report.transactions.merge.hash;
    check(typeof hash==='string' && /^0x[a-f0-9]{64}$/i.test(hash) && !/^0x0{64}$/.test(hash),'Invalid confirmation hash');
    const receipt = await client.getTransaction({hash});
    check(receipt.from_address?.toLowerCase()===sender.toLowerCase(),'Wrong merge confirmation sender');
    verifyReceipt(receipt,{hash,address:ledger,method:'confirm_merge',args});
    const after = await allowed();
    check(after.status==='credited' && after.merge_commit===merge,'Unconfirmed native jury credit');
    confirmed = true;
  }
  const chain = {
    async finalizedDecision() {
      const record = await allowed();
      const pr = await github.pr(claim.pr);
      if (pr.merged) check(owns(pr),'Unowned canonical merge');
      else check(record.status!=='credited' && !report.mergeCommit && !report.juryConfirmation &&
        await expireIfStale(pr)===false,'Stale or inconsistent jury PR');
      return {id,authority:'genlayer-finalized',leaderOnly:false,validatorAgreement:true,executionSucceeded:true,
        mode:'live',status:'approved',openChallenges:0,deadline:Number(record.deadline)*1000,
        repository:claim.repository,pr:claim.pr,head:claim.head,base:claim.base,branch:claim.branch,
        reason:record.verdict.reason_excerpt,appId,verifierAppId,receiptHash:judgeTx,importTx};
    },
    async publishFinalCheck(decision) {
      await evidenceVisible();
      await allowed();
      return publishFinalCheck(structuredClone(decision));
    },
    confirmMerge,
  };
  async function mergeAccepted() {
    const guarded = Object.create(github);
    guarded.merge = async (pr,head) => {
      await evidenceVisible();
      const record = await allowed();
      check(record.status!=='credited' && !report.mergeCommit && !report.juryConfirmation &&
        report.mergeIntent?.head===head && report.mergeIntent.base===claim.base,'Unexpected credit or changed merge intent');
      return github.merge(pr,head);
    };
    return executeDecision({id,chain,github:guarded,journal,evidenceCheck,wait});
  }

  check(!active.has(ledger),'Ledger settlement already active');
  active.add(ledger);
  try {
    return await runOpenV6Decision({id,report,claim,native,github,tx:decisionTx,recordState,waitWindow:checkedWindow,
      expireIfStale,mergeAccepted,deferWindow,resumeMerge:true,
      reconcileImpact:record => reconcileOpenImpact({id,record,report,native,tx:impactTx,waitWindow:checkedWindow,recordState,
        save,witness:evidenceJSON,deferWindow})});
  } finally { active.delete(ledger); }
}
