#!/usr/bin/env node
// Trusted cold-upgrader tool for a live ResearchV6 ledger. Preview by default.
//   upgrade PROBLEM_DIR JOURNAL [--grace-seconds N] [--send] [--force]
//   rotate  PROBLEM_DIR JOURNAL --grace-seconds N [--send] [--force]
// upgrade replaces the ledger code in place with the reviewed contracts/research_v6.py
// (upgrade_code) when its live hash differs, then rotates the policy. rotate refuses to touch
// code. The rotation is ONE rotate_policy transaction that moves the ledger to the problem's
// current policy hash and applies every rule change the policy file implies against live state:
// the objective, appended milestones, appended ratchets and milestone retirements (an entry
// marked `retired: {"reason": ...}`). --grace-seconds (0 allowed, at most 14 days) keeps the
// outgoing policy acceptable for registration of already-signed claims; it must be given
// explicitly whenever a rotation is planned. If a grace window is already open the tool refuses
// unless --force, because a second rotation overwrites the single previous-policy slot.
// With --send, OPERATOR_KEY_FILE must name the cold upgrader key file (outside every
// repository, chmod 600). Each transaction intent is journaled before signing, so a
// re-run after a crash resumes from the journal and live state and never sends twice.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {reviewedLedgerBytes} from '../src/open-research.mjs';
import {assertOpenConfiguration,loadOpenProblem,MILESTONE_LIMIT,milestoneAdditions,milestoneRetirements,openLedgerPolicies,openNativeConfiguration,policyMilestones,sha256,stableJSON,validateMilestoneConfig} from '../src/open-research.mjs';
import {policyRatchets,validateRatchetConfig} from '../src/ratchet.mjs';
export {milestoneAdditions,milestoneRetirements};
import {createStudioClient} from '../src/studio-client.mjs';
import {clientFor,read,saveJSON} from '../github/runtime.mjs';
import {journaledTransaction} from '../github/journaled-transaction.mjs';
import {requireOpenNative} from '../github/open-verify.mjs';
import {operatorClientOptions} from './manage-open.mjs';
import {loadLocalSigner,toolRoot} from './problem-agent.mjs';

const need=(ok,message)=>{if(!ok)throw Error('ResearchV6 upgrade: '+message);};
export const CONTRACT_SOURCE='contracts/research_v6.py';
export const USAGE='Usage: upgrade-open-v6.mjs <upgrade|rotate> PROBLEM_DIR JOURNAL [--grace-seconds N] [--send] [--force]';
export const GRACE_SECONDS_MAX=14*86400;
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

export function parseGraceSeconds(value){
 need(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)&&Number(value)<=GRACE_SECONDS_MAX,`--grace-seconds must be an integer from 0 to ${GRACE_SECONDS_MAX} (0 closes the previous policy immediately)`);
 return Number(value);
}

/** Flags after PROBLEM_DIR JOURNAL: --send, --force, --grace-seconds N (or =N). */
export function parseUpgradeFlags(flags){
 let send=false,force=false,graceSeconds=null;
 for(let i=0;i<flags.length;i++){
  const flag=flags[i];
  if(flag==='--send'&&!send)send=true;
  else if(flag==='--force'&&!force)force=true;
  else if(flag==='--grace-seconds'&&graceSeconds===null&&i+1<flags.length)graceSeconds=parseGraceSeconds(flags[++i]);
  else if(flag.startsWith('--grace-seconds=')&&graceSeconds===null)graceSeconds=parseGraceSeconds(flag.slice('--grace-seconds='.length));
  else throw Error(USAGE);
 }
 return {send,force,graceSeconds};
}

export function upgradeStages(codeHash,policyHash){
 return {upgrade:'upgrade-code-'+codeHash,rotate:'rotate-policy-'+policyHash};
}

/**
 * Holdbacks need a merged upstream source. The policy file cannot know a registered result's
 * association offline, so the rotation tool reads each cited result from the ledger first.
 * `results` maps external result key to get_external_result output; the contract enforces the same rule.
 */
export function assertHoldbackSources(milestones,results){
 for(const m of milestones){
  const pa=m.prior_art;
  if(!pa||pa.holdback_bps===0)continue;
  const entry=results?.[pa.external_result];
  need(entry?.evidence,`milestone ${m.id}: external result ${pa.external_result} is not registered on the ledger; register it before enrolling a holdback`);
  const association=entry.evidence.association??'merged';
  need(association==='merged',`milestone ${m.id}: external result ${pa.external_result} is an ${association} source; a holdback needs a merged upstream source. Use holdback_bps 0 until it merges, then register the merged result and retire and re-enrol the milestone`);
 }
}

async function checkHoldbackSources(plan,view){
 const keys=[...new Set(plan.addedMilestones.filter(m=>m.prior_art&&m.prior_art.holdback_bps>0).map(m=>m.prior_art.external_result))];
 if(!keys.length)return plan;
 const results={};
 for(const key of keys)results[key]=await view('get_external_result',[key]);
 assertHoldbackSources(plan.addedMilestones,results);
 return plan;
}

