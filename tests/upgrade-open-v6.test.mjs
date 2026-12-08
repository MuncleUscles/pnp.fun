// scripts/upgrade-open-v6.mjs: plan, append-only ratchet prefix and resumable orchestration, all offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {openNativeConfiguration,sha256} from '../src/open-research.mjs';
import {executeUpgrade,openJournal,ratchetAdditions,run,upgradePlan,upgradeStages,USAGE} from '../scripts/upgrade-open-v6.mjs';
import {ROOT,hash,address,KECCAK,EVM,OLD_POLICY_HASH,CODE_HASH,movedProblem,tempDir,v8Policy,writeProblem} from './fixtures/open-v6-moved.mjs';
import {loadOpenProblem} from '../src/open-research.mjs';

const CODE=fs.readFileSync(path.join(ROOT,'contracts/research_v6.py'),'utf8');
const strings=r=>({...r,baseline_value:String(r.baseline_value),min_step_delta:String(r.min_step_delta),hard_bound:String(r.hard_bound)});

function liveLedger(old,{codeHash=hash('9'),revision='1',frozen=false}={}){
 const constructor=openNativeConfiguration(old);
 return {config:{...constructor,window:'300',minimum_account_age_days:'30',ratchets:constructor.ratchets.map(strings)},
  state:{upgrader:address('C'),upgrades_frozen:frozen,code_revision:revision,current_code_hash:codeHash}};
}

test('ratchetAdditions returns the appended tail of an exact unchanged prefix',()=>{
 assert.deepEqual(ratchetAdditions([],[KECCAK,EVM]),[KECCAK,EVM]);
 assert.deepEqual(ratchetAdditions([strings(KECCAK)],[KECCAK,EVM]),[EVM]);
 assert.deepEqual(ratchetAdditions([KECCAK,EVM],[KECCAK,EVM]),[]);
 assert.throws(()=>ratchetAdditions([EVM],[KECCAK,EVM]),/append-only/);
 assert.throws(()=>ratchetAdditions([{...KECCAK,hard_bound:1664}],[KECCAK,EVM]),/append-only/);
 assert.throws(()=>ratchetAdditions([KECCAK,EVM],[KECCAK]),/lists only 1/);
 assert.throws(()=>ratchetAdditions([{...KECCAK,extra:1}],[KECCAK]),/exact ratchet fields/);
});

test('upgradePlan: upgrade code then enroll the appended ratchets under the new policy',t=>{
 const {old,problem}=movedProblem(t),{config,state}=liveLedger(old);
 const plan=upgradePlan({problem,codeHash:CODE_HASH,config,state});
 const stages=upgradeStages(CODE_HASH,problem.policyHash);
 assert.equal(plan.upgradeCode,true);
 assert.equal(plan.enroll,true);
 assert.equal(plan.livePolicy,OLD_POLICY_HASH);
 assert.equal(plan.policy,problem.policyHash);
 assert.deepEqual(plan.liveRatchets,['keccak24']);
 assert.deepEqual(plan.addedRatchets,[EVM]);
 assert.deepEqual(plan.steps.map(step=>[step.stage,step.method]),[[stages.upgrade,'upgrade_code'],[stages.enroll,'enroll_ratchets']]);
 // Already upgraded: only the enrollment remains.
 const upgraded=upgradePlan({problem,codeHash:CODE_HASH,config,state:{...state,code_revision:'2',current_code_hash:CODE_HASH}});
 assert.deepEqual(upgraded.steps.map(step=>step.method),['enroll_ratchets']);
 // Already enrolled: nothing to send.
 const done=upgradePlan({problem,codeHash:CODE_HASH,config:{...config,policy:problem.policyHash,ratchets:[KECCAK,EVM].map(strings)},state:{...state,current_code_hash:CODE_HASH}});
 assert.deepEqual(done.steps,[]);
});

