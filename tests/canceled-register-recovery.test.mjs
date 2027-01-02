import assert from 'node:assert/strict';
import test from 'node:test';
import {privateKeyToAccount} from 'viem/accounts';
import {abi} from 'genlayer-js';
import {finalReceipt,hasConfirmedUnexecutedRegistration,isUnknownContribution,read,readAccepted,UNEXECUTED_REGISTER_CAUSES} from '../github/runtime.mjs';
import {probeNativeRegistration,formatOpenTrackingComment,openIndexEntry,recordOpenFailure} from '../github/open-worker.mjs';
import {selectOpenClaim,selectOpenRecoveryClaim} from '../github/open-select.mjs';
import {classifyOpenWorkerStatus,inspectQueuedOpenClaim} from '../scripts/open-agent.mjs';
import {sendResearchRequest} from '../scripts/research-request.mjs';
import {isTier1Entry,countTier1Reservations} from '../src/intake-cap.mjs';
import {digest,message} from '../src/security.mjs';

const hash='0x'+'a'.repeat(64),reviewHash='0x'+'b'.repeat(64),base='a'.repeat(40);
const scope={repository:'Owner/problem',chainId:61999,contract:'0x'+'9'.repeat(40)};
const policy={problem:'p-vs-np',repository:scope.repository,branch:'research',version:5,admission:'open'};
const deployment={...scope,...policy,protocolVersion:6,origin:'https://example.test',policyHash:digest(policy),
 verifier:'0x'+'3'.repeat(40),executor:'0x'+'2'.repeat(40),legacyLedgers:[]};
const problem={deployment,policy,policyHash:deployment.policyHash,descriptor:{protocol:{commit:'1'.repeat(40)}}};
const verifiedAt='2026-12-28T01:02:00Z',marker={hash,cause:'CANCELED',nativeAbsent:true,verifiedAt};
const pending={registrationUnexecuted:undefined,registrationAbsencePending:{hash,cause:'CANCELED',at:verifiedAt}};
const unknown=()=>Object.assign(Error('execution failed'),{cause:{data:{receipt:{execution_result:'ERROR',result:'AXVua25vd24gY29udHJpYnV0aW9u'}}}});

async function signed(pr,commentId,author=1001){
 const wallet=privateKeyToAccount('0x'+(author===1001?'11':'22').repeat(32));
 const user={id:author,type:'User'},head=String(pr-9).repeat(40),created_at=`2026-12-28T01:0${pr-10}:00Z`;
 const claim={...scope,version:4,domain:deployment.origin,problem:policy.problem,pr,head,base,branch:policy.branch,
  policy:problem.policyHash,submission_path:`research/submissions/s-${pr}.json`,submission_hash:'1'.repeat(64),
  wallet:wallet.address,nonce:String(commentId).padStart(32,'0'),expires:Date.parse(created_at)+300000,
  protocol_commit:problem.descriptor.protocol.commit};
 const envelope={claim,signature:await wallet.signMessage({message:message(claim)})};
 const id=`pr-${pr}-${head.slice(0,12)}-${digest(claim).slice(0,12)}`;
 return {id,claim,commentId,comment:{id:commentId,user,created_at,updated_at:created_at,
  issue_url:`https://api.github.com/repos/${scope.repository}/issues/${pr}`,
  body:[`Open-Mathematics-Claim: ${digest(claim)}`,'```json',JSON.stringify(envelope),'```'].join('\n')},
  pr:{number:pr,user,state:'open',draft:false,merged:false,mergeable:true,created_at,head:{sha:head},
   base:{ref:policy.branch,sha:base,repo:{full_name:scope.repository}}},
  report:{...scope,id,pr,head,base,commentId,commentCreatedAt:created_at,claim:envelope,githubAuthorId:author,
   transactions:{},updatedAt:created_at,status:'awaiting-author-slot',temporaryFailure:true}};
}
const [first,waiting,other,unrelated]=await Promise.all([signed(10,100),signed(11,101),signed(12,102),signed(13,200,2002)]);
const report={...first.report,status:'registration-pending',temporaryFailure:false,blockedConsensus:true,
 error:`Transaction CANCELED: ${hash}`,evidenceJSON:JSON.stringify({id:first.id}),attestation:{evidence:{github_author_id:1001}},
 transactions:{register:{hash}},registrationUnexecuted:marker};
const enforce={OPEN_INTAKE_CAP:'enforce'};
const index=(report,env=enforce)=>openIndexEntry({report,problem,claim:report.claim.claim,id:report.id,commentId:report.commentId,env});
const tracker=(saved,state='open')=>formatOpenTrackingComment({report:saved,problem,candidate:first,pr:{state,merged:false}});
const status=saved=>classifyOpenWorkerStatus(saved,scope.repository);

