// Execute the reviewed v4 protocol for one selected signed claim. All
// transaction stages use the same exact-call journal as the historical pilot.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createAccount} from 'genlayer-js';
import {GitHub,executeDecision} from '../src/github.mjs';
import {StudioAuthority} from '../src/studio.mjs';
import {canonical,digest} from '../src/security.mjs';
import {verifyProtocolCheckout} from '../src/problem.mjs';
import {exactProblemReport,loadWorkflowProblem,positiveId,readClaimComment,requireClaimAuthor} from './problem-select.mjs';
import {requireOpenProblemGoal,requireProblemNative,verifyProblemAttestation} from './problem-verify.mjs';
import {blockedConsensusFailure,claimFailureOutcome,expireStaleUnmergedClaim} from './claim-recovery.mjs';
import {journaledTransaction} from './journaled-transaction.mjs';
import {clientFor,read,clean,sleep} from './runtime.mjs';

const PROTOCOL_ROOT=fileURLToPath(new URL('../',import.meta.url));
const terminal=new Set(['rejected','invalid','expired']);
const secrets=()=>[process.env.GITHUB_TOKEN,process.env.VERIFIER_SIGNING_KEY,process.env.EXECUTOR_SIGNING_KEY].filter(Boolean);
const safeError=error=>secrets().reduce((text,key)=>text.split(key).join('[redacted]'),String(error.message));

export async function problemEvidenceJSON({attestation,problem,candidate,authorId,cached}){
 const {claim,goal,id,commentId,createdAt}=candidate;
 if(goal.id!==claim.goal||goal.policyHash!==claim.policy||goal.goal_hash!==claim.goal_hash||
  goal.problemCommit!==claim.problem_commit||goal.protocolCommit!==claim.protocol_commit)
  throw Error('Selected claim and goal commitments differ');
 const {evidence:e,submission:s}=await verifyProblemAttestation(attestation,{problem,goal,claim,authorId,commentId,createdAt});
 const context=JSON.stringify({
  title:s.title,novelty:s.novelty,prior_art:s.prior_art,attribution:s.attribution,limitations:s.limitations,
 })+'\nThe pinned proof covers the enrolled component. Contribution scope and novelty are separate merit questions. A GitHub author may control multiple agent wallets.';
 if(context.length>8000)throw Error('Research context exceeds the contract limit');
 const evidenceJSON=JSON.stringify({
  id,problem:claim.problem,policy:claim.policy,goal:claim.goal,goal_hash:claim.goal_hash,
  problem_commit:claim.problem_commit,protocol_commit:claim.protocol_commit,worker_commit:e.worker_commit,
  contract:problem.deployment.contract,
  repository:claim.repository,branch:claim.branch,pr:claim.pr,head:claim.head,base:claim.base,
  wallet:claim.wallet,claim_digest:digest(claim),submission_hash:claim.submission_hash,github_author_id:authorId,
  claim_comment_id:commentId,claim_comment_created_at:createdAt,
  statement_hash:e.statement_hash,proposition_hash:e.proposition_hash,artifact_hash:e.artifact_hash,verification:'verified',
  claim:s.claim,kind:s.kind,research_direction:s.research_direction,provenance:s.provenance,
  dependencies:[],verified_dependencies:[],formal_statement:e.formal_statement,proof:e.proof,context,
 });
 if(Buffer.byteLength(evidenceJSON)>24000)throw Error('Research evidence exceeds the contract limit');
 if(cached!==undefined&&cached!==evidenceJSON)throw Error('Cached report differs from signed verifier evidence');
 return evidenceJSON;
}

export function requireProblemRecord(record,evidenceJSON){
 if(record?.digest!==digest(evidenceJSON))throw Error('Native record differs from signed verifier evidence');
 const expected=JSON.parse(evidenceJSON),actual={...record.evidence};
 // Studio may represent native integers as canonical decimal strings.
 for(const key of ['pr','github_author_id','claim_comment_id']){
  if(actual[key]===String(expected[key]))actual[key]=expected[key];
 }
 if(canonical(actual)!==canonical(expected))throw Error('Native record fields differ from signed verifier evidence');
 return record;
}