test('upgradePlan refuses unsafe or incoherent states',t=>{
 const {old,problem}=movedProblem(t),{config,state}=liveLedger(old);
 const plan=overrides=>()=>upgradePlan({problem,codeHash:CODE_HASH,config,state,...overrides});
 assert.throws(plan({state:{...state,upgrades_frozen:true}}),/permanently frozen/);
 assert.throws(plan({state:{...state,upgrader:address('d')}}),/upgrader differs/);
 assert.throws(plan({codeHash:hash('a')}),/does not name the reviewed/);
 // Policy differs with no added ratchets.
 assert.throws(plan({config:{...config,ratchets:[KECCAK,EVM]}}),/no ratchets are added/);
 // Ratchets added with an unchanged policy.
 assert.throws(plan({config:{...config,policy:problem.policyHash}}),/without a new policy hash/);
 // The live policy must be a reviewed prior policy so its records keep validating.
 const unlisted={...problem,deployment:{...problem.deployment,priorPolicyHashes:undefined}};
 assert.throws(()=>upgradePlan({problem:unlisted,codeHash:CODE_HASH,config,state}),/not listed in deployment.priorPolicyHashes/);
 // An altered live prefix or any other constructor drift.
 assert.throws(plan({config:{...config,ratchets:[{...KECCAK,min_step_delta:65}]}}),/append-only/);
 assert.throws(plan({config:{...config,verifier:address('7')}}),/mismatch/);
 assert.throws(plan({config:{...config,objective:'A different objective for this ledger entirely.'}}),/mismatch/);
 assert.throws(plan({config:{...config,initial_code_hash:hash('6')}}),/mismatch/);
 assert.throws(()=>upgradePlan({problem:{...problem,deployment:{...problem.deployment,protocolVersion:5}},codeHash:CODE_HASH,config,state}),/protocolVersion 6/);
});

function mockLedger(old,problem,options){
 const ledger=liveLedger(old,options),sent=[];
 const view=async method=>structuredClone(method==='get_config'?ledger.config:method==='get_upgrade_state'?ledger.state:assert.fail(method));
 const tx=async(stage,method,args)=>{
  sent.push([stage,method]);
  if(method==='upgrade_code'){
   assert.ok(Buffer.isBuffer(args[0]));assert.equal(sha256(args[0]),args[1]);
   ledger.state={...ledger.state,code_revision:String(Number(ledger.state.code_revision)+1),current_code_hash:args[1]};
  }else if(method==='enroll_ratchets'){
   assert.equal(ledger.state.current_code_hash,CODE_HASH,'enrollment runs on the upgraded code');
   const added=JSON.parse(args[1]);
   ledger.config={...ledger.config,policy:args[0],ratchets:[...ledger.config.ratchets,...added]};
  }else assert.fail(method);
  return {hash:'0x'+'ab'.repeat(32)};
 };
 return {ledger,sent,view,tx};
}

test('executeUpgrade sends upgrade_code then enroll_ratchets once, then runs the full native check',async t=>{
 const {old,problem}=movedProblem(t),{ledger,sent,view,tx}=mockLedger(old,problem);
 const stages=upgradeStages(CODE_HASH,problem.policyHash);
 let verified=0;
 const result=await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,verify:async()=>{verified++;return ledger.config;}});
 assert.deepEqual(sent,[[stages.upgrade,'upgrade_code'],[stages.enroll,'enroll_ratchets']]);
 assert.equal(verified,1);
 assert.equal(result.policy,problem.policyHash);
 assert.deepEqual(result.ratchets.map(r=>r.id),['keccak24','whir-pcs-fold-evm']);
 // A re-run after completion sends nothing and only verifies.
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,verify:async()=>ledger.config});
 assert.equal(sent.length,2);
});

test('executeUpgrade resumes after a crash between steps without resending upgrade_code',async t=>{
 const {old,problem}=movedProblem(t),{sent,view,tx}=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,verify:async()=>({})});
 assert.deepEqual(sent.map(([,method])=>method),['enroll_ratchets']);
});