test('only verified terminal non-execution is classified as an unexecuted register',()=>{
 const expected={address:scope.contract,sender:deployment.verifier,method:'register',args:[report.evidenceJSON]};
 const tx={hash,from_address:expected.sender,to_address:expected.address,leader_only:false,
  data:{calldata:{raw:[...abi.calldata.encode({method:expected.method,args:expected.args})]}}};
 const canceled={...tx,status:8,statusName:'CANCELED',result:5,result_name:'NO_MAJORITY',lifecycle:{state:'canceled'}};
 const check=(receipt,registerOutcome)=>assert.throws(()=>finalReceipt(receipt,receipt.statusName,hash,expected),
  {code:'STUDIO_REGISTER_UNEXECUTED',hash,registerOutcome});
 check({...canceled,txExecutionResult:0,txExecutionResultName:'NOT_VOTED'},'CANCELED');
 for(const [result,result_name] of [[2,'MAJORITY_DISAGREE'],[3,'TIMEOUT'],[4,'DETERMINISTIC_VIOLATION'],[5,'NO_MAJORITY']]){
  const outcome=result===3?'validators-timeout':'undetermined';
  check({...tx,status:7,statusName:'FINALIZED',result,result_name,lifecycle:{state:'finalized',outcome},
   ...(result===3?{txExecutionResult:3,txExecutionResultName:'TIMEOUT'}:{})},outcome.toUpperCase());
 }
 for(const bad of [{result:1,result_name:'MAJORITY_AGREE'},{result:6,result_name:'MAJORITY_AGREE'},
  {result_name:'TIMEOUT'},{lifecycle:{state:'finalized',outcome:'accepted'}},{leader_only:true}]){
  assert.throws(()=>finalReceipt({...canceled,...bad},'CANCELED',hash,expected),{code:'STUDIO_FINALIZED_OUTCOME_INVALID'});
 }
 assert.deepEqual([...UNEXECUTED_REGISTER_CAUSES].sort(),['CANCELED','UNDETERMINED','VALIDATORS-TIMEOUT']);
});

test('absence requires exact unknown results from both snapshots; diagnostics redact secrets',async()=>{
 const fail=error=>async()=>{throw error;};
 const missing=fail(unknown()),found=async()=>({status:'submitted'}),warnings=[];
 const probe=(native,nativeAccepted)=>probeNativeRegistration({id:'x',native,nativeAccepted,log:{warn:m=>warnings.push(m)}});
 for(const [final,accepted,result] of [[missing,missing,'absent'],[found,missing,'present'],[missing,found,'present'],
  [missing,undefined,'inconclusive'],[fail(Error('unknown contribution')),missing,'inconclusive'],
  [missing,fail(Error('fetch failed')),'inconclusive'],[fail(Object.assign(Error('RPC 429 glk_secret_token_value'),{code:429})),missing,'inconclusive']]){
  assert.equal(await probe(final,accepted),result);
 }
 assert.equal(warnings.length,3);
 assert.match(warnings.at(-1),/probeNativeRegistration\(x, latest-final\) inconclusive:/);
 assert.doesNotMatch(warnings.at(-1),/glk_secret_token_value/);
});

for(const reader of [read,readAccepted])test(`${reader.name} retries lagging reads unless explicitly probing absence`,async()=>{
 let calls=0;
 const client={readContract:async()=>{if(++calls===1)throw unknown();return 'found';}};
 const run=skipRetryOnUnknown=>reader(client,scope.contract,'get',[first.id],{wait:async()=>{},skipRetryOnUnknown});
 assert.equal(await run(),'found');assert.equal(calls,2);
 calls=0;
 await assert.rejects(run(true),isUnknownContribution);assert.equal(calls,1);
});

