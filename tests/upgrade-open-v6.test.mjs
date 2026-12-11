// scripts/upgrade-open-v6.mjs: plan, append-only ratchet prefix and resumable orchestration, all offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {openNativeConfiguration,sha256} from '../src/open-research.mjs';
import {executeUpgrade,openJournal,parseUpgradeFlags,ratchetAdditions,run,upgradePlan,upgradeStages,USAGE} from '../scripts/upgrade-open-v6.mjs';
import {ROOT,json,hash,address,KECCAK,EVM,OLD_POLICY_HASH,CODE_HASH,movedProblem,tempDir,v8Policy,writeProblem} from './fixtures/open-v6-moved.mjs';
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

const GRACE_NONE={previous:'',until:0,open:false};
const GRACE_OPEN={previous:hash('e'),until:4102444800,open:true};

test('upgradePlan: upgrade code then one rotate_policy carrying the appended ratchets',t=>{
 const {old,problem}=movedProblem(t),{config,state}=liveLedger(old);
 const plan=upgradePlan({problem,codeHash:CODE_HASH,config,state,graceSeconds:86400});
 const stages=upgradeStages(CODE_HASH,problem.policyHash);
 assert.equal(plan.upgradeCode,true);
 assert.equal(plan.rotate,true);
 assert.equal(plan.livePolicy,OLD_POLICY_HASH);
 assert.equal(plan.policy,problem.policyHash);
 assert.deepEqual(plan.liveRatchets,['keccak24']);
 assert.deepEqual(plan.addedRatchets,[EVM]);
 assert.deepEqual(plan.changes,{ratchets:[EVM]});
 assert.deepEqual(plan.steps.map(step=>[step.stage,step.method]),[[stages.upgrade,'upgrade_code'],[stages.rotate,'rotate_policy']]);
 assert.equal(stages.rotate,'rotate-policy-'+problem.policyHash);
 assert.equal(plan.steps[1].args[2],86400);
 // Already upgraded: only the rotation remains.
 const upgraded=upgradePlan({problem,codeHash:CODE_HASH,config,state:{...state,code_revision:'2',current_code_hash:CODE_HASH},grace:GRACE_NONE,graceSeconds:0});
 assert.deepEqual(upgraded.steps.map(step=>step.method),['rotate_policy']);
 // Already rotated: nothing to send, and no grace flag is needed.
 const done=upgradePlan({problem,codeHash:CODE_HASH,config:{...config,policy:problem.policyHash,ratchets:[KECCAK,EVM].map(strings)},state:{...state,current_code_hash:CODE_HASH},grace:GRACE_OPEN});
 assert.deepEqual(done.steps,[]);
});

test('upgradePlan sends a single rotate stage for any mix of additions, retirements and an objective change',t=>{
 const dir=tempDir(t),oldDir=tempDir(t);
 const keep={id:'keep-me',title:'Keep this milestone alive',statement_hash:hash('1'),bonus_points:1000,reserve_bps:2000};
 const drop={id:'drop-me',title:'Retire this milestone now',statement_hash:hash('2'),bonus_points:1500,reserve_bps:2000};
 const fresh={id:'fresh-one',title:'A freshly appended milestone',statement_hash:hash('3'),bonus_points:2000,reserve_bps:2000,
  prior_art:{external_result:'external-'+'a'.repeat(32),holdback_bps:2500}};
 const reason='Upstream merged this result first, so the bonus no longer applies.';
 const base=v8Policy([KECCAK]);
 const oldPolicy={...base,milestones:[keep,drop]};
 writeProblem(oldDir,oldPolicy);
 const old=loadOpenProblem(oldDir);
 const newPolicy={...base,version:8,objective:'A broader objective: reduce Keccak-f[1600] proving cost and its circuits.',ratchets:[KECCAK,EVM],
  milestones:[keep,{...drop,retired:{reason}},fresh]};
 writeProblem(dir,newPolicy,{priorPolicyHashes:[sha256(json(oldPolicy))]});
 const problem=loadOpenProblem(dir);
 const constructor=openNativeConfiguration(old);
 const config={...constructor,window:'300',minimum_account_age_days:'30',ratchets:constructor.ratchets.map(strings),
  milestones:constructor.milestones.map(m=>({...m,bonus_points:String(m.bonus_points),reserve_bps:String(m.reserve_bps)}))};
 const state={upgrader:address('C'),upgrades_frozen:false,code_revision:'2',current_code_hash:CODE_HASH};
 const plan=upgradePlan({problem,codeHash:CODE_HASH,config,state,grace:GRACE_NONE,graceSeconds:604800});
 assert.deepEqual(plan.steps.map(step=>step.method),['rotate_policy']);
 assert.deepEqual(plan.changes,{objective:newPolicy.objective,milestones:[fresh],ratchets:[EVM],retire:[{id:'drop-me',reason}]});
 assert.deepEqual(plan.retiredMilestones,['drop-me']);
 assert.equal(plan.graceSeconds,604800);
 // The constructor view of the new policy strips the retirement marker and keeps prior_art.
 const wanted=openNativeConfiguration(problem);
 assert.deepEqual(wanted.milestones,[keep,drop,fresh]);
 // A milestone the ledger already retired needs no second retirement, with or without the marker.
 const retiredLive={...config,milestones:config.milestones.map(m=>m.id==='drop-me'?{...m,retired:true,retired_reason:reason}:m)};
 assert.deepEqual(upgradePlan({problem,codeHash:CODE_HASH,config:retiredLive,state,grace:GRACE_NONE,graceSeconds:0}).changes.retire,undefined);
 // A claimed milestone cannot be retired.
 const claimed={...config,milestones:config.milestones.map(m=>m.id==='drop-me'?{...m,claimed_by:'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb',merge_commit:'9'.repeat(40)}:m)};
 assert.throws(()=>upgradePlan({problem,codeHash:CODE_HASH,config:claimed,state,grace:GRACE_NONE,graceSeconds:0}),/claimed and cannot be retired/);
});

