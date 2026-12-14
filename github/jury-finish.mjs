// Finalization for the bounded Verified Ethereum canary. The dispatcher's
// handoff is a lookup hint. Only finalized native records authorize actions.
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from '../src/security.mjs';
import {executeDecision,latestCheck} from '../src/github.mjs';
import {StudioAuthority,StudioAuthorityV6} from '../src/studio.mjs';
import {juryLedgerDeployment} from '../src/open-research.mjs';
import {requireOpenRecord,runOpenV6Decision,reconcileOpenImpact} from './open-worker.mjs';
import {staleOpenRecoveryPR} from './open-select.mjs';
import {verifyJuryAppealOrigin} from './jury-authority.mjs';
import {settleJuryDecision} from './jury-settlement.mjs';
import {expireJuryIfStale,verifyJuryRegistration} from './jury-expiry.mjs';

function need(ok,message){if(!ok)throw Error(message);}
const evidenceCheck='open-mathematics/evidence';

export async function finishJuryClaim({jury,problem,github,report,candidate,reader,native,save,requestedRetry,
 tx,waitWindow,check,completeContribution,recordState,mergeJournal,archivedJury=false}){
 const {deployment:d,policyHash:policy}=problem;
 const {event,pool,juries,entry}=jury;
 const {id,claim,evidenceJSON}=entry;
 const {appId,verifierAppId,chainId}=d;
 const ledger=d.contract.toLowerCase(),sender=d.executor.toLowerCase(),verifier=d.verifier.toLowerCase();
 need(juryLedgerDeployment(d)&&same(event.claim,entry)&&same(claim,candidate.claim)&&candidate.id===id&&
  report.juryCanary===jury.pin&&report.evidenceJSON===evidenceJSON&&report.walletIntake?.submitted===true&&
  report.evidenceCheck?.externalId===digest(report.attestation.evidence),'Missing authenticated jury handoff');
 const base={event,ledger,ledgerHash:d.codeHash,pool,juries,sender,verifier,policy,chainId,client:reader,github,report,save,tx};
 const current=(await verifyJuryRegistration(base))??
  requireOpenRecord(await native('get',[id]),evidenceJSON,{protocolVersion:6});
 const round=Number(current.round);
 need([0,1,2].includes(round),'Invalid jury round');
 if(requestedRetry){
  need(round>0&&current.status==='challenged'&&Number(current.adjudication_started_round)===round&&
   Number(current.adjudication_finished_round)<round&&report.transactions['adjudicate-r'+round]?.hash===requestedRetry&&
   report.walletIntake.retries.includes(requestedRetry),'Jury retry requires the exact funded outstanding challenge');
 }
 if(report.juryRegistration)need(same(report.juryRegistration,event.registration),'Changed jury registration');
 else {report.juryRegistration=structuredClone(event.registration);await save();}
 const publisher=new StudioAuthority({github,appId});
 const expire=()=>expireJuryIfStale({...base,deployment:d,appealRound:round});
 async function finishExpiry(){
  need(report.status==='expired','Unconfirmed jury expiry');
  await check('open-mathematics/finalized','failure','Stale contribution expired',
   'The original PR changed before the contribution could be merged.',report.transactions.expire.hash);
  report.completedAt=new Date().toISOString();
  await save();
  return {id,status:'expired',complete:true};
 }
 let outcome;
 // Reconcile a recorded release even if finality already changed the native
 // status to expired. A pending challenge is never eligible for a new release.
 if(report.juryExpiry||['provisional','approved'].includes(current.status)&&!report.mergeIntent&&
   (!round||await staleOpenRecoveryPR({github,candidate,pr:await github.pr(claim.pr),
    authorId:report.attestation.evidence.github_author_id,deployment:d}))){
  // The new vote can finalize while the runner is losing its response.
  // Resolve only the exact existing appeal before constructing a release.
  if(round&&!report.transactions['adjudicate-r'+round]?.hash){
   need(same(report.juryOrigin,event.review),'Missing original vote for appeal recovery');
   await tx('adjudicate-r'+round,'adjudicate',[id,round,evidenceJSON],true);
  }
  if(await expire())return finishExpiry();
 }
 if(round===0){
  need(!archivedJury||report.mergeIntent&&current.status==='credited','Archived claim may only reconcile a credit or expiry');
  outcome=await settleJuryDecision({...base,appId,verifierAppId,publishFinalCheck:d=>publisher.publishFinalCheck(d),
   waitWindow,expireIfStale:expire,deferWindow:true});
 }else{
  // An imported vote is never authority for a challenged claim. Authenticate
  // both original receipts, then require a fresh native V6 review and window.
  need(!archivedJury,'Appealed claim needs original author binding');
  const origin=await verifyJuryAppealOrigin({client:reader,ledger,ledgerHash:d.codeHash,pool,juries,sender,chainId,policy,
   id,claim,evidenceJSON,...event.review});
  need(origin.round===round&&!report.juryExpiry&&!report.transactions.expire,'Changed jury challenge');
  if(report.juryOrigin)need(same(report.juryOrigin,event.review),'Changed initial vote');
  else {report.juryOrigin=structuredClone(event.review);await save();}
  const stale=async pr=>{
   if(await staleOpenRecoveryPR({github,candidate,pr,authorId:report.attestation.evidence.github_author_id,deployment:d}))
    throw Error('PR changed during appeal settlement. Resume to verify the finalized appeal before expiry.');
   return false;
  };
  const authorizedTx=async(stage,method,args,recoverOnly)=>{
   if(['adjudicate','begin_adjudication','finalize'].includes(method)){
    need(args[0]===id&&args[1]===round,'Changed jury appeal round');
   }
   return tx(stage,method,args,recoverOnly);
  };
  const mergeAccepted=async record=>{
   const adjudicationTx=report.transactions['adjudicate-r'+round]?.hash;
   need(adjudicationTx&&Number(record.round)===round,'Missing independent appeal receipt');
   const marker=report.evidenceCheck;
   const latest=latestCheck(await github.checks(claim.head,evidenceCheck),{head:claim.head,name:evidenceCheck,appId:verifierAppId});
   need(latest?.id===marker.id&&latest.external_id===marker.externalId&&latest.conclusion==='success'&&
    latest.status==='completed','Incorrect evidence check on appeal');
   const registry=new Map([[id,{mode:'live',evidenceJSON,evidenceDigest:digest(evidenceJSON),adjudicationTx,round}]]);
   const chain=new StudioAuthorityV6({client:reader,contract:ledger,chainId,policy,registry,github,appId,verifierAppId,branch:d.branch});
   chain.confirmMerge=(_,head,merge)=>tx('merge','confirm_merge',[id,head,merge],record.status==='credited');
   return executeDecision({id,chain,github,evidenceCheck,journal:mergeJournal});
  };
  outcome=await runOpenV6Decision({id,report,claim,native,tx:authorizedTx,recordState,waitWindow,github,
   expireIfStale:stale,mergeAccepted,deferWindow:true,resumeMerge:true,
   reconcileImpact:record=>reconcileOpenImpact({id,record,report,native,tx,waitWindow,recordState,
    save,witness:evidenceJSON,deferWindow:true})});
 }
 const {record}=outcome;
 if(outcome.windowDeferred)return {id,status:record.status,due:Number(record.deadline)*1000+1600};
 if(outcome.rejected){
  if(round&&current.status==='rejected'){
   await tx('adjudicate-r'+round,'adjudicate',[id,round,evidenceJSON],true);
   await tx('finalize-r'+round,'finalize',[id,round],true);
  }
  need(report.transactions['finalize-r'+round]?.hash,'Unverified final rejection receipt');
  await check('open-mathematics/finalized','failure','GenLayer rejected contribution',
   String(record.verdict?.reason_excerpt||'Rejected'),report.transactions['finalize-r'+round].hash);
 }
 need(['credited','rejected'].includes(record.status)&&record.status===report.status,
  'Unsettled jury result cannot be acknowledged');
 await completeContribution(outcome.deferred===true);
 return {id,status:record.status,complete:Boolean(report.completedAt),impactDeferred:outcome.deferred===true,
  ...(outcome.deferred?{due:Number(report.impact.deadline)*1000+1600}:{})};
}
