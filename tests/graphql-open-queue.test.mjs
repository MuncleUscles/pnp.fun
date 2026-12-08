import test from 'node:test';
import assert from 'node:assert/strict';
import {privateKeyToAccount} from 'viem/accounts';
import {GitHub} from '../src/github.mjs';
import {digest,message} from '../src/security.mjs';
import {listOpenPullRequests,selectOpenClaim} from '../github/open-select.mjs';
import {resolvePreverifyCandidate} from '../github/open-preverify.mjs';
import {notifySupersededOpenClaims} from '../github/open-worker.mjs';
import {recoverResearchOperation,temporaryResearchFailure} from '../github/research-recovery.mjs';

const WALLET_KEY='0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const WALLET=privateKeyToAccount(WALLET_KEY);
const REPO='MuncleUscles/verified-ethereum';
const CONTRACT='0x10092E065eA4cdbc29Be45Fc832E987b12192899';
const POLICY='897e6fc105cd4187dc981d79d70cecb2de2982fd238c380297e7de9861286980';
const PROTO='943d19bb677c98d77d6f5166b78dde75475edea5';
const BASE='a'.repeat(40);
const HEAD='b'.repeat(40);
const CREATED='2026-12-08T08:00:00Z';
const AUTHOR_ID=777001;

function problemFixture(){
 const policy={version:7,problem:'verified-ethereum',repository:REPO,branch:'research'};
 const deployment={protocolVersion:6,problem:'verified-ethereum',chainId:61999,repository:REPO,branch:'research',
  contract:CONTRACT,origin:'https://pnp.fun',policyHash:POLICY,appId:1,verifierAppId:2};
 return {
  policyHash:POLICY,
  policy,
  descriptor:{schemaVersion:5,id:'verified-ethereum',repository:REPO,branch:'research',configBranch:'main',
   protocol:{repository:'MuncleUscles/pnp.fun',commit:PROTO}},
  deployment,
 };
}

async function signClaimComment({pr,commentId,head=HEAD,base=BASE,slug=`claim-${pr}`}){
 const claim={
  version:4,domain:'https://pnp.fun',chainId:61999,problem:'verified-ethereum',repository:REPO,
  pr,head,base,branch:'research',contract:CONTRACT,policy:POLICY,
  submission_path:`research/submissions/${slug}.json`,
  submission_hash:'c'.repeat(64),
  wallet:WALLET.address,nonce:'1'.repeat(32),
  expires:Date.parse(CREATED)+300_000,
  protocol_commit:PROTO,
 };
 const signature=await WALLET.signMessage({message:message(claim)});
 const body=`Open-Mathematics-Claim: ${digest(claim)}\n\`\`\`json\n${JSON.stringify({claim,signature},null,2)}\n\`\`\``;
 return {claim,body,createdAt:CREATED};
}

