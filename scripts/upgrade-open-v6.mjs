#!/usr/bin/env node
// Trusted cold-upgrader tool for a live ResearchV6 ledger. Preview by default.
//   upgrade PROBLEM_DIR JOURNAL [--send]
// Replaces the ledger code in place with the reviewed contracts/research_v6.py
// (upgrade_code) when its live hash differs, then appends the problem policy's new
// ratchets and moves the ledger to the problem's current policy (enroll_ratchets).
// With --send, OPERATOR_KEY_FILE must name the cold upgrader key file (outside every
// repository, chmod 600). Each transaction intent is journaled before signing, so a
// re-run after a crash resumes from the journal and live state and never sends twice.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {assertOpenConfiguration,loadOpenProblem,MILESTONE_LIMIT,milestoneAdditions,openLedgerPolicies,openNativeConfiguration,policyMilestones,sha256,stableJSON,validateMilestoneConfig} from '../src/open-research.mjs';
import {policyRatchets,validateRatchetConfig} from '../src/ratchet.mjs';
export {milestoneAdditions};
import {createStudioClient} from '../src/studio-client.mjs';
import {clientFor,read,saveJSON} from '../github/runtime.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {requireOpenNative} from '../github/open-verify.mjs';
import {operatorClientOptions} from './manage-open.mjs';
import {loadLocalSigner,toolRoot} from './problem-agent.mjs';

const need=(ok,message)=>{if(!ok)throw Error('ResearchV6 upgrade: '+message);};
export const CONTRACT_SOURCE='contracts/research_v6.py';
export const USAGE='Usage: upgrade-open-v6.mjs <upgrade|enroll-milestones|update-policy> PROBLEM_DIR JOURNAL [--send]';
const lower=value=>typeof value==='string'?value.toLowerCase():value;

/** The live ratchets must be an exact, unchanged, same-order prefix of the problem's list. Returns the rest. */
export function ratchetAdditions(live,wanted){
 need(Array.isArray(live)&&Array.isArray(wanted),'ratchet lists required');
 need(live.length<=wanted.length,`live ledger enrolls ${live.length} ratchets but the problem policy lists only ${wanted.length}`);
 live.forEach((ratchet,index)=>{
  const actual=validateRatchetConfig(ratchet,{allowString:true});
  need(stableJSON(actual)===stableJSON(wanted[index]),`live ratchet ${index} (${actual.id}) differs from the problem policy entry ${index} (${wanted[index]?.id}); enrolled ratchets are append-only`);
 });
 return wanted.slice(live.length);
}

export function upgradeStages(codeHash,policyHash){
 return {upgrade:'upgrade-code-'+codeHash,enroll:'enroll-ratchets-'+policyHash,enrollMilestones:'enroll-milestones-'+policyHash,updatePolicy:'update-policy-objective-'+policyHash};
}

/**
 * Pure plan from the reviewed problem and finalized live views. Everything in the live
 * config other than policy and ratchets must already equal the deployment constructor
 * (unless allowObjectiveUpdate is explicitly enabled via the update-policy command).
 */
