import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {abi} from 'genlayer-js';
import {privateKeyToAccount} from 'viem/accounts';
import {canonical,digest,message} from '../src/security.mjs';
import {openNativeConfiguration,sha256,stableJSON} from '../src/open-research.mjs';
import {intakeConfig,walletIntake} from '../src/wallet-intake.mjs';
import {STUDIO_CLIENT_ENDPOINT} from '../github/runtime.mjs';
import {selectAndDiagnoseOpenClaim,diagnoseSkippedClaimComment,readOpenClaimComment} from '../github/open-select.mjs';
import {resolvePreverifyCandidate} from '../github/open-preverify.mjs';
import {prepareWalletWork} from '../github/open-worker.mjs';
import {requireOpenNative} from '../github/open-verify.mjs';
import {withStudioBatchPacing} from '../github/batch-studio-client.mjs';
import {clientFor} from '../github/runtime.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const commit=x=>x.repeat(40);
const hash=x=>x.repeat(64);
const address=x=>'0x'+commit(x);
const json=value=>JSON.stringify(value,null,2)+'\n';
const contributor=privateKeyToAccount('0x'+'29'.repeat(32));
const deployer=privateKeyToAccount('0x'+'41'.repeat(32));
const AUTHOR=17,PR=12,COMMENT=401,CREATED='2026-12-08T10:00:00Z';

async function intakeProblemFixture(t,{contract=address('8'),deploymentTx='0x'+hash('5')}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wallet-intake-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.mkdirSync(path.join(dir,'.open-math'),{recursive:true});
 const policy={
  version:6,problem:'verified-ethereum',repository:'Owner/problem',branch:'research',
  objective:'Verify Ethereum protocol components with bounded formal proofs.',
  toolchain:'lean4:4.36.0',allowed_axioms:['propext','Quot.sound'],admission:'open',
  notes:'Research notes carry no kernel proof status.',
 };
 const policyHash=digest(json(policy));
 const deployment={
  protocolVersion:6,problem:policy.problem,repository:policy.repository,branch:policy.branch,
  chainId:61999,contract:address('9'),origin:'https://example.test',verifier:address('3'),executor:address('2'),
  upgrader:address('4'),codeHash:hash('c'),windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[],policyHash,
 };
 const problem={
  root:dir,policy,policyHash,deployment,
  descriptor:{id:policy.problem,repository:policy.repository,branch:'research',configBranch:'main',protocol:{commit:commit('1')}},
 };
 const config=intakeConfig(problem);
 const codeHash=sha256(fs.readFileSync(path.join(ROOT,'contracts/wallet_intake.py')));
 fs.writeFileSync(path.join(dir,'.open-math/wallet-intake.json'),json({
  chainId:61999,contract,deployer:deployer.address,deploymentTx,codeHash,config,
 }));
 const claim={
  version:4,domain:deployment.origin,chainId:61999,problem:policy.problem,repository:policy.repository,
  pr:PR,head:commit('7'),base:commit('6'),branch:policy.branch,contract:deployment.contract,policy:policyHash,
  submission_path:'research/submissions/intake-fixture.json',submission_hash:hash('a'),wallet:contributor.address,
  nonce:'9'.repeat(32),expires:Date.parse(CREATED)+300_000,protocol_commit:commit('1'),
 };
 const envelope={claim,signature:await contributor.signMessage({message:message(claim)})};
 const comment={
  id:COMMENT,user:{id:AUTHOR},created_at:CREATED,updated_at:CREATED,
  issue_url:`https://api.github.com/repos/${claim.repository}/issues/${PR}`,
  body:[`Open-Mathematics-Claim: ${digest(claim)}`,'```json',json(envelope).trimEnd(),'```'].join('\n'),
 };
 const candidate=await readOpenClaimComment({comment,problem,commentId:COMMENT});
 const pr={
  number:PR,state:'open',draft:false,merged:false,mergeable:true,
  user:{id:AUTHOR},head:{sha:claim.head},base:{ref:'research',sha:claim.base,repo:{full_name:claim.repository}},
 };
 const deploySource=fs.readFileSync(path.join(ROOT,'contracts/wallet_intake.py'));
 const deployReceipt={
  hash:deploymentTx,from_address:deployer.address,to_address:contract,
  statusName:'FINALIZED',result:6,result_name:'MAJORITY_AGREE',leader_only:false,
  data:{
   contract_address:contract,
   contract_code:deploySource.toString('base64'),
   calldata:{raw:[...abi.calldata.encode({args:[JSON.stringify(config)]})]},
  },
  consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}]},
 };
 return {problem,claim,comment,candidate,pr,config,contract,deploymentTx,deployReceipt};
}

