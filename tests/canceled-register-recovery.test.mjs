import assert from 'node:assert/strict';
import test from 'node:test';
import {privateKeyToAccount} from 'viem/accounts';
import {abi} from 'genlayer-js';
import {finalReceipt,hasConfirmedUnexecutedRegistration,hasPendingRegistrationAbsence,isUnknownContribution,retry,UNEXECUTED_REGISTER_CAUSES} from '../github/runtime.mjs';
import {probeNativeRegistration,formatOpenTrackingComment,openIndexEntry,recordOpenFailure} from '../github/open-worker.mjs';
import {selectOpenClaim,selectOpenRecoveryClaim} from '../github/open-select.mjs';
import {classifyOpenWorkerStatus,inspectQueuedOpenClaim} from '../scripts/open-agent.mjs';
import {sendResearchRequest} from '../scripts/research-request.mjs';
import {isTier1Entry,countTier1Reservations} from '../src/intake-cap.mjs';
import {GitHub} from '../src/github.mjs';
import {digest,message} from '../src/security.mjs';

const commit=c=>c.repeat(40);
const hash=c=>c.repeat(64);
const address=c=>'0x'+commit(c);
const json=v=>JSON.stringify(v,null,2)+'\n';

const walletA=privateKeyToAccount('0x'+'11'.repeat(32));
const walletB=privateKeyToAccount('0x'+'22'.repeat(32));
const executor=address('2'),verifier=address('3'),ledger=address('9'),intake=address('8');
const regHash='0x'+'a'.repeat(64);
const reviewHash='0x'+'b'.repeat(64);
const evidence=JSON.stringify({id:'pr-10-111111111111-222222222222'});
const regData={calldata:{raw:[...abi.calldata.encode({method:'register',args:[evidence]})]}};

const policy={
 version:5,problem:'p-vs-np',repository:'Owner/problem',branch:'research',
 objective:'Explore useful work on either side of the P versus NP research problem.',
 toolchain:'lean4:4.19.0',allowed_axioms:['propext','Quot.sound'],admission:'open',
 notes:'Research notes are reviewed arguments and have no kernel proof status.',
};
const policyHash=digest(json(policy));
const deployment={
 protocolVersion:6,problem:policy.problem,repository:policy.repository,branch:policy.branch,
 chainId:61999,contract:ledger,origin:'https://example.test',verifier,executor,
 windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[],policyHash,
};
const problem={
 policy,policyHash,deployment,gracePolicy:null,
 descriptor:{id:policy.problem,repository:policy.repository,branch:'research',configBranch:'main',protocol:{commit:commit('1')}},
};

const unknownErr=()=>Object.assign(Error('RPC execution failed'),{cause:{data:{receipt:{execution_result:'ERROR',result:'AXVua25vd24gY29udHJpYnV0aW9u'}}}});

function makeUnexecutedReport(overrides={}){
 return {
  id:'pr-10-111111111111-222222222222',
  contract:ledger,
  chainId:61999,
  repository:policy.repository,
  pr:10,
  head:commit('1'),
  base:commit('a'),
  commentId:100,
  githubAuthorId:1001,
  status:'registration-pending',
  blockedConsensus:true,
  error:`Transaction CANCELED: ${regHash}`,
  transactions:{register:{hash:regHash}},
  registrationUnexecuted:{
   hash:regHash,
   cause:'CANCELED',
   nativeAbsent:true,
   verifiedAt:'2026-12-28T01:02:00Z',
  },
  ...overrides,
 };
}