/**
 * Pure plan from the reviewed problem and finalized live views. Everything in the live
 * config other than policy, objective, ratchets and milestones must already equal the
 * deployment constructor. `grace` is get_policy_grace (omit it only while upgrade_code is
 * still pending: the view does not exist on the old code).
 */
export function upgradePlan({problem,codeHash,config,state,grace,graceSeconds=null,force=false}){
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
 need(graceSeconds===null||(Number.isSafeInteger(graceSeconds)&&graceSeconds>=0&&graceSeconds<=GRACE_SECONDS_MAX),`graceSeconds must be an integer from 0 to ${GRACE_SECONDS_MAX}`);
 const live=(config.ratchets??[]).map(r=>validateRatchetConfig(r,{allowString:true}));
 const wanted=policyRatchets(problem.policy);
 const added=ratchetAdditions(live,wanted);
 const liveMilestones=(config.milestones??[]).map(m=>validateMilestoneConfig(m,{allowString:true,allowClaimState:true}));
 const wantedMilestones=policyMilestones(problem.policy);
 const addedMilestones=milestoneAdditions(liveMilestones,wantedMilestones);
 const retire=milestoneRetirements(config.milestones??[],wantedMilestones);
 // The live config must equal the deployment constructor except for what rotate_policy moves.
 const {ratchets:_wanted,milestones:_wantedMilestones,...constructor}=openNativeConfiguration(problem);
 assertOpenConfiguration(config,{...constructor,objective:config.objective,policy:config.policy,...(live.length?{ratchets:live}:{}),...(liveMilestones.length?{milestones:liveMilestones}:{})});
 const objectiveChanged=config.objective!==constructor.objective;
 const policyChanged=config.policy!==problem.policyHash;
 const hasChanges=objectiveChanged||added.length>0||addedMilestones.length>0||retire.length>0;
 need(policyChanged||!hasChanges,'the problem changes the objective, ratchets or milestones without a new policy hash');
 need(!policyChanged||openLedgerPolicies(problem).includes(config.policy),`live policy ${config.policy} is not listed in deployment.priorPolicyHashes; historical records and grace registrations would no longer validate`);
 need(live.length+added.length<=32,'at most 32 ratchets can be enrolled');
 need(liveMilestones.length+addedMilestones.length<=MILESTONE_LIMIT,`at most ${MILESTONE_LIMIT} milestones can be enrolled`);
 const upgradeCode=state.current_code_hash!==codeHash,rotate=policyChanged,stages=upgradeStages(codeHash,problem.policyHash);
 if(rotate){
  need(graceSeconds!==null,'--grace-seconds N is required for a policy rotation (0 closes the previous policy immediately; at most '+GRACE_SECONDS_MAX+')');
  need(upgradeCode||(grace!==undefined&&grace!==null),'get_policy_grace required before a rotation');
  if(!upgradeCode)need(typeof grace.open==='boolean','native policy grace state required');
  need(upgradeCode||grace.open!==true||force,`a policy grace window is already open (previous policy ${grace?.previous}, until ${grace?.until}); rotating now overwrites it and claims signed under that previous policy stop registering. Wait, run end_policy_grace, or repeat with --force`);
 }
 const changes={...(objectiveChanged?{objective:constructor.objective}:{}),...(addedMilestones.length?{milestones:addedMilestones}:{}),...(added.length?{ratchets:added}:{}),...(retire.length?{retire}:{})};
 return {action:'upgrade-open-v6',network:'Studio',chainId:d.chainId,contract:d.contract,problem:d.problem,upgrader:d.upgrader,
  codeRevision:String(revision),currentCodeHash:state.current_code_hash,expectedCodeHash:codeHash,upgradeCode,
  livePolicy:config.policy,policy:problem.policyHash,liveRatchets:live.map(r=>r.id),addedRatchets:added,
  liveMilestones:liveMilestones.map(m=>m.id),addedMilestones,retiredMilestones:retire.map(r=>r.id),
  objectiveChanged,targetObjective:constructor.objective,rotate,changes,graceSeconds,
  ...(rotate&&!upgradeCode&&grace?.open===true?{warning:`overwriting an open policy grace window for ${grace.previous}`}:{}),
  steps:[...(upgradeCode?[{stage:stages.upgrade,method:'upgrade_code',args:['<'+CONTRACT_SOURCE+' bytes>',codeHash]}]:[]),
   ...(rotate?[{stage:stages.rotate,method:'rotate_policy',args:[problem.policyHash,'<changes_json: '+(Object.keys(changes).join(', ')||'none (pure rotation)')+'>',graceSeconds]}]:[])]};
}

/**
 * Network-free orchestration: view(method) reads finalized state, tx(stage,method,args) is a
 * journaled send that resumes an existing stage, verify() runs the full native check.
 */