test('executeUpgrade stops if a finalized step did not take effect or the code bytes differ',async t=>{
 const {old,problem}=movedProblem(t);
 const {view}=mockLedger(old,problem);
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx:async()=>({}),verify:async()=>assert.fail('verified')}),/live code hash still differs/);
 await assert.rejects(executeUpgrade({problem,code:CODE+'\n',codeHash:CODE_HASH,view,tx:async()=>assert.fail('sent'),verify:async()=>assert.fail('verified')}),/do not match the reviewed code hash/);
 const upgraded=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view:upgraded.view,tx:async()=>({}),verify:async()=>assert.fail('verified')}),/live policy or ratchets still differ/);
});

test('openJournal binds the journal to one upgrade intent and signer',t=>{
 const dir=tempDir(t),file=path.join(dir,'journal.json');
 const identity={version:1,action:'upgrade-open-v6',chainId:61999,contract:address('1'),problem:'keccak-proving',expectedCodeHash:CODE_HASH,policy:hash('7'),sender:address('c')};
 const fresh=openJournal(file,identity);
 assert.deepEqual(fresh,{...identity,transactions:{}});
 fs.writeFileSync(file,JSON.stringify({...identity,transactions:{'upgrade-code-x':{hash:'0x'+'1'.repeat(64)}}}));
 assert.deepEqual(Object.keys(openJournal(file,identity).transactions),['upgrade-code-x']);
 assert.throws(()=>openJournal(file,{...identity,sender:address('d')}),/another upgrade intent or signer/);
 assert.throws(()=>openJournal(file,{...identity,policy:hash('8')}),/another upgrade intent or signer/);
});

test('run rejects malformed arguments before touching the network',async()=>{
 for(const argv of [[],['deploy','dir','journal'],['upgrade','dir'],['upgrade','dir','journal','--send','--send'],['upgrade','dir','journal','--yes']])
  await assert.rejects(run(argv),error=>error.message===USAGE,JSON.stringify(argv));
});

test('update-policy upgrades code and rotates policy + objective without adding ratchets or milestones',async t=>{
 const beforeDir=tempDir(t),afterDir=tempDir(t);
 writeProblem(beforeDir,v8Policy([KECCAK]));
 const old=loadOpenProblem(beforeDir);
 const updatedPolicy={...v8Policy([KECCAK]),objective:'Exclusively prove Keccak-f[1600] circuit and GF(2) RMFE bounds; reject non-Keccak leanVM lemmas.'};
 writeProblem(afterDir,updatedPolicy,{priorPolicyHashes:[OLD_POLICY_HASH]});
 const problem=loadOpenProblem(afterDir);
 const ledger=liveLedger(old),sent=[];
 const view=async method=>structuredClone(method==='get_config'?ledger.config:method==='get_upgrade_state'?ledger.state:assert.fail(method));
 const tx=async(stage,method,args)=>{
  sent.push([stage,method]);
  if(method==='upgrade_code'){
   ledger.state={...ledger.state,code_revision:'2',current_code_hash:args[1]};
  }else if(method==='update_policy_objective'){
   assert.equal(ledger.state.current_code_hash,CODE_HASH);
   ledger.config={...ledger.config,policy:args[0],objective:args[1]};
  }else assert.fail(method);
  return {hash:'0x'+'cd'.repeat(32)};
 };
 const stages=upgradeStages(CODE_HASH,problem.policyHash);
 const plan=upgradePlan({problem,codeHash:CODE_HASH,config:ledger.config,state:ledger.state,allowObjectiveUpdate:true});
 assert.deepEqual(plan.steps.map(s=>[s.stage,s.method]),[[stages.upgrade,'upgrade_code'],[stages.updatePolicy,'update_policy_objective']]);
 const finalCfg=await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,allowObjectiveUpdate:true,verify:async()=>ledger.config});
 assert.equal(finalCfg.policy,problem.policyHash);
 assert.equal(finalCfg.objective,updatedPolicy.objective);
 assert.equal(sent.length,2);
 // Idempotent re-run sends nothing.
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,allowObjectiveUpdate:true,verify:async()=>ledger.config});
 assert.equal(sent.length,2);
});