test('finalReceipt accepts valid CANCELED and FINALIZED non-execution register receipts with registerOutcome and rejects contradictory CANCELED receipts',()=>{
 const base={hash:regHash,from_address:verifier,to_address:ledger,leader_only:false,data:regData};
 const expected={address:ledger,sender:verifier,method:'register',args:[evidence]};

 assert.throws(
  ()=>finalReceipt({...base,status:8,statusName:'CANCELED',result:5,result_name:'NO_MAJORITY',txExecutionResult:0,txExecutionResultName:'NOT_VOTED',lifecycle:{state:'canceled'}},'CANCELED',regHash,expected),
  err=>err.code==='STUDIO_REGISTER_UNEXECUTED'&&err.registerOutcome==='CANCELED'&&err.hash===regHash,
 );

 for(const [extra,outcome] of [
  [{result:2,result_name:'MAJORITY_DISAGREE',lifecycle:{state:'finalized',outcome:'undetermined'}},'UNDETERMINED'],
  [{result:3,result_name:'TIMEOUT',txExecutionResult:3,txExecutionResultName:'TIMEOUT',lifecycle:{state:'finalized',outcome:'validators-timeout'}},'VALIDATORS-TIMEOUT'],
  [{result:4,result_name:'DETERMINISTIC_VIOLATION',lifecycle:{state:'finalized',outcome:'undetermined'}},'UNDETERMINED'],
  [{result:5,result_name:'NO_MAJORITY',lifecycle:{state:'finalized',outcome:'undetermined'}},'UNDETERMINED'],
 ]){
  assert.throws(
   ()=>finalReceipt({...base,status:7,statusName:'FINALIZED',...extra},'FINALIZED',regHash,expected),
   err=>err.code==='STUDIO_REGISTER_UNEXECUTED'&&err.registerOutcome===outcome&&err.hash===regHash,
  );
 }

 for(const bad of [
  {result:1,result_name:'MAJORITY_AGREE',lifecycle:{state:'canceled'}},
  {result:6,result_name:'MAJORITY_AGREE',lifecycle:{state:'canceled'}},
  {result:5,result_name:'TIMEOUT',lifecycle:{state:'canceled'}},
  {result:5,result_name:'NO_MAJORITY',lifecycle:{state:'finalized',outcome:'accepted'}},
  {result:5,result_name:'NO_MAJORITY',leader_only:true,lifecycle:{state:'canceled'}},
 ]){
  assert.throws(
   ()=>finalReceipt({...base,status:8,statusName:'CANCELED',...bad},'CANCELED',regHash,expected),
   err=>err.code==='STUDIO_FINALIZED_OUTCOME_INVALID',
   JSON.stringify(bad),
  );
 }
});

test('probeNativeRegistration distinguishes absent, present, and inconclusive states; retry() preserves default retries on unknown contribution',async()=>{
 const rejectUnknown=async()=>{throw unknownErr();};
 const found=async()=>({status:'submitted'});
 assert.equal(await probeNativeRegistration({id:'x',native:rejectUnknown,nativeAccepted:rejectUnknown}),'absent');
 assert.equal(await probeNativeRegistration({id:'x',native:found,nativeAccepted:rejectUnknown}),'present');
 assert.equal(await probeNativeRegistration({id:'x',native:rejectUnknown,nativeAccepted:found}),'present');
 assert.equal(await probeNativeRegistration({id:'x',native:rejectUnknown}),'inconclusive');
 assert.equal(await probeNativeRegistration({id:'x',native:async()=>{throw Error('unknown contribution');},nativeAccepted:rejectUnknown}),'inconclusive');
 assert.equal(await probeNativeRegistration({id:'x',native:async()=>{throw Object.assign(Error('Rate limit'),{code:429});},nativeAccepted:rejectUnknown}),'inconclusive');
 assert.equal(await probeNativeRegistration({id:'x',native:rejectUnknown,nativeAccepted:async()=>{throw Error('fetch failed');}}),'inconclusive');
 const warnings=[];
 assert.equal(await probeNativeRegistration({id:'x',native:async()=>{throw Error('RPC 429 glk_secret_token_value');},nativeAccepted:rejectUnknown,log:{warn:m=>warnings.push(m)}}),'inconclusive');
 assert.equal(warnings.length,1);
 assert.match(warnings[0],/probeNativeRegistration\(x, latest-final\) inconclusive:/);
 assert.doesNotMatch(warnings[0],/glk_secret_token_value/);
 assert.deepEqual([...UNEXECUTED_REGISTER_CAUSES].sort(),['CANCELED','UNDETERMINED','VALIDATORS-TIMEOUT']);
 assert.equal(isUnknownContribution(unknownErr()),true);
 assert.equal(isUnknownContribution(Error('unknown contribution')),false);

 // Default retry() still retries a temporarily lagging unknown contribution before succeeding (#516).
 let calls=0;
 const recovered=await retry(async()=>{
  if(++calls===1)throw unknownErr();
  return {status:'submitted'};
 },{wait:async()=>{}});
 assert.deepEqual(recovered,{status:'submitted'});
 assert.equal(calls,2);

 // Explicit skipRetryOnUnknown throws immediately.
 let fastCalls=0;
 await assert.rejects(
  retry(async()=>{fastCalls++;throw unknownErr();},{wait:async()=>{},skipRetryOnUnknown:true}),
  err=>isUnknownContribution(err),
 );
 assert.equal(fastCalls,1);
});

