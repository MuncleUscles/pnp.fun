// Batch-drain up to K = 4 pre-verified or no-Docker FIFO claims per research-executor
// lock acquisition without re-running checkout/npm ci or breaking strict FIFO order.
import fs from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {GitHub} from '../src/github.mjs';
import {digest} from '../src/security.mjs';
import {verifyOpenCheckout} from '../src/open-research.mjs';
import {walletIntake} from '../src/wallet-intake.mjs';
import {readEvidenceFile} from './evidence-file.mjs';
import {recoverResearchOperation,temporaryResearchFailure} from './research-recovery.mjs';
import {loadWorkflowOpenProblem,positiveId,selectOpenClaim,selectedBuildPlan,withChainPolicyGrace} from './open-select.mjs';
import {createOpenOperatorClients,executeOpenClaim,safeError} from './open-worker.mjs';

const PROTOCOL_ROOT=process.env.OPEN_MATH_VERIFIER_DIR||fileURLToPath(new URL('../',import.meta.url));

export const DEFAULT_MAX_BATCH_CLAIMS=4;
export const DEFAULT_MIN_REMAINING_MS=15*60_000;

/**
 * Usable wall-clock budget from job start (before the 5m job-teardown margin):
 * - Policy v7/v8 (65m YAML timeout): 60m usable budget -> stops starting claims past 45m elapsed (<= 15m left).
 * - Policy v5/v6 (50m YAML timeout): 45m usable budget -> stops starting claims past 30m elapsed (<= 15m left).
 */
export function defaultJobBudgetMs(problem,env=process.env){
 const configured=Number(env.OPEN_WORKER_BUDGET_MINUTES);
 if(Number.isFinite(configured)&&configured>0)return configured*60_000;
 const usableMinutes=problem?.policy?.version>=7?60:45;
 return usableMinutes*60_000;
}

export function isPinnedSelectionTrigger(eventName,event={}){
 if(eventName==='issue_comment'||eventName==='workflow_run'||eventName==='push')return true;
 if(eventName==='workflow_dispatch'){
  return Boolean(event?.inputs?.comment_id||event?.inputs?.recover_run);
 }
 return false;
}

export function shouldRunBatchDrain({primaryCommentId}={}){
 return /^[1-9][0-9]*$/.test(String(primaryCommentId??''))&&positiveId(Number(primaryCommentId));
}

function intakeRunCache(intake){
 if(!intake||typeof intake.has!=='function')return intake;
 const hasCache=new Map();
 return {
  ...intake,
  async has(candidate,prior=''){
   const key=candidate?.claim&&positiveId(candidate.commentId)
    ?`${String(candidate.claim.wallet||'').toLowerCase()}:${digest(candidate.claim)}:${candidate.claim.pr}:${candidate.commentId}:${prior||''}`
    :null;
   if(key!==null&&hasCache.has(key))return hasCache.get(key);
   const result=await intake.has(candidate,prior);
   if(key!==null&&typeof result==='boolean')hasCache.set(key,result);
   return result;
  },
 };
}

export function pinnedTriggerCommentId(eventName,event={}){
 if(eventName==='issue_comment'){
  const body=event?.comment?.body;
  if(typeof body==='string'){
   const retry=body.match(/^Open-Mathematics-Retry: ([1-9][0-9]*) (0x[a-f0-9]{64})\s*$/);
   if(retry&&positiveId(Number(retry[1])))return Number(retry[1]);
   const wake=body.match(/^Open-Mathematics-Process: ([1-9][0-9]*)\s*$/);
   if(wake&&positiveId(Number(wake[1])))return Number(wake[1]);
  }
  if(positiveId(event?.comment?.id))return event.comment.id;
 }
 if(eventName==='workflow_dispatch'){
  const raw=event?.inputs?.comment_id;
  if(typeof raw==='string'&&/^[1-9][0-9]*$/.test(raw)&&positiveId(Number(raw)))return Number(raw);
 }
 return null;
}

export function isFatalBatchError(error){
 if(error?.fatal===true)return true;
 const msg=String(error?.message||'');
 return /^(Wrong enrolled operator|Reviewed problem |Reviewed open research deployment required|Wrong native chain|Malformed evidence index|Malformed PR queue|Malformed comment queue|Repository enrollment required)/.test(msg)||
  /configuration.*mismatch|differs from the reviewed|cold upgrader|live upgrader|refresh tools to the pinned protocol commit|untracked files in trusted protocol checkout/.test(msg);
}

/**
 * Drain additional FIFO claims that require zero Docker builds (signed preverify
 * cache hit, research-note, saved attestation, or recovery-only cleanup) while
 * strict FIFO order and the > 15m wall-clock reserve hold.
 */