export async function executeUpgrade({problem,code,codeHash,view,tx,verify,graceSeconds=null,force=false,log=()=>{}}){
 const bytes=Buffer.from(code,'utf8');
 need(sha256(bytes)===codeHash,'contract code bytes do not match the reviewed code hash');
 const current=async()=>{
  const state=await view('get_upgrade_state'),config=await view('get_config');
  // The grace view exists only on upgraded code; its absence while code is pending is expected.
  const grace=state?.current_code_hash===codeHash?await view('get_policy_grace'):undefined;
  return checkHoldbackSources(upgradePlan({problem,codeHash,config,state,grace,graceSeconds,force}),view);
 };
 let plan=await current();
 const stages=upgradeStages(codeHash,problem.policyHash);
 if(plan.upgradeCode){
  const entry=await tx(stages.upgrade,'upgrade_code',[bytes,codeHash]);
  log({stage:stages.upgrade,hash:entry?.hash});
  plan=await current();
  need(!plan.upgradeCode,'upgrade_code finalized but the live code hash still differs');
 }
 if(plan.rotate){
  const entry=await tx(stages.rotate,'rotate_policy',[problem.policyHash,JSON.stringify(plan.changes),graceSeconds]);
  log({stage:stages.rotate,hash:entry?.hash});
  plan=await current();
  need(!plan.rotate&&plan.livePolicy===problem.policyHash,'rotate_policy finalized but the live policy, objective, ratchets or milestones still differ');
  const grace=await view('get_policy_grace');
  need(graceSeconds===0?grace?.open===false:grace?.open===true&&grace.previous!==problem.policyHash,'rotate_policy finalized but the policy grace window is not as requested');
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

export function checkRotateCommandPlan(command,plan){
 if(command==='rotate'){
  need(!plan.upgradeCode,'live contract code differs from deployment.codeHash; run upgrade first or use upgrade to perform both steps');
  need(plan.rotate,'the live policy already equals the problem policy; nothing to rotate');
 }
 return plan;
}

export async function run(argv=process.argv.slice(2)){
 const [command,directory,journalFile,...flags]=argv;
 if(!['upgrade','rotate'].includes(command)||!directory||!journalFile)throw Error(USAGE);
 const {send,force,graceSeconds}=parseUpgradeFlags(flags);
 assertCleanTree(toolRoot);
 const problem=loadOpenProblem(directory),d=problem.deployment;
 need(d.protocolVersion===6,'protocolVersion 6 deployment required');
 const code=reviewedLedgerBytes(d,toolRoot).toString('utf8'),codeHash=sha256(Buffer.from(code,'utf8'));
 const output=value=>console.log(JSON.stringify(value,null,2));
 const checkCommandPlan=plan=>checkRotateCommandPlan(command,plan);
 const planFrom=async view=>{
  const state=await view('get_upgrade_state'),config=await view('get_config');
  const grace=state?.current_code_hash===codeHash?await view('get_policy_grace'):undefined;
  return checkCommandPlan(await checkHoldbackSources(upgradePlan({problem,codeHash,config,state,grace,graceSeconds,force}),view));
 };
 if(!send){
  const reader=clientFor();
  need(Number(await reader.getChainId())===d.chainId,'wrong native chain');
  const view=(method,args=[])=>read(reader,d.contract,method,args);
  output({...await planFrom(view),next:'Review the plan. Repeat with --send and OPERATOR_KEY_FILE pointing to the cold upgrader key file.'});
  return;
 }
 const account=loadLocalSigner(process.env.OPERATOR_KEY_FILE,[toolRoot,problem.root]);
 need(lower(account.address)===lower(d.upgrader),'the cold upgrader signer is required');
 const client=createStudioClient(operatorClientOptions(account));
 need(Number(await client.getChainId())===d.chainId,'wrong native chain');
 const view=(method,args=[])=>read(client,d.contract,method,args);
 output(await planFrom(view));
 const journal=openJournal(journalFile,{version:1,action:command==='rotate'?'rotate-open-v6-policy':'upgrade-open-v6',chainId:d.chainId,contract:lower(d.contract),
  problem:d.problem,expectedCodeHash:codeHash,policy:problem.policyHash,graceSeconds,sender:lower(account.address)});
 const tx=(stage,method,args)=>journaledTransaction({client,address:d.contract,sender:account.address,method,args,
  transactions:journal.transactions,stage,save:async()=>saveJSON(journalFile,journal)});
 const config=await executeUpgrade({problem,code,codeHash,view,tx,verify:()=>requireOpenNative(problem,client),graceSeconds,force,log:value=>console.log(JSON.stringify(value))});
 output({status:'complete',contract:d.contract,policy:config.policy,objective:config.objective,ratchets:(config.ratchets??[]).map(r=>r.id),milestones:(config.milestones??[]).map(m=>m.id),codeHash});
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(error=>{console.error(String(error.message));process.exitCode=1;});