function verifierRun(problem,candidate){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'open-math-problem-claim-'));
 try{
  const file=path.join(dir,'claim.json');
  fs.writeFileSync(file,JSON.stringify(candidate.envelope),{mode:0o600});
  const run=spawnSync(process.execPath,['github/problem-verify.mjs',file],{
   cwd:PROTOCOL_ROOT,encoding:'utf8',timeout:90000,maxBuffer:150000,
   env:{PATH:process.env.PATH,GITHUB_REF:process.env.GITHUB_REF,GITHUB_REPOSITORY:problem.deployment.repository,
    GITHUB_TOKEN:process.env.GITHUB_TOKEN,VERIFIER_SIGNING_KEY:process.env.VERIFIER_SIGNING_KEY,
    OPEN_MATH_PROBLEM_DIR:problem.root,TRUSTED_LEAN_IMAGE:process.env.TRUSTED_LEAN_IMAGE,
    CLAIM_COMMENT_ID:String(candidate.commentId),CLAIM_CREATED_AT:candidate.createdAt},
  });
  if(run.status!==0)throw Error('Proof verifier rejected: '+(run.stderr?.slice(-3000)||'isolated verification did not finish'));
  return JSON.parse(run.stdout);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
}

async function main(){
 const problem=loadWorkflowProblem(process.env),d=problem.deployment;
 const rawCommentId=process.env.CLAIM_COMMENT_ID,commentId=Number(rawCommentId);
 if(!/^[1-9][0-9]*$/.test(rawCommentId||'')||!positiveId(commentId))throw Error('Selected signed claim comment ID required');
 const github=new GitHub({repository:d.repository,token:process.env.GITHUB_TOKEN});
 const comment=await github.request(`/issues/comments/${commentId}`);
 const candidate=await readClaimComment({comment,problem,commentId});
 const {id,claim,goal,createdAt,envelope}=candidate;
 verifyProtocolCheckout(problem,PROTOCOL_ROOT);
 const pr=await github.pr(claim.pr);
 requireClaimAuthor(candidate,comment,pr,d);

 async function getFile(file){
  try{
   const result=await github.request(`/contents/${file}?ref=evidence`);
   if(result.encoding!=='base64'||typeof result.content!=='string'||typeof result.sha!=='string')throw Error('Malformed evidence file');
   return {sha:result.sha,data:JSON.parse(Buffer.from(result.content,'base64').toString('utf8'))};
  }catch(error){
   if(error.message==='GitHub 404')return null;
   throw error;
  }
 }
 async function putFile(file,data){
  const old=await getFile(file);
  return github.request(`/contents/${file}`,{method:'PUT',body:{
   message:`Record ${id} research evidence`,branch:'evidence',
   content:Buffer.from(JSON.stringify(clean(data),null,2)+'\n').toString('base64'),
   ...(old?{sha:old.sha}:{}),
  }});
 }
 const reportPath=`reports/${id}.json`;
 const report=(await getFile(reportPath))?.data||{
  id,mode:'live-github-studio',contract:d.contract,chainId:d.chainId,repository:d.repository,pr:claim.pr,
  head:claim.head,base:claim.base,claim:envelope,commentId,commentCreatedAt:createdAt,transactions:{},
  startedAt:new Date().toISOString(),status:'verifying',
 };
 if(!exactProblemReport(candidate,report,d)||!report.transactions||typeof report.transactions!=='object'||
  Array.isArray(report.transactions))throw Error('Report binding mismatch');
 if(terminal.has(report.status))throw Error('This exact claim has a terminal outcome');
 async function save(){
  report.updatedAt=new Date().toISOString();
  report.run=`https://github.com/${d.repository}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  await putFile(reportPath,report);
  const index=(await getFile('index.json'))?.data||{entries:[]};
  if(!Array.isArray(index.entries))throw Error('Malformed evidence index');
  index.mode='live-github-studio';
  index.deployment=Object.fromEntries(['protocolVersion','contract','problem','repository','branch','chainId','windowSeconds'].map(key=>[key,d[key]]));
  index.entries=index.entries.filter(entry=>entry.id!==id);
  index.entries.unshift({
   id,pr:claim.pr,head:claim.head,wallet:claim.wallet,goal:goal.id,policy:goal.policyHash,
   goalHash:goal.goal_hash,problemCommit:goal.problemCommit,protocolCommit:goal.protocolCommit,
   title:report.attestation?.evidence?.submission?.title||`Submission PR #${claim.pr}`,
   status:report.status,reason:report.registrationRejection?.reason,points:report.record?.credited_points||'0',
   impact:report.impact?Object.fromEntries(['downstream','status','paid_points','allocations','reason'].map(key=>[key,report.impact[key]])):null,
   dependencies:[],report:reportPath,run:report.run,updatedAt:report.updatedAt,commentId,
   needsResume:!report.completedAt&&!report.blockedConsensus&&!terminal.has(report.status),
  });
  await putFile('index.json',index);
 }
 const verifierKey=process.env.VERIFIER_SIGNING_KEY,executorKey=process.env.EXECUTOR_SIGNING_KEY;
 if(!verifierKey||!executorKey||createAccount(verifierKey).address.toLowerCase()!==d.verifier.toLowerCase()||
  createAccount(executorKey).address.toLowerCase()!==d.executor.toLowerCase())throw Error('Wrong enrolled operator');
 const verifier=clientFor(verifierKey),executor=clientFor(executorKey);
 const native=(method,args)=>read(executor,d.contract,method,args);
 const enrolled=await requireProblemNative(problem,goal,executor);

 async function tx(stage,client,method,args,recoverOnly=false){
  const result=await journaledTransaction({
   client,address:d.contract,sender:client===verifier?d.verifier:d.executor,method,args,
   independent:['adjudicate','review_impact'].includes(method),recoverOnly,transactions:report.transactions,stage,save,
  });
  return result.hash;
 }
 async function check(name,conclusion,title,summary,externalId){
  const result=await github.request('/check-runs',{method:'POST',body:{
   name,head_sha:claim.head,status:'completed',conclusion,external_id:externalId,
   output:{title,summary:summary.slice(0,60000)},
  }});
  if(result.app?.id!==(name==='open-mathematics/lean'?d.verifierAppId:d.appId))throw Error('Wrong check publisher');
 }
 async function waitWindow(record){
  const deadline=Number(record.deadline)*1000+1500;
  if(!Number.isSafeInteger(deadline))throw Error('Invalid native deadline');
  while(Date.now()<=deadline)await sleep(Math.min(5000,Math.max(500,deadline-Date.now())));
 }
 let evidenceValidated=false;
 async function recordState(){
  const record=requireProblemRecord(await native('get',[id]),report.evidenceJSON);
  report.record=record;
  report.status=record.status;
  await save();
  return record;
 }
 function expireIfStale(current){
  return expireStaleUnmergedClaim({
   pr:current,claim,branchHead:branch=>github.branchHead(branch),
   registered:!!report.transactions.register,expirationStarted:!!report.transactions.expire,
   confirmRegistration:()=>tx('register',verifier,'register',[report.evidenceJSON],true),
   readRecord:recordState,release:reason=>tx('expire',executor,'release_unmerged',[id,reason]),
  });
 }

 async function freshClaim(){
  if(report.transactions.register||report.evidenceJSON!==undefined)throw Error('Saved claim lost its verifier attestation');
  if(await expireIfStale(pr)||pr.merged!==false||pr.base.sha!==claim.base)throw Error('PR changed; rebase and sign a new claim');
  requireOpenProblemGoal(enrolled);
  return verifierRun(problem,candidate);
 }
 try{
  const attestation=report.attestation||await freshClaim();
  report.evidenceJSON=await problemEvidenceJSON({attestation,problem,candidate,authorId:pr.user.id,cached:report.evidenceJSON});
  report.attestation=attestation;
  evidenceValidated=true;
  if(await expireIfStale(pr)||(pr.merged===true&&(pr.head.sha!==claim.head||pr.base.ref!==d.branch)))
   throw Error('PR changed; rebase and sign a new claim');
  await save();
  await check('open-mathematics/lean','success','Pinned Lean and signed submission verified',
   JSON.stringify(attestation.evidence,null,2),digest(attestation.evidence));
  if(!report.transactions.register){
   requireOpenProblemGoal(enrolled);
   const selected=await github.bindAuthor(envelope,{commentId,createdAt});
   if(selected.state!=='open'||selected.merged!==false||selected.base.ref!==d.branch||
    selected.base.sha!==claim.base||await github.branchHead(d.branch)!==claim.base)
    throw Error('Canonical PR changed before registration');
  }
  await tx('register',verifier,'register',[report.evidenceJSON]);
  let record=await recordState();
  if(['submitted','challenged'].includes(record.status)){
   await tx(`adjudicate-r${record.round}`,executor,'adjudicate',[id,Number(record.round)]);
   record=await recordState();
  }
  if(record.status==='provisional'){
   await tx(`adjudicate-r${record.round}`,executor,'adjudicate',[id,Number(record.round)],true);
   await waitWindow(record);
   record=await recordState();
   if(record.status==='challenged')throw Error('Challenge blocks merge. Resume this signed comment for another review.');
   if(record.status==='provisional'){
    const current=await github.pr(claim.pr);
    if(await expireIfStale(current))throw Error('Stale PR expired without locking the statement');
    if(current.merged===true)throw Error('PR merged before this claim was approved');
    await tx(`finalize-r${record.round}`,executor,'finalize',[id,Number(record.round)]);
    record=await recordState();
   }
  }
  if(['approved','credited','rejected'].includes(record.status)){
   await tx(`adjudicate-r${record.round}`,executor,'adjudicate',[id,Number(record.round)],true);
   await tx(`finalize-r${record.round}`,executor,'finalize',[id,Number(record.round)],true);
  }
  const finalized=report.transactions[`finalize-r${record.round}`];
  if(record.status==='rejected'){
   await check('open-mathematics/finalized','failure','GenLayer rejected contribution',record.verdict.reason,finalized.hash);
  }else if(['approved','credited'].includes(record.status)){
   const adjudicated=report.transactions[`adjudicate-r${record.round}`];
   const registry=new Map([[id,{
    mode:'live',evidenceJSON:report.evidenceJSON,evidenceDigest:digest(report.evidenceJSON),
    adjudicationTx:adjudicated.hash,finalizeTx:finalized.hash,round:record.round,
   }]]);
   const chain=new StudioAuthority({client:executor,contract:d.contract,chainId:d.chainId,
    policy:goal.policyHash,registry,github,appId:d.appId,verifierAppId:d.verifierAppId,branch:d.branch});
   chain.confirmMerge=async(_,head,merge)=>tx('merge',executor,'confirm_merge',[id,head,merge],record.status==='credited');
   report.outcome=await executeDecision({id,chain,github,journal:{record:async(_,sha)=>{report.mergeCommit=sha;await save();}}});
   record=await recordState();
   let impact=await native('get_impact',[id]);
   if(['not-requested','challenged'].includes(impact.status)){
    const round=Number(impact.round||0);
    await tx(`impact-r${round}`,executor,'review_impact',[id,round]);
    impact=await native('get_impact',[id]);
   }
   report.impact=impact;
   await save();
   if(impact.status==='provisional'){
    await tx(`impact-r${impact.round}`,executor,'review_impact',[id,Number(impact.round)],true);
    await waitWindow(impact);
    impact=await native('get_impact',[id]);
    if(impact.status==='challenged')throw Error('Impact challenge blocks later points. Initial credit remains settled.');
    if(impact.status==='provisional')await tx(`settle-impact-r${impact.round}`,executor,'settle_impact',[id,Number(impact.round)]);
   }
   report.impact=await native('get_impact',[id]);
   if(report.impact.status==='settled'){
    const round=Number(report.impact.round);
    if(!Array.isArray(report.impact.eligible))throw Error('Settled impact eligibility is missing');
    await tx(`impact-r${round}`,executor,'review_impact',[id,round],true);
    if(report.impact.eligible.length)await tx(`settle-impact-r${round}`,executor,'settle_impact',[id,round],true);
   }
  }else{
   throw Error('Contribution awaits a resolved contract decision');
  }
  report.points=await native('get_points',[claim.wallet]);
  report.completedAt=new Date().toISOString();
  delete report.error;
  delete report.blockedConsensus;
  await save();
  console.log('Contribution outcome:',report.status,report.record.credited_points,'Later impact:',report.impact?.paid_points||'0');
 }catch(error){
  let failure=safeError(error);
  if(evidenceValidated&&report.record&&['submitted','provisional','challenged','approved'].includes(report.record.status)){
   try{await expireIfStale(await github.pr(claim.pr));}
   catch(recovery){failure+='\nStale-claim recovery: '+safeError(recovery);}
  }
  const {status,registrationRejection}=claimFailureOutcome(report,error);
  report.status=status;
  if(registrationRejection){
   report.registrationRejection=registrationRejection;
   report.completedAt=new Date().toISOString();
   delete report.blockedConsensus;
  }else{
   report.blockedConsensus=blockedConsensusFailure(error,failure);
  }
  report.error=failure;
  await save();
  if(registrationRejection)await check('open-mathematics/finalized','failure','GenLayer registration rejected',registrationRejection.reason,registrationRejection.hash);
  else if(report.status!=='credited')await check(report.attestation?'open-mathematics/finalized':'open-mathematics/lean','failure','Contribution processing stopped',report.error,id);
  throw Error(failure);
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(error=>{console.error(safeError(error));process.exitCode=1;});
}