test('upgradePlan needs an explicit grace and refuses to overwrite an open grace window without --force',t=>{
 const {old,problem}=movedProblem(t),{config,state}=liveLedger(old);
 const upgraded={...state,code_revision:'2',current_code_hash:CODE_HASH};
 const plan=overrides=>()=>upgradePlan({problem,codeHash:CODE_HASH,config,state:upgraded,grace:GRACE_NONE,graceSeconds:0,...overrides});
 assert.throws(plan({graceSeconds:null}),/--grace-seconds N is required/);
 assert.throws(plan({graceSeconds:14*86400+1}),/graceSeconds must be/);
 assert.throws(plan({graceSeconds:-1}),/graceSeconds must be/);
 assert.equal(plan({graceSeconds:14*86400})().graceSeconds,14*86400);
 assert.equal(plan({graceSeconds:0})().graceSeconds,0);
 assert.throws(plan({grace:undefined}),/get_policy_grace required/);
 assert.throws(plan({grace:GRACE_OPEN}),/grace window is already open.*--force/);
 const forced=plan({grace:GRACE_OPEN,force:true})();
 assert.match(forced.warning,/overwriting an open policy grace window/);
 assert.equal(forced.steps.length,1);
});

test('upgradePlan refuses unsafe or incoherent states',t=>{
 const {old,problem}=movedProblem(t),{config,state}=liveLedger(old);
 const plan=overrides=>()=>upgradePlan({problem,codeHash:CODE_HASH,config,state,graceSeconds:0,...overrides});
 assert.throws(plan({state:{...state,upgrades_frozen:true}}),/permanently frozen/);
 assert.throws(plan({state:{...state,upgrader:address('d')}}),/upgrader differs/);
 assert.throws(plan({codeHash:hash('a')}),/does not name the reviewed/);
 // Ratchets added with an unchanged policy.
 assert.throws(plan({config:{...config,policy:problem.policyHash}}),/without a new policy hash/);
 // A pure rotation (policy differs, nothing else) is now legitimate.
 assert.deepEqual(plan({config:{...config,ratchets:[KECCAK,EVM]}})().changes,{});
 // The live policy must be a reviewed prior policy so its records keep validating.
 const unlisted={...problem,deployment:{...problem.deployment,priorPolicyHashes:undefined}};
 assert.throws(()=>upgradePlan({problem:unlisted,codeHash:CODE_HASH,config,state,graceSeconds:0}),/not listed in deployment.priorPolicyHashes/);
 // An altered live prefix or any other constructor drift.
 assert.throws(plan({config:{...config,ratchets:[{...KECCAK,min_step_delta:65}]}}),/append-only/);
 assert.throws(plan({config:{...config,verifier:address('7')}}),/mismatch/);
 assert.throws(plan({config:{...config,initial_code_hash:hash('6')}}),/mismatch/);
 assert.throws(()=>upgradePlan({problem:{...problem,deployment:{...problem.deployment,protocolVersion:5}},codeHash:CODE_HASH,config,state,graceSeconds:0}),/protocolVersion 6/);
});