export async function drainOpenClaimBatch({
 github,
 problem,
 readEvidence,
 intake,
 primaryCommentId,
 initialExcludeCommentIds=[],
 maxBatchClaims=DEFAULT_MAX_BATCH_CLAIMS,
 jobStartMs,
 budgetMs,
 minRemainingMs=DEFAULT_MIN_REMAINING_MS,
 now=Date.now,
 env=process.env,
 selectClaim=selectOpenClaim,
 planBuild=selectedBuildPlan,
 executeClaim,
 log=console,
}){
 if(typeof executeClaim!=='function')throw Error('Batch claim executor callback required');
 const processedIds=new Set();
 const primaryId=Number(primaryCommentId);
 const hasPrimary= /^[1-9][0-9]*$/.test(String(primaryCommentId??''))&&positiveId(primaryId);
 if(hasPrimary)processedIds.add(primaryId);
 for(const extra of initialExcludeCommentIds){
  const parsed=Number(extra);
  if(positiveId(parsed))processedIds.add(parsed);
 }

 const maxAdditional=Math.max(0,maxBatchClaims-(hasPrimary?1:0));
 const effectiveBudgetMs=budgetMs??defaultJobBudgetMs(problem,env);
 const envStart=Number(env.OPEN_WORKER_JOB_START_MS);
 const startMs=Number.isFinite(jobStartMs)?jobStartMs:(Number.isFinite(envStart)&&envStart>0?envStart:now());

 const outcomes=[];
 const batchIntake=intakeRunCache(intake);
 const skippedCommentIds=new Set();
 let stopReason='batch-limit';

 for(let iteration=0;iteration<maxAdditional;iteration++){
  const elapsedMs=Math.max(0,now()-startMs);
  const remainingMs=effectiveBudgetMs-elapsedMs;
  if(remainingMs<=minRemainingMs){
   stopReason='time-budget';
   log.log(`Stopping batch drain: ${Math.floor(remainingMs/60_000)}m remaining budget (<= ${Math.ceil(minRemainingMs/60_000)}m reserve).`);
   break;
  }

  const selected=await selectClaim({
   github,
   problem,
   eventName:'schedule',
   event:{},
   readEvidence,
   intake:batchIntake,
   excludeCommentIds:processedIds,
   skipCommentIds:skippedCommentIds,
  });
  if(!selected){
   stopReason='queue-empty';
   log.log('Batch drain complete: no more eligible signed claims in FIFO queue.');
   break;
  }
  if(!positiveId(selected.commentId)||processedIds.has(selected.commentId)){
   stopReason='already-processed';
   log.log(`Stopping batch drain: selected comment ${selected.commentId} was already attempted in this batch.`);
   break;
  }

  const plan=await planBuild({github,problem,selected,readEvidence});
  if(plan?.needs_lean!==false||plan?.needs_ratchet===true){
   stopReason='needs-docker';
   log.log(`Stopping batch drain at FIFO claim ${selected.commentId} (${selected.id}): requires Docker verification (needs_lean=${plan?.needs_lean}, needs_ratchet=${Boolean(plan?.needs_ratchet)}); deferring to next worker job.`);
   break;
  }

  processedIds.add(selected.commentId);
  log.log(`Batch drain [${outcomes.length+1}/${maxAdditional}]: executing no-Docker claim comment ${selected.commentId} (${selected.id}).`);
  try{
   await executeClaim({
    commentId:selected.commentId,
    retryHash:selected.retryHash,
    candidate:selected,
    ...(batchIntake?{intake:batchIntake}:{}),
   });
   outcomes.push({commentId:selected.commentId,id:selected.id,status:'completed'});
  }catch(error){
   if(isFatalBatchError(error))throw error;
   const message=safeError(error);
   if(temporaryResearchFailure(error)){
    stopReason='temporary-failure';
    log.warn(`Stopping batch drain after temporary service failure on claim ${selected.commentId} (${selected.id}): ${message}`);
    outcomes.push({commentId:selected.commentId,id:selected.id,status:'temporary-error',error:message});
    break;
   }
   log.warn(`Batch claim ${selected.commentId} (${selected.id}) finished with claim failure: ${message}`);
   outcomes.push({commentId:selected.commentId,id:selected.id,status:'claim-error',error:message});
  }
 }

 return {outcomes,processedIds:[...processedIds],stopReason};
}

async function main(){
 const loaded=loadWorkflowOpenProblem(process.env),d=loaded.deployment;
 verifyOpenCheckout(loaded,PROTOCOL_ROOT);
 const primaryRaw=process.env.PRIMARY_COMMENT_ID??process.env.CLAIM_COMMENT_ID??'';
 const hasPrimary=shouldRunBatchDrain({primaryCommentId:primaryRaw});
 const eventName=process.env.GITHUB_EVENT_NAME||'';
 let event={};
 if(process.env.GITHUB_EVENT_PATH&&fs.existsSync(process.env.GITHUB_EVENT_PATH)){
  try{event=JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));}catch{}
 }
 if(!hasPrimary){
  console.log(isPinnedSelectionTrigger(eventName,event)
   ?'No primary claim selected for this trigger; skipping batch drain.'
   :'Primary unpinned FIFO scan selected no eligible claims; skipping batch drain.');
  return;
 }
 const github=new GitHub({repository:d.repository,token:process.env.GITHUB_TOKEN});
 const clients=createOpenOperatorClients(d,process.env);
 const problem=await withChainPolicyGrace(loaded,clients.reader);
 const intake=walletIntake(problem,clients.reader);
 async function readEvidence(file){return (await readEvidenceFile(github,file))?.data??null;}

 const result=await drainOpenClaimBatch({
  github,
  problem,
  readEvidence,
  intake,
  primaryCommentId:Number(primaryRaw),
  env:process.env,
  selectClaim:args=>recoverResearchOperation(()=>selectOpenClaim(args)),
  planBuild:args=>recoverResearchOperation(()=>selectedBuildPlan(args)),
  executeClaim:({commentId,retryHash,intake:runIntake})=>recoverResearchOperation(()=>executeOpenClaim({
   commentId,
   retryHash,
   env:process.env,
   problem,
   github,
   clients,
   intake:runIntake,
   protocolRoot:PROTOCOL_ROOT,
  })),
 });
 if(result.outcomes.length){
  console.log(`Batch drain processed ${result.outcomes.length} additional claim(s) (stopReason=${result.stopReason}).`);
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 recoverResearchOperation(main).catch(error=>{
  console.error(safeError(error));
  process.exitCode=1;
 });
}
