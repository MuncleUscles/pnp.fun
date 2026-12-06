// Draft PRs cannot merge. Fence them before hosted preflight, signing, Studio intake and
// worker consensus, while keeping saved reports recoverable.
import test from 'node:test';
import assert from 'node:assert/strict';
import {privateKeyToAccount} from 'viem/accounts';
import {digest,message} from '../src/security.mjs';
import {readOpenClaimComment,eligibleOpenClaim,selectOpenClaim,diagnoseSkippedClaimComment} from '../github/open-select.mjs';
import {inspectPreflightPR} from '../github/open-preflight.mjs';
import {prepareOpenContribution,inspectQueuedOpenClaim} from '../scripts/open-agent.mjs';
import {sendResearchRequest} from '../scripts/research-request.mjs';

const commit=x=>x.repeat(40);
const address=x=>'0x'+commit(x);
const json=value=>JSON.stringify(value,null,2)+'\n';
const contributor=privateKeyToAccount('0x'+'29'.repeat(32));
const AUTHOR=17,CREATED='2025-11-23T00:00:00Z',BASE=commit('9'),HEAD=commit('8');

const policy={version:5,problem:'p-vs-np',repository:'Owner/problem',branch:'research',
 objective:'Explore useful work on either side of the P versus NP research problem.',
 toolchain:'lean4:4.19.0',allowed_axioms:['propext','Quot.sound'],admission:'open',
 notes:'Research notes are reviewed arguments and have no kernel proof status.'};
const policyHash=digest(json(policy));
const deployment={protocolVersion:5,problem:policy.problem,repository:policy.repository,branch:policy.branch,chainId:61999,
 contract:address('9'),origin:'https://example.test',verifier:address('3'),executor:address('2'),
 windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[],policyHash};
const problem={policy,policyHash,deployment,descriptor:{id:policy.problem,repository:policy.repository,branch:'research',configBranch:'main',protocol:{commit:commit('1')}}};

async function signedComment({id,pr}){
 const claim={version:4,domain:deployment.origin,chainId:61999,problem:'p-vs-np',repository:'Owner/problem',
  pr,head:HEAD,base:BASE,branch:'research',contract:deployment.contract,policy:policyHash,
  submission_path:'research/submissions/fixture.json',submission_hash:'a'.repeat(64),wallet:contributor.address,
  nonce:'7'.repeat(32),expires:Date.parse(CREATED)+300000,protocol_commit:commit('1')};
 const envelope={claim,signature:await contributor.signMessage({message:message(claim)})};
 return {id,user:{id:AUTHOR},created_at:CREATED,updated_at:CREATED,
  issue_url:`https://api.github.com/repos/Owner/problem/issues/${pr}`,
  body:[`Open-Mathematics-Claim: ${digest(claim)}`,'```json',json(envelope).trimEnd(),'```'].join('\n')};
}
const openPR=(number,{draft}={})=>({number,state:'open',merged:false,...(draft===undefined?{}:{draft}),user:{id:AUTHOR},
 head:{sha:HEAD},base:{ref:'research',sha:BASE,repo:{full_name:'Owner/problem'}}});

function githubDouble({prs,comments}){
 const posted=[],requests=[];
 return {repository:'Owner/problem',posted,requests,
  branchHead:async()=>BASE,
  pr:async n=>prs.find(p=>p.number===n),
  request:async(url,opts)=>{
   requests.push(url);
   if(url.startsWith('/pulls?state=open&base=research'))return prs.filter(p=>p.state==='open');
   let m=url.match(/^\/issues\/(\d+)\/comments\?per_page=100(&page=1)?$/);if(m)return comments[m[1]]??[];
   m=url.match(/^\/issues\/(\d+)\/comments$/);
   if(m&&opts?.method==='POST'){posted.push({pr:Number(m[1]),body:opts.body.body});return {id:9000};}
   m=url.match(/^\/issues\/comments\/(\d+)$/);
   if(m)return Object.values(comments).flat().find(c=>c.id===Number(m[1]));
   if(url.startsWith('/actions/workflows/research.yml/runs'))throw Error('GitHub 404');
   throw Error('unexpected '+url);
  }};
}

test('eligibleOpenClaim fences fresh draft claims but keeps saved reports recoverable',async()=>{
 const comment=await signedComment({id:301,pr:31});
 const candidate=await readOpenClaimComment({comment,problem,commentId:301});
 const options=pr=>({candidate,pr,deployment,canonicalHead:BASE});
 assert.equal(eligibleOpenClaim(options(openPR(31,{draft:true}))),false);
 assert.equal(eligibleOpenClaim(options(openPR(31,{draft:false}))),true);
 assert.equal(eligibleOpenClaim(options(openPR(31))),true);
 const report={id:candidate.id,commentId:301,commentCreatedAt:CREATED,contract:deployment.contract,chainId:61999,
  repository:deployment.repository,pr:31,head:HEAD,base:BASE,claim:candidate.envelope};
 assert.equal(eligibleOpenClaim({...options(openPR(31,{draft:true})),report}),true);
 assert.equal(eligibleOpenClaim({...options({...openPR(31,{draft:true}),state:'closed'}),report}),true);
});