function mockLedger(old,problem,options){
 const ledger=liveLedger(old,options),sent=[];
 ledger.grace={...GRACE_NONE};
 const views={get_config:()=>ledger.config,get_upgrade_state:()=>ledger.state,get_policy_grace:()=>ledger.grace};
 const view=async method=>structuredClone(views[method]?.()??assert.fail(method));
 const tx=async(stage,method,args)=>{
  sent.push([stage,method]);
  if(method==='upgrade_code'){
   assert.ok(Buffer.isBuffer(args[0]));assert.equal(sha256(args[0]),args[1]);
   ledger.state={...ledger.state,code_revision:String(Number(ledger.state.code_revision)+1),current_code_hash:args[1]};
  }else if(method==='rotate_policy'){
   assert.equal(ledger.state.current_code_hash,CODE_HASH,'rotation runs on the upgraded code');
   const changes=JSON.parse(args[1]);
   assert.equal(typeof args[2],'number');
   ledger.grace=args[2]>0?{previous:ledger.config.policy,until:4102444800,open:true}:{...GRACE_NONE};
   ledger.config={...ledger.config,policy:args[0],...(changes.objective?{objective:changes.objective}:{}),ratchets:[...ledger.config.ratchets,...(changes.ratchets??[]).map(strings)]};
  }else assert.fail(method);
  return {hash:'0x'+'ab'.repeat(32)};
 };
 return {ledger,sent,view,tx};
}

test('executeUpgrade sends upgrade_code then rotate_policy once, then runs the full native check',async t=>{
 const {old,problem}=movedProblem(t),{ledger,sent,view,tx}=mockLedger(old,problem);
 const stages=upgradeStages(CODE_HASH,problem.policyHash);
 let verified=0;
 const result=await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:3600,verify:async()=>{verified++;return ledger.config;}});
 assert.deepEqual(sent,[[stages.upgrade,'upgrade_code'],[stages.rotate,'rotate_policy']]);
 assert.equal(verified,1);
 assert.equal(result.policy,problem.policyHash);
 assert.deepEqual(result.ratchets.map(r=>r.id),['keccak24','whir-pcs-fold-evm']);
 assert.deepEqual(ledger.grace,{previous:OLD_POLICY_HASH,until:4102444800,open:true});
 // A re-run after completion sends nothing, needs no force although the grace window is open, and only verifies.
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:3600,verify:async()=>ledger.config});
 assert.equal(sent.length,2);
});

test('executeUpgrade with zero grace leaves no grace window open',async t=>{
 const {old,problem}=movedProblem(t),{ledger,sent,view,tx}=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:0,verify:async()=>({})});
 assert.deepEqual(sent.map(([,method])=>method),['rotate_policy']);
 assert.equal(ledger.grace.open,false);
});

test('executeUpgrade refuses an open grace window unless forced and requires the grace flag',async t=>{
 const {old,problem}=movedProblem(t),{ledger,sent,view,tx}=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 ledger.grace={...GRACE_OPEN};
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:60,verify:async()=>({})}),/grace window is already open/);
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,verify:async()=>({})}),/--grace-seconds N is required/);
 assert.equal(sent.length,0);
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:60,force:true,verify:async()=>({})});
 assert.deepEqual(sent.map(([,method])=>method),['rotate_policy']);
});

test('executeUpgrade resumes after a crash between steps without resending upgrade_code',async t=>{
 const {old,problem}=movedProblem(t),{sent,view,tx}=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:60,verify:async()=>({})});
 assert.deepEqual(sent.map(([,method])=>method),['rotate_policy']);
});

test('executeUpgrade stops if a finalized step did not take effect or the code bytes differ',async t=>{
 const {old,problem}=movedProblem(t);
 const {view}=mockLedger(old,problem);
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx:async()=>({}),graceSeconds:0,verify:async()=>assert.fail('verified')}),/live code hash still differs/);
 await assert.rejects(executeUpgrade({problem,code:CODE+'\n',codeHash:CODE_HASH,view,tx:async()=>assert.fail('sent'),graceSeconds:0,verify:async()=>assert.fail('verified')}),/do not match the reviewed code hash/);
 const upgraded=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view:upgraded.view,tx:async()=>({}),graceSeconds:0,verify:async()=>assert.fail('verified')}),/live policy, objective, ratchets or milestones still differ/);
});