test('tracker, index entry, and pnp status handle formal, research-note, ratchet, act-on-accepted, inconclusive, and legacy reports accurately',()=>{
 const candidate={commentId:100,claim:{pr:10,head:commit('1'),wallet:walletA.address}};

 for(const cause of ['CANCELED','UNDETERMINED','VALIDATORS-TIMEOUT']){
  const report=makeUnexecutedReport({
   error:`Transaction ${cause}: ${regHash}`,
   registrationUnexecuted:{hash:regHash,cause,nativeAbsent:true,verifiedAt:'2026-12-28T01:02:00Z'},
  });
  assert.equal(hasConfirmedUnexecutedRegistration(report),true);

  const openBody=formatOpenTrackingComment({report,problem,candidate,pr:{state:'open',merged:false}});
  assert.doesNotMatch(openBody,/pnp retry|<FAILED_REVIEW_TX_HASH>/);
  assert.match(openBody,/No finalized native admission or actionable merit review remains/);
  assert.match(openBody,/holds no native record, active author slot, or content fence/);
  assert.match(openBody,/fresh signed claim/);
  assert.match(openBody,/do \*\*not\*\* edit your original signed comment/);
  assert.ok(openBody.includes(regHash.slice(0,12)));

  const closedBody=formatOpenTrackingComment({report,problem,candidate,pr:{state:'closed',merged:false}});
  assert.doesNotMatch(closedBody,/pnp retry|<FAILED_REVIEW_TX_HASH>/);
  assert.match(closedBody,/new PR against `research`/);

  const noteBody=formatOpenTrackingComment({report:{...report,evidenceKind:'research-note'},problem,candidate,pr:{state:'open',merged:false}});
  assert.doesNotMatch(noteBody,/pnp retry|Lean 4\.36/);
  assert.doesNotMatch(noteBody,/kernel/i);
  assert.match(noteBody,/research note — no Lean stage/);

  const ratchetBody=formatOpenTrackingComment({report:{...report,evidenceKind:'ratchet'},problem,candidate,pr:{state:'open',merged:false}});
  assert.doesNotMatch(ratchetBody,/pnp retry|Lean 4\.36|6-checker/);
  assert.match(ratchetBody,/Ratchet verification passed/);
  assert.match(ratchetBody,/Pinned ratchet checker/);

  const entry=openIndexEntry({report,problem,claim:candidate.claim,id:report.id,commentId:100,env:{OPEN_INTAKE_CAP:'enforce'}});
  assert.equal(entry.registrationUnexecuted,true);
  assert.equal(entry.needsResume,false);
  assert.equal(isTier1Entry(entry),false);

  const classified=classifyOpenWorkerStatus(report,policy.repository);
  assert.equal(classified.category,'registration-unexecuted');
  assert.equal(classified.terminal,false);
  assert.doesNotMatch(classified.next,/pnp retry/);
  assert.match(classified.next,/fresh claim/);
 }

 // Act-on-accepted case: an earlier adjudicate-r0 was broadcast before register was canceled.
 const attemptedReview=makeUnexecutedReport({
  transactions:{register:{hash:regHash},'adjudicate-r0':{hash:reviewHash}},
  reviewLinkHash:reviewHash,
 });
 const attemptedBody=formatOpenTrackingComment({report:attemptedReview,problem,candidate,pr:{state:'open',merged:false}});
 assert.doesNotMatch(attemptedBody,/pnp retry|<FAILED_REVIEW_TX_HASH>/);
 assert.doesNotMatch(attemptedBody,new RegExp(reviewHash));
 assert.doesNotMatch(attemptedBody,/no merit review began|no adjudication transaction exists/i);
 assert.match(attemptedBody,/earlier pre-finality review attempt is recorded in the journal but is not actionable/);
 assert.match(classifyOpenWorkerStatus(attemptedReview,policy.repository).next,/earlier pre-finality review attempt is recorded/);

 // Inconclusive probe state: never emits pnp retry AND never advises premature resubmission.
 const pendingAbsence=makeUnexecutedReport({
  registrationUnexecuted:undefined,
  registrationAbsencePending:{hash:regHash,cause:'CANCELED',at:'2026-12-28T01:02:00Z'},
 });
 assert.equal(hasConfirmedUnexecutedRegistration(pendingAbsence),false);
 assert.equal(hasPendingRegistrationAbsence(pendingAbsence),true);
 const pendingBody=formatOpenTrackingComment({report:pendingAbsence,problem,candidate,pr:{state:'open',merged:false}});
 assert.doesNotMatch(pendingBody,/pnp retry|<FAILED_REVIEW_TX_HASH>|fresh signed claim|holds no native record/);
 assert.match(pendingBody,/live native absence could not yet be confirmed/);
 assert.equal(classifyOpenWorkerStatus(pendingAbsence,policy.repository).category,'registration-unexecuted-checking');
 assert.doesNotMatch(classifyOpenWorkerStatus(pendingAbsence,policy.repository).next,/pnp retry/);
 assert.equal(openIndexEntry({report:pendingAbsence,problem,claim:candidate.claim,id:pendingAbsence.id,commentId:100,env:{OPEN_INTAKE_CAP:'enforce'}}).registrationUnexecuted,undefined);

 // Negative / legacy registration-only failures: NEVER emit pnp retry or fresh-claim wording.
 const negativeReports=[
  makeUnexecutedReport({registrationUnexecuted:undefined}),
  makeUnexecutedReport({registrationUnexecuted:{hash:regHash,cause:'CANCELED',nativeAbsent:false,verifiedAt:'2026-12-28T01:02:00Z'}}),
  makeUnexecutedReport({registrationUnexecuted:{hash:'0x'+'f'.repeat(64),cause:'CANCELED',nativeAbsent:true,verifiedAt:'2026-12-28T01:02:00Z'}}),
  makeUnexecutedReport({transactions:{register:{hash:regHash,receipt:{hash:regHash}}}}),
  makeUnexecutedReport({transactions:{register:{hash:regHash,failedReceipt:{hash:regHash}}}}),
  makeUnexecutedReport({record:{status:'submitted'}}),
  makeUnexecutedReport({recordAcceptedOnly:true}),
  makeUnexecutedReport({registrationPendingSince:'2026-12-28T01:00:00Z'}),
  makeUnexecutedReport({operatorStop:{stage:'register'}}),
  makeUnexecutedReport({blockedConsensus:false}),
 ];
 for(const bad of negativeReports){
  assert.equal(hasConfirmedUnexecutedRegistration(bad),false);
  const entry=openIndexEntry({report:bad,problem,claim:candidate.claim,id:bad.id,commentId:100,env:{OPEN_INTAKE_CAP:'enforce'}});
  assert.equal(entry.registrationUnexecuted,undefined);
  const body=formatOpenTrackingComment({report:bad,problem,candidate,pr:{state:'open',merged:false}});
  assert.doesNotMatch(body,/holds no native record, active author slot, or content fence/);
  assert.doesNotMatch(body,/fresh signed claim/);
  if(!bad.record)assert.doesNotMatch(body,/pnp retry|<FAILED_REVIEW_TX_HASH>/);
  assert.notEqual(classifyOpenWorkerStatus(bad,policy.repository).category,'registration-unexecuted');
 }
 // Canceled registration with an earlier pre-finality review attempt and native/inconclusive state: never emit pnp retry or appeal link.
 const attemptedUnresolved=makeUnexecutedReport({
  registrationUnexecuted:undefined,
  transactions:{register:{hash:regHash},'adjudicate-r0':{hash:reviewHash}},
  reviewLinkHash:reviewHash,
 });
 const attemptedUnresolvedBody=formatOpenTrackingComment({report:attemptedUnresolved,problem,candidate,pr:{state:'open',merged:false}});
 assert.doesNotMatch(attemptedUnresolvedBody,/pnp retry|<FAILED_REVIEW_TX_HASH>/);
 assert.doesNotMatch(attemptedUnresolvedBody,new RegExp(reviewHash));
 assert.match(attemptedUnresolvedBody,/pending reconciliation/);
 assert.match(attemptedUnresolvedBody,/without an actionable adjudication hash/);
 const attemptedUnresolvedStatus=classifyOpenWorkerStatus(attemptedUnresolved,policy.repository);
 assert.equal(attemptedUnresolvedStatus.category,'registration-unexecuted-checking');
 assert.doesNotMatch(attemptedUnresolvedStatus.next,/pnp retry|Temporary service failures resume automatically/);
 // Intent-only blockedConsensus registration-pending report (no register.hash yet) also stays in reconciliation.
 const intentOnlyUnresolved=makeUnexecutedReport({
  registrationUnexecuted:undefined,
  transactions:{register:{intent:{method:'register'}}},
 });
 const intentOnlyBody=formatOpenTrackingComment({report:intentOnlyUnresolved,problem,candidate,pr:{state:'open',merged:false}});
 assert.doesNotMatch(intentOnlyBody,/pnp retry|<FAILED_REVIEW_TX_HASH>/);
 assert.match(intentOnlyBody,/pending reconciliation/);
 assert.equal(classifyOpenWorkerStatus(intentOnlyUnresolved,policy.repository).category,'registration-unexecuted-checking');
 // Cap-disabled index entry still retains githubAuthorId for registration-pending so slot stays held when inconclusive.
 const capOffEntry=openIndexEntry({report:pendingAbsence,problem,claim:candidate.claim,id:pendingAbsence.id,commentId:100,env:{}});
 assert.equal(capOffEntry.githubAuthorId,1001);
});