test('selectOpenClaim queue sweep skips open draft PRs without reading their comments',async()=>{
 const draftClaim=await signedComment({id:311,pr:32}),readyClaim=await signedComment({id:312,pr:33});
 const github=githubDouble({prs:[openPR(32,{draft:true}),openPR(33)],comments:{32:[draftClaim],33:[readyClaim]}});
 const selected=await selectOpenClaim({github,problem,eventName:'schedule',readEvidence:async()=>null,intake:{has:async()=>true}});
 assert.equal(selected.commentId,312);
 assert.ok(!github.requests.some(url=>url.startsWith('/issues/32/comments')));
 const onlyDraft=githubDouble({prs:[openPR(32,{draft:true})],comments:{32:[draftClaim]}});
 assert.equal(await selectOpenClaim({github:onlyDraft,problem,eventName:'schedule',readEvidence:async()=>null,intake:{has:async()=>true}}),null);
 // The explicit signed-comment event is fenced by eligibility too.
 const event={action:'created',issue:{number:32,pull_request:{}},comment:{id:311}};
 assert.equal(await selectOpenClaim({github:onlyDraft,problem,eventName:'issue_comment',event,readEvidence:async()=>null,intake:{has:async()=>true}}),null);
});

test('diagnoseSkippedClaimComment explains a draft PR without querying Studio intake',async()=>{
 const claim=await signedComment({id:321,pr:34});
 const github=githubDouble({prs:[openPR(34,{draft:true})],comments:{34:[claim]}});
 let intakeCalls=0;
 const event={action:'created',issue:{number:34,pull_request:{}},comment:claim};
 const body=await diagnoseSkippedClaimComment({github,problem,eventName:'issue_comment',event,readEvidence:async()=>null,
  intake:{has:async()=>{intakeCalls++;return false;}}});
 assert.equal(intakeCalls,0);
 assert.equal(github.posted.length,1);
 assert.ok(body.startsWith('<!-- open-mathematics-claim-hint:321 -->\n### Claim Not Queued — PR Is Marked as Draft'));
 assert.match(body,/gh pr ready 34\n/);
 assert.match(body,/pnp submit 321 --send/);
 assert.match(body,/Open-Mathematics-Process: 321/);
 assert.match(body,/do \*\*not\*\* need to re-sign/);
 // A saved report still wins: no hint.
 const fresh=githubDouble({prs:[openPR(34,{draft:true})],comments:{34:[claim]}});
 assert.equal(await diagnoseSkippedClaimComment({github:fresh,problem,eventName:'issue_comment',event,readEvidence:async()=>({id:'x'}),intake:null}),null);
});

