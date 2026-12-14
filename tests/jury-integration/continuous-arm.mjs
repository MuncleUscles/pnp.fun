// Disposable Studio fixtures only. The caller owns the deployment allowlist,
// signer serialization and request budget. GitHub never leaves the local store.
import assert from 'node:assert/strict';
import {digest} from '../../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH,validateOpenClaim} from '../../src/open-research.mjs';
import {StudioAuthority} from '../../src/studio.mjs';
import {runContinuousCanary} from '../../github/jury-coordinator.mjs';
import {verifyJuryRegistration} from '../../github/jury-expiry.mjs';
import {planJuryGroups} from '../../github/jury-pipeline.mjs';
import {settleJuryDecision} from '../../github/jury-settlement.mjs';
import {journaledTransaction} from '../../github/journaled-transaction.mjs';
import {claimHistoryBound,recordCompletionPoints,WINDOW_MARGIN_MS} from '../../github/open-worker.mjs';
import {shortReceipt} from '../../github/receipt-form.mjs';

const repository='fixture/open-research',appId=101,verifierAppId=102,chainId=61999;
const evidenceName='open-mathematics/evidence',finalName='open-mathematics/finalized';
const ledgerHash=CONTINUOUS_JURY_LEDGER_HASH;
const mergeFor=id=>digest('merge:'+id).slice(0,40);

// Each synthetic PR has a private branch snapshot. Persist the merge separately
// from its confirmation intent so a lost response can never merge a second time.
function fixtureGitHub({report,event,load,save,readReport}){
 const {id,head,base,pr,contract}=report,{branch}=event.claim.claim;
 const key=contract+':fixture-merge:'+id,merge=mergeFor(id);
 const merged=()=>{
  const saved=load(key);
  if(saved==null)return false;
  assert.deepEqual(saved,{id,head,base,merge});
  return true;
 };
 const evidence={id:report.evidenceCheck.id,name:evidenceName,head_sha:head,app:{id:verifierAppId},
  external_id:digest(event.claim.evidenceJSON),status:'completed',conclusion:'success'};
 let final;
 return {
  repository,
  async request(path,{method,body}){
   assert.deepEqual([path,method,body.name,body.head_sha,body.external_id],
    ['/check-runs','POST',finalName,head,event.review.judgeTx]);
   return final={...body,id:35,app:{id:appId}};
  },
  async pr(number){
   assert.equal(number,pr);
   const done=merged();
   return {state:done?'closed':'open',head:{sha:head},base:{ref:branch,sha:base},mergeable:true,
    mergeable_state:'clean',merged:done,merge_commit_sha:done?merge:null};
  },
  branchHead:async()=>base,
  protection:async()=>({enforce_admins:{enabled:true},required_status_checks:{strict:true,checks:[
   {context:evidenceName,app_id:verifierAppId},{context:finalName,app_id:appId}]}}),
  checks:async(_,name)=>[name===evidenceName?evidence:final],
  async merge(number,sha){
   assert.deepEqual([number,sha,merged()],[pr,head,false]);
   const saved=readReport(event.claim);
   assert.equal(saved.mergeIntent.head,head);
   assert.equal(saved.finalizedCheck.receiptHash,event.review.judgeTx);
   save(key,{id,head,base,merge});
   return {merged:true,sha:merge};
  },
  commit:async sha=>({sha,tree:{sha:head},parents:sha===head?[{sha:base}]:[{sha:base},{sha:head}]}),
  canonicalMerge:async(ref,sha)=>merged()&&ref===branch&&sha===merge,
 };
}