test('selectOpenClaim and resolvePreverifyCandidate scan 120 open PRs via 2 GraphQL queries with zero per-PR REST comment calls',async()=>{
 const problem=problemFixture();
 const target=await signClaimComment({pr:115,commentId:90115});
 const restCalls=[];
 let gqlCalls=0;

 const nodes=Array.from({length:120},(_,idx)=>{
  const n=idx+1;
  const comments=n===115?[{
   databaseId:90115,body:target.body,createdAt:target.createdAt,updatedAt:target.createdAt,
   author:{__typename:'User',databaseId:AUTHOR_ID},
  }]:[{
   databaseId:80000+n,body:'Open-Mathematics-Check',createdAt:CREATED,updatedAt:CREATED,
   author:{__typename:'User',databaseId:AUTHOR_ID},
  }];
  return {
   databaseId:5000+n,number:n,state:'OPEN',isDraft:n===2,mergeable:'MERGEABLE',
   createdAt:new Date(Date.parse(CREATED)+idx*1000).toISOString(),
   baseRefName:'research',baseRefOid:BASE,headRefOid:HEAD,
   author:{__typename:'User',databaseId:AUTHOR_ID},
   comments:{pageInfo:{hasNextPage:false},nodes:comments},
  };
 });

 const fetcher=async(url,init)=>{
  if(url==='https://api.github.com/graphql'){
   gqlCalls++;
   const {variables}=JSON.parse(init.body);
   const start=variables.cursor==='cur-100'?100:0;
   const slice=nodes.slice(start,start+100);
   const hasNextPage=start+100<nodes.length;
   return new Response(JSON.stringify({data:{repository:{pullRequests:{
    pageInfo:{hasNextPage,endCursor:hasNextPage?'cur-100':null},
    nodes:slice,
   }}}}),{status:200});
  }
  const rel=url.replace(`https://api.github.com/repos/${REPO}`,'');
  restCalls.push(rel);
  if(rel==='/git/ref/heads/research')return new Response(JSON.stringify({object:{type:'commit',sha:BASE}}),{status:200});
  if(rel==='/pulls/115')return new Response(JSON.stringify({
   number:115,state:'open',merged:false,draft:false,mergeable:true,
   user:{id:AUTHOR_ID},head:{sha:HEAD},base:{ref:'research',sha:BASE,repo:{full_name:REPO}},
  }),{status:200});
  if(rel.startsWith('/actions/artifacts'))return new Response(JSON.stringify({total_count:0,artifacts:[]}),{status:200});
  throw Error(`Unexpected REST call: ${rel}`);
 };

 const github=new GitHub({repository:REPO,token:'ghs_test_token',fetcher});
 const selected=await selectOpenClaim({
  github,problem,eventName:'schedule',readEvidence:async()=>null,intake:{has:async()=>true},
 });
 assert.equal(selected?.commentId,90115);
 assert.equal(gqlCalls,2,'120 open PRs + all comments fetched in 2 GraphQL pages');
 assert.equal(restCalls.filter(r=>r.includes('/comments')||r.startsWith('/pulls?')).length,0,'zero REST /pulls list or /comments scans');

 const preverify=await resolvePreverifyCandidate({
  github,problem,env:{PREVERIFY_OFFSET:'0'},eventName:'workflow_dispatch',
  readEvidence:async()=>null,intake:{has:async()=>true},
 });
 assert.equal(preverify?.candidate?.commentId,90115);
 assert.equal(restCalls.filter(r=>r.includes('/comments')||r.startsWith('/pulls?')).length,0);
});