test('inspectPreflightPR rejects draft PRs with gh pr ready guidance',async()=>{
 const github={pr:async()=>openPR(35,{draft:true}),branchHead:async()=>assert.fail('draft must stop before base reads'),
  request:async()=>assert.fail('draft must stop before GitHub reads')};
 await assert.rejects(inspectPreflightPR({github,problem,prNumber:35}),/PR #35 is marked as Draft; mark it ready for review \(`gh pr ready 35`\)/);
});

test('prepareOpenContribution rejects draft PRs before reading commits',async()=>{
 const github={pr:async()=>openPR(36,{draft:true}),branchHead:async()=>assert.fail('unexpected'),commit:async()=>assert.fail('unexpected'),
  request:async()=>assert.fail('unexpected')};
 await assert.rejects(prepareOpenContribution({problem,github,number:36,recordPath:'research/submissions/x.json',wallet:contributor.address}),
  /PR #36 is marked as Draft; mark it ready for review \(gh pr ready 36\) before signing a claim/);
});

test('inspectQueuedOpenClaim reports pr-is-draft before and after signing',async()=>{
 const claim=await signedComment({id:331,pr:37});
 let intakeCalls=0;
 const intake={has:async()=>{intakeCalls++;return true;}};
 const unsigned=await inspectQueuedOpenClaim({github:githubDouble({prs:[openPR(37,{draft:true})],comments:{37:[]}}),problem,number:37,intake});
 assert.equal(unsigned.queueState,'pr-is-draft');
 assert.match(unsigned.next,/gh pr ready 37, then pnp sign 37 research\/submissions\/YOUR_SLUG\.json/);
 const signed=await inspectQueuedOpenClaim({github:githubDouble({prs:[openPR(37,{draft:true})],comments:{37:[claim]}}),problem,number:37,intake});
 assert.equal(signed.queueState,'pr-is-draft');
 assert.equal(signed.claim.commentId,331);
 assert.match(signed.next,/gh pr ready 37/);
 assert.match(signed.next,/pnp submit 331 --send/);
 assert.match(signed.next,/Open-Mathematics-Process: 331/);
 assert.equal(intakeCalls,0);
 const ready=await inspectQueuedOpenClaim({github:githubDouble({prs:[openPR(37,{draft:false})],comments:{37:[claim]}}),problem,number:37,intake});
 assert.equal(ready.queueState,'queued-for-worker');
});

test('sendResearchRequest rejects draft PRs before Studio RPC or wallet signing',async()=>{
 const claim=await signedComment({id:341,pr:38});
 const pr=openPR(38,{draft:true});
 const urls=[],fetch=globalThis.fetch,token=process.env.GITHUB_TOKEN;
 globalThis.fetch=async url=>{
  urls.push(String(url));
  const route=String(url).replace('https://api.github.com/repos/Owner/problem','');
  const body=route==='/issues/comments/341'?claim:route==='/pulls/38'?pr:null;
  if(!body)throw Error('unexpected fetch '+url);
  return {ok:true,status:200,json:async()=>body};
 };
 process.env.GITHUB_TOKEN='test-token';
 try{
  await assert.rejects(sendResearchRequest(['submit','341','--send'],{problem,signerRoots:[]}),
   /PR #38 is marked as Draft; mark it ready for review \(gh pr ready 38\) before submitting to GenLayer Studio/);
 }finally{
  globalThis.fetch=fetch;
  if(token===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=token;
 }
 assert.ok(urls.every(url=>url.startsWith('https://api.github.com/')));
});

test('the draft fence covers Policy v8 ratchet tracks on ResearchV6 (preflight and worker selection)',async()=>{
 const ratchet={id:'whir-pcs-fold-evm',metric:'exec_gas',direction:'minimize',baseline_value:127842,min_step_delta:1280,hard_bound:3000,
  checker:'evm-equivalence-v1',reference_hash:'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2'};
 const v8={...problem,policy:{...policy,version:8,problem:'pq-ratchets',checker:'equivalence-ratchet-v1',ratchets:[ratchet]},
  deployment:{...deployment,protocolVersion:6,problem:'pq-ratchets'}};
 // Preflight: the draft check runs before any record, policy-kind or ratchet dispatch.
 const github={pr:async()=>openPR(39,{draft:true}),branchHead:async()=>assert.fail('draft must stop before base reads'),
  request:async()=>assert.fail('draft must stop before GitHub reads')};
 await assert.rejects(inspectPreflightPR({github,problem:v8,prNumber:39}),/PR #39 is marked as Draft/);
 // Signing a ratchet claim.
 await assert.rejects(prepareOpenContribution({problem:v8,github,number:39,recordPath:'research/submissions/x.json',wallet:contributor.address}),
  /PR #39 is marked as Draft/);
 // Worker selection on a v6 deployment.
 const comment=await signedComment({id:351,pr:39});
 const candidate=await readOpenClaimComment({comment,problem,commentId:351});
 assert.equal(eligibleOpenClaim({candidate,pr:openPR(39,{draft:true}),deployment:v8.deployment,canonicalHead:BASE}),false);
 assert.equal(eligibleOpenClaim({candidate,pr:openPR(39),deployment:v8.deployment,canonicalHead:BASE}),true);
});

test('selectOpenClaim runs the queue on a ResearchV6 deployment and still rejects unknown protocol versions',async()=>{
 const v6={...problem,deployment:{...deployment,protocolVersion:6}};
 const readyClaim=await signedComment({id:361,pr:41});
 const github=githubDouble({prs:[openPR(41)],comments:{41:[readyClaim]}});
 const selected=await selectOpenClaim({github,problem:v6,eventName:'schedule',readEvidence:async()=>null,intake:{has:async()=>true}});
 assert.equal(selected.commentId,361);
 assert.equal(await selectOpenClaim({github:githubDouble({prs:[],comments:{}}),problem:v6,eventName:'workflow_dispatch',readEvidence:async()=>null,intake:{has:async()=>true}}),null);
 const v7={...problem,deployment:{...deployment,protocolVersion:7}};
 await assert.rejects(selectOpenClaim({github,problem:v7,eventName:'schedule',readEvidence:async()=>null,intake:{has:async()=>true}}),/Reviewed open research deployment required/);
});