// store.load/save are synchronous durable JSON snapshots. view and the reader
// expose finalized state. Operator clients must implement journaled signing,
// history and receipt lookup. wait(ms) must advance wall time through deadlines.
export async function continuousArm({ledger,juries,verifier,executor,clients,store,view,claims,log,wait}){
 assert.equal(juries.length,2);
 assert.equal(claims.length,6);
 assert.ok([wait,log,view,store?.load,store?.save,clients?.reader?.readContract,
  clients?.executor?.writeContractWithIntent,clients?.verifier?.writeContractWithIntent].every(f=>typeof f==='function'));
 claims=structuredClone(claims);
 const {policy,problem,domain,protocol_commit:protocolSha}=claims[0].claim;
 const config={continuous:true,ledger,pool:null,juries,verifier,executor,chainId,repository,policy,protocolSha,
  maxClaims:claims.length};
 const deployment={contract:ledger,branch:'research',chainId,repository,problem,origin:domain};
 const entries=new Map(claims.map(e=>[e.id,e]));
 for(const {claim,evidenceJSON} of claims){
  const e=JSON.parse(evidenceJSON),now=Date.parse(e.claim_comment_created_at);
  assert.ok(Number.isSafeInteger(now));
  validateOpenClaim(claim,{deployment,policyHash:policy,descriptor:{protocol:{commit:protocolSha}}},{now});
  assert.deepEqual([e.protocol_commit,e.worker_commit,e.dependencies,e.verified_dependencies,e.verified_trunk_dependencies??[]],
   [protocolSha,protocolSha,[],[],[]]);
  for(const field of ['repository','branch','problem','policy','wallet','pr','head','base'])assert.equal(e[field],claim[field]);
 }
 assert.equal(planJuryGroups({ledger,pool:null,claims}).held.length,0);
 for(const field of ['research_direction','wallet','pr'])
  assert.equal(new Set(claims.map(c=>JSON.parse(c.evidenceJSON)[field])).size,claims.length);
 const {load,save}=store;
 const key=id=>ledger+':fixture-report:'+id,indexKey=ledger+':fixture-index';
 const readReport=entry=>structuredClone(load(key(entry.id)));
 const current=async()=>{
  assert.equal(await clients.reader.getChainId(),chainId);
  assert.equal((await view(ledger,'get_upgrade_state')).current_code_hash,ledgerHash);
 };
 const arm=(entry,pin)=>{
  const {id,claim,evidenceJSON}=entry,{pr,head,base}=claim;
  assert.ok(readReport(entry)==null);
  save(key(id),{id,repository,chainId,contract:ledger,head,base,pr,claim:{claim},evidenceJSON,juryCanary:pin,
   evidenceCheck:{id:34,head,conclusion:'success',externalId:digest(evidenceJSON)},transactions:{}});
 };
 const checkEntry=(entry,report,pin)=>{
  assert.equal(digest(entry),digest(entries.get(entry.id)));
  assert.equal(report.juryCanary,pin);
  assert.equal(digest(report.evidenceJSON),digest(entry.evidenceJSON));
  assert.equal(digest(report.claim.claim),digest(entry.claim));
 };
 const summary=r=>({id:r.id,status:r.status,completedAt:r.completedAt,points:r.prCreditedPoints,
  terminalTx:r.transactions[r.status==='credited'?'merge':'finalize-r0'].hash,reportHash:digest(r)});
 const verifyIndex=report=>{
  const item=summary(report),index=load(indexKey)??[];
  const prior=index.find(i=>i.id===item.id);
  if(prior)assert.deepEqual(prior,item);
  else save(indexKey,[...index,item]);
  return load(indexKey).some(i=>i.id===item.id&&i.reportHash===item.reportHash);
 };
 async function finish(entry,pin,event){
  const {id,claim,evidenceJSON}=entry,report=readReport(entry);
  checkEntry(entry,report,pin);
  const persist=()=>save(key(id),structuredClone(report));
  const base={event,ledger,ledgerHash,pool:null,juries,verifier,sender:executor,policy,chainId,client:clients.reader};
  await verifyJuryRegistration(base);
  if(report.juryRegistration)assert.equal(digest(report.juryRegistration),digest(event.registration));
  else { report.juryRegistration=event.registration;persist(); }
  const github=fixtureGitHub({report,event,load,save,readReport});
  const publisher=new StudioAuthority({github,appId});
  async function tx(stage,method,args,recoverOnly=false){
   assert.deepEqual([stage,method,args],method==='finalize'?['finalize-r0','finalize',[id,0]]:
    ['merge','confirm_merge',[id,claim.head,mergeFor(id)]]);
   const result=await journaledTransaction({address:ledger,sender:executor,client:clients.executor,
    stage,method,args,recoverOnly,transactions:report.transactions,save:persist,receiptForm:shortReceipt,
    notBefore:claimHistoryBound(JSON.parse(evidenceJSON).claim_comment_created_at)});
   return result.hash;
  }
  const due=record=>Number(record.deadline)*1000+WINDOW_MARGIN_MS+100;
  const outcome=await settleJuryDecision({...base,github,appId,verifierAppId,report,save:persist,tx,wait,
   publishFinalCheck:d=>publisher.publishFinalCheck(d),expireIfStale:async()=>false,
   async waitWindow(record){
    const remaining=due(record)-Date.now();
    if(remaining>0)await wait(remaining);
   }});
  if(outcome.windowDeferred)return {id,due:due(outcome.record)};
  assert.ok(!outcome.deferred&&!outcome.creditPending);
  assert.equal(report.status,outcome.rejected?'rejected':'credited');
  recordCompletionPoints(report,await view(ledger,'get_points',claim.wallet));
  assert.equal(report.points.points,report.prCreditedPoints);
  report.completedAt=new Date().toISOString();
  persist();
  return {id,status:report.status,complete:true};
 }
 const deny=()=>assert.fail('Attempted new operation on completed jury replay');
 const blocked=source=>Object.assign(Object.create(source),{writeContractWithIntent:deny});
 const run=(replay=false)=>runContinuousCanary({config,store,view,wait,current,readReport,checkEntry,verifyIndex,
  clients:replay?{...clients,executor:blocked(clients.executor),verifier:blocked(clients.verifier)}:clients,
  arm:replay?deny:arm,finish:replay?deny:finish,queue:{stop(){},take:({ahead,limit})=>{
   assert.equal(digest(ahead),digest(claims.slice(0,ahead.length)));
   return structuredClone(claims.slice(ahead.length,ahead.length+limit));
  }}});
 const prior=load(ledger+':continuous:v1')?.claims??[];
 assert.equal(digest(prior),digest(claims.slice(0,prior.length)));
 const start=Date.now();
 const result=await run();
 const elapsedMs=Date.now()-start;
 assert.deepEqual([result.count,result.pending,result.unresolved,result.imported],[6,0,0,6]);
 const reports=claims.map(readReport);
 const index=load(indexKey);
 assert.equal(index.length,claims.length);
 const items=load(ledger+':outbox:v1').items;
 assert.equal(items.length,claims.length);
 for(const t of items){
  const report=reports[t.index];
  assert.deepEqual([t.id,t.done,t.completedAt],[report.id,report.status,report.completedAt]);
  assert.deepEqual(index.find(i=>i.id===t.id),summary(report));
 }
 const output={elapsedMs,counts:result.counts,reports:reports.map(summary),
  decisions:reports.map(r=>r.record.verdict.accept),
  bands:reports.map(({record:{verdict:{novelty,significance,reusability}}})=>({novelty,significance,reusability}))};
 log('continuous-complete',output);
 const replay=await run(true);
 assert.deepEqual([replay.pending,replay.unresolved,replay.counts.newDecisions],[0,0,0]);
 assert.deepEqual(replay.counts.closed,result.counts.closed);
 assert.deepEqual(load(indexKey),index);
 log('continuous-replay',{counts:replay.counts});
 return output;
}
