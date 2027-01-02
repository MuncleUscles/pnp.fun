import assert from 'node:assert/strict';
import test from 'node:test';
import {privateKeyToAccount} from 'viem/accounts';
import {selectOpenClaim} from '../github/open-select.mjs';
import {openIndexEntry} from '../github/open-worker.mjs';
import {digest,message} from '../src/security.mjs';

const commit=c=>c.repeat(40);
const hash=c=>c.repeat(64);
const address=c=>'0x'+commit(c);
const json=v=>JSON.stringify(v,null,2)+'\n';

const walletA=privateKeyToAccount('0x'+'11'.repeat(32));
const walletB=privateKeyToAccount('0x'+'22'.repeat(32));
const policy={
 version:5,problem:'p-vs-np',repository:'Owner/problem',branch:'research',
 objective:'Explore useful work on either side of the P versus NP research problem.',
 toolchain:'lean4:4.19.0',allowed_axioms:['propext','Quot.sound'],admission:'open',
 notes:'Research notes are reviewed arguments and have no kernel proof status.',
};
const policyHash=digest(json(policy));
const deployment={
 protocolVersion:6,problem:policy.problem,repository:policy.repository,branch:policy.branch,
 chainId:61999,contract:address('9'),origin:'https://example.test',verifier:address('3'),
 executor:address('2'),windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[],policyHash,
};
const problem={
 policy,policyHash,deployment,gracePolicy:null,
 descriptor:{id:policy.problem,repository:policy.repository,branch:'research',configBranch:'main',protocol:{commit:commit('1')}},
};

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

test('selectOpenClaim (#516): skips fresh and awaiting-author-slot claims while author has an active in-flight slot, and resumes once cleared',async()=>{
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
   throw Error('unexpected url '+url);
  },
 };

 const makeEvidence=(activeStatus)=>{
  const files=new Map([
   ['index.json',{entries:[
    {id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:10,commentId:100,githubAuthorId:1001,status:activeStatus,needsResume:activeStatus!=='credited',updatedAt:'2026-12-28T01:01:00Z'},
    {id:a2.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:11,commentId:101,githubAuthorId:1001,status:'awaiting-author-slot',needsResume:true,updatedAt:'2026-12-28T01:06:00Z'},
   ]}],
   [`reports/${a1.id}.json`,{id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:10,head:a1.claim.head,base,commentId:100,commentCreatedAt:a1.comment.created_at,status:activeStatus,claim:a1.envelope,transactions:{}}],
   [`reports/${a2.id}.json`,{id:a2.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:11,head:a2.claim.head,base,commentId:101,commentCreatedAt:a2.comment.created_at,status:'awaiting-author-slot',temporaryFailure:true,claim:a2.envelope,transactions:{}}],
  ]);
  return async file=>files.get(file)??null;
 };

 // While a1 is active (provisional, excluded from this turn because it is already in flight),
 // a2 (awaiting-author-slot) and a3 (fresh) for author 1001 are skipped; author 2002's b1 is selected!
 const selectedWhileBusy=await selectOpenClaim({
  github,problem,eventName:'schedule',event:{},
  readEvidence:makeEvidence('provisional'),
  excludeCommentIds:new Set([100]),
  listPulls:async()=>[a1.pr,a2.pr,a3.pr,b1.pr],
 });
 assert.equal(selectedWhileBusy?.id,b1.id);

 // Once a1 settles (credited), author 1001's slot is free and a2 (awaiting-author-slot) is selected immediately!
 const selectedAfterClear=await selectOpenClaim({
  github,problem,eventName:'schedule',event:{},
  readEvidence:makeEvidence('credited'),
  listPulls:async()=>[a1.pr,a2.pr,a3.pr,b1.pr],
 });
 assert.equal(selectedAfterClear?.id,a2.id);
});