async function signedClaimComment({prNumber,commentId,authorId,wallet,head,base,createdAt}){
 const claim={
  version:4,domain:deployment.origin,chainId:61999,problem:policy.problem,repository:policy.repository,
  pr:prNumber,head,base,branch:policy.branch,contract:deployment.contract,policy:policyHash,
  submission_path:`research/submissions/s-${prNumber}.json`,submission_hash:hash(String(prNumber%10)),
  wallet:wallet.address,nonce:String(commentId).padStart(32,'0'),expires:Date.parse(createdAt)+300000,
  protocol_commit:problem.descriptor.protocol.commit,
 };
 const envelope={claim,signature:await wallet.signMessage({message:message(claim)})};
 return {
  claim,
  envelope,
  id:`pr-${prNumber}-${head.slice(0,12)}-${digest(claim).slice(0,12)}`,
  comment:{
   id:commentId,user:{id:authorId,type:'User'},created_at:createdAt,updated_at:createdAt,
   issue_url:`https://api.github.com/repos/${policy.repository}/issues/${prNumber}`,
   body:[`Open-Mathematics-Claim: ${digest(claim)}`,'```json',json(envelope).trimEnd(),'```'].join('\n'),
  },
  pr:{
   number:prNumber,state:'open',draft:false,merged:false,mergeable:true,
   user:{id:authorId,type:'User'},head:{sha:head},
   base:{ref:policy.branch,sha:base,repo:{full_name:policy.repository}},
   created_at:createdAt,
  },
 };
}

