import assert from 'node:assert/strict';
import test from 'node:test';
import {privateKeyToAccount} from 'viem/accounts';
import {openIndexEntry} from '../github/open-worker.mjs';
import {selectOpenClaim} from '../github/open-select.mjs';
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

async function slotQueue(){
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

 return {base,github,a1,a2,a3,b1};
}

test('selectOpenClaim (#516): skips fresh and awaiting-author-slot claims while author has an active in-flight slot, and resumes once cleared',async()=>{
 const {base,github,a1,a2,a3,b1}=await slotQueue();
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

test('waiting claims respect active authors across automatic events, legacy rows and partial publication',async()=>{
 const {github,a1,a2,a3,b1}=await slotQueue();
 const run=`https://github.com/${policy.repository}/actions/runs/123`;
 const report=(item,status)=>({id:item.id,contract:deployment.contract,chainId:61999,repository:policy.repository,
  pr:item.pr.number,head:item.claim.head,base:item.claim.base,commentId:item.comment.id,claim:item.envelope,
  commentCreatedAt:item.comment.created_at,updatedAt:item.comment.created_at,run,status,transactions:{},githubAuthorId:1001});
 const index=(item,saved)=>openIndexEntry({report:saved,problem,claim:item.claim,id:item.id,commentId:item.comment.id,env:{}});
 const active=report(a1,'submitted'),waiting={...report(a2,'awaiting-author-slot'),temporaryFailure:true,
  awaitingAuthorSlot:{hash:'0x'+hash('4')},attestation:{evidence:{github_author_id:1001}}};
 delete waiting.githubAuthorId;
 const busy=index(a1,active),pending=index(a2,waiting);
 assert.equal(busy.githubAuthorId,1001);assert.equal(pending.githubAuthorId,1001);
 assert.equal(pending.waitingForAuthorSlot,true);
 assert.equal(index(a1,report(a1,'credited')).githubAuthorId,undefined);
 const issue={action:'created',issue:{number:11,pull_request:{}},comment:a2.comment};
 const repository={full_name:policy.repository};
 const events=[['schedule',{}],['issue_comment',issue],
  ['issue_comment',{...issue,comment:{id:900,body:'Open-Mathematics-Process: 101'}}],
  ['push',{repository,ref:'refs/heads/main'}],['workflow_run',{repository,action:'completed',workflow_run:{
   id:123,path:'.github/workflows/research.yml',head_repository:repository,head_branch:'main',conclusion:'failure'}}]];
 const old={...busy,githubAuthorId:undefined};
 const legacy=Array.from({length:20},(_,i)=>({...old,id:`pr-${30+i}-aaaaaaaaaaaa-bbbbbbbbbbbb`}));
 async function pick(eventName,event,rows,saved=waiting,entry=pending){
  let reads=0;
  const readEvidence=async file=>{
   if(file==='index.json')return {entries:[...rows,entry]};
   if(file===`reports/${a2.id}.json`){reads++;return saved;}
   return file===`reports/${a1.id}.json`?active:null;
  };
  const selected=await selectOpenClaim({github,problem,eventName,event,env:{},readEvidence,
   excludeCommentIds:new Set([100]),listPulls:async()=>[a1.pr,a2.pr,a3.pr,b1.pr]});
  if(eventName!=='schedule')assert.equal(reads,1,eventName);
  return selected?.id;
 }
 for(const [eventName,event] of events){
  const blocked=eventName==='schedule'?b1.id:undefined;
  assert.equal(await pick(eventName,event,[busy]),blocked,eventName);
  const stale={...pending,status:'verifying',waitingForAuthorSlot:undefined,githubAuthorId:undefined};
  for(const status of ['verifying','awaiting-author-slot']){
   assert.equal(await pick(eventName,event,[...legacy,old],{...waiting,status},stale),blocked,eventName);
  }
  assert.equal(await pick(eventName,event,[]),a2.id,eventName);
 }
 assert.equal(await pick('workflow_dispatch',{inputs:{comment_id:'101'}},[busy]),a2.id);
 for(const extra of [{nativeRegistrationObserved:true},{transactions:{register:{hash:'0x'+hash('5')}}}]){
  assert.equal(await pick('issue_comment',issue,[busy],{...waiting,...extra}),a2.id);
 }
});