test('tracker, status and index agree on terminal non-execution, including pre-finality review attempts',()=>{
 const attempted={reviewLinkHash:reviewHash,transactions:{register:{hash},'adjudicate-r0':{hash:reviewHash}}};
 for(const cause of UNEXECUTED_REGISTER_CAUSES){
  const saved={...report,...attempted,registrationUnexecuted:{...marker,cause}};
  const body=tracker(saved),entry=index(saved),cli=status(saved);
  assert.equal(hasConfirmedUnexecutedRegistration(saved),true);
  assert.equal(entry.registrationUnexecuted,true);assert.equal(entry.needsResume,false);assert.equal(isTier1Entry(entry),false);
  assert.equal(cli.category,'registration-unexecuted');assert.equal(cli.terminal,false);
  assert.match(cli.next,/fresh claim/);assert.match(body,/fresh signed claim/);
  assert.match(body,/holds no native record, active author slot, or content fence/);
  assert.match(body,/do \*\*not\*\* edit your original signed comment/);
  assert.ok(body.includes(hash.slice(0,12))&&body.includes(cause));
  for(const text of [body,cli.next]){
   assert.match(text,/earlier pre-finality review attempt is recorded.*not actionable/);
   assert.doesNotMatch(text,/pnp retry|FAILED_REVIEW_TX_HASH|no merit review began|no adjudication transaction exists/i);
   assert.ok(!text.includes(reviewHash));
  }
 }
 assert.match(tracker(report),/No finalized native admission or actionable merit review remains/);
 assert.match(tracker(report,'closed'),/new PR against `research`/);
 assert.doesNotMatch(tracker(report,'closed'),/pnp retry|FAILED_REVIEW_TX_HASH/);
 for(const [evidenceKind,expected] of [['research-note',/research note — no Lean stage/],['ratchet',/Ratchet verification passed/]]){
  const body=tracker({...report,evidenceKind});
  assert.match(body,expected);assert.doesNotMatch(body,/pnp retry|Lean 4\.36|6-checker|kernel/i);
  if(evidenceKind==='ratchet')assert.match(body,/Pinned ratchet checker/);
 }
 for(const patch of [attempted,pending,{transactions:{register:{intent:{method:'register'}}}}]){
  const saved={...report,registrationUnexecuted:undefined,...patch},body=tracker(saved),cli=status(saved);
  assert.match(body,/pending reconciliation/);assert.ok(!body.includes(reviewHash));
  assert.equal(cli.category,'registration-unexecuted-checking');
  assert.doesNotMatch(body+cli.next,/pnp retry|FAILED_REVIEW_TX_HASH|fresh signed claim|Temporary service failures resume automatically/);
 }
 assert.match(tracker({...report,...pending}),/live native absence could not yet be confirmed/);
 assert.equal(index({...report,...pending},{}).githubAuthorId,1001);
});

test('contradictory, legacy and malformed reports never advertise slot release',()=>{
 for(const patch of [pending,{registrationUnexecuted:undefined},{record:{status:'submitted'}},{recordAcceptedOnly:true},
  {registrationPendingSince:verifiedAt},{operatorStop:{stage:'register'}},{blockedConsensus:false},{completedAt:verifiedAt},
  ...[{hash:reviewHash},{hash:'bad'},{nativeAbsent:false},{cause:'ACCEPTED'},{verifiedAt:'bad'}].map(u=>({registrationUnexecuted:{...marker,...u}})),
  ...['receipt','failedReceipt'].map(key=>({transactions:{register:{hash,[key]:{hash}}}}))]){
  const saved={...report,...patch};
  assert.equal(hasConfirmedUnexecutedRegistration(saved),false,JSON.stringify(patch));
  assert.equal(index(saved).registrationUnexecuted,undefined);
  assert.notEqual(status(saved).category,'registration-unexecuted');
  assert.doesNotMatch(tracker(saved),/holds no native record|fresh signed claim/);
  if(!saved.record)assert.doesNotMatch(tracker(saved),/pnp retry|FAILED_REVIEW_TX_HASH/);
 }
});

test('stale markers cannot fence a finality deferral or an operator stop',async()=>{
 for(const patch of [{registrationPendingSince:verifiedAt},{operatorStop:{stage:'register'}}]){
  const saved={...report,...pending,blockedConsensus:false,...patch};
  const error=Object.assign(Error('fetch failed'),{cause:{code:'ECONNRESET'}});
  await recordOpenFailure({report:saved,error,save:async()=>{},check:async()=>{}});
  assert.equal(saved.blockedConsensus,false);assert.equal(saved.temporaryFailure,true);
 }
});

function queue({entry={},saved=report,pr={},extra=[],fresh=false}={}){
 const items=[first,waiting,other,unrelated],prs=items.map(item=>item===first?{...item.pr,...pr}:item.pr);
 const entries=[{...index(report),...entry},...fresh?[]:[index(waiting.report)],...extra];
 const files=new Map([['index.json',{entries}],[`reports/${first.id}.json`,saved]]);
 if(!fresh)files.set(`reports/${waiting.id}.json`,waiting.report);
 const github={repository:scope.repository,branchHead:async()=>base,pr:async n=>prs.find(p=>p.number===n),
  issueComment:async id=>items.find(c=>c.commentId===id)?.comment,
  request:async url=>{
   const [,id]=url.match(/issues\/comments\/(\d+)/)??[];
   if(id)return github.issueComment(Number(id));
   const [,n]=url.match(/issues\/(\d+)\/comments/)??[];
   if(n)return [items.find(c=>c.pr.number===Number(n)).comment];
   if(url.includes('/pulls?'))return prs;
   if(url.includes('/files'))return [{filename:`research/submissions/s-${url.split('/')[2]}.json`}];
   assert.fail(url);
  }};
 return {github,problem,eventName:'schedule',event:{},env:{},listPulls:async()=>prs,readEvidence:async file=>files.get(file)??null};
}
const pick=async(options,overrides)=>(await selectOpenClaim({...queue(options),...overrides}))?.id;