test('listOpenPullRequests falls back to REST comments only for PRs with >100 comments, and notifySupersededOpenClaims reuses inline comments',async()=>{
 const problem=problemFixture();
 const NEW_HEAD='d'.repeat(40);
 const colliding=await signClaimComment({pr:5,commentId:9005,slug:'shared-slug'});
 const restCalls=[];

 const fetcher=async(url,init)=>{
  if(url==='https://api.github.com/graphql'){
   return new Response(JSON.stringify({data:{repository:{pullRequests:{
    pageInfo:{hasNextPage:false,endCursor:null},
    nodes:[
     {
      databaseId:501,number:1,state:'OPEN',isDraft:false,mergeable:'MERGEABLE',
      createdAt:CREATED,baseRefName:'research',baseRefOid:BASE,headRefOid:HEAD,
      author:{__typename:'User',databaseId:AUTHOR_ID},
      comments:{pageInfo:{hasNextPage:true},nodes:[]},
     },
     {
      databaseId:505,number:5,state:'OPEN',isDraft:false,mergeable:'MERGEABLE',
      createdAt:'2026-12-08T08:05:00Z',baseRefName:'research',baseRefOid:BASE,headRefOid:HEAD,
      author:{__typename:'User',databaseId:AUTHOR_ID},
      comments:{pageInfo:{hasNextPage:false},nodes:[
       {databaseId:9005,body:colliding.body,createdAt:colliding.createdAt,updatedAt:colliding.createdAt,
        author:{__typename:'User',databaseId:AUTHOR_ID}},
      ]},
     },
    ],
   }}}}),{status:200});
  }
  const rel=url.replace(`https://api.github.com/repos/${REPO}`,'');
  restCalls.push(`${init?.method||'GET'} ${rel}`);
  if(rel==='/git/ref/heads/research')return new Response(JSON.stringify({object:{type:'commit',sha:BASE}}),{status:200});
  if(rel.startsWith('/issues/1/comments?'))return new Response(JSON.stringify([]),{status:200});
  if(rel==='/pulls/5')return new Response(JSON.stringify({
   number:5,state:'open',merged:false,draft:false,mergeable:true,
   user:{id:AUTHOR_ID},head:{sha:HEAD},base:{ref:'research',sha:BASE,repo:{full_name:REPO}},
  }),{status:200});
  if(rel==='/issues/5/comments'&&init?.method==='POST')return new Response(JSON.stringify({id:99999}),{status:201});
  throw Error(`Unexpected REST call: ${init?.method||'GET'} ${rel}`);
 };

 const github=new GitHub({repository:REPO,token:'ghs_test_token',fetcher});
 const selected=await selectOpenClaim({
  github,problem,eventName:'schedule',readEvidence:async()=>null,intake:{has:async()=>true},
 });
 assert.equal(selected?.commentId,9005);
 assert.deepEqual(restCalls.filter(c=>c.includes('/comments?')),['GET /issues/1/comments?per_page=100&page=1'],
  'only PR #1 (hasNextPage=true) used REST comment pagination; PR #5 used inline GraphQL comments');

 const notified=await notifySupersededOpenClaims({
  github,problem,mergedPrNumber:99,newCanonicalHead:NEW_HEAD,
  readEvidence:async()=>null,mergedPaths:['research/submissions/shared-slug.json'],
 });
 assert.deepEqual(notified,[{pr:5,commentId:9005,reason:'slug-collision'}]);
 assert.equal(restCalls.filter(c=>c.startsWith('GET /issues/5/comments')).length,0,'PR #5 inline comments reused without GET');
});

test('GitHub 403 with x-ratelimit-remaining: 0 is classified as GITHUB_RATE_LIMIT temporary failure and retried within budget',async()=>{
 let calls=0;
 const resetEpoch=Math.floor(Date.now()/1000)+5;
 const fetcher=async()=>{
  calls++;
  if(calls===1){
   return new Response(JSON.stringify({message:'API rate limit exceeded for installation'}),{
    status:403,
    headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(resetEpoch)},
   });
  }
  return new Response(JSON.stringify({ok:true}),{status:200});
 };
 const github=new GitHub({repository:REPO,token:'ghs_test_token',fetcher});

 let caught;
 try{await github.request('/pulls/1');}catch(err){caught=err;}
 assert.equal(caught?.message,'GitHub 403');
 assert.equal(caught?.code,'GITHUB_RATE_LIMIT');
 assert.equal(temporaryResearchFailure(caught),true);

 calls=0;
 const waits=[];
 const recovered=await recoverResearchOperation(()=>github.request('/pulls/1'),{
  wait:async ms=>{waits.push(ms);},
  warn:()=>{},
 });
 assert.deepEqual(recovered,{ok:true});
 assert.equal(waits.length,1);

 // Plain 403 (without x-ratelimit-remaining: 0) remains a non-temporary permission error.
 const plain403=new GitHub({
  repository:REPO,token:'ghs_test_token',
  fetcher:async()=>new Response(JSON.stringify({message:'Resource not accessible'}),{status:403}),
 });
 await assert.rejects(plain403.request('/pulls/1'),err=>err.message==='GitHub 403'&&temporaryResearchFailure(err)===false);

 // And listOpenPullRequests falls back to REST when GraphQL returns non-rate-limit 403.
 const fallbackCalls=[];
 const fallbackGh=new GitHub({
  repository:REPO,token:'ghs_test_token',
  fetcher:async url=>{
   fallbackCalls.push(url);
   if(url.endsWith('/graphql'))return new Response(JSON.stringify({message:'Forbidden'}),{status:403});
   return new Response(JSON.stringify([]),{status:200});
  },
 });
 assert.deepEqual(await listOpenPullRequests(fallbackGh,'research',1),[]);
 assert.equal(fallbackCalls.length,2);
});