export function upgradePlan({problem,codeHash,config,state,allowObjectiveUpdate=false}){
 const d=problem?.deployment;
 need(d?.protocolVersion===6,'protocolVersion 6 deployment required');
 need(typeof codeHash==='string'&&/^[a-f0-9]{64}$/.test(codeHash),'reviewed code hash required');
 need(codeHash===d.codeHash,`deployment codeHash ${d.codeHash} does not name the reviewed ${CONTRACT_SOURCE} (${codeHash}); update open-deployment.json first`);
 need(state&&typeof state==='object'&&typeof state.upgrader==='string'&&typeof state.upgrades_frozen==='boolean'&&typeof state.current_code_hash==='string','native upgrade state required');
 need(state.upgrades_frozen===false,'upgrades are permanently frozen on this ledger');
 need(lower(state.upgrader)===lower(d.upgrader),'live upgrader differs from the deployment cold upgrader');
 const revision=Number(state.code_revision);
 need(Number.isSafeInteger(revision)&&revision>=1,'native code revision required');
 need(config&&typeof config==='object'&&!Array.isArray(config),'native configuration required');
 need(config.ratchets===undefined||Array.isArray(config.ratchets),'native ratchet list required');
 need(config.milestones===undefined||Array.isArray(config.milestones),'native milestone list required');
 const live=(config.ratchets??[]).map(r=>validateRatchetConfig(r,{allowString:true}));
 const wanted=policyRatchets(problem.policy);
 const added=ratchetAdditions(live,wanted);
 const liveMilestones=(config.milestones??[]).map(m=>validateMilestoneConfig(m,{allowString:true,allowClaimState:true}));
 const wantedMilestones=policyMilestones(problem.policy);
 const addedMilestones=milestoneAdditions(liveMilestones,wantedMilestones);
 // Compare the live config with the deployment constructor except for the fields enroll_ratchets / enroll_milestones / update_policy_objective move.
 const {ratchets:_wanted,milestones:_wantedMilestones,...constructor}=openNativeConfiguration(problem);
 const objectiveChanged=allowObjectiveUpdate&&config.objective!==constructor.objective;
 assertOpenConfiguration(config,{...constructor,...(objectiveChanged?{objective:config.objective}:{}),policy:config.policy,...(live.length?{ratchets:live}:{}),...(liveMilestones.length?{milestones:liveMilestones}:{})});
 const policyChanged=config.policy!==problem.policyHash;
 need(!(added.length>0&&addedMilestones.length>0),'cannot enroll both ratchets and milestones under a single policy hash');
 const updatePolicy=allowObjectiveUpdate&&(objectiveChanged||(policyChanged&&added.length===0&&addedMilestones.length===0));
 need(!policyChanged||added.length>0||addedMilestones.length>0||updatePolicy,'live policy differs from the problem policy but no ratchets are added and no milestones are added; enrollment cannot reconcile this');
 need(policyChanged||(added.length===0&&addedMilestones.length===0&&!objectiveChanged),added.length>0?'the problem adds ratchets without a new policy hash':addedMilestones.length>0?'the problem adds milestones without a new policy hash':'the problem updates objective without a new policy hash');
 need(!policyChanged||openLedgerPolicies(problem).includes(config.policy),`live policy ${config.policy} is not listed in deployment.priorPolicyHashes; historical records would no longer validate`);
 need(live.length+added.length<=32,'at most 32 ratchets can be enrolled');
 need(liveMilestones.length+addedMilestones.length<=MILESTONE_LIMIT,`at most ${MILESTONE_LIMIT} milestones can be enrolled`);
 const upgradeCode=state.current_code_hash!==codeHash,enroll=added.length>0,enrollMilestones=addedMilestones.length>0,stages=upgradeStages(codeHash,problem.policyHash);
 return {action:'upgrade-open-v6',network:'Studio',chainId:d.chainId,contract:d.contract,problem:d.problem,upgrader:d.upgrader,
  codeRevision:String(revision),currentCodeHash:state.current_code_hash,expectedCodeHash:codeHash,upgradeCode,
  livePolicy:config.policy,policy:problem.policyHash,liveRatchets:live.map(r=>r.id),addedRatchets:added,enroll,
  liveMilestones:liveMilestones.map(m=>m.id),addedMilestones,enrollMilestones,
  objectiveChanged,updatePolicy,targetObjective:constructor.objective,
  steps:[...(upgradeCode?[{stage:stages.upgrade,method:'upgrade_code',args:['<'+CONTRACT_SOURCE+' bytes>',codeHash]}]:[]),
   ...(enroll?[{stage:stages.enroll,method:'enroll_ratchets',args:[problem.policyHash,added.map(r=>r.id)]}]:[]),
   ...(enrollMilestones?[{stage:stages.enrollMilestones,method:'enroll_milestones',args:[problem.policyHash,addedMilestones.map(m=>m.id)]}]:[]),
   ...(updatePolicy?[{stage:stages.updatePolicy,method:'update_policy_objective',args:[problem.policyHash,constructor.objective]}]:[])]};
}

/**
 * Network-free orchestration: view(method) reads finalized state, tx(stage,method,args) is a
 * journaled send that resumes an existing stage, verify() runs the full native check.
 */
export async function executeUpgrade({problem,code,codeHash,view,tx,verify,allowObjectiveUpdate=false,log=()=>{}}){
 const bytes=Buffer.from(code,'utf8');
 need(sha256(bytes)===codeHash,'contract code bytes do not match the reviewed code hash');
 const current=async()=>upgradePlan({problem,codeHash,config:await view('get_config'),state:await view('get_upgrade_state'),allowObjectiveUpdate});
 let plan=await current();
 const stages=upgradeStages(codeHash,problem.policyHash);
 if(plan.upgradeCode){
  const entry=await tx(stages.upgrade,'upgrade_code',[bytes,codeHash]);
  log({stage:stages.upgrade,hash:entry?.hash});
  plan=await current();
  need(!plan.upgradeCode,'upgrade_code finalized but the live code hash still differs');
 }
 if(plan.enroll){
  const entry=await tx(stages.enroll,'enroll_ratchets',[problem.policyHash,JSON.stringify(plan.addedRatchets)]);
  log({stage:stages.enroll,hash:entry?.hash});
  plan=await current();
  need(!plan.enroll&&(plan.updatePolicy||plan.livePolicy===problem.policyHash),'enroll_ratchets finalized but the live policy or ratchets still differ');
 }
 if(plan.enrollMilestones){
  const entry=await tx(stages.enrollMilestones,'enroll_milestones',[problem.policyHash,JSON.stringify(plan.addedMilestones)]);
  log({stage:stages.enrollMilestones,hash:entry?.hash});
  plan=await current();
  need(!plan.enrollMilestones&&(plan.updatePolicy||plan.livePolicy===problem.policyHash),'enroll_milestones finalized but the live policy or milestones still differ');
 }
 if(plan.updatePolicy){
  const entry=await tx(stages.updatePolicy,'update_policy_objective',[problem.policyHash,plan.targetObjective]);
  log({stage:stages.updatePolicy,hash:entry?.hash});
  plan=await current();
  need(!plan.updatePolicy&&plan.livePolicy===problem.policyHash,'update_policy_objective finalized but the live policy or objective still differ');
 }
 return verify();
}

