// One manual, bounded snapshot. Re-running this workflow only reconciles that
// snapshot. Neither PR text nor dispatch input supplies a roster or chooses work.
import {isDeepStrictEqual as same} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {GitHub,latestCheck} from '../src/github.mjs';
import {digest} from '../src/security.mjs';
import {juryLedgerDeployment,verifyOpenCheckout,readProblemFile,parseProblemJSON,sha256,singleJuryLedger,CONTINUOUS_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {juryResources,serializeEvidenceWrites} from './jury-resources.mjs';
import {walletIntake} from '../src/wallet-intake.mjs';
import {loadWorkflowOpenProblem,selectOpenClaim,lazyOpenPullRequests,withChainPolicyGrace,openQueuePageLimit,
 readOpenClaimComment,requireClaimAuthor,openClaimLive} from './open-select.mjs';
import {createOpenOperatorClients,createOpenPriorCache,executeOpenClaim,openEvidenceJSON,
 prepareOpenPriorContext,safeError,confirmJuryIndex} from './open-worker.mjs';
import {requireOpenNative} from './open-verify.mjs';
import {readEvidenceFile,serializeEvidenceFile,gitBlobSha} from './evidence-file.mjs';
import {fetchVerifiedPreverifyArtifact} from './preverify-cache.mjs';
import {planJuryGroups} from './jury-pipeline.mjs';
import {runJuryRotation} from './jury-rotation.mjs';
import {openJuryStore} from './jury-store.mjs';
import {read,sleep} from './runtime.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const track='MuncleUscles/verified-ethereum';
const expectedLedger='0x10092e065ea4cdbc29be45fc832e987b12192899';
const poolHash='3988f9be78192776aa7ad4456af3157d471af7d819dfdbf84b52f47148bc3333';
const juryHash='1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4';
const address=a=>typeof a==='string'&&/^0x[0-9a-f]{40}$/.test(a)&&!/^0x0+$/.test(a);
function need(ok,message){if(!ok)throw Error(message);}
const commentId=entry=>JSON.parse(entry.evidenceJSON).claim_comment_id;
const reportFile=entry=>'reports/'+entry.id+'.json';
const pinFor=(deployment,entry)=>digest({deployment,entry});

export function canaryDeployment(problem,manifest){
 const {deployment:d,policyHash:policy}=problem;
 const {pool,juries}=manifest;
 const protocolSha=problem.descriptor.protocol.commit,ledger=d.contract.toLowerCase();
 const verifier=d.verifier.toLowerCase(),executor=d.executor.toLowerCase();
 const continuous=d.codeHash===CONTINUOUS_JURY_LEDGER_HASH;
 const limits=continuous?{version:2,maxClaims:manifest.maxClaims,depth:2}:{version:1,maxClaims:4};
 need(juryLedgerDeployment(d)&&ledger===expectedLedger&&d.branch==='research'&&d.protocolCommit===protocolSha&&
  d.policyHash===policy&&Array.isArray(juries)&&juries.length===4&&
  Number.isSafeInteger(limits.maxClaims)&&limits.maxClaims>=2&&limits.maxClaims<=32&&
  same(manifest,{...limits,ledger,pool,juries,policy,protocolSha}),'Expected reviewed bounded jury configuration');
 need((pool===null)===singleJuryLedger(d.codeHash),'Wrong reservation mode for reviewed ledger source');
 const addresses=[ledger,verifier,executor,d.upgrader.toLowerCase(),...(pool===null?[]:[pool]),...juries];
 need(addresses.every(address)&&new Set(addresses).size===addresses.length,'Invalid jury addresses');
 return {repository:track,ledger,pool,juries:[...juries],policy,chainId:61999,protocolSha,verifier,executor,
  ...(continuous?{continuous,maxClaims:limits.maxClaims}:{})};
}

export function canaryJob(env){
 return env.GITHUB_ACTIONS==='true'&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REPOSITORY===track&&
  env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_JOB==='canary'&&/^[0-9a-f]{40}$/.test(env.GITHUB_SHA)&&
  env.GITHUB_WORKFLOW_REF===track+'/.github/workflows/jury-canary.yml@refs/heads/main'&&
  !env.CLAIM_COMMENT_ID&&!env.REVIEW_RETRY_HASH;
}

export async function inspectRoster({config,view,code,ledgerHash}){
 const {ledger,pool,juries,executor}=config;
 need(await code(ledger)===ledgerHash,'Changed jury ledger code');
 if(pool===null){
  need(singleJuryLedger(ledgerHash)&&(ledgerHash===CONTINUOUS_JURY_LEDGER_HASH)===!!config.continuous&&
   same(await view(ledger,'jury_config'),{juries}),'Wrong single-ledger jury roster');
  if(config.continuous){
   const cap=await view(ledger,'jury_capacity');
   need(same(await view(ledger,'jury_serial_holds'),{held:{},blocked:''}),'Serial holds must be drained before continuous intake');
   need(Number(cap.depth)===2&&Number(cap.pendingLimit)===32&&
    same(Object.keys(cap.active).sort(),[...juries].sort())&&
    juries.every(j=>Array.isArray(cap.active[j])&&cap.active[j].length<=2),'Wrong continuous jury capacity');
  }
 }else{
  need(await code(pool)===poolHash&&same(await view(ledger,'jury_config'),{pool,juries})&&
   same(await view(pool,'members'),[ledger])&&await view(pool,'get_executor')===executor,'Wrong finalized jury pool');
 }
 for(const jury of juries){
  need(await code(jury)===juryHash&&same(await view(jury,'binding'),{ledger,executor}),'Changed jury code or binding');
 }
 const state=await view(ledger,'jury_cutover');
 need(state?.configured===true&&typeof state.enabled==='boolean'&&
  /^(0|[1-9][0-9]?)$/.test(String(state.pending))&&Number(state.pending)<=(config.maxClaims??4),
  'Unexpected jury enrollment');
 return state;
}

// Select an independent prefix of the same queue. Never jump an older unknown,
// in-flight, rejected, or competing claim to fill a slot. No serial transactions
// or verifier builds run here. Incomplete prefixes return to the ordinary queue.
export async function juryPrefix({config,next,prepare}){
 const claims=[],excluded=new Set(),directions=new Set();
 while(claims.length<4){
  const item=await next(excluded);
  if(!item||item.retryHash||item.recoveryOnly||excluded.has(item.commentId))break;
  const entry=await prepare(item);
  if(!entry)break;
  const e=JSON.parse(entry.evidenceJSON);
  need(entry.id===item.id&&same(entry.claim,item.claim)&&e.claim_comment_id===item.commentId,'Jury selection changed');
  if(typeof e.research_direction!=='string'||!e.research_direction.trim()||directions.has(e.research_direction)||
    claims.some(c=>entry.claim.pr&&c.claim.pr===entry.claim.pr||entry.claim.wallet&&
     c.claim.wallet?.toLowerCase()===entry.claim.wallet.toLowerCase()))break;
  const proposed=[...claims,entry];
  if(planJuryGroups({...config,claims:proposed}).held.length)break;
  directions.add(e.research_direction);
  claims.push(entry);
  excluded.add(item.commentId);
 }
 return claims;
}

async function selectPrefix({config,problem,github,clients,intake,readEvidence}){
 const d=problem.deployment,priorCache=createOpenPriorCache(d);
 const prs=lazyOpenPullRequests(github,d.branch,openQueuePageLimit(d.repository));
 const skipCommentIds=new Set(),skipResumableIds=new Set();
 const index=await readEvidence('index.json');
 need(Array.isArray(index?.entries),'Missing evidence index');
 return juryPrefix({config,
  next:excludeCommentIds=>selectOpenClaim({github,problem,readEvidence,intake,excludeCommentIds,eventName:'workflow_dispatch',
   skipCommentIds,skipResumableIds,pollIntake:false,listPulls:()=>prs}),
  prepare:async item=>{
   if(item.claim.policy!==config.policy||await readEvidence(reportFile(item)))return null;
   const authorId=(await github.pr(item.claim.pr)).user.id;
   const cached=await fetchVerifiedPreverifyArtifact({github,problem,candidate:item,authorId});
   if(cached?.ok!==true||cached.attestation?.evidence?.evidence_kind!=='formal')return null;
   const attestation=cached.attestation;
   const relatedContributions=await prepareOpenPriorContext({attestation,candidate:item,authorId,deployment:d,
    entries:index.entries,native:clients.native,priorCache});
   const evidenceJSON=await openEvidenceJSON({attestation,problem,candidate:item,authorId,relatedContributions});
   return {id:item.id,claim:item.claim,evidenceJSON};
  },
 });
}

async function recheck({problem,github,intake,entry,report,pin}){
 const id=commentId(entry),comment=await github.request('/issues/comments/'+id);
 const candidate=await readOpenClaimComment({comment,problem,commentId:id});
 const pr=await github.pr(entry.claim.pr);
 requireClaimAuthor(candidate,comment,pr,problem.deployment);
 need(report?.juryCanary===pin&&same(candidate.envelope,report.claim)&&candidate.id===entry.id&&
  same(candidate.claim,entry.claim)&&report.evidenceJSON===entry.evidenceJSON&&report.evidenceCheck?.id&&
  same(report.transactions,{})&&await intake.has(candidate)&&pr.state==='open'&&pr.merged===false&&
  pr.draft!==true&&pr.mergeable!==false&&pr.head.sha===entry.claim.head&&pr.base.ref===entry.claim.branch&&
  await openClaimLive({github,claim:entry.claim,pr}),'Jury admission changed before registration');
 await openEvidenceJSON({attestation:report.attestation,problem,candidate,authorId:pr.user.id,cached:entry.evidenceJSON});
 await confirmEvidenceCheck({github,report,head:entry.claim.head,appId:problem.deployment.verifierAppId});
}

export async function confirmEvidenceCheck({github,report,head,appId}){
 const name='open-mathematics/evidence',marker=report.evidenceCheck,externalId=digest(report.attestation.evidence);
 const latest=latestCheck(await github.checks(head,name),{head,name,appId});
 need(Number.isSafeInteger(appId)&&appId>0&&marker?.head===head&&marker.externalId===externalId&&
  marker.conclusion==='success'&&latest?.id===marker.id&&latest.status==='completed'&&
  latest.conclusion==='success'&&latest.external_id===externalId,'Jury verifier check changed before registration');
}

export async function disarmReport({github,entry,pin}){
 const file=reportFile(entry),saved=await readEvidenceFile(github,file);
 if(!saved?.data.juryCanary)return;
 const {juryCanary,...report}=saved.data;
 need(juryCanary===pin&&report.id===entry.id&&report.evidenceJSON===entry.evidenceJSON&&
  report.status==='verifying'&&same(report.transactions,{})&&!report.record&&!report.completedAt&&
  !report.juryRegistration&&!report.jurySettlement&&!report.juryExpiry&&!report.mergeIntent,
  'Cannot disarm a changed or started jury report');
 const bytes=serializeEvidenceFile(file,report);
 const result=await github.request('/contents/'+file,{method:'PUT',body:{
  branch:'evidence',message:'Return a paused, unsent jury claim to serial intake',
  sha:saved.sha,content:bytes.toString('base64')}});
 need(result?.content?.sha===gitBlobSha(bytes)&&result.content.path===file,'Unconfirmed jury report release');
}

export async function fundedChallengeRetry({entry,readReport,view,intake,ledger}){
 const current=await view(ledger,'get',entry.id),round=Number(current.round);
 if(current.status!=='challenged'||![1,2].includes(round)||Number(current.adjudication_started_round)!==round||
    Number(current.adjudication_finished_round)!==round-1)return;
 const hash=(await readReport(entry))?.transactions?.['adjudicate-r'+round]?.hash;
 const candidate={id:entry.id,claim:entry.claim,commentId:commentId(entry)};
 if(/^0x[0-9a-f]{64}$/.test(hash)&&await intake.has(candidate,hash)&&await intake.canRetry(candidate,hash,round))
  return hash;
}

export async function runCanary({config,store,select,arm,disarm,checkEntry,rotate,finish,readReport,view}){
 let batch=await store.rotation();
 const state=()=>view(config.ledger,'jury_cutover');
 if(!batch){
  const s=await state();
  need(s.enabled===true&&Number(s.pending)===0&&s.indexed_records===s.records&&s.indexed_credits===s.credits,
   'Complete native history and no pending parallel claims required');
  const claims=await select();
  need(claims.length>=2&&claims.length<=4&&!planJuryGroups({...config,claims}).held.length,
   'Fewer than two independent claims at the head of the queue, or conflicting work');
  await store.prepare({previous:null,claims});
  batch=await store.rotation();
  need(same(claims,batch?.claims),'Prepared jury snapshot changed');
 }
 need(batch.previous===null&&batch.claims.length>=2&&batch.claims.length<=4&&
  !planJuryGroups({...config,claims:batch.claims}).held.length,'Unexpected second or conflicting jury snapshot');
 const {claims}=batch;
 if(!batch.complete){
  const cutover=await state();
  if(batch.retired||cutover.enabled===false&&Number(cutover.pending)===0){
   need(cutover.enabled===false&&Number(cutover.pending)===0,'Pause jury intake to finish returning unsent claims');
   const unused=await Promise.all(claims.map(async({id})=>
    await view(config.ledger,'jury_enrolled',id)===false&&same(await view(config.ledger,'jury_assignment',id),{})));
   if(unused.every(Boolean)){
    await store.retireUnsent(claims);
    for(const entry of claims)await disarm(entry,pinFor(config,entry));
    return {completed:[],deferred:[],count:claims.length,retired:true};
   }
   need(!batch.retired,'Retired batch has native jury history');
  }
 }
 let failure;
 if(!batch.complete){
  try{
   for(const entry of claims){
    const pin=pinFor(config,entry);
    const report=await readReport(entry);
    if(!report?.juryCanary){
     need(!batch.snapshot,'An existing jury snapshot lost a claim report');
     await arm(entry,pin);
    }else need(report.juryCanary===pin,'Wrong reserved claim report');
   }
   const beforeRegistration=async ids=>{
    need((await state()).enabled===true,'Jury intake paused');
    for(const id of ids){
     const entry=claims.find(c=>c.id===id);
     await checkEntry(entry,await readReport(entry),pinFor(config,entry));
    }
   };
   const result=await rotate({claims,previous:null,beforeRegistration});
   if(!result.drained)failure=Error('Unresolved jury vote or handoff, resume the same snapshot');
  }catch(error){failure=error;}
 }
 // A failed slot must not hide a successful sibling's challenge or merge.
 const completed=[],deferred=[];
 for(const {key,event} of await store.pending()){
  const entry=claims[event.index];
  need(same(entry,event.claim),'Handoff outside the canary');
  const pin=pinFor(config,entry);
  try{
   let report=await readReport(entry);
   need(report?.juryCanary===pin&&report.evidenceJSON===entry.evidenceJSON,'Missing original jury evidence');
   if(!report.completedAt){
    const result=await finish(entry,pin,event);
    if(!result.complete){deferred.push(result);continue;}
    report=await readReport(entry);
   }
   need(report.completedAt&&report.juryCanary===pin&&['credited','rejected','expired'].includes(report.status)&&
    report.record?.status===report.status&&same(report.juryRegistration,event.registration)&&
    same(report.juryOrigin??report.jurySettlement?.review??report.juryExpiry?.pin?.review,event.review),
    'No durable terminal jury report');
   await store.ack(key);
   completed.push(entry.id);
  }catch(error){failure??=error;}
 }
 if(failure)throw failure;
 const remaining=await store.pending();
 const cutover=await state();
 need(remaining.length===deferred.length&&(remaining.length>0||Number(cutover.pending)===0),
  'Unreconciled jury claims after settlement');
 return {completed,deferred,count:claims.length};
}

async function main(){
 const env=process.env;
 need(canaryJob(env),'Expected protected manual research executor');
 const problem=loadWorkflowOpenProblem(env),d=problem.deployment;
 verifyOpenCheckout(problem,root);
 const config=canaryDeployment(problem,parseProblemJSON(readProblemFile(problem.root,'.open-math/jury-canary.json')));
 const github=new GitHub({repository:d.repository,token:env.GITHUB_TOKEN});
 const rawClients=createOpenOperatorClients(d,env);
 const clients=config.continuous?juryResources(rawClients,config.ledger):rawClients;
 if(config.continuous)serializeEvidenceWrites(github);
 const intake=walletIntake(problem,clients.reader);
 const view=(address,method,...args)=>read(clients.reader,address,method,args);
 const code=async address=>{
  const b64=await clients.executor.request({method:'gen_getContractCode',params:[address]});
  need(typeof b64==='string'&&b64.length>0&&b64.length<700000&&Buffer.from(b64,'base64').toString('base64')===b64,
   'Invalid Studio contract code');
  return sha256(Buffer.from(b64,'base64'));
 };
 const assertLock=()=>canaryJob(env);
 const current=async()=>{
  need(assertLock()&&await github.branchHead('main')===env.GITHUB_SHA,'Canary configuration changed');
  await requireOpenNative(problem,clients.reader);
 };
 await current();
 await inspectRoster({config,view,code,ledgerHash:d.codeHash});
 const store=await openJuryStore({...config,github,assertLock});
 const loaded=await withChainPolicyGrace(problem,clients.reader);
 const readEvidence=async file=>(await readEvidenceFile(github,file))?.data??null;
 const readReport=entry=>readEvidence(reportFile(entry));
 const context={config,problem:loaded,github,clients,intake,readEvidence};
 const {pool,juries,ledger}=config;
 async function work(mode,entry,pin,event){
  const retryHash=mode==='settle'?await fundedChallengeRetry({entry,readReport,view,intake,ledger}):undefined;
  return executeOpenClaim({env,github,problem:loaded,clients,intake,retryHash,
   commentId:commentId(entry),jury:{mode,entry,pin,event,pool,juries}});
 }
 const announced=new Set();
 async function save(key,journal){
  await store.save(key,journal);
  const op=journal.identity,hash=journal.transactions?.operation?.hash;
  if(op?.method!=='judge'||!hash||announced.has(hash))return;
  const plan=config.continuous?await store.load(ledger+':continuous:v1'):await store.rotation();
  const entry=plan.claims.find(c=>c.id===op.ids[0]);
  need(entry,'Unrecognized jury vote');
  const result=await github.request('/check-runs',{method:'POST',body:{name:'open-mathematics/studio-review',
   head_sha:entry.claim.head,status:'completed',conclusion:'neutral',external_id:hash,
   details_url:'https://muncleuscles.github.io/p-vs-np/#/appeals/'+hash,output:{
    title:'Follow the independent Studio review',summary:'Review transaction '+hash+'. You can appeal during the native appeal window.'}}});
  need(result.app?.id===d.appId,'Wrong Studio review publisher');
  announced.add(hash);
 }
 if(config.continuous){
  const {runContinuousCanary}=await import('./jury-coordinator.mjs');
  const {canRetryShard}=await import('../src/wallet-intake.mjs');
  const {createPreparedJuryQueue}=await import('./jury-prepared.mjs');
  const queue=createPreparedJuryQueue({...context,capacity:8,lookahead:24});
  const result=await runContinuousCanary({config,clients,store:{...store,save},view,queue,readReport,current,
   observeRefill:event=>console.log('Continuous jury refill',JSON.stringify(event)),
   authorizeJuryRetry:async({hash,jury,evidenceJSON},entry)=>{
    const candidate={id:entry.id,claim:entry.claim,commentId:commentId(entry)};
    return await intake.has(candidate,hash)===true&&
     await canRetryShard({client:clients.reader,problem:loaded,candidate,hash,jury,evidenceJSON});
   },
   verifyIndex:report=>confirmJuryIndex({github,problem:loaded,report}),
   arm:(entry,pin)=>work('arm',entry,pin),finish:(entry,pin,event)=>work('settle',entry,pin,event),
   reject:item=>executeOpenClaim({env,github,problem:loaded,clients:{reader:clients.reader,native:clients.native},
    intake,commentId:item.commentId,juryRejection:item,expectPreverifyRejection:true}),
   checkEntry:(entry,report,pin)=>recheck({...context,entry,report,pin}),
   disarm:(entry,pin)=>disarmReport({github,entry,pin}),wait:sleep});
  console.log('Continuous jury result',JSON.stringify(result));
  if(result.pending||result.unresolved)throw Error('Resume the pinned continuous jury journal');
  return;
 }
 for(let pass=0;pass<4;pass++){
  await current();
  const result=await runCanary({config,store,view,readReport,select:()=>selectPrefix(context),
   arm:(entry,pin)=>work('arm',entry,pin),finish:(entry,pin,event)=>work('settle',entry,pin,event),
   disarm:async(entry,pin)=>{await current();await disarmReport({github,entry,pin});},
   checkEntry:async(entry,report,pin)=>{await current();await recheck({...context,entry,report,pin});},
   rotate:options=>runJuryRotation({...options,...store,save,view,clients,compatible:true,ledger,pool,juries})});
  console.log('Parallel jury batch',JSON.stringify(result));
  if(!result.deferred.length)return;
  const due=Math.min(...result.deferred.map(r=>r.due??Infinity));
  need(Number.isSafeInteger(due)&&due-Date.now()<15*60_000,'Resume the pinned batch after the reserve window');
  await sleep(Math.max(1000,due-Date.now()));
 }
 throw Error('Jury batch needs another recovery pass');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(error=>{console.error(safeError(error));process.exitCode=1;});