test('walletIntake verifies at most once per process/client and never caches failed verification',async t=>{
 const f=await intakeProblemFixture(t);
 const f2=await intakeProblemFixture(t,{contract:address('b'),deploymentTx:'0x'+hash('4')});
 const counts={chain:0,tx:0,config:0,has:0};
 let failNext=true;
 let badConfig=false;

 const client={
  async getChainId(){
   counts.chain++;
   if(failNext)throw Error('temporary rpc outage');
   return 61999;
  },
  async getTransaction({hash:txHash}){
   counts.tx++;
   return txHash===f2.deploymentTx?{...f.deployReceipt,hash:f2.deploymentTx,to_address:f2.contract,data:{...f.deployReceipt.data,contract_address:f2.contract}}:f.deployReceipt;
  },
  async readContract({address:target,functionName}){
   if(functionName==='get_config'){
    counts.config++;
    if(badConfig)return {...f.config,ledger:address('0')};
    return f.config;
   }
   assert.equal(functionName,'has_request');
   counts.has++;
   return target.toLowerCase()===f.contract.toLowerCase();
  },
 };

 // Failed verify (transient getChainId error) must NOT be cached.
 const intake1=walletIntake(f.problem,client);
 await assert.rejects(intake1.has(f.candidate),/temporary rpc outage/);
 assert.deepEqual(counts,{chain:1,tx:0,config:0,has:0});

 // Mismatched config must NOT be cached as verified either.
 failNext=false;
 badConfig=true;
 await assert.rejects(intake1.has(f.candidate),/configuration mismatch/);
 assert.deepEqual(counts,{chain:2,tx:1,config:1,has:0});

 // Once verify succeeds, concurrent and subsequent calls across new walletIntake instances reuse cached verification.
 badConfig=false;
 const intake2=walletIntake(f.problem,client);
 assert.deepEqual(await Promise.all([intake1.has(f.candidate),intake2.has(f.candidate)]),[true,true]);
 assert.deepEqual(counts,{chain:3,tx:2,config:2,has:2});
 assert.equal(await intake2.has(f.candidate),true);
 assert.deepEqual(counts,{chain:3,tx:2,config:2,has:3});

 // A distinct intake contract address verifies independently instead of reusing another contract's verification.
 const otherIntake=walletIntake(f2.problem,client);
 assert.equal(await otherIntake.has(f2.candidate),false);
 assert.deepEqual(counts,{chain:4,tx:3,config:3,has:4});

 // Two separate clientFor-tagged clients sharing the same endpoint share verification across the process.
 const sharedA=Object.assign(Object.create(client),{[STUDIO_CLIENT_ENDPOINT]:'https://studio.genlayer.com/api/shared'});
 const sharedB=Object.assign(Object.create(client),{[STUDIO_CLIENT_ENDPOINT]:'https://studio.genlayer.com/api/shared'});
 counts.chain=counts.tx=counts.config=counts.has=0;
 assert.equal(await walletIntake(f.problem,sharedA).has(f.candidate),true);
 assert.equal(await walletIntake(f.problem,sharedB).has(f.candidate),true);
 assert.deepEqual(counts,{chain:1,tx:1,config:1,has:2});
});

test('selectAndDiagnoseOpenClaim avoids duplicate intake.has in diagnoseSkippedClaimComment while preserving 80s poll and standalone diagnostic checks',async t=>{
 const f=await intakeProblemFixture(t);
 const posted=[];
 const github={
  repository:f.claim.repository,
  branchHead:async()=>f.claim.base,
  pr:async()=>f.pr,
  request:async(url,opts)=>{
   if(url===`/issues/comments/${COMMENT}`)return f.comment;
   if(url===`/issues/${PR}/comments?per_page=100`)return posted;
   if(url===`/issues/${PR}/comments`&&opts?.method==='POST'){posted.push(opts.body.body);return {id:999};}
   throw Error('Unexpected GitHub call: '+url);
  },
 };
 const waits=[];
 let hasCalls=0;
 const intake={
  contract:f.contract,
  async has(){hasCalls++;return false;},
  async canRetry(){return false;},
 };
 const selected=await selectAndDiagnoseOpenClaim({
  github,problem:f.problem,eventName:'issue_comment',
  event:{action:'created',issue:{pull_request:{},number:PR},comment:{id:COMMENT,body:f.comment.body}},
  readEvidence:async()=>null,intake,wait:async ms=>{waits.push(ms);},
 });
 assert.equal(selected,null);
 assert.deepEqual(waits,[20000,20000,20000,20000]);
 assert.equal(hasCalls,5,'5 calls during selectOpenClaim poll (1 + 4 retries), 0 duplicate call in diagnoseSkippedClaimComment');
 assert.equal(posted.length,1);
 assert.match(posted[0],/Awaiting Studio Wallet Submission/);

 // Direct standalone call to diagnoseSkippedClaimComment still checks intake.has once.
 posted.length=0;
 let standaloneCalls=0;
 await diagnoseSkippedClaimComment({
  github,problem:f.problem,eventName:'issue_comment',
  event:{action:'created',issue:{pull_request:{},number:PR},comment:f.comment},
  readEvidence:async()=>null,
  intake:{contract:f.contract,async has(){standaloneCalls++;return false;}},
 });
 assert.equal(standaloneCalls,1);
 assert.equal(posted.length,1);
});