export function openJournal(file,identity){
 const journal=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{...identity,transactions:{}};
 const saved=Object.fromEntries(Object.keys(identity).map(key=>[key,journal[key]]));
 need(stableJSON(saved)===stableJSON(identity)&&journal.transactions&&typeof journal.transactions==='object'&&!Array.isArray(journal.transactions),'journal belongs to another upgrade intent or signer');
 return journal;
}

function assertCleanTree(root){
 execFileSync('git',['diff','--quiet','HEAD','--'],{cwd:root,stdio:'pipe'});
 need(execFileSync('git',['ls-files','--others','--exclude-standard'],{cwd:root,encoding:'utf8'}).trim()==='','untracked files in trusted protocol checkout');
}

export async function run(argv=process.argv.slice(2)){
 const [command,directory,journalFile,...flags]=argv,send=flags.includes('--send');
 if(!['upgrade','enroll-milestones','update-policy'].includes(command)||!directory||!journalFile||flags.length>1||flags.some(flag=>flag!=='--send'))throw Error(USAGE);
 const allowObjectiveUpdate=command==='update-policy';
 assertCleanTree(toolRoot);
 const code=fs.readFileSync(path.join(toolRoot,CONTRACT_SOURCE),'utf8'),codeHash=sha256(Buffer.from(code,'utf8'));
 const problem=loadOpenProblem(directory),d=problem.deployment;
 need(d.protocolVersion===6,'protocolVersion 6 deployment required');
 const output=value=>console.log(JSON.stringify(value,null,2));
 const checkCommandPlan=plan=>{
  if(command==='enroll-milestones'){
   need(!plan.upgradeCode,'live contract code differs from deployment.codeHash; run upgrade first or use upgrade to perform both steps');
   need(!plan.enroll,'enroll-milestones cannot enroll ratchets');
  }
  return plan;
 };
 if(!send){
  const reader=clientFor();
  need(Number(await reader.getChainId())===d.chainId,'wrong native chain');
  const view=method=>read(reader,d.contract,method,[]);
  output({...checkCommandPlan(upgradePlan({problem,codeHash,config:await view('get_config'),state:await view('get_upgrade_state'),allowObjectiveUpdate})),
   next:'Review the plan. Repeat with --send and OPERATOR_KEY_FILE pointing to the cold upgrader key file.'});
  return;
 }
 const account=loadLocalSigner(process.env.OPERATOR_KEY_FILE,[toolRoot,problem.root]);
 need(lower(account.address)===lower(d.upgrader),'the cold upgrader signer is required');
 const client=createStudioClient(operatorClientOptions(account));
 need(Number(await client.getChainId())===d.chainId,'wrong native chain');
 const view=method=>read(client,d.contract,method,[]);
 output(checkCommandPlan(upgradePlan({problem,codeHash,config:await view('get_config'),state:await view('get_upgrade_state'),allowObjectiveUpdate})));
 const journalAction=command==='enroll-milestones'?'enroll-open-v6-milestones':command==='update-policy'?'update-open-v6-policy':'upgrade-open-v6';
 const journal=openJournal(journalFile,{version:1,action:journalAction,chainId:d.chainId,contract:lower(d.contract),
  problem:d.problem,expectedCodeHash:codeHash,policy:problem.policyHash,sender:lower(account.address)});
 const tx=(stage,method,args)=>journaledTransaction({client,address:d.contract,sender:account.address,method,args,
  transactions:journal.transactions,stage,save:async()=>saveJSON(journalFile,journal)});
 const config=await executeUpgrade({problem,code,codeHash,view,tx,verify:()=>requireOpenNative(problem,client),allowObjectiveUpdate,log:value=>console.log(JSON.stringify(value))});
 output({status:'complete',contract:d.contract,policy:config.policy,objective:config.objective,ratchets:(config.ratchets??[]).map(r=>r.id),milestones:(config.milestones??[]).map(m=>m.id),codeHash});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(error=>{console.error(String(error.message));process.exitCode=1;});
