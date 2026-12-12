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
import {loadWorkflowOpenProblem,needsDockerPlan,openIndexScope,positiveId,preverifyWaitEnabled,releaseOnlyClaim,selectOpenClaim,selectedBuildPlan,signedBefore,withChainPolicyGrace} from './open-select.mjs';
import {createOpenOperatorClients,executeOpenClaim,openPipelineEnabled,safeError} from './open-worker.mjs';
import {pathsCollide,requiresUpToDateBranch,submissionSlugCandidatePaths} from '../src/canonical-ancestor.mjs';
import {fetchVerifiedPreverifyArtifact,preverifyHoldProbe,preverifyPendingReader} from './preverify-cache.mjs';
import {sleep} from './runtime.mjs';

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
 preverifyPending=async()=>false,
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
 // Claims left for a later pass: pre-verification still running, or signed after such a claim.
 const waiting=new Map();
 let stopReason='batch-limit';

 while(outcomes.length<maxAdditional){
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
   excludeCommentIds:waiting.size?new Set([...processedIds,...waiting.keys()]):processedIds,
   skipCommentIds:skippedCommentIds,
  });
  if(!selected){
   stopReason=waiting.size?'preverify-pending':'queue-empty';
   log.log(waiting.size
    ?`Batch drain complete: ${waiting.size} claim(s) wait for a pre-verification run that is still going.`
    :'Batch drain complete: no more eligible signed claims in FIFO queue.');
   break;
  }
  if(!positiveId(selected.commentId)||processedIds.has(selected.commentId)||waiting.has(selected.commentId)){
   stopReason='already-processed';
   log.log(`Stopping batch drain: selected comment ${selected.commentId} was already attempted in this batch.`);
   break;
  }

  // A claim never passes an earlier-signed claim whose pre-verification is still running.
  // A release-only claim competes for nothing and is exempt.
  const ahead=releaseOnlyClaim(selected)?undefined:[...waiting.values()].find(item=>!signedBefore(selected,item));
  if(ahead){
   if(waiting.size>=MAX_PREVERIFY_WAITING){stopReason='preverify-pending';break;}
   waiting.set(selected.commentId,selected);
   log.log(`Batch drain leaves claim ${selected.commentId} (${selected.id}) behind claim ${ahead.commentId}, whose pre-verification is still running.`);
   continue;
  }
  // Run list before the plan: a run that ends in between has already uploaded its result.
  const running=await preverifyPending(selected);
  const plan=await planBuild({github,problem,selected,readEvidence});
  if(needsDockerPlan(plan)){
   if(waiting.size<MAX_PREVERIFY_WAITING&&running===true){
    waiting.set(selected.commentId,selected);
    log.log(`Batch drain skips claim ${selected.commentId} (${selected.id}): its pre-verification is still running.`);
    continue;
   }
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

// Rolling pipeline (ResearchV6). The challenge window only waits, so while one
// claim's window runs the same lock holder registers and reviews the next claim and
// merges each claim as its window closes. Exactly one claim step runs at a time.
export const PIPELINE_MAX_DEPTH=3;
export const PIPELINE_MAX_CLAIMS=12;
// Budget kept for a claim started now: its review, its window, and a merge pass for every open window.
export const PIPELINE_START_ALLOWANCE_MS=4*60_000;
export const PIPELINE_MERGE_ALLOWANCE_MS=150_000;
export const PIPELINE_RESCAN_MS=60_000;
// With no window open, how long one pass idles for claims whose pre-verification is still running.
export const PIPELINE_PREVERIFY_IDLE_MS=10*60_000;
const WINDOW_MARGIN_MS=1500;
const MAX_HOLDS_PER_SCAN=6;
// How many claims one pass leaves waiting on pre-verification before it stops scanning.
const MAX_PREVERIFY_WAITING=8;

const idList=value=>(Array.isArray(value)?value:[]).map(item=>typeof item==='string'?item:item?.id).filter(id=>typeof id==='string'&&id);

/**
 * What two claims must not share while both are registered and unmerged. Each key
 * mirrors a contract or merge rule that would turn a valid claim into a failure:
 * one active contribution per GitHub account, one live rung per ratchet, settled
 * dependencies only, and one submission slug per merge.
 */
export function pipelineClaimKeys({id,claim,evidence,authorId}){
 let paths=[];
 try{paths=submissionSlugCandidatePaths(claim?.submission_path);}catch{}
 if(typeof evidence?.artifact_path==='string'&&evidence.artifact_path)paths.push(evidence.artifact_path);
 const author=positiveId(Number(authorId??evidence?.github_author_id))?Number(authorId??evidence?.github_author_id):null;
 const hash=value=>typeof value==='string'&&value?value:null;
 return {id,author,ratchet:typeof evidence?.ratchet?.id==='string'?evidence.ratchet.id:null,
  dependencies:idList(evidence?.submission?.dependencies??evidence?.dependencies),paths,
  // The contract fences a statement or bundle while any claim on it is unresolved.
  content:[hash(evidence?.statement_hash),hash(evidence?.bundle_hash)].filter(Boolean),
  // Without verified evidence the ratchet and dependencies are unknown: never overlap such a claim.
  known:Boolean(evidence)&&author!==null&&paths.length>0};
}

/**
 * Why `candidate` cannot be started while the claims in `ahead` are unresolved, or null.
 * `ahead` holds the in-flight claims and the earlier claims this scan is holding back:
 * a claim never passes an earlier one it conflicts with, so conflicting claims keep queue order.
 */
export function pipelineConflict(candidate,ahead){
 for(const other of ahead){
  if(!candidate?.known||!other?.known)return 'its evidence or an earlier claim\'s evidence is not known yet';
  if(candidate.content?.some(key=>other.content?.includes(key)))return `same statement or bundle as ${other.id}`;
  if(candidate.author===other.author)return `same GitHub author as ${other.id}`;
  if(candidate.ratchet!==null&&candidate.ratchet===other.ratchet)return `same ratchet as ${other.id}`;
  if(candidate.dependencies.includes(other.id)||other.dependencies.includes(candidate.id))return `depends on ${other.id}`;
  if(candidate.paths.some(a=>other.paths.some(b=>pathsCollide(a,b))))return `same submission or artifact path as ${other.id}`;
 }
 return null;
}

/**
 * Conflict keys of a claim that has not started: its saved attestation, else its signed
 * pre-verification. `rejected` marks a claim whose only result is the verifier's signed
 * rejection: the worker refuses it before anything is registered, so it opens no window.
 */
export async function pipelineCandidateKeys({github,problem,selected,readEvidence,fetchPreverify=fetchVerifiedPreverifyArtifact}){
 const saved=await readEvidence(`reports/${selected.id}.json`);
 let evidence=saved?.attestation?.evidence,authorId=evidence?.github_author_id,rejected=false;
 if(!evidence){
  authorId=(await github.pr(selected.claim.pr))?.user?.id;
  const cached=await fetchPreverify({github,problem,candidate:selected,authorId});
  if(cached?.ok===true)evidence=cached.attestation?.evidence;
  // Only for a claim with nothing saved: a saved report has its own journal to resume.
  else if(cached?.ok===false&&!saved)rejected=true;
 }
 return {...pipelineClaimKeys({id:selected.id,claim:selected.claim,evidence,authorId}),savedStatus:saved?.status,rejected};
}

function inFlightClaim(entry,report,deployment){
 const deadline=Number(report?.record?.deadline);
 const bound=report?.id===entry.id&&report.commentId===entry.commentId&&report.contract===deployment.contract&&
  report.chainId===deployment.chainId&&report.repository===deployment.repository&&report.status==='provisional'&&
  Number.isSafeInteger(deadline)&&deadline>0;
 // An unreadable in-flight report is due at once (its own pass reports the problem) and overlaps nothing.
 return {id:entry.id,commentId:entry.commentId,dueAt:bound?deadline*1000+WINDOW_MARGIN_MS:0,
  keys:bound?pipelineClaimKeys({id:entry.id,claim:report.claim?.claim,evidence:report.attestation?.evidence}):{id:entry.id,known:false}};
}

export async function drainOpenClaimPipeline({
 github,
 problem,
 readEvidence,
 intake,
 primaryCommentId,
 initialExcludeCommentIds=[],
 maxClaims=PIPELINE_MAX_CLAIMS,
 maxDepth=PIPELINE_MAX_DEPTH,
 jobStartMs,
 budgetMs,
 rescanMs=PIPELINE_RESCAN_MS,
 now=Date.now,
 wait=sleep,
 env=process.env,
 selectClaim=selectOpenClaim,
 planBuild=selectedBuildPlan,
 claimKeys=pipelineCandidateKeys,
 preverifyPending=async()=>false,
 // Cheap poll of a held claim: true while it should stay held. Default: judge it again on every scan.
 awaitingPreverify=async()=>false,
 preverifyIdleMs=PIPELINE_PREVERIFY_IDLE_MS,
 strictBranch,
 executeClaim,
 log=console,
}){
 if(typeof executeClaim!=='function')throw Error('Batch claim executor callback required');
 const d=problem.deployment;
 if(d.protocolVersion!==6)throw Error('The rolling pipeline requires a ResearchV6 deployment');
 const windowMs=(Number.isSafeInteger(d.windowSeconds)&&d.windowSeconds>0?d.windowSeconds:300)*1000;
 // On a branch that requires up-to-date pull requests every merge invalidates the other
 // open claims, so overlapping windows would expire valid claims after a paid review.
 if(maxDepth>1&&await (strictBranch??(()=>requiresUpToDateBranch(github,d.branch)))()){
  maxDepth=1;
  log.log('Pipeline: this branch requires up-to-date pull requests; one window at a time.');
 }
 const startReserveMs=windowMs+PIPELINE_START_ALLOWANCE_MS+maxDepth*PIPELINE_MERGE_ALLOWANCE_MS;
 const effectiveBudgetMs=budgetMs??defaultJobBudgetMs(problem,env);
 const envStart=Number(env.OPEN_WORKER_JOB_START_MS);
 const startMs=Number.isFinite(jobStartMs)?jobStartMs:(Number.isFinite(envStart)&&envStart>0?envStart:now());
 const remaining=()=>effectiveBudgetMs-Math.max(0,now()-startMs);

 // Comment ids this pass will never start again as a new claim.
 const started=new Set();
 const primaryId=Number(primaryCommentId);
 const hasPrimary=/^[1-9][0-9]*$/.test(String(primaryCommentId??''))&&positiveId(primaryId);
 if(hasPrimary)started.add(primaryId);
 for(const extra of initialExcludeCommentIds)if(positiveId(Number(extra)))started.add(Number(extra));
 let startedCount=hasPrimary?1:0;

 const outcomes=[],batchIntake=intakeRunCache(intake);
 // held: comment id -> conflict keys of a claim this scan is holding back.
 const skipCommentIds=new Set(),skipResumableIds=new Set(),held=new Map();
 const mergePasses=new Set(),reports=new Map();
 // Claims started beside open windows only because their signed result is a rejection.
 const rejectedStarts=new Set();
 let busy=false,starting=true,halted=false,stopReason,lastScanAt=-Infinity,scannedFlight='';
 const preverifyHolds=()=>[...held.values()].filter(keys=>keys.preverifyPending||keys.behindPreverify);
 const waitingOnPreverify=()=>[...held.values()].filter(keys=>keys.preverifyPending).length;
 let preverifyIdledMs=0;

 // The journal's dropped-broadcast check and the evidence branch both assume a single
 // writer, so two claim steps must never overlap.
 async function step(kind,item,call){
  if(busy)throw Object.assign(Error('Pipeline claim steps must not overlap'),{fatal:true});
  busy=true;
  try{
   const result=await executeClaim(call);
   outcomes.push({commentId:item.commentId,id:item.id,kind,status:result?.windowDeferred===true?'window-open':'completed'});
  }catch(error){
   if(isFatalBatchError(error))throw error;
   const message=safeError(error);
   if(temporaryResearchFailure(error)){
    halted=true;stopReason='temporary-failure';
    log.warn(`Stopping pipeline after temporary service failure on claim ${item.commentId} (${item.id}): ${message}`);
    outcomes.push({commentId:item.commentId,id:item.id,kind,status:'temporary-error',error:message});
   }else{
    log.warn(`Pipeline claim ${item.commentId} (${item.id}) finished with claim failure: ${message}`);
    outcomes.push({commentId:item.commentId,id:item.id,kind,status:'claim-error',error:message});
   }
  }finally{busy=false;}
 }

 // In-flight claims come from the evidence index on every turn, never from memory, so a
 // pass that starts after a crash or a timeout resumes them exactly like its own.
 async function readFlight(){
  const index=await readEvidence('index.json');
  if(index&&!Array.isArray(index.entries))throw Error('Malformed evidence index');
  const flight=[];
  for(const entry of index?.entries||[]){
   if(!openIndexScope(entry,d)||entry.status!=='provisional'||entry.needsResume!==true||
    !positiveId(entry.commentId)||typeof entry.id!=='string')continue;
   let cached=reports.get(entry.id);
   if(!cached||cached.updatedAt!==entry.updatedAt){
    cached={updatedAt:entry.updatedAt,claim:inFlightClaim(entry,await readEvidence(`reports/${entry.id}.json`),d)};
    reports.set(entry.id,cached);
   }
   flight.push(cached.claim);
  }
  return flight;
 }

 // Next FIFO claim that can start now. A claim that conflicts with an in-flight one is
 // held until the flight changes. A later claim may pass it only if it conflicts with
 // neither the flight nor any held claim, so claims that compete keep their queue order.
 async function nextStartable(flight){
  const flightKeys=flight.map(item=>item.keys);
  // Holds that depend on a pre-verification run stay while every such run is still going.
  // Once one resolves they are all judged again; new comments are later-signed and wait anyway.
  let resolved=false;
  for(const keys of held.values())if(keys.preverifyPending&&!await awaitingPreverify(keys.candidate)){resolved=true;break;}
  if(resolved)for(const [commentId,keys] of held)if(keys.preverifyPending||keys.behindPreverify)held.delete(commentId);
  // Conflict holds and pre-verification holds are bounded separately.
  for(let conflictHolds=0;conflictHolds<MAX_HOLDS_PER_SCAN&&preverifyHolds().length<MAX_PREVERIFY_WAITING;){
   const selected=await selectClaim({github,problem,eventName:'schedule',event:{},readEvidence,intake:batchIntake,
    excludeCommentIds:new Set([...started,...flight.map(item=>item.commentId),...held.keys()]),skipCommentIds,skipResumableIds});
   if(!selected)return null;
   if(!positiveId(selected.commentId)||started.has(selected.commentId)){
    starting=false;stopReason='already-processed';
    log.log(`Pipeline stops starting claims: comment ${selected.commentId} was already attempted in this pass.`);
    return null;
   }
   // Run list before the plan: a run that ends in between has already uploaded its result.
   const running=await preverifyPending(selected);
   const plan=await planBuild({github,problem,selected,readEvidence});
   if(needsDockerPlan(plan)){
    // Its Lean check is already running outside the lock: leave it and keep going.
    if(running===true){
     held.set(selected.commentId,{id:selected.id,commentId:selected.commentId,createdAt:selected.createdAt,candidate:selected,preverifyPending:true});
     log.log(`Pipeline skips claim ${selected.commentId} (${selected.id}): its pre-verification is still running.`);
     continue;
    }
    starting=false;stopReason='needs-docker';
    log.log(`Pipeline stops starting claims at FIFO claim ${selected.commentId} (${selected.id}): requires Docker verification; deferring to the next worker job.`);
    return null;
   }
   // A release-only claim is one action that frees a slot: it opens no window and competes for nothing.
   if(releaseOnlyClaim(selected))return selected;
   // A claim never passes an earlier-signed claim whose pre-verification is still running.
   const ahead=[...held.values()].find(item=>item.preverifyPending&&!signedBefore(selected,item));
   if(!flight.length&&!ahead)return selected;
   const keys=await claimKeys({github,problem,selected,readEvidence});
   // The verifier already signed a rejection for this claim. Refusing it is one short
   // step that registers nothing, so it waits for no window and holds back no later claim.
   if(keys.rejected===true){
    log.log(`Pipeline starts claim ${selected.commentId} (${selected.id}) beside open windows: its pre-verification is a signed rejection, so it opens no window.`);
    rejectedStarts.add(selected.commentId);
    return selected;
   }
   if(ahead){
    held.set(selected.commentId,{...keys,behindPreverify:true});
    log.log(`Pipeline holds claim ${selected.commentId} (${selected.id}) behind claim ${ahead.commentId}, whose pre-verification is still running.`);
    continue;
   }
   // A merged claim whose impact window is still open would be slept on; leave it for an idle pass.
   const reason=keys.savedStatus==='credited'?'its impact window is settled by an idle pass':
    pipelineConflict(keys,[...flightKeys,...[...held.values()].filter(item=>!item.preverifyPending)]);
   if(!reason)return selected;
   conflictHolds++;
   held.set(selected.commentId,keys);
   log.log(`Pipeline holds claim ${selected.commentId} (${selected.id}) while windows are open: ${reason}.`);
  }
  return null;
 }

 while(!halted){
  if(remaining()<=0){
   stopReason='time-budget';
   log.log('Stopping pipeline: the job budget is spent; open windows resume in the next worker job.');
   break;
  }
  const flight=await readFlight();
  const passKey=item=>`${item.id}:${item.dueAt}`;
  const pending=flight.filter(item=>!mergePasses.has(passKey(item)));

  // 1. A closed window goes first: merge or finalize the oldest one.
  const due=pending.filter(item=>item.dueAt<=now()).sort((a,b)=>a.dueAt-b.dueAt||a.commentId-b.commentId)[0];
  if(due){
   // The steps after the drain need the margin under the job timeout, so a merge pass
   // starts only with its allowance of budget left.
   if(remaining()<PIPELINE_MERGE_ALLOWANCE_MS){
    stopReason='time-budget';
    log.log(`Stopping pipeline with ${pending.length} window(s) to settle: not enough job budget for a merge pass; the next worker job resumes them.`);
    break;
   }
   // One merge pass per window in this job. A claim that stays provisional keeps its conflict keys.
   mergePasses.add(passKey(due));
   log.log(`Pipeline: window closed for claim ${due.commentId} (${due.id}); merging or finalizing.`);
   await step('merge',due,{commentId:due.commentId,...(batchIntake?{intake:batchIntake}:{})});
   continue;
  }

  // 2. Otherwise start the next claim, while depth and budget allow.
  if(starting&&startedCount>=maxClaims){starting=false;stopReason='batch-limit';}
  if(starting&&remaining()<=startReserveMs){
   starting=false;stopReason='time-budget';
   log.log(`Pipeline stops starting claims: ${Math.floor(remaining()/60_000)}m of job budget left (<= ${Math.ceil(startReserveMs/60_000)}m reserve).`);
  }
  const signature=flight.map(item=>item.id).sort().join(',');
  if(signature!==scannedFlight)held.clear();
  const canStart=starting&&pending.length<maxDepth;
  if(canStart&&(signature!==scannedFlight||now()-lastScanAt>=rescanMs)){
   const selected=await nextStartable(flight);
   lastScanAt=now();scannedFlight=signature;
   if(selected){
    started.add(selected.commentId);startedCount++;
    log.log(`Pipeline [${startedCount}/${maxClaims}]: starting claim comment ${selected.commentId} (${selected.id}) with ${pending.length} window(s) open.`);
    await step('start',selected,{commentId:selected.commentId,retryHash:selected.retryHash,candidate:selected,...(batchIntake?{intake:batchIntake}:{}),
     ...(rejectedStarts.has(selected.commentId)?{expectPreverifyRejection:true}:{})});
    // A start that opens no window (a rejection, a release) leaves the flight as it was,
    // so the scan throttle would end the pass with claims still waiting. Look again at once.
    lastScanAt=-Infinity;
    continue;
   }
  }

  // 3. Nothing to do now: wait for the earliest window, or finish.
  if(!pending.length){
   const waitingClaims=waitingOnPreverify();
   // A claim whose Lean check is still running outside the lock is waited for while the
   // budget allows a new claim, so the run that would have verified it does not leave it behind.
   if(waitingClaims&&starting&&preverifyIdledMs<preverifyIdleMs){
    const pause=Math.max(250,Math.min(lastScanAt+rescanMs-now(),60_000,preverifyIdleMs-preverifyIdledMs));
    preverifyIdledMs+=pause;
    await wait(pause);
    continue;
   }
   stopReason??=waitingClaims?'preverify-pending':'queue-empty';
   log.log(waitingClaims
    ?`Pipeline complete: no open window; ${waitingClaims} claim(s) wait for a pre-verification run that is still going.`
    :'Pipeline complete: no open window and no startable claim.');
   break;
  }
  const earliest=Math.min(...pending.map(item=>item.dueAt));
  if(remaining()<earliest-now()+PIPELINE_MERGE_ALLOWANCE_MS){
   stopReason='time-budget';
   log.log(`Stopping pipeline with ${pending.length} window(s) open: not enough job budget to wait and merge; the next worker job resumes them.`);
   break;
  }
  const until=starting&&pending.length<maxDepth?Math.min(earliest,lastScanAt+rescanMs):earliest;
  await wait(Math.max(250,Math.min(until-now(),60_000)));
 }
 return {outcomes,processedIds:[...started],stopReason:stopReason??'queue-empty'};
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
 // Every run that holds the executor lock drains the queue, so interrupted claims
 // do not depend on the schedule. Selection finds nothing quickly when it is empty.
 if(!hasPrimary){
  console.log(isPinnedSelectionTrigger(eventName,event)
   ?'No primary claim selected for this trigger; draining the queue.'
   :'Primary FIFO scan selected no claim; checking the queue once more.');
 }
 const github=new GitHub({repository:d.repository,token:process.env.GITHUB_TOKEN});
 const clients=createOpenOperatorClients(d,process.env);
 const problem=await withChainPolicyGrace(loaded,clients.reader);
 const intake=walletIntake(problem,clients.reader);
 async function readEvidence(file){return (await readEvidenceFile(github,file))?.data??null;}

 const pipeline=d.protocolVersion===6&&openPipelineEnabled(process.env);
 // The build plan and the conflict keys both read a claim's signed pre-verification; fetch it once per pass.
 const preverified=new Map();
 const fetchPreverify=args=>{
  const key=`${args?.candidate?.id}:${args?.authorId}`;
  if(!preverified.has(key)){
   // Only a result is kept: a claim whose pre-verification lands during the pass must be seen.
   const fetched=fetchVerifiedPreverifyArtifact(args);
   preverified.set(key,fetched);
   fetched.then(result=>{if(!result&&preverified.get(key)===fetched)preverified.delete(key);},()=>preverified.delete(key));
  }
  return preverified.get(key);
 };
 const preverifyPending=preverifyWaitEnabled(process.env)?preverifyPendingReader({github}):async()=>false;
 const awaitingPreverify=preverifyHoldProbe({github,pending:preverifyPending});
 const result=await (pipeline?drainOpenClaimPipeline:drainOpenClaimBatch)({
  github,
  problem,
  readEvidence,
  intake,
  primaryCommentId:hasPrimary?Number(primaryRaw):undefined,
  env:process.env,
  selectClaim:args=>recoverResearchOperation(()=>selectOpenClaim(args)),
  planBuild:args=>recoverResearchOperation(()=>selectedBuildPlan({...args,fetchPreverify})),
  claimKeys:args=>recoverResearchOperation(()=>pipelineCandidateKeys({...args,fetchPreverify})),
  preverifyPending,
  awaitingPreverify,
  executeClaim:({commentId,retryHash,intake:runIntake,expectPreverifyRejection})=>recoverResearchOperation(()=>executeOpenClaim({
   commentId,
   retryHash,
   expectPreverifyRejection,
   env:process.env,
   problem,
   github,
   clients,
   intake:runIntake,
   protocolRoot:PROTOCOL_ROOT,
   pipeline,
  })),
 });
 if(result.outcomes.length){
  console.log(`${pipeline?'Pipeline':'Batch drain'} ran ${result.outcomes.length} claim step(s) (stopReason=${result.stopReason}).`);
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 recoverResearchOperation(main).catch(error=>{
  console.error(safeError(error));
  process.exitCode=1;
 });
}
