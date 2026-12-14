import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {eligibleOpenClaim} from '../github/open-select.mjs';
import {juryLedgerDeployment,JURY_LEDGER_HASH,reviewedLedgerBytes,sha256} from '../src/open-research.mjs';
import {canaryDeployment,canaryJob,fundedChallengeRetry,juryPrefix,inspectRoster} from '../github/jury-canary.mjs';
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