test('selectOpenClaim with real openIndexEntry output keeps active author id when intake cap is off',async()=>{
 const base=commit('a');
 const a1=await signedClaimComment({prNumber:20,commentId:300,authorId:1001,wallet:walletA,head:commit('1'),base,createdAt:'2026-12-28T01:00:00Z'});
 const a2=await signedClaimComment({prNumber:21,commentId:301,authorId:1001,wallet:walletA,head:commit('2'),base,createdAt:'2026-12-28T01:05:00Z'});
 const b1=await signedClaimComment({prNumber:22,commentId:400,authorId:2002,wallet:walletB,head:commit('3'),base,createdAt:'2026-12-28T01:10:00Z'});
 const commentById=new Map([[300,a1.comment],[301,a2.comment],[400,b1.comment]]);
 const commentsByPr=new Map([[20,[a1.comment]],[21,[a2.comment]],[22,[b1.comment]]]);
 const prs=new Map([[20,a1.pr],[21,a2.pr],[22,b1.pr]]);
 const github={
  repository:policy.repository,branchHead:async()=>base,pr:async n=>prs.get(n),issueComment:async id=>commentById.get(id),
  request:async url=>{
   const cm=url.match(/\/issues\/comments\/(\d+)/);if(cm)return commentById.get(Number(cm[1]));
   const m=url.match(/\/issues\/(\d+)\/comments/);if(m)return commentsByPr.get(Number(m[1]))||[];
   if(url.includes('/pulls?'))return [a1.pr,a2.pr,b1.pr];
   throw Error('unexpected url '+url);
  },
 };
 const makeIndex=(activeStatus)=>{
  const activeReport={id:a1.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:20,head:a1.claim.head,base,
   commentId:300,commentCreatedAt:a1.comment.created_at,githubAuthorId:1001,status:activeStatus,claim:a1.envelope,transactions:{},
   updatedAt:'2026-12-28T01:01:00Z'};
  const waitingReport={id:a2.id,contract:deployment.contract,chainId:61999,repository:policy.repository,pr:21,head:a2.claim.head,base,
   commentId:301,commentCreatedAt:a2.comment.created_at,githubAuthorId:1001,status:'awaiting-author-slot',temporaryFailure:true,claim:a2.envelope,transactions:{},
   updatedAt:'2026-12-28T01:06:00Z'};
  const activeEntry=openIndexEntry({report:activeReport,problem,claim:a1.claim,id:a1.id,commentId:300,env:{}});
  const waitingEntry=openIndexEntry({report:waitingReport,problem,claim:a2.claim,id:a2.id,commentId:301,env:{}});
  return {activeEntry,waitingEntry,files:new Map([
   ['index.json',{entries:[activeEntry,waitingEntry]}],
   [`reports/${a1.id}.json`,activeReport],
   [`reports/${a2.id}.json`,waitingReport],
  ])};
 };
 const busy=makeIndex('submitted');
 assert.equal(busy.activeEntry.githubAuthorId,1001);
 assert.equal(busy.waitingEntry.githubAuthorId,1001);
 const selectedBusy=await selectOpenClaim({
  github,problem,eventName:'schedule',event:{},env:{},
  readEvidence:async file=>busy.files.get(file)??null,
  excludeCommentIds:new Set([300]),listPulls:async()=>[a1.pr,a2.pr,b1.pr],
 });
 assert.equal(selectedBusy?.id,b1.id);
 const settled=makeIndex('credited');
 assert.equal('githubAuthorId' in settled.activeEntry,false);
 const selectedSettled=await selectOpenClaim({
  github,problem,eventName:'schedule',event:{},env:{},
  readEvidence:async file=>settled.files.get(file)??null,
  listPulls:async()=>[a1.pr,a2.pr,b1.pr],
 });
 assert.equal(selectedSettled?.id,a2.id);

 // Pre-upgrade active entry missing githubAuthorId, waiting report flipped to verifying,
 // deployment push recovery, and comment wake must all respect the active author slot.
 const legacyActive={...busy.activeEntry};delete legacyActive.githubAuthorId;
 const verifyingReport={...busy.files.get(`reports/${a2.id}.json`),status:'verifying',awaitingAuthorSlot:{hash:'0x'+hash('4'),hashes:['0x'+hash('4')]}};
 delete verifyingReport.githubAuthorId;
 verifyingReport.attestation={evidence:{github_author_id:1001}};
 const verifyingWaiting=openIndexEntry({report:verifyingReport,problem,claim:a2.claim,id:a2.id,commentId:301,env:{}});
 assert.equal(verifyingWaiting.githubAuthorId,1001);
 assert.equal(verifyingWaiting.waitingForAuthorSlot,true);
 const legacyFiles=new Map([
  ['index.json',{entries:[legacyActive,verifyingWaiting]}],
  [`reports/${a1.id}.json`,busy.files.get(`reports/${a1.id}.json`)],
  [`reports/${a2.id}.json`,verifyingReport],
 ]);
 const readLegacy=async file=>legacyFiles.get(file)??null;
 assert.equal((await selectOpenClaim({
  github,problem,eventName:'schedule',event:{},env:{},
  readEvidence:readLegacy,excludeCommentIds:new Set([300]),listPulls:async()=>[a1.pr,a2.pr,b1.pr],
 }))?.id,b1.id);
 assert.equal(await selectOpenClaim({
  github,problem,eventName:'push',event:{repository:{full_name:policy.repository},ref:'refs/heads/main'},env:{},
  readEvidence:readLegacy,listPulls:async()=>[a1.pr,a2.pr,b1.pr],
 }),null);
 assert.equal(await selectOpenClaim({
  github,problem,eventName:'issue_comment',
  event:{action:'created',issue:{number:21,pull_request:{}},comment:{id:900,user:{id:1001},created_at:'2026-12-28T01:20:00Z',body:'Open-Mathematics-Process: 301'}},
  env:{},readEvidence:readLegacy,listPulls:async()=>[a1.pr,a2.pr,b1.pr],
 }),null);
});
