// One protected worker owns this volatile read-ahead. No report, enrollment,
// signing intent or transaction originates here. On restart supply the complete
// durable outstanding set, including imports awaiting settlement, to take().
import {isDeepStrictEqual as same} from 'node:util';
import {CONTINUOUS_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {selectOpenClaim,lazyOpenPullRequests,openQueuePageLimit,pullRequestComments,openIndexScope} from './open-select.mjs';
import {readOnlyQueueGitHub} from './open-read-ahead.mjs';
import {createOpenPriorCache,prepareOpenPriorContext,openEvidenceJSON,isolatedJuryRejection} from './open-worker.mjs';
import {fetchVerifiedPreverifyArtifact} from './preverify-cache.mjs';
import {githubReserveUntil,PIPELINE_RESCAN_MS,PIPELINE_SKIP_REFRESH_MS} from './open-batch-drain.mjs';
import {planJuryGroups} from './jury-pipeline.mjs';

const bound=32;
const valid=(n,max)=>Number.isSafeInteger(n)&&n>=1&&n<=max;
const report=id=>'reports/'+id+'.json';
const commentId=entry=>JSON.parse(entry.evidenceJSON).claim_comment_id;
function withoutPriors(entry){
 const {related_contributions,...fields}=JSON.parse(entry.evidenceJSON);
 return fields;
}

// planJuryGroups already fences authors, dependencies, related work, file
// paths and content. Keep the extra canary fences across held rows too.
function independent(config,ahead,rows){
 // A rejection that disappeared now has unknown keys. Until the next
 // discovery pass even apparently unrelated work behind it must wait.
 const fence=rows.findIndex(r=>r.rejected&&r.stale);
 const entries=rows.filter((r,i)=>(fence<0||i<fence)&&r.entry&&!ahead.has(r.entry.id));
 if(!entries.length)return [];
 const claims=[...ahead.values(),...entries.map(r=>r.entry)];
 const {held}=planJuryGroups({...config,claims});
 const excluded=new Set(held.map(r=>r.id));
 const directions=new Set(),wallets=new Set(),prs=new Set();
 for(const {id,claim,evidenceJSON} of claims){
  const direction=JSON.parse(evidenceJSON).research_direction;
  const wallet=claim.wallet.toLowerCase();
  if(typeof direction!=='string'||!direction.trim())throw Error('Missing jury research direction');
  if(directions.has(direction)||wallets.has(wallet)||prs.has(claim.pr))excluded.add(id);
  directions.add(direction);
  wallets.add(wallet);
  prs.add(claim.pr);
 }
 return entries.filter(r=>!r.stale&&!r.unavailable&&!excluded.has(r.entry.id));
}

// Scope all mutable memoization to one discovery pass or one fresh admission.
// A fresh admission addresses the exact original comments, never a cached PR
// listing. A missing artifact, a retry, or existing serial work is a barrier.
async function selection({config,problem,github,readEvidence,intake,native,priorCache,fetchPreverify,check,discovery=false}){
 check();
 const d=problem.deployment,index=await readEvidence('index.json');
 if(!Array.isArray(index?.entries))throw Error('Missing evidence index');
 const reports=new Map(),pulls=new Map(),comments=new Map();
 function saved(file){
  check();
  if(file==='index.json')return index;
  if(!reports.has(file))reports.set(file,readEvidence(file));
  return reports.get(file);
 }
 const view={...github,pr:n=>{
  check();
  if(!pulls.has(n))pulls.set(n,github.pr(n));
  return pulls.get(n);
 }};
 // A single discovery snapshot only proposes work. On admission the
 // selector always rechecks the canonical branch, including mid-read moves.
 let head;
 if(discovery)view.branchHead=()=>head??=github.branchHead(d.branch);
 const listComments=(_,pr)=>{
  if(!comments.has(pr.number))comments.set(pr.number,pullRequestComments(view,pr));
  return comments.get(pr.number);
 };
 const prs=lazyOpenPullRequests(view,d.branch,openQueuePageLimit(d.repository));
 const skipCommentIds=new Set(),skipResumableIds=new Set();
 const next=(excludeCommentIds,id)=>selectOpenClaim({github:view,problem,intake,readEvidence:saved,
  excludeCommentIds,eventName:'workflow_dispatch',event:id?{inputs:{comment_id:String(id)}}:{},
  skipCommentIds,skipResumableIds,pollIntake:false,listPulls:()=>prs,listComments});
 async function prepare(item){
  if(item.retryHash||item.recoveryOnly||item.claim.policy!==config.policy||
     index.entries.some(e=>e.id===item.id&&openIndexScope(e,d))||await saved(report(item.id)))return null;
  const authorId=(await view.pr(item.claim.pr)).user.id;
  check();
  const result=await fetchPreverify({github:view,problem,candidate:item,authorId});
  check();
  // Only an authenticated verifier rejection with no saved work opens no
  // conflict window. The serial worker must check it again before refusal.
  if(result?.ok===false)return {item,rejected:true,publishable:isolatedJuryRejection(result)};
  if(result?.ok!==true||result.attestation?.evidence?.evidence_kind!=='formal')return null;
  const {attestation}=result;
  const relatedContributions=await prepareOpenPriorContext({attestation,candidate:item,authorId,deployment:d,
   entries:index.entries,native,priorCache});
  const evidenceJSON=await openEvidenceJSON({attestation,problem,candidate:item,authorId,relatedContributions});
  const entry={id:item.id,claim:item.claim,evidenceJSON};
  if(d.codeHash===CONTINUOUS_JURY_LEDGER_HASH){
   // A previous contribution can reserve the same evidence under a different
   // ID. Its binding is invisible in a scan of open PRs alone.
   const available=await native('jury_available',[evidenceJSON]);
   if(typeof available!=='boolean')throw Error('Missing finalized jury eligibility');
   if(!available)return {item,entry,unavailable:true};
  }
  return {item,entry};
 }
 return {next,prepare};
}

/**
 * Warm immediately, keep at most capacity independent entries and visit at
 * most lookahead additional eligible comments beyond consumed work.
 * take() leases entries until they appear in ahead or until release(ids)
 * returns unused entries to the queue. The caller
 * still pins, arms and rechecks every claim immediately before registration.
 * wait:true requests a full prefix (up to exhaustion), 'first' requests any
 * ready prefix, false consumes only currently available rows. Every mode
 * revalidates. drainRejectionHints() instead hands off immediately to the
 * protected rejection-only worker, which performs its own fresh checks.
 */
export function createPreparedJuryQueue({config,problem,github,clients,intake,readEvidence,
 capacity=8,lookahead=Math.max(capacity,24),pollMs=PIPELINE_RESCAN_MS,signal,
 fetchPreverify=fetchVerifiedPreverifyArtifact}){
 const d=problem.deployment;
 if(!valid(capacity,bound)||!valid(lookahead,bound)||lookahead<capacity||!valid(pollMs,2**31-1))
  throw Error('Invalid prepared jury queue bounds');
 if(d.protocolVersion!==6||config.ledger!==d.contract.toLowerCase()||config.policy!==problem.policyHash||
    config.repository!==d.repository||github.repository!==d.repository||typeof intake?.has!=='function'||
    typeof clients?.native!=='function')throw Error('Expected the reviewed jury track and finalized readers');
 const leases=new Map(),seen=new Set(),refusals=new Map();
 let ahead=new Map(),rows=[],scan,visits=0,ended=false,stopped=false,busy=false,timer,producer,failure;
 let wake,changed,restart=false,startedAt=Date.now();
 function notify(){
  wake?.();
  changed=new Promise(resolve=>{wake=resolve;});
 }
 notify();
 const reserve=()=>githubReserveUntil(github.coreQuota?.(),Math.max(1,ahead.size),Date.now());
 const paused=Symbol('queue paused');
 function check(){if(stopped||restart||reserve())throw paused;}
 const context={config,problem,github:readOnlyQueueGitHub(github,check),readEvidence,fetchPreverify,check,
  intake:{has:(...a)=>{check();return intake.has(...a);},canRetry:(...a)=>{check();return intake.canRetry(...a);}},
  native:(...a)=>{check();return clients.native(...a);}};
 const priorCache=createOpenPriorCache(d);
 // Time a ready spell only on volatile discovery rows, never on a claim.
 function prepared(){
  const ready=independent(config,ahead,rows).slice(0,capacity);
  for(const row of rows){
   if(ready.includes(row))row.readyAt??=performance.now();
   else row.readyAt=null;
  }
  return ready;
 }
 // Last observed independent depth, without waiting on the producer or
 // re-running the conflict planner. Counts are mutually exclusive.
 function refillState(){
  const counts={ready:0,stale:0,unavailable:0,rejected:0,blocked:0,unassessed:0};
  for(const r of rows)counts[r.stale?'stale':r.unavailable?'unavailable':r.rejected?'rejected':
   r.readyAt===undefined?'unassessed':r.readyAt===null?'blocked':'ready']++;
  return {...counts,preparing:!!producer};
 }
 const rejected=()=>rows.filter(r=>r.rejected&&r.publishable&&!r.stale&&!ahead.has(r.item.id)).slice(0,bound-refusals.size);
 // Preserve a bounded listing while consuming up to one run's worth of
 // claims and refusals. A blocked prefix cannot expand past lookahead.
 const full=()=>rows.length>=lookahead||prepared().length>=capacity;
 async function fill(){
  scan??=await selection({...context,priorCache,discovery:true});
  while(!stopped&&!ended&&visits<lookahead+2*bound&&!full()){
   check();
   const exclude=new Set([...seen,...refusals.values(),...[...ahead.values()].map(commentId)]);
   const item=await scan.next(exclude);
   check();
   if(!item){ended=true;break;}
   visits++;
   seen.add(item.commentId);
   const row=await scan.prepare(item);
   check();
   if(!row||refusals.has(item.id)||rows.some(r=>r.item.id===item.id)){ended=true;break;}
   rows.push(row);
   notify();
  }
  if(visits===lookahead+2*bound)ended=true;
 }
 function start(){
  if(stopped||producer||ended||full())return;
  clearTimeout(timer);
  producer=fill().catch(error=>{
   ended=true;
   if(!stopped&&error!==paused)failure=error;
  }).finally(()=>{
   producer=null;
   if(restart&&!stopped)reset();
   else if(!stopped)timer=setTimeout(refresh,pollMs).unref();
   notify();
  });
 }
 function refresh(){
  if(stopped)return;
  clearTimeout(timer);
  // Keep the paid-for listing through active refills. Revisit old skips on
  // the existing worker cadence, or sooner if no eligible work remains.
  if(busy||producer||(!failure&&Date.now()-startedAt<PIPELINE_SKIP_REFRESH_MS&&prepared().length)){
   timer=setTimeout(refresh,pollMs).unref();
   return;
  }
  reset();
 }
 function reset(){
  restart=false;
  startedAt=Date.now();
  rows=[];
  visits=0;
  seen.clear();
  scan=failure=undefined;
  ended=false;
  start();
 }
 function stop(){
  stopped=true;
  clearTimeout(timer);
  signal?.removeEventListener('abort',stop);
  rows=[];
  scan=undefined;
  notify();
 }
 async function take({limit=capacity,ahead:outstanding,wait=true,sample}={},rejections=false){
  if(stopped)return [];
  if(busy&&wait===false)return [];
  if(busy)throw Error('Concurrent jury queue admission');
  if(!valid(limit,rejections?lookahead:capacity))throw Error('Invalid jury admission limit');
  busy=true;
  try{
   if(outstanding!==undefined){
    const pinned=new Map(structuredClone(outstanding).map(e=>[e.id,e]));
    if(pinned.size!==outstanding.length)throw Error('Duplicate outstanding jury claim');
    for(const [id,entry] of leases){
     if(pinned.has(id)&&!same(pinned.get(id),entry))throw Error('Outstanding jury evidence changed');
     pinned.set(id,entry);
    }
    if(pinned.size>bound)throw Error('Too many outstanding jury claims');
    for(const entry of outstanding)leases.delete(entry.id);
    ahead=pinned;
   }
   const available=rejections?rejected:prepared;
   const target=rejections?limit:Math.min(limit,bound-ahead.size);
   const result=[],checked=new Set();
   let live;
   while(result.length<target){
    start();
    // If the last ready claim became ineligible, continue looking for an
    // independent successor. Never let a stale first row end a ready run.
    const minimum=wait==='first'?1:wait?target:0;
    while(!stopped&&producer&&available().length<minimum)await changed;
    if(stopped||reserve()){
     if(sample)sample.hold=stopped?'stopped':'github-reserve';
     return [];
    }
    if(failure)throw failure;
    const batch=available().filter(r=>!checked.has(r.item.id)).slice(0,target-result.length);
    if(!batch.length)break;
    // Only immutable, finalized credited context is shared with discovery.
    if(sample)sample.recheckAt??=performance.now();
    live??=await selection({...context,priorCache});
    for(const row of batch){
     checked.add(row.item.id);
     const item=await live.next(undefined,row.item.commentId);
     const fresh=same(item,row.item)?await live.prepare(item):null;
     check();
     if(fresh?.entry&&row.entry&&!same(fresh.entry,row.entry)&&
        same(withoutPriors(fresh.entry),withoutPriors(row.entry))){
      // A sibling may have settled while this entry was warming. Use the
      // newly selected finalized priors only after repeating conflict checks.
      row.entry=fresh.entry;
      if(!prepared().includes(row))row.stale=true;
     }
     if(row.stale||!fresh||fresh.unavailable||fresh.rejected!==row.rejected||
        (rejections&&!fresh.publishable)||!same(fresh.entry,row.entry)){
      // Preserve comparable predecessors until a new FIFO scan can tell
      // what changed, even if a different claim can fill the free slot.
      row.stale=true;
      continue;
     }
     if(sample&&Number.isFinite(row.readyAt))sample.oldestReadyAt=Math.min(sample.oldestReadyAt??Infinity,row.readyAt);
     result.push(rejections?fresh.item:fresh.entry);
    }
    if(wait==='first'&&result.length)break;
   }
   check();
   for(const entry of result){
    if(rejections)refusals.set(entry.id,entry.commentId);
    else{leases.set(entry.id,entry);ahead.set(entry.id,entry);}
    rows=rows.filter(r=>r.item.id!==entry.id);
   }
   if(sample&&!result.length)sample.hold=checked.size?'revalidation':
    rows.length>=lookahead?'lookahead':rows.length?'no-independent-work':'no-ready-work';
   return structuredClone(result);
  }catch(error){
   if(error!==paused)throw error;
   if(sample)sample.hold=stopped?'stopped':restart?'rescan':'github-reserve';
   return [];
  }finally{
   busy=false;
   start();
  }
 }
 function drainRejectionHints({limit=1}={}){
  if(!valid(limit,bound))throw Error('Invalid rejection hint limit');
  if(stopped||busy||reserve()||failure)return [];
  const items=rejected().slice(0,limit).map(r=>r.item);
  for(const item of items)refusals.set(item.id,item.commentId);
  rows=rows.filter(r=>!refusals.has(r.item.id));
  start();
  return structuredClone(items);
 }
 function release(ids){
  if(stopped)return;
  if(busy)throw Error('Concurrent jury queue release');
  let released=false;
  for(const id of ids)if(leases.delete(id)){ahead.delete(id);released=true;}
  if(!released)return;
  // A prior position may have disappeared from the buffer. Restart from
  // the head before returning anything else.
  if(producer){restart=true;rows=[];}
  else{clearTimeout(timer);reset();}
 }
 if(signal?.aborted)stop();
 else {signal?.addEventListener('abort',stop,{once:true});start();}
 return {take,refillState,drainRejectionHints,takeRejected:({limit=1,wait=true}={})=>take({limit,wait},true),release,stop,
  rescanDelay:()=>stopped||reserve()||failure?null:pollMs,
  async ready(){while(producer&&!stopped)await changed;if(failure)throw failure;return stopped?0:prepared().length;}};
}
