import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {eligibleOpenClaim} from '../github/open-select.mjs';
import {juryLedgerDeployment,JURY_LEDGER_HASH,FAST_JURY_LEDGER_HASH,reviewedLedgerBytes,sha256} from '../src/open-research.mjs';
import {fixture,entries} from './jury-store-fixture.mjs';
import {canaryDeployment,canaryJob,confirmEvidenceCheck,disarmReport,fundedChallengeRetry,juryPrefix,inspectRoster} from '../github/jury-canary.mjs';
import {gitBlobSha,serializeEvidenceFile} from '../github/evidence-file.mjs';
import {candidate,ledger as testLedger,pool,juries} from './jury-stream-fixture.mjs';

const repository='MuncleUscles/verified-ethereum',ledger='0x10092e065ea4cdbc29be45fc832e987b12192899';
const policy=digest('canary'),protocolSha='d'.repeat(40);
const deployment={contract:ledger,branch:'research',protocolVersion:6,chainId:61999,codeHash:JURY_LEDGER_HASH,
 repository,protocolCommit:protocolSha,policyHash:policy,verifier:'0x'+'3'.repeat(40),
 executor:'0x'+'4'.repeat(40),upgrader:'0x'+'9'.repeat(40)};
const problem={deployment,policyHash:policy,descriptor:{protocol:{commit:protocolSha}}};
const manifest={version:1,maxClaims:4,ledger,juries,pool,policy,protocolSha};
const config=canaryDeployment(problem,manifest);
const first={GITHUB_REPOSITORY:repository,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
 GITHUB_ACTIONS:'true',GITHUB_JOB:'canary',GITHUB_SHA:protocolSha,
 GITHUB_WORKFLOW_REF:repository+'/.github/workflows/jury-canary.yml@refs/heads/main'};

test('rebuilds the exact compatible source and rejects unknown pins or another track',()=>{
 assert.equal(sha256(reviewedLedgerBytes(deployment,process.cwd())),JURY_LEDGER_HASH);
 for(const key of ['chainId','repository','protocolVersion','codeHash'])
  assert.equal(juryLedgerDeployment({...deployment,[key]:'bad'}),false);
 for(const override of [{ledger:testLedger},{maxClaims:5},{policy:digest('another')},{protocolSha:'3'.repeat(40)},
  {juries:[pool,...juries.slice(1)]},{juries:[...juries,juries[0]]},{ids:['choose-me']}]){
  assert.throws(()=>canaryDeployment(problem,{...manifest,...override}));
 }
});

test('only the dedicated protected dispatch qualifies, even without any event inputs',()=>{
 assert.equal(canaryJob(first),true);
 for(const key of [...Object.keys(first),'REVIEW_RETRY_HASH','CLAIM_COMMENT_ID'])
  assert.equal(canaryJob({...first,[key]:'bad'}),false);
 assert.equal(eligibleOpenClaim({candidate:{id:'a'},report:{juryCanary:'saved'},explicit:true}),false);
});

test('roster reads include source checks on every jury and single-ledger membership',async()=>{
 const code=async a=>a===ledger?JURY_LEDGER_HASH:a===pool?'3988f9be78192776aa7ad4456af3157d471af7d819dfdbf84b52f47148bc3333':
 '1b526797df7dd95e09e11bd782ce5b65cbdcd5a17b59821c6d35de12dc672ae4';
 const state={configured:true,enabled:false,pending:'3'};
 const values={members:[ledger],jury_config:{pool,juries},get_executor:config.executor,
  binding:{ledger,executor:config.executor},jury_cutover:state};
 const run=(changed,read=code)=>inspectRoster({config,ledgerHash:JURY_LEDGER_HASH,
  view:async(a,method)=>({...values,...changed})[method],code:read});
 assert.deepEqual(await run(),state);
 for(const a of [pool,ledger,...juries])await assert.rejects(run({},target=>a===target?'':code(target)));
 for(const alternate of [{members:[ledger,testLedger]},{binding:null},{jury_config:{juries:[...juries].reverse(),pool}},
  {jury_cutover:{...state,pending:5}}])await assert.rejects(run(alternate));
});

test('take a bounded independent FIFO prefix, stop at the first uncertain or related input',async()=>{
 const run=async(change={})=>{
  const rows=[...'abcde'].map((id,i)=>candidate(id,{research_direction:'research '+id,claim_comment_id:i+1,
   ...(i===1?change:{})}));
  const queue=rows.map(({id,claim},i)=>({id,claim,commentId:i+1}));
  return juryPrefix({config:{ledger:testLedger,pool},next:excluded=>queue.find(c=>!excluded.has(c.commentId)),
   prepare:async c=>rows[c.commentId-1]});
 };
 assert.deepEqual((await run()).map(c=>c.id),[...'abcd']);
 for(const change of [{research_direction:'research a'},{github_author_id:97},{proposition_hash:digest('prop a')},
  {dependencies:['a']},{statement_hash:digest('statement a')},{artifact_hash:digest('artifact a')}]){
  assert.deepEqual((await run(change)).map(c=>c.id),['a']);
 }
});