test('only corroborated empty registrations free the author slot and Tier 1 reservation',async()=>{
 const entry=index(report),counts=countTier1Reservations([entry],deployment);
 assert.equal(counts.total,0);assert.equal(counts.uncreditedTier1Count,0);
 assert.equal(countTier1Reservations([{...entry,registrationUnexecuted:undefined}],deployment).total,1);
 for(const env of [{},enforce])assert.equal(await pick({},{env}),waiting.id);
 assert.equal(await pick({saved:{...report,registrationUnexecuted:{...marker,cause:'VALIDATORS-TIMEOUT'}}}),waiting.id);
 for(const patch of [{registrationUnexecuted:undefined},{needsResume:true},{registrationPendingSince:verifiedAt},
  {commentId:undefined},{pr:undefined},{head:undefined}])assert.equal(await pick({entry:patch}),unrelated.id);
 for(const patch of [pending,{registrationUnexecuted:undefined},{record:{status:'submitted'}},{githubAuthorId:9999},
  {attestation:{evidence:{github_author_id:9999}}},{registrationPendingSince:verifiedAt},{chainId:1},{head:base}]){
  assert.equal(await pick({saved:{...report,...patch}}),unrelated.id,JSON.stringify(patch));
 }
 assert.equal(await pick({saved:null},{excludeCommentIds:new Set([100])}),unrelated.id);
 const active=index({...other.report,status:'provisional'});
 assert.equal(await pick({extra:[active]},{excludeCommentIds:new Set([102])}),unrelated.id);
});

test('closed or rebased empty claims never enter release recovery; targeted cap checks still corroborate',async()=>{
 for(const pr of [{state:'closed'},{head:{sha:'e'.repeat(40)}}]){
  assert.equal(await selectOpenRecoveryClaim({...queue({pr}),commentId:100,automatic:true}),null);
  assert.equal(await pick({pr}),waiting.id);
 }
 const dispatch={eventName:'workflow_dispatch',event:{inputs:{comment_id:'101'}},env:enforce};
 assert.equal(await pick({pr:{state:'closed'},fresh:true},dispatch),waiting.id);
 const drainCache={reports:new Map([[first.id,{data:{...report,...pending},at:1000}]])};
 let reads=0;
 const {readEvidence}=queue();
 assert.equal(await pick({},{drainCache,now:()=>61000,readEvidence:file=>{
  if(file===`reports/${first.id}.json`)reads++;
  return readEvidence(file);
 }}),waiting.id);
 assert.equal(reads,1);
});

test('same-head replacements and closed PRs override guidance only for confirmed non-execution',async()=>{
 const inspect=(pr={},entry={},comments=[first.comment])=>inspectQueuedOpenClaim({problem,number:10,
  indexedEntry:{...index(report),...entry},intake:{has:async()=>false},github:{pr:async()=>({...first.pr,...pr}),
   branchHead:async()=>base,request:async url=>url.includes('/comments')?comments:{workflow_runs:[]}}});
 assert.equal((await inspect({state:'closed'})).queueState,'pr-closed-or-merged');
 for(const status of ['credited','rejected','invalid','expired']){
  assert.equal(await inspect({state:'closed',merged:status==='credited'},{status,registrationUnexecuted:undefined}),null);
 }
 assert.equal(await inspect(),null);
 const comments=[first.comment,(await signed(10,105)).comment];
 assert.equal(await inspect({},{commentId:undefined},comments),null);
 const newer=await inspect({},{},comments);
 assert.equal(newer.queueState,'awaiting-wallet-submit');assert.equal(newer.claim.commentId,105);
 assert.equal((await inspect({head:{sha:base}})).queueState,'pr-head-changed');
});

test('pnp retry distinguishes an absent registration from an actionable review',async()=>{
 await assert.rejects(sendResearchRequest(['retry','100',hash,'--send'],{problem,signerRoots:[]},{
  makeGitHub:()=>queue().github,makeClient:()=>({readContract:async()=>{throw unknown();}}),
  makeIntake:()=>({contract:'0x'+'8'.repeat(40),has:async()=>false,canRetry:async()=>false}),
 }),/No native claim is registered.*fresh claim instead/);
});