test('open-preverify preserves the >=40s funding wait window while verifying intake at most once across polls',async t=>{
 const f=await intakeProblemFixture(t);
 const github={
  repository:f.claim.repository,
  pr:async()=>f.pr,
  request:async url=>{
   if(url===`/issues/comments/${COMMENT}`)return f.comment;
   if(url.startsWith('/actions/artifacts'))return {artifacts:[]};
   throw Error('Unexpected GitHub call: '+url);
  },
 };
 const counts={chain:0,tx:0,config:0,has:0};
 const client={
  async getChainId(){counts.chain++;return 61999;},
  async getTransaction(){counts.tx++;return f.deployReceipt;},
  async readContract({functionName}){
   if(functionName==='get_config'){counts.config++;return f.config;}
   counts.has++;
   // Contributor funds via pnp submit ~40s after commenting (detected on 3rd check after 2 x 20s waits).
   return counts.has>=3;
  },
 };
 const waits=[];
 const result=await resolvePreverifyCandidate({
  github,problem:f.problem,env:{},eventName:'issue_comment',
  event:{action:'created',issue:{pull_request:{},number:PR},comment:{id:COMMENT,body:f.comment.body}},
  readEvidence:async()=>null,
  intake:walletIntake(f.problem,client),
  wait:async ms=>{waits.push(ms);},
 });
 assert.equal(result?.candidate?.commentId,COMMENT);
 assert.equal(result?.authorId,AUTHOR);
 assert.deepEqual(waits,[20000,20000]);
 assert.deepEqual(counts,{chain:1,tx:1,config:1,has:3});
});

test('prepareWalletWork + requireOpenNative via paced clientFor() share cached getChainId() and walletIntake.verify()',async t=>{
 const f=await intakeProblemFixture(t);
 const ledgerConfig=openNativeConfiguration(f.problem);
 const upgradeState={upgrader:f.problem.deployment.upgrader,current_code_hash:f.problem.deployment.codeHash,code_revision:1,upgrades_frozen:false};
 const calls={chain:0,tx:0,intakeConfig:0,ledgerConfig:0,has:0};
 const fetchCalls=[];
 t.mock.method(globalThis,'fetch',async(url,{body})=>{
  const {method,id}=JSON.parse(body);
  fetchCalls.push(method);
  if(method==='eth_chainId'){
   calls.chain++;
   return new Response(JSON.stringify({id,jsonrpc:'2.0',result:'0xf22f'}));
  }
  throw Error('unexpected fetch '+method);
 });

 const baseClient=clientFor();
 baseClient.getTransaction=async()=>{calls.tx++;return f.deployReceipt;};
 baseClient.readContract=async({address:target,functionName})=>{
  if(target.toLowerCase()===f.contract.toLowerCase()){
   if(functionName==='get_config'){calls.intakeConfig++;return f.config;}
   if(functionName==='has_request'){calls.has++;return true;}
  }
  if(target.toLowerCase()===f.problem.deployment.contract.toLowerCase()){
   if(functionName==='get_config'){calls.ledgerConfig++;return ledgerConfig;}
   if(functionName==='get_upgrade_state')return upgradeState;
  }
  throw Error(`unexpected readContract ${target} ${functionName}`);
 };
 baseClient.request=async()=>{throw Error('unexpected raw request');};

 const paced=withStudioBatchPacing(baseClient,{intervalMs:100,wait:async()=>{}});
 const report={transactions:{}};
 await prepareWalletWork({
  intake:walletIntake(f.problem,paced),
  candidate:f.candidate,
  report,
  newReport:true,
  save:async()=>{},
  verifyLedger:()=>requireOpenNative(f.problem,paced),
 });
 // A second run in the same process (e.g. open-batch-drain calling executeOpenClaim) skips verify() and eth_chainId.
 await prepareWalletWork({
  intake:walletIntake(f.problem,paced),
  candidate:f.candidate,
  report:{transactions:{}},
  newReport:true,
  save:async()=>{},
  verifyLedger:()=>requireOpenNative(f.problem,paced),
 });
 assert.deepEqual(calls,{chain:1,tx:1,intakeConfig:1,ledgerConfig:2,has:2});
 assert.deepEqual(fetchCalls,['eth_chainId']);
});

test('open-select and open-preverify --prepare wrap Studio reads with withStudioBatchPacing',()=>{
 const selectSrc=fs.readFileSync(path.join(ROOT,'github/open-select.mjs'),'utf8');
 const preverifySrc=fs.readFileSync(path.join(ROOT,'github/open-preverify.mjs'),'utf8');
 assert.match(selectSrc,/const reader=withStudioBatchPacing\(clientFor\(\)\);[\s\S]*walletIntake\(problem,reader\)/);
 assert.match(preverifySrc,/const reader=withStudioBatchPacing\(clientFor\(\)\);[\s\S]*walletIntake\(problem,reader\)/);
});