test('an appeal retry requires a matching wallet request and native undetermined receipt',async()=>{
 const entry=candidate('a',{claim_comment_id:77}),hash='0x'+digest('challenge');
 const args={entry,ledger,view:async()=>({status:'challenged',round:'1',adjudication_started_round:'1',adjudication_finished_round:0}),
  readReport:async()=>({transactions:{'adjudicate-r1':{hash}}}),
  intake:{has:async(c,h)=>c.commentId===77&&h===hash,canRetry:async(c,h,r)=>h===hash&&r===1}};
 assert.equal(await fundedChallengeRetry(args),hash);
 for(const key of ['has','canRetry'])assert.equal(await fundedChallengeRetry({...args,intake:{...args.intake,[key]:async()=>false}}),undefined);
 assert.equal(await fundedChallengeRetry({...args,view:async()=>({status:'submitted',round:0})}),undefined);
});

test('fast mode requires the exact pinned single-track ledger and explicit null pool',()=>{
 const d={...deployment,codeHash:FAST_JURY_LEDGER_HASH};
 assert.equal(sha256(reviewedLedgerBytes(d,process.cwd())),d.codeHash);
 assert.equal(canaryDeployment({...problem,deployment:d},{...manifest,pool:null}).pool,null);
 assert.throws(()=>canaryDeployment({...problem,deployment:d},manifest));
 assert.throws(()=>canaryDeployment(problem,{...manifest,pool:null}));
});

test('one atomic ledger call, four independent jury votes, one import and a read-only replay',async()=>{
 const f=fixture(),claims=entries('abcd');
 f.h.hooks.atomic=true;
 const store=await f.open({pool:null});
 await store.prepare({claims});
 const run=async()=>f.run(await f.open({pool:null}),{pool:null});
 const results=await run();
 assert.ok(results.drained);
 assert.deepEqual(f.h.calls.map(c=>c.method),['register_and_assign',...Array(4).fill('judge'),'accept_batch']);
 const events=await (await f.open({pool:null})).pending();
 assert.equal(events.length,4);
 for(const {event} of events){
  assert.deepEqual(event.registration.args[0],claims.map(c=>c.evidenceJSON));
  assert.equal(event.review.route.jury,juries[event.index]);
  assert.ok(!Object.hasOwn(event.review.route,'pool'));
 }
 const writes=f.writes.length;
 assert.deepEqual(await run(),results);
 assert.equal(f.h.calls.length,6);
 assert.equal(f.writes.length,writes);
});

test('a missing atomic receipt replays the original group without sending it twice',async()=>{
 const f=fixture(),claims=entries('ab');
 f.h.hooks.atomic=true;
 const store=await f.open({pool:null});
 await store.prepare({claims});
 f.h.hooks.lost=tx=>tx.method==='register_and_assign';
 await assert.rejects(f.run(store,{pool:null}),/lost/);
 f.h.hooks.lost=null;
 assert.ok((await f.run(await f.open({pool:null}),{pool:null})).drained);
 assert.deepEqual(f.h.calls.map(t=>t.method),['register_and_assign','judge','judge','accept_batch']);
});

test('original signed evidence must still be the current successful check from the verifier',async()=>{
 const head=protocolSha,appId=11,evidence={verified:true},externalId=digest(evidence);
 const report={attestation:{evidence},evidenceCheck:{id:123,head,conclusion:'success',externalId}};
 const latest={id:123,head_sha:head,name:'open-mathematics/evidence',app:{id:appId},status:'completed',
  conclusion:'success',external_id:externalId};
 const run=checks=>confirmEvidenceCheck({head,appId,report,github:{checks:async()=>checks}});
 await run([latest]);
 for(const change of [{app:{id:12}},{head_sha:'a'.repeat(40)},{status:'pending'},{conclusion:'failure'},
  {external_id:digest('other')}]){
  await assert.rejects(run([{...latest,...change}]),/verifier check changed/);
 }
 await assert.rejects(run([latest,{...latest,id:124}]),/verifier check changed/);
});

test('releasing an unstarted report preserves all other data and requires the original Git blob',async()=>{
 const [entry]=entries('a'),file='reports/a.json',pin=digest(entry);
 const report={id:'a',status:'verifying',evidenceJSON:entry.evidenceJSON,transactions:{},juryCanary:pin};
 const writes=[];
 const run=patch=>{
  const bytes=serializeEvidenceFile(file,{...report,...patch}),sha=gitBlobSha(bytes);
  return disarmReport({entry,pin,github:{request:async(path,options)=>{
   if(!options.body)return {sha,path:file,type:'file',content:bytes.toString('base64'),size:bytes.length,encoding:'base64'};
   assert.equal(options.body.sha,sha);
   const data=Buffer.from(options.body.content,'base64');
   writes.push(JSON.parse(data));
   return {content:{sha:gitBlobSha(data),path:file}};
  }}});
 };
 for(const patch of [{transactions:{register:{}}},{juryCanary:'bad'},{record:{}},{completedAt:'now'},
  {status:'credited'},{juryRegistration:{}}])await assert.rejects(run(patch),/Cannot disarm/);
 await run({});
 const {juryCanary,...rest}=report;
 assert.deepEqual(writes,[rest]);
});