test('selectOpenClaim releases worker-side active-author slot and Tier-1 cap reservation ONLY when unexecuted register is confirmed; closed/rebased PR never enters release-only recovery',async()=>{
 const base=commit('a');
 const a1=await signedClaimComment({prNumber:10,commentId:100,authorId:1001,wallet:walletA,head:commit('1'),base,createdAt:'2026-12-28T01:00:00Z'});
 const a2=await signedClaimComment({prNumber:11,commentId:101,authorId:1001,wallet:walletA,head:commit('2'),base,createdAt:'2026-12-28T01:05:00Z'});
 const a3=await signedClaimComment({prNumber:12,commentId:102,authorId:1001,wallet:walletA,head:commit('3'),base,createdAt:'2026-12-28T01:10:00Z'});
 const b1=await signedClaimComment({prNumber:13,commentId:200,authorId:2002,wallet:walletB,head:commit('4'),base,createdAt:'2026-12-28T01:15:00Z'});

 const prs=new Map([[10,a1.pr],[11,a2.pr],[12,a3.pr],[13,b1.pr]]);
 const comments=new Map([[10,[a1.comment]],[11,[a2.comment]],[12,[a3.comment]],[13,[b1.comment]]]);
 const commentById=new Map([[100,a1.comment],[101,a2.comment],[102,a3.comment],[200,b1.comment]]);
 const github={
  repository:policy.repository,
  branchHead:async()=>base,
  pr:async n=>prs.get(n),
  issueComment:async id=>commentById.get(id),
  request:async url=>{
   const cm=url.match(/\/issues\/comments\/(\d+)/);
   if(cm)return commentById.get(Number(cm[1]));
   const m=url.match(/\/issues\/(\d+)\/comments/);
   if(m)return comments.get(Number(m[1]))||[];
   if(url.includes('/pulls?'))return [a1.pr,a2.pr,a3.pr,b1.pr];
   const fm=url.match(/\/pulls\/(\d+)\/files/);
   if(fm)return [{filename:`research/submissions/s-${fm[1]}.json`}];
   throw Error('unexpected url '+url);
  },
 };

 const baseReportA1={
  id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,
  pr:10,head:a1.claim.head,base,commentId:100,commentCreatedAt:a1.comment.created_at,
  githubAuthorId:1001,status:'registration-pending',blockedConsensus:true,
  error:`Transaction CANCELED: ${regHash}`,claim:a1.envelope,
  evidenceJSON:evidence,attestation:{evidence:{github_author_id:1001}},
  transactions:{register:{hash:regHash}},
  registrationUnexecuted:{hash:regHash,cause:'CANCELED',nativeAbsent:true,verifiedAt:'2026-12-28T01:02:00Z'},
 };
 const baseReportA2={
  id:a2.id,contract:deployment.contract,chainId:61999,repository:policy.repository,
  pr:11,head:a2.claim.head,base,commentId:101,commentCreatedAt:a2.comment.created_at,
  status:'awaiting-author-slot',temporaryFailure:true,claim:a2.envelope,transactions:{},
 };

 const makeFiles=(a1EntryPatch={},a1Report=baseReportA1,extraEntries=[])=>new Map([
  ['index.json',{entries:[
   {id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:10,head:a1.claim.head,commentId:100,githubAuthorId:1001,wallet:walletA.address,status:'registration-pending',needsResume:false,registrationUnexecuted:true,updatedAt:'2026-12-28T01:02:00Z',...a1EntryPatch},
   {id:a2.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:11,commentId:101,githubAuthorId:1001,status:'awaiting-author-slot',needsResume:true,updatedAt:'2026-12-28T01:06:00Z'},
   ...extraEntries,
  ]}],
  [`reports/${a1.id}.json`,a1Report],
  [`reports/${a2.id}.json`,baseReportA2],
 ]);
 const select=(a1EntryPatch={},a1Report=baseReportA1,extraEntries=[],excludeCommentIds,env={})=>{
  const files=makeFiles(a1EntryPatch,a1Report,extraEntries);
  return selectOpenClaim({
   github,problem,eventName:'schedule',event:{},env,
   excludeCommentIds,
   readEvidence:async file=>files.get(file)??null,
   listPulls:async()=>[a1.pr,a2.pr,a3.pr,b1.pr],
  });
 };

 // Confirmed unexecuted entry does NOT consume a Tier-1 cap reservation (account, wallet, or uncredited pool).
 const capEntry={id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:10,head:a1.claim.head,commentId:100,githubAuthorId:1001,wallet:walletA.address,status:'registration-pending',needsResume:false,registrationUnexecuted:true,updatedAt:'2026-12-28T01:02:00Z'};
 assert.equal(countTier1Reservations([capEntry],deployment).total,0);
 assert.equal(countTier1Reservations([capEntry],deployment).uncreditedTier1Count,0);
 assert.equal(countTier1Reservations([{...capEntry,registrationUnexecuted:undefined}],deployment).total,1);

 // Positive: confirmed CANCELED register releases worker-side slot AND cap slot under OPEN_INTAKE_CAP=enforce.
 assert.equal((await select())?.id,a2.id);
 assert.equal((await select({},{...baseReportA1},[],undefined,{OPEN_INTAKE_CAP:'enforce'}))?.id,a2.id);

 // Positive: FINALIZED non-execution (VALIDATORS-TIMEOUT) also releases slot.
 assert.equal((await select({},{...baseReportA1,registrationUnexecuted:{...baseReportA1.registrationUnexecuted,cause:'VALIDATORS-TIMEOUT'}}))?.id,a2.id);

 // Positive: closing or rebasing PR #10 NEVER sends confirmed unexecuted a1 into release-only recovery!
 const closedA1={...a1.pr,state:'closed',merged:false};
 const rebasedA1={...a1.pr,head:{sha:commit('e')}};
 for(const moved of [closedA1,rebasedA1]){
  prs.set(10,moved);
  const files=makeFiles();
  assert.equal(await selectOpenRecoveryClaim({github,problem,commentId:100,readEvidence:async file=>files.get(file)??null,automatic:true}),null);
  assert.equal((await selectOpenClaim({github,problem,eventName:'schedule',event:{},readEvidence:async file=>files.get(file)??null,listPulls:async()=>[moved,a2.pr,a3.pr,b1.pr]}))?.id,a2.id);
 }
 prs.set(10,a1.pr);

 // Negative: unconfirmed / tampered / contradictory cases ALL hold the slot.
 assert.equal((await select({registrationUnexecuted:undefined}))?.id,b1.id);
 assert.equal((await select({needsResume:true}))?.id,b1.id);
 assert.equal((await select({registrationPendingSince:'2026-12-28T01:00:00Z'}))?.id,b1.id);
 assert.equal((await select({commentId:undefined}))?.id,b1.id);
 assert.equal((await select({pr:undefined}))?.id,b1.id);
 assert.equal((await select({head:undefined}))?.id,b1.id);
 assert.equal((await select({},null,[],new Set([100])))?.id,b1.id);
 assert.equal((await select({},{...baseReportA1,registrationUnexecuted:undefined}))?.id,b1.id);
 assert.equal((await select({},{...baseReportA1,record:{status:'submitted'}}))?.id,b1.id);
 assert.equal((await select({},{...baseReportA1,githubAuthorId:9999}))?.id,b1.id);
 assert.equal((await select({},{...baseReportA1,registrationPendingSince:'2026-12-28T01:01:00Z'}))?.id,b1.id);
 assert.equal((await select({},{...baseReportA1,registrationUnexecuted:undefined,registrationAbsencePending:{hash:regHash,cause:'CANCELED',at:'2026-12-28T01:02:00Z'}}))?.id,b1.id);

 // Positive: targeted workflow_dispatch with comment_id under OPEN_INTAKE_CAP=enforce corroborates confirmedUnexecutedIds
 // so a fresh unindexed PR by the same author is NOT held for account-cap.
 {
  const closedA1={...a1.pr,state:'closed',merged:false};
  const files=new Map([
   ['index.json',{entries:[
    {id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:10,head:a1.claim.head,commentId:100,githubAuthorId:1001,wallet:walletA.address,status:'registration-pending',needsResume:false,registrationUnexecuted:true,updatedAt:'2026-12-28T01:02:00Z'},
   ]}],
   [`reports/${a1.id}.json`,baseReportA1],
  ]);
  prs.set(10,closedA1);
  const dispatched=await selectOpenClaim({
   github,problem,eventName:'workflow_dispatch',event:{inputs:{comment_id:'101'}},env:{OPEN_INTAKE_CAP:'enforce'},
   readEvidence:async file=>files.get(file)??null,
   listPulls:async()=>[closedA1,a2.pr,a3.pr,b1.pr],
  });
  prs.set(10,a1.pr);
  assert.equal(dispatched?.id,a2.id);
 }

 // Positive: corroboration honours REPORT_CACHE_TTL_MS when drainCache.reports holds a stale entry.
 {
  let reads=0;
  const staleAt=1000;
  const freshNow=staleAt+60_000;
  const drainCache={reports:new Map([[a1.id,{data:{...baseReportA1,registrationUnexecuted:undefined},at:staleAt}]])};
  const files=makeFiles();
  const picked=await selectOpenClaim({
   github,problem,eventName:'schedule',event:{},env:{},drainCache,now:()=>freshNow,
   readEvidence:async file=>{if(file===`reports/${a1.id}.json`)reads++;return files.get(file)??null;},
   listPulls:async()=>[a1.pr,a2.pr,a3.pr,b1.pr],
  });
  assert.equal(reads,1);
  assert.equal(picked?.id,a2.id);
 }

 // Negative: recordOpenFailure does not flip a finality-deferred or operator-stopped report into blockedConsensus via leftover registrationAbsencePending.
 for(const extra of [
  {registrationPendingSince:'2026-12-28T01:00:00Z',blockedConsensus:false},
  {operatorStop:{stage:'register'},blockedConsensus:false},
 ]){
  const report=makeUnexecutedReport({
   registrationUnexecuted:undefined,
   registrationAbsencePending:{hash:regHash,cause:'CANCELED',at:'2026-12-28T01:02:00Z'},
   ...extra,
  });
  const err=Object.assign(Error('fetch failed'),{cause:{code:'ECONNRESET'}});
  await recordOpenFailure({report,error:err,save:async()=>{},check:async()=>{}});
  assert.equal(report.blockedConsensus,false);
  assert.equal(report.temporaryFailure,true);
 }

 // Negative: another active claim (a3) by the same author still holds the slot!
 assert.equal((await select({},baseReportA1,[
  {id:a3.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:12,commentId:102,githubAuthorId:1001,status:'provisional',needsResume:true,updatedAt:'2026-12-28T01:11:00Z'},
 ],new Set([102])))?.id,b1.id);
});

