import test from 'node:test';
import assert from 'node:assert/strict';
import {privateKeyToAccount} from 'viem/accounts';
import {canonical,digest,message} from '../src/security.mjs';
import {sha256,openNativeConfiguration,CONTINUOUS_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {GitHub} from '../src/github.mjs';
import {executeOpenClaim,recordJuryRejection} from '../github/open-worker.mjs';
import {readOpenClaimComment} from '../github/open-select.mjs';
import {signPreverifyRejection,verifyPreverifyEnvelope} from '../github/preverify-cache.mjs';
import {createPreparedJuryQueue} from '../github/jury-prepared.mjs';

const repository='MuncleUscles/verified-ethereum',ledger='0x'+'9'.repeat(40),branch='research',base='b'.repeat(40);
const verifierKey='0x'+'36'.repeat(32),verifier=privateKeyToAccount(verifierKey);
const policy={version:5,objective:'Exercise the binding checks on isolated claims in a local test.',problem:'verified-ethereum',repository,branch,toolchain:'lean4:4.19.0',allowed_axioms:[]};
const deployment={protocolVersion:6,upgrader:'0x'+'8'.repeat(40),executor:'0x'+'7'.repeat(40),windowSeconds:300,legacyLedgers:[],contract:ledger,branch,repository,chainId:61999,policyHash:digest(policy),
 problem:policy.problem,origin:'https://example.test',minimumGitHubAccountAgeDays:30,verifier:verifier.address};
const protocol_commit='c'.repeat(40);
const problem={policy,deployment,policyHash:deployment.policyHash,descriptor:{id:policy.problem,protocol:{commit:protocol_commit}}};
const config={repository,ledger,pool:null,policy:deployment.policyHash};
const numbers=claims=>claims.map(e=>e.claim.pr);

// Real wallet and verifier signature recovery and formal envelope validation.
// The local fixtures simulate GitHub, finalized intake and the checker output.
async function signed(pr,{author=pr,wallet=pr,direction=pr,theorem=pr,reject=false}={}){
 const signer=privateKeyToAccount('0x'+digest('fixture wallet '+wallet));
 const created=new Date(Date.UTC(2026,11,1,1,1,pr)).toISOString(),commentId=1000+pr;
 const artifact_path='research/artifacts/p'+pr+'.json';
 const submission={schema_version:3,problem:policy.problem,kind:'lemma',title:'Controlled example '+pr,
  claim:'The submitted statement gives an example for checking the queue.',
  novelty:'This fixture only tests the handling of an independent claim.',prior_art:[],
  research_direction:'Test component '+direction,dependencies:[],
  provenance:{mode:'extension',sources:[],discovery_basis:'This basic identity is familiar and makes no priority claim.'},
  evidence:{kind:'formal',artifact_path,reproduce:'Use the protected verifier.'},
  attribution:{wallet:signer.address,contributions:'The contributor supplied both fixture files.'},
  limitations:'The fixture exercises only the queue and its bindings.'};
 const submission_text=JSON.stringify(submission,null,2)+'\n',head=digest('head '+pr).slice(0,40);
 const claim={version:4,domain:deployment.origin,chainId:61999,problem:policy.problem,repository,pr,head,base,branch,
  contract:ledger,policy:config.policy,submission_path:'research/submissions/p'+pr+'.json',
  submission_hash:digest(submission_text),wallet:signer.address,nonce:'7'.repeat(32),expires:Date.parse(created)+300000,protocol_commit};
 const envelope={claim,signature:await signer.signMessage({message:message(claim)})};
 const comment={id:commentId,user:{id:author},created_at:created,updated_at:created,
  issue_url:'https://api.github.com/repos/'+repository+'/issues/'+pr,
  body:['Open-Mathematics-Claim: '+digest(claim),'```json',JSON.stringify(envelope),'```'].join('\n')};
 const candidate=await readOpenClaimComment({comment,problem,commentId});
 const pull={id:pr,number:pr,state:'open',merged:false,user:{id:author},head:{sha:head},created_at:created,
  base:{ref:branch,sha:base,repo:{full_name:repository}}};
 const statement='∀ n : Nat, n + '+theorem+' = n + '+theorem,bundle={version:1,definitions:[],statement,proof:'by\n  intro n\n  rfl',dependencies:[]};
 const proof=JSON.stringify(bundle,null,2)+'\n',artifact_hash=digest(proof);
 const evidence={result:'pass',mode:'isolated',production_verified:true,verified:true,verification:'verified',
  checker:'open-mathematics-v5',problem:policy.problem,repository,head,base,protocol_commit,policy:config.policy,
  statement_hash:sha256({definitions:[],statement,dependencies:[]}),proposition_hash:sha256(statement),
  formal_statement:statement,bundle_hash:artifact_hash,artifact_hash,assembly_hash:digest('assembly'),
  toolchain:policy.toolchain,image:'sha256:'+digest('image'),proof_hash:sha256(bundle.proof),theorem:'B_'+artifact_hash+'.result',
  dependency_bundle_hashes:{},dependency_artifact_hashes:{},axioms:[],sorry:false,proof_body_uses:[],verified_dependencies:[],
  chainId:61999,contract:ledger,branch,worker_commit:protocol_commit,wallet:claim.wallet,pr,claim_digest:digest(claim),
  github_author_id:author,comment_id:commentId,comment_created_at:created,github_account_type:'User',
  github_account_created_at:Date.parse(created)/1000-31*86400,submission_path:claim.submission_path,
  submission_hash:claim.submission_hash,submission_text,submission,evidence_kind:'formal',artifact_path,proof};
 const attestation={claimDigest:digest(claim),evidence,verifier:verifier.address,
  signature:await verifier.signMessage({message:'Open Mathematics open research attestation v5\n'+canonical(evidence)})};
 const artifact={version:1,id:candidate.id,ok:!reject,...(reject?
  await signPreverifyRejection({problem,verifierKey,candidate,authorId:author,error:'Proof verifier rejected: Isolated verifier rejected: Kernel rejected this proof'}):{attestation})};
 return {pull,candidate,comment,artifact,funded:true};
}

async function fixture(t,items,options={}){
 const rows=await Promise.all(items.map((options,i)=>signed(i+1,options)));
 const reads=[],checked=[],verified=[],files=new Map([['index.json',{entries:[]}]]);
 const controls={head:base};
 const actor=user=>({databaseId:user.id,__typename:'User'});
 const github={repository,token:true,coreQuota:()=>controls.quota,graphql:async(query,variables)=>{
  assert.match(query,/^query\(/);
  assert.equal(variables.branch,branch);
  reads.push('listing');
  const nodes=rows.map(({pull:r,comment:c})=>({databaseId:r.id,number:r.number,state:'OPEN',
   author:actor(r.user),createdAt:r.created_at,isDraft:false,baseRefName:r.base.ref,baseRefOid:r.base.sha,
   headRefOid:r.head.sha,mergeable:'MERGEABLE',comments:{pageInfo:{hasNextPage:false},nodes:[
    {databaseId:c.id,body:c.body,createdAt:c.created_at,updatedAt:c.updated_at,author:actor(c.user)}]}}));
  return {repository:{pullRequests:{nodes,pageInfo:{hasNextPage:false}}}};
 },request:async(path,{method='GET'}={})=>{
  assert.equal(method,'GET');
  reads.push(path);
  if(path==='/git/ref/heads/research')return {object:{type:'commit',sha:controls.head}};
  if(path.startsWith('/compare/'))return {status:'diverged'};
  const [,kind,id]=/^\/(pulls|issues|issues\/comments)\/(\d+)/.exec(path);
  const r=rows[kind==='issues/comments'?Number(id)-1001:Number(id)-1];
  return structuredClone(kind==='pulls'?r.pull:kind==='issues/comments'?r.comment:[r.comment]);
 }};
 const context={config,problem,github,readEvidence:async file=>structuredClone(files.get(file)),
  intake:{has:async item=>{checked.push(item.commentId);return rows[item.claim.pr-1].funded;}},
  clients:{native:async()=>assert.fail('unexpected native call')},
  fetchPreverify:async args=>{
   const n=args.candidate.claim.pr;
   verified.push(n);
   await controls.beforeFetch?.(n);
   return verifyPreverifyEnvelope(rows[n-1].artifact,args).catch(()=>null);
  }};
 const queue=createPreparedJuryQueue({...context,...options});
 t.after(queue.stop);
 return {rows,reads,checked,verified,files,queue,controls,context,
  listings:()=>reads.filter(p=>p==='listing').length};
}

test('refill depth is passive, counts conflicts and keeps timestamps off signed entries',async t=>{
 let now=10;
 t.mock.method(performance,'now',()=>now);
 const f=await fixture(t,[{},{author:1},{reject:true},{}]);
 assert.equal(await f.queue.ready(),2);
 const reads=f.reads.length;
 assert.deepEqual(f.queue.refillState(),{ready:2,blocked:1,stale:0,unavailable:0,rejected:1,unassessed:0,preparing:false});
 assert.equal(f.reads.length,reads);
 now=100;
 const sample={},first=await f.queue.take({sample});
 assert.deepEqual(numbers(first),[1,4]);
 assert.deepEqual(sample,{oldestReadyAt:10,recheckAt:100});
 assert.ok(first.every(entry=>!('readyAt' in entry)));
 const held={};
 assert.deepEqual(await f.queue.take({ahead:first,sample:held}),[]);
 assert.equal(held.hold,'no-independent-work');
});

test('warm once, rebind exact signed claims and fill again while earlier claims are outstanding',async t=>{
 const f=await fixture(t,[{},{},{},{}],{capacity:2});
 assert.equal(await f.queue.ready(),2);
 assert.deepEqual(f.verified,[1,2]);
 const first=await f.queue.take({limit:1});
 assert.deepEqual(numbers(first),[1]);
 assert.equal(await f.queue.ready(),2);
 assert.deepEqual(numbers(await f.queue.take({ahead:first})),[2,3]);
 assert.equal(f.listings(),1);
 assert.equal(f.checked.filter(c=>c===1001).length,2);
 assert.equal(f.verified.filter(n=>n===1).length,2);
 assert.equal(f.reads.filter(p=>p==='/issues/comments/1001').length,1);
});

test('hold transitive conflicts including wallet and direction while independent work can pass',async t=>{
 const f=await fixture(t,[{},{author:1},{direction:2},{wallet:3},{theorem:4},{}]);
 assert.equal(await f.queue.ready(),2);
 const first=await f.queue.take({limit:1});
 assert.deepEqual(numbers(first),[1]);
 assert.deepEqual(numbers(await f.queue.take({ahead:first})),[6]);
 assert.deepEqual(await f.queue.take({ahead:first}),[]);
 // Only after #1 is clear can #2 pass. #3 is still blocked by #2.
 assert.deepEqual(numbers(await f.queue.take({ahead:[]})),[2]);
});

test('a stale or unverifiable candidate never admits its comparable successors from that scan',async t=>{
 for(const change of [
  r=>{r.pull.head.sha='f'.repeat(40);}, r=>{r.pull.draft=true;},r=>{r.pull.user.id=900;},
  r=>{r.comment.updated_at='2026-12-02T00:00:00Z';},r=>{r.funded=false;},
  r=>{r.artifact.attestation.signature='0x'+'a'.repeat(130);},r=>{r.artifact=null;},
  (r,f)=>{f.files.set('reports/'+r.candidate.id+'.json',{juryCanary:'busy'});},
 ]){
  const f=await fixture(t,[{},{author:1},{}]);
  assert.equal(await f.queue.ready(),2);
  change(f.rows[0],f);
  assert.deepEqual(numbers(await f.queue.take()),[3]);
  assert.deepEqual(await f.queue.take(),[]);
  f.queue.stop();
 }
});

test('branch rewrites and terminal index changes invalidate warmed inputs',async t=>{
 for(const mode of ['branch','index']){
  const f=await fixture(t,[{}]);
  await f.queue.ready();
  if(mode==='branch')f.controls.head='f'.repeat(40);
  else f.files.get('index.json').entries.push({id:f.rows[0].candidate.id,contract:ledger,repository,chainId:61999,status:'credited'});
  assert.deepEqual(await f.queue.take(),[]);
 }
});

test('three signed refusals pass in one listing, then separate confirmation without jury admission',async t=>{
 const f=await fixture(t,[{reject:true},{reject:true},{reject:true},{}]);
 assert.equal(await f.queue.ready(),1);
 assert.deepEqual(numbers(await f.queue.take()),[4]);
 f.rows[1].artifact=null;
 assert.deepEqual(numbers(await f.queue.takeRejected({limit:3})),[1,3]);
 assert.deepEqual(await f.queue.takeRejected(),[]);
 assert.equal(f.listings(),1);
 assert.deepEqual(f.verified,[1,2,3,4,4,1,2,3]);
});

test('an unsigned refusal, unknown evidence or a saved report is a hard FIFO fence',async t=>{
 for(const mode of ['unsigned','missing','saved']){
  const f=await fixture(t,[{},{reject:true},{}]);
  if(mode==='unsigned')f.rows[1].artifact.rejection.error='altered';
  if(mode==='missing')f.rows[1].artifact=null;
  if(mode==='saved'){
   const {id,claim,envelope,createdAt,commentId}=f.rows[1].candidate;
   f.files.set('reports/'+id+'.json',{id,repository,pr:claim.pr,head:claim.head,base,chainId:61999,contract:ledger,
    commentId,commentCreatedAt:createdAt,claim:envelope,transactions:{}});
  }
  const result=await f.queue.take();
  assert.deepEqual(numbers(result),[1]);
  assert.deepEqual(await f.queue.takeRejected(),[]);
 }
});

test('admit the first ready entry while a slower verification warms, return unused leases in FIFO order',async t=>{
 const f=await fixture(t,[{},{},{}],{capacity:2});
 const gate=Promise.withResolvers(),waiting=Promise.withResolvers();
 f.controls.beforeFetch=n=>{if(n===2){waiting.resolve();return gate.promise;}};
 await waiting.promise;
 assert.deepEqual(await f.queue.takeRejected({wait:false}),[]);
 const first=await f.queue.take({limit:2,wait:'first'});
 assert.deepEqual(numbers(first),[1]);
 const changed=structuredClone(first);
 changed[0].claim.pr=77;
 await assert.rejects(f.queue.take({ahead:changed}),/changed/);
 f.queue.release([first[0].id]);
 assert.deepEqual(await f.queue.take({wait:false}),[]);
 gate.resolve();
 assert.deepEqual(numbers(await f.queue.take()),[1,2]);
 assert.equal(f.listings(),2);
});

test('one speculative scan, bounded visits, cancellation and reserve for outstanding work',async t=>{
 const f=await fixture(t,[{reject:true},{reject:true},{},{}],{capacity:1,lookahead:2});
 assert.equal(await f.queue.ready(),0);
 assert.deepEqual(f.verified,[1,2]);
 assert.deepEqual(await f.queue.take(),[]);
 assert.equal(f.listings(),1);
 assert.throws(()=>createPreparedJuryQueue({...f.context,capacity:33}),/bounds/);
 assert.throws(()=>createPreparedJuryQueue({...f.context,capacity:5,lookahead:3}),/bounds/);

 const control=new AbortController();
 const g=await fixture(t,[{},{}],{signal:control.signal});
 const gate=Promise.withResolvers(),waiting=Promise.withResolvers();
 g.controls.beforeFetch=()=>{waiting.resolve();return gate.promise;};
 await waiting.promise;
 const take=g.queue.take();
 await assert.rejects(g.queue.take(),/Concurrent/);
 control.abort();
 assert.deepEqual(await take,[]);
 assert.equal(await g.queue.ready(),0);
 gate.resolve();
 assert.deepEqual(await g.queue.take(),[]);
 assert.deepEqual(g.verified,[1]);

 const h=await fixture(t,[{}]);
 await h.queue.ready();
 h.controls.quota={resource:'core',remaining:1,limit:1000,reset:Math.ceil(Date.now()/1000)+60};
 assert.deepEqual(await h.queue.take(),[]);
 h.controls.quota=null;
 assert.deepEqual(numbers(await h.queue.take()),[1]);
});

test('a later scan discovers newly funded work without an external wake',async t=>{
 const f=await fixture(t,[{}],{pollMs:25});
 f.rows[0].funded=false;
 assert.equal(await f.queue.ready(),0);
 f.rows[0].funded=true;
 const started=Promise.withResolvers();
 f.controls.beforeFetch=()=>started.resolve();
 const timer=setTimeout(()=>started.reject(Error('Expected a background scan')),2000);
 try{await started.promise;}finally{clearTimeout(timer);}
 assert.equal(await f.queue.ready(),1);
 assert.deepEqual(numbers(await f.queue.take()),[1]);
});

test('a missed rejection recheck blocks following admissions until a fresh discovery pass',async t=>{
 const f=await fixture(t,[{reject:true},{},{}]);
 await f.queue.ready();
 f.rows[0].artifact=null;
 assert.deepEqual(await f.queue.takeRejected({wait:false}),[]);
 assert.deepEqual(await f.queue.take(),[]);
});

test('only an exact signed refusal can create a terminal report under the protected continuous job',async t=>{
 const f=await fixture(t,[{reject:true}]);
 const [selected]=await f.queue.takeRejected();
 const {candidate,pull:pr}=f.rows[0],{id,commentId,claim}=candidate;
 const d={...deployment,codeHash:CONTINUOUS_JURY_LEDGER_HASH};
 const loaded={...problem,deployment:d};
 const env={GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:repository,
  GITHUB_REF:'refs/heads/main',GITHUB_JOB:'canary',GITHUB_SHA:'d'.repeat(40),
  GITHUB_WORKFLOW_REF:repository+'/.github/workflows/jury-canary.yml@refs/heads/main'};
 const github={...f.context.github,pr:GitHub.prototype.pr,bindAuthor:GitHub.prototype.bindAuthor,
  branchHead:async branch=>branch==='main'?env.GITHUB_SHA:base};
 const ledgerViews={get_config:openNativeConfiguration(loaded),get_upgrade_state:{current_code_hash:d.codeHash,
  upgrader:d.upgrader,code_revision:2,upgrades_frozen:false}};
 const reader={getChainId:async()=>61999,readContract:async({functionName,transactionHashVariant})=>{
  assert.equal(transactionHashVariant,'latest-final');
  return ledgerViews[functionName];
 }};
 const pinned={jury_cutover:{enabled:true,configured:true},jury_enrolled:false,jury_assignment:{}};
 const writes=[],checks=[];
 const run=(change={},state={})=>{
  const report={id,commentId,claim:candidate.envelope,commentCreatedAt:candidate.createdAt,pr:claim.pr,
   head:claim.head,base,chainId:61999,repository,contract:ledger,status:'verifying',transactions:{}};
  return recordJuryRejection({...f.context,problem:loaded,env,selected,candidate,pr,github,reader,report,
   native:async(method,args)=>{
    assert.ok(Object.hasOwn(pinned,method));
    assert.deepEqual(args,method==='jury_cutover'?[]:[id]);
    return {...pinned,...state}[method];
   },
   getFile:async file=>({data:f.files.get(file)}),
   save:async()=>writes.push(structuredClone(report)),check:async(...args)=>checks.push(args),...change});
 };
 await assert.rejects(run({env:{...env,GITHUB_JOB:'other'}}));
 await assert.rejects(run({problem}));
 await assert.rejects(run({savedReport:{}}));
 await assert.rejects(run({selected:{...selected,commentId:2}}));
 await assert.rejects(run({getFile:async()=>({data:{entries:[{contract:ledger,repository,chainId:61999,id}]}})}));
 await assert.rejects(run({intake:{has:async()=>false}}));
 await assert.rejects(run({fetchPreverify:async()=>({ok:true})}));
 await assert.rejects(run({fetchPreverify:async()=>({ok:false,code:'DEPENDENCY_AUDIT_LIMIT',error:'Needs audit'})}));
 await assert.rejects(run({fetchPreverify:async()=>null}));
 await assert.rejects(run({github:{...github,branchHead:async()=>base}}));
 await assert.rejects(run({},{jury_enrolled:true}));
 await assert.rejects(run({},{jury_assignment:{key:id}}));
 await assert.rejects(run({},{jury_cutover:{enabled:false}}));
 const safe={env,problem:loaded,juryRejection:selected,commentId,expectPreverifyRejection:true,clients:{reader,native:async()=>{}}};
 for(const change of [{jury:{}},{retryHash:'retry'},{clients:{...safe.clients,executor:{}}},
   {clients:{...safe.clients,verifier:{}}},{expectPreverifyRejection:false},{clients:undefined}]){
  await assert.rejects(executeOpenClaim({...safe,...change}),/read-only/);
 }
 assert.deepEqual(writes,[]);
 assert.deepEqual(checks,[]);
 assert.deepEqual(await run(),{id,commentId,status:'invalid'});
 assert.equal(writes.length,1);
 assert.equal(writes[0].walletIntake.submitted,true);
 assert.equal(writes[0].invalidBeforeRegistration,true);
 assert.ok(writes[0].completedAt);
 assert.deepEqual(writes[0].transactions,{});
 assert.deepEqual(checks.map(args=>args.slice(0,2)),[['open-mathematics/evidence','failure']]);
});

test('rejection hints require no extra reads and cannot be handed off twice across refreshes',async t=>{
 const f=await fixture(t,[{reject:true},{reject:true},{}],{capacity:1,lookahead:2});
 assert.equal(await f.queue.ready(),0);
 const count=f.reads.length;
 const items=f.queue.drainRejectionHints({limit:2});
 assert.deepEqual(numbers(items),[1,2]);
 assert.equal(f.reads.length,count);
 assert.deepEqual(f.queue.drainRejectionHints({limit:2}),[]);
 assert.equal(await f.queue.ready(),1);
 assert.equal(f.listings(),1);
 const [entry]=await f.queue.take();
 f.queue.release([entry.id]);
 await f.queue.ready();
 assert.equal(f.listings(),2);
 assert.deepEqual(f.queue.drainRejectionHints({limit:2}),[]);
 assert.deepEqual(f.verified.filter(n=>n<3),[1,2]);
});

test('continuous ledger history excludes a different ID with reserved evidence at discovery and admission',async t=>{
 for(const phase of ['warm','admission']){
  const reads=[];
  let admitting=false;
  const native=async(method,args)=>{
   assert.equal(method,'jury_available');
   assert.equal(args.length,1);
   const e=JSON.parse(args[0]);
   assert.equal(e.verification,'verified');
   reads.push(e.pr);
   return e.pr!==1||(!admitting&&phase==='admission');
  };
  const reviewed={...problem,deployment:{...deployment,codeHash:CONTINUOUS_JURY_LEDGER_HASH}};
  const f=await fixture(t,[{},{author:1},{}],{problem:reviewed,clients:{native},capacity:1});
  assert.equal(await f.queue.ready(),1);
  admitting=true;
  const output=await f.queue.take({limit:1,wait:'first'});
  assert.deepEqual(numbers(output),[3]);
  assert.equal(reads.filter(n=>n===1).length,phase==='warm'?1:2);
  assert.equal(reads.filter(n=>n===3).length,2);
  assert.deepEqual(await f.queue.take({ahead:output}),[]);
 }
});

test('missing or malformed finalized availability fails closed',async t=>{
 const reviewed={...problem,deployment:{...deployment,codeHash:CONTINUOUS_JURY_LEDGER_HASH}};
 const f=await fixture(t,[{}],{problem:reviewed,clients:{native:async()=>'true'}});
 await assert.rejects(f.queue.take(),/finalized jury eligibility/);
});

test('fresh finalized comparison context replaces warmed context before admission',async t=>{
 const id='pr-90-aaaaaaaaaaaa-bbbbbbbbbbbb';
 const f=await fixture(t,[{}],{clients:{native:async(method,args)=>{
  assert.equal(method,'get');
  assert.deepEqual(args,[id]);
  return {status:'credited',evidence:{id,github_author_id:1,evidence_kind:'formal'}};
 }}});
 assert.equal(await f.queue.ready(),1);
 f.files.get('index.json').entries.push({id,contract:ledger,repository,chainId:61999,status:'credited'});
 const [entry]=await f.queue.take();
 assert.deepEqual(JSON.parse(entry.evidenceJSON).related_contributions,[id]);
});