test('even a lost registration receipt permanently prevents retirement',async()=>{
 const f=fixture(),claims=entries('ab'),store=await f.open({pool:null});
 f.h.hooks.atomic=true;
 await store.prepare({claims});
 f.h.hooks.lost=tx=>tx.method==='register_and_assign';
 await assert.rejects(f.run(store,{pool:null}),/lost/);
 await assert.rejects((await f.open({pool:null})).retireUnsent(claims),/registration intent/);
});

async function beforeIntent(method){
 const f=fixture(),claims=entries('ab'),store=await f.open({pool:null});
 f.h.hooks.atomic=true;
 await store.prepare({claims});
 const {clients,view}=f.h.options;
 const actor=clients[method==='register_and_assign'?'verifier':'executor'];
 const original=actor.writeContractWithIntent;
 let stopped=false,admissions=0;
 actor.writeContractWithIntent=async(req,sign)=>{
  if(!stopped&&req.functionName===method){
   stopped=true;
   throw Error('interrupted before signing');
  }
  return original(req,sign);
 };
 const run=async extra=>f.run(await f.open({pool:null}),{pool:null,beforeRegistration:async()=>{admissions++;},
  view:async(address,name,...args)=>name==='jury_enrolled'&&!f.h.rows.has(args[0])?false:view(address,name,...args),...extra});
 if(method==='judge')assert.equal((await run()).drained,false);
 else await assert.rejects(run(),/interrupted before signing/);
 assert.ok(stopped);
 return {run,f,admissions:()=>admissions};
}

for(const method of ['register_and_assign','judge','accept_batch']){
 test('an unsigned '+method+' plan recovers exactly once after a crash',async()=>{
  const {run,f,admissions}=await beforeIntent(method);
  assert.ok((await run()).drained);
  assert.ok((await run()).drained);
  assert.equal(admissions(),method==='register_and_assign'?2:1);
  assert.equal(f.h.calls.filter(c=>c.method==='register_and_assign').length,1);
  assert.deepEqual(f.h.calls.filter(c=>c.method==='judge').map(c=>c.args[0]).sort(),['a','b']);
  const imported=f.h.calls.filter(c=>c.method==='accept_batch').flatMap(c=>c.args[0]);
  assert.deepEqual(imported.sort(),['a','b']);
 });
}

test('a saved registration step is insufficient to admit a changed claim',async()=>{
 const {run,f}=await beforeIntent('register_and_assign');
 await assert.rejects(run({beforeRegistration:async()=>{throw Error('replaced claim');}}),/replaced claim/);
 assert.equal(f.h.calls.length,0);
});

test('an advanced assignment cannot be freshly imported on an unsigned replay',async()=>{
 const {run,f}=await beforeIntent('accept_batch');
 f.h.rows.get('a').assignment.status='consumed';
 await assert.rejects(run(),/advanced before unsigned/);
 assert.equal(f.h.calls.filter(c=>c.method==='accept_batch').length,0);
});

test('one fresh combined ledger read per atomic claim at admission and after import',async()=>{
 const f=fixture(),claims=entries('abcd'),store=await f.open({pool:null});
 f.h.hooks.atomic=true;
 await store.prepare({claims});
 const views=[];
 const view=(address,method,...args)=>{
  views.push(method);
  return f.h.options.view(address,method,...args);
 };
 assert.ok((await f.run(store,{pool:null,view})).drained);
 assert.equal(views.filter(m=>m==='jury_settlement').length,8);
 assert.equal(views.filter(m=>['get','jury_enrolled'].includes(m)).length,0);
 assert.equal(views.length,26);
});

test('an atomic snapshot missing its enrollment or changing the roster cannot start votes',async()=>{
 for(const change of [s=>delete s.jury_enrolled,s=>s.jury_enrolled=false,s=>s.jury_config.juries.reverse(),
  s=>s.get.digest='wrong',s=>delete s.jury_assignment]){
  const f=fixture(),claims=entries('ab'),store=await f.open({pool:null});
  f.h.hooks.atomic=true;
  await store.prepare({claims});
  const view=async(address,method,...args)=>{
   const s=await f.h.options.view(address,method,...args);
   if(method==='jury_settlement')change(s);
   return s;
  };
  await assert.rejects(f.run(store,{pool:null,view}));
  assert.deepEqual(f.h.calls.map(c=>c.method),['register_and_assign']);
 }
});