test('inspectQueuedOpenClaim reports closed PR on same head and detects newer signed claim after confirmed canceled register',async()=>{
 const base=commit('a');
 const c1=await signedClaimComment({prNumber:10,commentId:100,authorId:1001,wallet:walletA,head:commit('1'),base,createdAt:'2026-12-28T01:00:00Z'});
 const c2=await signedClaimComment({prNumber:10,commentId:105,authorId:1001,wallet:walletA,head:commit('1'),base,createdAt:'2026-12-28T01:05:00Z'});
 const indexedEntry={id:c1.id,head:c1.claim.head,commentId:100,status:'registration-pending',needsResume:false,registrationUnexecuted:true};
 const intake={has:async()=>false};

 // Closed PR with unchanged head still reports pr-closed-or-merged.
 const closed=await inspectQueuedOpenClaim({
  github:{pr:async()=>({...c1.pr,state:'closed',merged:false})},problem,number:10,indexedEntry,intake,
 });
 assert.equal(closed?.queueState,'pr-closed-or-merged');

 // Ordinary already-merged / closed indexed PR with matching head still returns null (no spurious pr-closed-or-merged).
 for(const terminalStatus of ['credited','rejected','invalid','expired']){
  const ordinary=await inspectQueuedOpenClaim({
   github:{pr:async()=>({...c1.pr,state:'closed',merged:terminalStatus==='credited'})},
   problem,number:10,
   indexedEntry:{id:c1.id,head:c1.claim.head,commentId:100,status:terminalStatus,needsResume:false},
   intake,
  });
  assert.equal(ordinary,null,terminalStatus);
 }

 // Unexecuted same-head with missing/non-positive commentId returns null instead of resurfacing old claim comments.
 const noCommentId=await inspectQueuedOpenClaim({
  github:{pr:async()=>c1.pr,branchHead:async()=>{throw Error('should not fetch');},request:async()=>{throw Error('should not fetch');}},
  problem,number:10,
  indexedEntry:{...indexedEntry,commentId:undefined},
  intake,
 });
 assert.equal(noCommentId,null);

 // Same head with no newer claim returns null so status preserves unexecuted guidance.
 const unchanged=await inspectQueuedOpenClaim({
  github:{pr:async()=>c1.pr,branchHead:async()=>base,request:async url=>url.includes('/comments')?[c1.comment]:{workflow_runs:[]}},
  problem,number:10,indexedEntry,intake,
 });
 assert.equal(unchanged,null);

 // Same head with a newer signed claim comment detects and reports it.
 const replaced=await inspectQueuedOpenClaim({
  github:{pr:async()=>c1.pr,branchHead:async()=>base,request:async url=>url.includes('/comments')?[c1.comment,c2.comment]:{workflow_runs:[]}},
  problem,number:10,indexedEntry,intake,
 });
 assert.equal(replaced?.queueState,'awaiting-wallet-submit');
 assert.equal(replaced?.claim?.commentId,105);

 // Changed head still inspects ordinary comments (does not drop c1 as an unexecutedSameHead filter).
 const movedPr={...c1.pr,head:{sha:commit('e')}};
 const moved=await inspectQueuedOpenClaim({
  github:{pr:async()=>movedPr,branchHead:async()=>base,request:async url=>url.includes('/comments')?[c1.comment]:{workflow_runs:[]}},
  problem,number:10,indexedEntry,intake,
 });
 assert.equal(moved?.queueState,'pr-head-changed');
});

test('pnp retry explains that no native claim is registered when get() reverts with unknown contribution',async()=>{
 const base=commit('a');
 const c=await signedClaimComment({prNumber:10,commentId:100,authorId:1001,wallet:walletA,head:commit('1'),base,createdAt:'2026-12-28T01:00:00Z'});
 const site=`https://api.github.com/repos/${policy.repository}`;
 const github=new GitHub({repository:policy.repository,token:'fixture-token',fetcher:async url=>{
  const route=String(url).replace(site,'');
  const res=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
  if(route==='/issues/comments/100')return res(c.comment);
  if(route==='/pulls/10')return res(c.pr);
  if(route==='/git/ref/heads/research')return res({object:{type:'commit',sha:base}});
  assert.fail('unexpected route '+route);
 }});
 await assert.rejects(
  sendResearchRequest(['retry','100',regHash,'--send'],{problem,signerRoots:[]},{
   makeGitHub:()=>github,
   makeClient:()=>({readContract:async()=>{throw unknownErr();}}),
   makeIntake:()=>({contract:intake,has:async()=>false,canRetry:async()=>false}),
  }),
  /No native claim is registered for this comment, so wallet review retry cannot run.*fresh claim instead/,
 );
});