test('openJournal binds the journal to one upgrade intent and signer',t=>{
 const dir=tempDir(t),file=path.join(dir,'journal.json');
 const identity={version:1,action:'upgrade-open-v6',chainId:61999,contract:address('1'),problem:'keccak-proving',expectedCodeHash:CODE_HASH,policy:hash('7'),graceSeconds:3600,sender:address('c')};
 const fresh=openJournal(file,identity);
 assert.deepEqual(fresh,{...identity,transactions:{}});
 fs.writeFileSync(file,JSON.stringify({...identity,transactions:{'upgrade-code-x':{hash:'0x'+'1'.repeat(64)}}}));
 assert.deepEqual(Object.keys(openJournal(file,identity).transactions),['upgrade-code-x']);
 assert.throws(()=>openJournal(file,{...identity,sender:address('d')}),/another upgrade intent or signer/);
 assert.throws(()=>openJournal(file,{...identity,policy:hash('8')}),/another upgrade intent or signer/);
});

test('run rejects malformed arguments before touching the network',async()=>{
 for(const argv of [[],['deploy','dir','journal'],['upgrade','dir'],['enroll-milestones','dir','journal'],['update-policy','dir','journal'],
  ['upgrade','dir','journal','--send','--send'],['upgrade','dir','journal','--yes'],['rotate','dir','journal','--grace-seconds'],
  ['rotate','dir','journal','--grace-seconds','1','--grace-seconds','2']])
  await assert.rejects(run(argv),error=>error.message===USAGE,JSON.stringify(argv));
 for(const value of ['-1','1.5','abc','','1209601'])
  await assert.rejects(run(['rotate','dir','journal','--grace-seconds',value]),/--grace-seconds must be an integer/,value);
 assert.deepEqual(parseUpgradeFlags(['--grace-seconds=0','--force','--send']),{send:true,force:true,graceSeconds:0});
 assert.deepEqual(parseUpgradeFlags([]),{send:false,force:false,graceSeconds:null});
});

test('an objective-only change rotates the policy with an objective in changes and no ratchets or milestones',async t=>{
 const beforeDir=tempDir(t),afterDir=tempDir(t);
 writeProblem(beforeDir,v8Policy([KECCAK]));
 const old=loadOpenProblem(beforeDir);
 const updatedPolicy={...v8Policy([KECCAK]),objective:'Exclusively prove Keccak-f[1600] circuit and GF(2) RMFE bounds; reject non-Keccak leanVM lemmas.'};
 writeProblem(afterDir,updatedPolicy,{priorPolicyHashes:[OLD_POLICY_HASH]});
 const problem=loadOpenProblem(afterDir);
 const ledger=liveLedger(old),sent=[];
 ledger.grace={...GRACE_NONE};
 const view=async method=>structuredClone(method==='get_config'?ledger.config:method==='get_upgrade_state'?ledger.state:method==='get_policy_grace'?ledger.grace:assert.fail(method));
 const tx=async(stage,method,args)=>{
  sent.push([stage,method]);
  if(method==='upgrade_code'){
   ledger.state={...ledger.state,code_revision:'2',current_code_hash:args[1]};
  }else if(method==='rotate_policy'){
   assert.equal(ledger.state.current_code_hash,CODE_HASH);
   assert.deepEqual(JSON.parse(args[1]),{objective:updatedPolicy.objective});
   ledger.grace={previous:ledger.config.policy,until:4102444800,open:true};
   ledger.config={...ledger.config,policy:args[0],objective:JSON.parse(args[1]).objective};
  }else assert.fail(method);
  return {hash:'0x'+'cd'.repeat(32)};
 };
 const stages=upgradeStages(CODE_HASH,problem.policyHash);
 const plan=upgradePlan({problem,codeHash:CODE_HASH,config:ledger.config,state:ledger.state,graceSeconds:86400});
 assert.deepEqual(plan.steps.map(s=>[s.stage,s.method]),[[stages.upgrade,'upgrade_code'],[stages.rotate,'rotate_policy']]);
 const finalCfg=await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:86400,verify:async()=>ledger.config});
 assert.equal(finalCfg.policy,problem.policyHash);
 assert.equal(finalCfg.objective,updatedPolicy.objective);
 assert.equal(sent.length,2);
 await executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view,tx,graceSeconds:86400,verify:async()=>ledger.config});
 assert.equal(sent.length,2);
});

// ================================================================== mutation killers
import {parseGraceSeconds,GRACE_SECONDS_MAX,checkRotateCommandPlan} from '../scripts/upgrade-open-v6.mjs';

test('KILL J80: --grace-seconds accepts exactly 14 days and nothing above',()=>{
 assert.equal(parseGraceSeconds(String(14*86400)),14*86400);
 assert.equal(GRACE_SECONDS_MAX,14*86400);
 assert.throws(()=>parseGraceSeconds(String(14*86400+1)),/--grace-seconds must be/);
 for(const lead of ['00','01','+1',' 1','1 ','0x10','1e3'])assert.throws(()=>parseGraceSeconds(lead),/--grace-seconds must be/,lead);
});

test('KILL J86: executeUpgrade fails when the post-rotation grace window is not as requested',async t=>{
 const {old,problem}=movedProblem(t),{ledger,view,tx}=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 // The chain applied the rotation but reports an open window for a zero-grace request, and no window for a 60 s request.
 const lying=grace=>async method=>method==='get_policy_grace'&&ledger.config.policy===problem.policyHash?structuredClone(grace):view(method);
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view:lying({previous:OLD_POLICY_HASH,until:4102444800,open:true}),tx,graceSeconds:0,verify:async()=>({})}),/grace window is not as requested/);
 const second=mockLedger(old,problem,{codeHash:CODE_HASH,revision:'2'});
 const lying2=async method=>method==='get_policy_grace'&&second.ledger.config.policy===problem.policyHash?{...GRACE_NONE}:second.view(method);
 await assert.rejects(executeUpgrade({problem,code:CODE,codeHash:CODE_HASH,view:lying2,tx:second.tx,graceSeconds:60,verify:async()=>({})}),/grace window is not as requested/);
});

test('KILL J94/J95: retirements or an objective change without a new policy hash are refused',t=>{
 const {old,problem}=movedProblem(t),{config,state}=liveLedger(old);
 const sameHash={...config,policy:problem.policyHash,ratchets:[KECCAK,EVM].map(strings)};
 assert.throws(()=>upgradePlan({problem,codeHash:CODE_HASH,config:{...sameHash,objective:'A different live objective that the problem file does not carry.'},
  state:{...state,current_code_hash:CODE_HASH},grace:GRACE_NONE,graceSeconds:0}),/without a new policy hash/);
});

test('KILL J94: a pending retirement with an unchanged policy hash is refused, not silently dropped',t=>{
 const dir=tempDir(t);
 const keep={id:'keep-me',title:'Keep this milestone alive',statement_hash:hash('1'),bonus_points:1000,reserve_bps:2000};
 const drop={id:'drop-me',title:'Retire this milestone now',statement_hash:hash('2'),bonus_points:1500,reserve_bps:2000};
 const reason='Upstream merged this result first, so the bonus no longer applies.';
 writeProblem(dir,{...v8Policy([KECCAK]),milestones:[keep,{...drop,retired:{reason}}]});
 const problem=loadOpenProblem(dir),wanted=openNativeConfiguration(problem);
 const state={upgrader:address('C'),upgrades_frozen:false,code_revision:'2',current_code_hash:CODE_HASH};
 const config={...wanted,window:'300',minimum_account_age_days:'30',ratchets:wanted.ratchets.map(strings),
  milestones:wanted.milestones.map(m=>({...m,bonus_points:String(m.bonus_points),reserve_bps:String(m.reserve_bps)}))};   // live policy == problem policy, `drop` still open
 assert.throws(()=>upgradePlan({problem,codeHash:CODE_HASH,config,state,grace:GRACE_NONE,graceSeconds:0}),/without a new policy hash/);
});

test('KILL J87/J88: the rotate command refuses a plan that also needs a code upgrade, and one with nothing to rotate',()=>{
 assert.throws(()=>checkRotateCommandPlan('rotate',{upgradeCode:true,rotate:true}),/run upgrade first/);
 assert.throws(()=>checkRotateCommandPlan('rotate',{upgradeCode:false,rotate:false}),/nothing to rotate/);
 const ok={upgradeCode:false,rotate:true};
 assert.equal(checkRotateCommandPlan('rotate',ok),ok);
 // the upgrade command is never restricted by these guards
 const both={upgradeCode:true,rotate:false};
 assert.equal(checkRotateCommandPlan('upgrade',both),both);
});

test('manage-open rotate reaches the upgrade tool instead of deadlocking on the module cycle',async()=>{
 const {spawnSync}=await import('node:child_process');
 const {fileURLToPath}=await import('node:url');
 const script=fileURLToPath(new URL('../scripts/manage-open.mjs',import.meta.url));
 // A missing problem directory must fail fast with the tool's own error, not hang (exit 13, no output).
 const result=spawnSync(process.execPath,[script,'rotate','/nonexistent-problem-dir','/nonexistent-journal.json','--grace-seconds','0'],{encoding:'utf8',timeout:30000});
 assert.notEqual(result.status,13,'unsettled top-level await: the entry point deadlocked');
 assert.equal(result.signal,null);
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/\S/);
 assert.doesNotMatch(result.stderr,/unsettled top-level await/i);
});
