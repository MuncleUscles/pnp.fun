// Policy rotation off-chain rules: milestone prior_art and retirement markers in the policy file,
// and a claim signed under the previous policy accepted only while the chain's grace window is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {privateKeyToAccount} from 'viem/accounts';
import {
 loadOpenProblem,milestoneAdditions,milestoneRetirements,openGracePolicy,openNativeConfiguration,policyMilestones,sha256,
 validateMilestoneConfig,validateMilestones,validateOpenClaim,withPolicyGrace,
} from '../src/open-research.mjs';
import {policyMilestoneConfigs,validatePolicyMilestones} from '../src/open-policy-v7.mjs';
import {readOpenClaimComment,withChainPolicyGrace} from '../github/open-select.mjs';
import {walletIntake} from '../src/wallet-intake.mjs';
import {digest,message} from '../src/security.mjs';
import {ROOT,json,hash,commit,address,KECCAK,OLD_POLICY_HASH,movedProblem,tempDir,v8Policy,writeProblem} from './fixtures/open-v6-moved.mjs';

const M={id:'ported-proof',title:'Port the upstream proof into this ledger',statement_hash:hash('1'),bonus_points:2000,reserve_bps:3000};
const KEY='external-'+'a'.repeat(32);
const REASON='Upstream abandoned the pull request, so nothing is left to formalise.';

// ------------------------------------------------------------------ prior_art
test('prior_art is validated: exact keys, a registered-result key and bounded holdback',()=>{
 const ok={...M,prior_art:{external_result:KEY,holdback_bps:9000}};
 assert.deepEqual(validateMilestoneConfig(ok),ok);
 assert.deepEqual(validateMilestoneConfig({...M,prior_art:{external_result:KEY,holdback_bps:0}}).prior_art,{external_result:KEY,holdback_bps:0});
 assert.deepEqual(validateMilestoneConfig({...ok,prior_art:{external_result:KEY,holdback_bps:'250'}},{allowString:true}).prior_art.holdback_bps,250);
 for(const bad of [
  {external_result:KEY,holdback_bps:9001},{external_result:KEY,holdback_bps:-1},{external_result:KEY,holdback_bps:12.5},
  {external_result:KEY,holdback_bps:'900'},{external_result:KEY},{holdback_bps:100},{external_result:'external-short',holdback_bps:100},
  {external_result:'EXTERNAL-'+'a'.repeat(32),holdback_bps:100},{external_result:KEY,holdback_bps:100,note:'x'},null,'prior',[],
 ])assert.throws(()=>validateMilestoneConfig({...M,prior_art:bad}),/prior_art|milestone/,JSON.stringify(bad));
 assert.throws(()=>validateMilestoneConfig({...M,surprise:1}),/exact milestone fields/);
});

test('prior_art survives live-state normalisation and takes part in the append-only comparison',()=>{
 const withArt={...M,prior_art:{external_result:KEY,holdback_bps:2500}};
 const live={...withArt,bonus_points:'2000',reserve_bps:'3000',prior_art:{external_result:KEY,holdback_bps:'2500'},claimed_by:'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb',merge_commit:commit('9')};
 assert.deepEqual(validateMilestoneConfig(live,{allowString:true,allowClaimState:true}),withArt);
 assert.deepEqual(milestoneAdditions([live],[withArt]),[]);
 assert.throws(()=>milestoneAdditions([live],[{...M,prior_art:{external_result:KEY,holdback_bps:2400}}]),/append-only/);
 assert.throws(()=>milestoneAdditions([live],[M]),/append-only/);
 assert.throws(()=>milestoneAdditions([{...M,bonus_points:'2000',reserve_bps:'3000'}],[withArt]),/append-only/);
 assert.throws(()=>validateMilestones([withArt,{...withArt,id:'other-one',statement_hash:hash('2')}].map(m=>({...m,prior_art:{external_result:KEY,holdback_bps:99999}}))),/holdback_bps/);
});

// ------------------------------------------------------------------ retirement in the policy file
test('a retired marker is only valid in the policy file, with a bounded reason',()=>{
 const marked={...M,retired:{reason:REASON}};
 assert.throws(()=>validateMilestoneConfig(marked),/exact milestone fields/);
 assert.deepEqual(validateMilestoneConfig(marked,{allowRetirement:true}),M);
 for(const retired of [{reason:'too short'},{reason:'x'.repeat(2001)},{},{reason:REASON,extra:1},true,REASON,null])
  assert.throws(()=>validateMilestoneConfig({...M,retired},{allowRetirement:true}),/retired marker|exact milestone/,JSON.stringify(retired));
 assert.deepEqual(policyMilestoneConfigs({version:8,milestones:[marked,{...M,id:'second-one',statement_hash:hash('2')}]}).map(m=>m.id),['ported-proof','second-one']);
 assert.equal(Object.hasOwn(policyMilestoneConfigs({version:8,milestones:[marked]})[0],'retired'),false);
});

test('milestoneRetirements asks only for retirements of open, enrolled milestones',()=>{
 const marked={...M,retired:{reason:REASON}};
 assert.deepEqual(milestoneRetirements([M],[marked]),[{id:M.id,reason:REASON}]);
 assert.deepEqual(milestoneRetirements([M],[M]),[]);
 // Already retired live: no action, with or without the marker.
 const retiredLive={...M,retired:true,retired_reason:REASON};
 assert.deepEqual(milestoneRetirements([retiredLive],[marked]),[]);
 assert.deepEqual(milestoneRetirements([retiredLive],[M]),[]);
 assert.throws(()=>milestoneRetirements([{...M,claimed_by:'pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb',merge_commit:commit('9')}],[marked]),/claimed and cannot be retired/);
 // A milestone cannot be enrolled already retired.
 assert.throws(()=>milestoneRetirements([],[marked]),/not enrolled yet/);
 assert.deepEqual(milestoneAdditions([],[M]),[M]);
});

test('policy loading accepts a retired marker and prior_art, and the constructor view carries only chain fields',t=>{
 const dir=tempDir(t);
 const policy={...v8Policy([KECCAK]),milestones:[{...M,prior_art:{external_result:KEY,holdback_bps:1000},retired:{reason:REASON}}]};
 writeProblem(dir,policy);
 const problem=loadOpenProblem(dir);
 assert.deepEqual(policyMilestones(problem.policy)[0].retired,{reason:REASON});
 assert.deepEqual(openNativeConfiguration(problem).milestones,[{...M,prior_art:{external_result:KEY,holdback_bps:1000}}]);
 assert.equal(validatePolicyMilestones(problem.policy).length,1);
 const bad=tempDir(t);
 writeProblem(bad,{...v8Policy([KECCAK]),milestones:[{...M,retired:{reason:'short'}}]});
 assert.throws(()=>loadOpenProblem(bad),/retired marker/);
});

// ------------------------------------------------------------------ grace for the previous policy
const NOW=Date.parse('2026-12-10T12:00:00Z');
const OPEN={previous:OLD_POLICY_HASH,until:Math.floor(NOW/1000)+3600,open:true};

test('openGracePolicy mirrors the chain and is never wider',t=>{
 const {problem}=movedProblem(t);
 assert.equal(openGracePolicy(OPEN,problem,{now:NOW}),OLD_POLICY_HASH);
 assert.equal(openGracePolicy({...OPEN,until:String(OPEN.until)},problem,{now:NOW}),OLD_POLICY_HASH);
 assert.equal(openGracePolicy({...OPEN,until:BigInt(OPEN.until)},problem,{now:NOW}),OLD_POLICY_HASH);
 for(const closed of [
  undefined,null,'open',[],{},{...OPEN,open:false},{...OPEN,open:'true'},{...OPEN,open:1},{...OPEN,previous:''},{...OPEN,previous:'0'.repeat(63)},
  {...OPEN,previous:problem.policyHash},{...OPEN,previous:OLD_POLICY_HASH.toUpperCase()},{...OPEN,until:0},{...OPEN,until:'soon'},{...OPEN,until:-5},
  {...OPEN,until:Math.floor(NOW/1000)},{...OPEN,until:Math.floor(NOW/1000)-1},
 ])assert.equal(openGracePolicy(closed,problem,{now:NOW}),null,JSON.stringify(closed));
});

function claimFor(problem,policy){
 const d=problem.deployment;
 return {version:4,domain:d.origin,chainId:d.chainId,problem:d.problem,repository:d.repository,pr:7,head:commit('a'),base:commit('b'),
  branch:d.branch,contract:d.contract,policy,submission_path:'research/submissions/x.json',submission_hash:hash('2'),
  wallet:address('a'),nonce:'0'.repeat(32),expires:NOW+300000,protocol_commit:problem.descriptor.protocol.commit};
}

test('a claim under the previous policy is accepted only while grace is open, and nothing wider',async t=>{
 const {problem}=movedProblem(t);
 const old=claimFor(problem,OLD_POLICY_HASH),current=claimFor(problem,problem.policyHash);
 const strict=()=>validateOpenClaim(old,problem,{now:NOW});
 assert.throws(strict,/wrong repository, rules or worker pin/);
 const graced=await withPolicyGrace(problem,async method=>{assert.equal(method,'get_policy_grace');return OPEN;},{now:NOW});
 assert.equal(graced.gracePolicy,OLD_POLICY_HASH);
 assert.equal(validateOpenClaim(old,graced,{now:NOW}),old);
 assert.equal(validateOpenClaim(current,graced,{now:NOW}),current);
 // An unrelated or unlisted hash is not graced.
 assert.throws(()=>validateOpenClaim(claimFor(problem,hash('7')),graced,{now:NOW}),/wrong repository, rules or worker pin/);
 // Closed window, absent view (old contract) and read failures all stay strict.
 for(const read of [async()=>({previous:'',until:0,open:false}),async()=>({...OPEN,open:false}),async()=>{throw Error('no such method');},async()=>({...OPEN,until:1})]){
  const closed=await withPolicyGrace(problem,read,{now:NOW});
  assert.equal(closed.gracePolicy,null);
  assert.throws(()=>validateOpenClaim(old,closed,{now:NOW}),/wrong repository, rules or worker pin/);
 }
 // A hand-built problem object cannot smuggle a malformed grace value past the validator.
 for(const gracePolicy of [problem.policyHash,'nothex',42,{},[OLD_POLICY_HASH],null,undefined])
  assert.throws(()=>validateOpenClaim(old,{...problem,gracePolicy},{now:NOW}),/wrong repository, rules or worker pin/);
 // Everything else in the claim is still enforced for a graced claim.
 assert.throws(()=>validateOpenClaim({...old,contract:address('9')},graced,{now:NOW}),/contract/);
 assert.throws(()=>validateOpenClaim({...old,protocol_commit:commit('f')},graced,{now:NOW}),/worker pin/);
 assert.throws(()=>validateOpenClaim({...old,expires:NOW-1},graced,{now:NOW}),/expire|Expired|claim/i);
 // The graced problem keeps the current policy as its verification identity.
 assert.equal(graced.policyHash,problem.policyHash);
 assert.equal(graced.policy,problem.policy);
});

test('a signed comment under the previous policy reads only through a graced problem',async t=>{
 const {problem}=movedProblem(t);
 const account=privateKeyToAccount('0x'+'11'.repeat(32));
 const claim={...claimFor(problem,OLD_POLICY_HASH),wallet:account.address};
 const envelope={claim,signature:await account.signMessage({message:message(claim)})};
 const created=new Date(NOW).toISOString();
 const comment={id:501,user:{id:9},created_at:created,updated_at:created,issue_url:`https://api.github.com/repos/${claim.repository}/issues/${claim.pr}`,
  body:['Open-Mathematics-Claim: '+digest(claim),'```json',JSON.stringify(envelope),'```'].join('\n')};
 await assert.rejects(readOpenClaimComment({comment,problem,commentId:501}),/rules or worker pin/);
 const client={};
 const calls=[];
 const graced=await withChainPolicyGrace(problem,client).catch(error=>error);
 // withChainPolicyGrace reads through the runtime client; an unusable client leaves the problem strict.
 assert.equal(graced.gracePolicy,null);
 const viaRead=await withPolicyGrace(problem,async(method,args)=>{calls.push([method,args]);return OPEN;},{now:NOW});
 const candidate=await readOpenClaimComment({comment,problem:viaRead,commentId:501});
 assert.equal(candidate.claim.policy,OLD_POLICY_HASH);
 assert.deepEqual(calls,[['get_policy_grace',[]]]);
});

// ------------------------------------------------------------------ wallet intake pins the policy of its deployment day
test('a wallet intake deployed under a prior policy of the same ledger keeps working after a rotation',t=>{
 const {problem}=movedProblem(t);
 const intake=(policy)=>({chainId:61999,contract:address('7'),deployer:address('8'),deploymentTx:'0x'+'ab'.repeat(32),
  codeHash:sha256(fs.readFileSync(path.join(ROOT,'contracts/wallet_intake.py'))),
  config:{version:'wallet-intake-v1',problem:problem.deployment.problem,repository:problem.deployment.repository,ledger:problem.deployment.contract,policy}});
 const write=value=>fs.writeFileSync(path.join(problem.root,'.open-math/wallet-intake.json'),json(value));
 write(intake(OLD_POLICY_HASH));
 assert.equal(walletIntake(problem,{}).contract,address('7'));
 write(intake(problem.policyHash));
 assert.equal(walletIntake(problem,{}).contract,address('7'));
 write(intake(hash('7')));
 assert.throws(()=>walletIntake(problem,{}),/does not match the reviewed track/);
 write({...intake(OLD_POLICY_HASH),config:{...intake(OLD_POLICY_HASH).config,ledger:address('5')}});
 assert.throws(()=>walletIntake(problem,{}),/does not match the reviewed track/);
});

// ================================================================== mutation killers
const retired=reason=>({...M,retired:{reason}});

test('KILL J05/J06: prior_art.external_result must be exactly external- plus 32 lowercase hex, as a string',()=>{
 for(const bad of ['external-'+'a'.repeat(31),'external-'+'a'.repeat(33),'external-'+'a'.repeat(32)+'0',[KEY],{toString:()=>KEY}])
  assert.throws(()=>validateMilestoneConfig({...M,prior_art:{external_result:bad,holdback_bps:100}}),/prior_art/,JSON.stringify(bad));
});

test('KILL J10/J11/J13/J14: marker reason is 20..2000 chars inclusive',()=>{
 for(const [len,ok] of [[19,false],[20,true],[2000,true],[2001,false]]){
  const run=()=>validateMilestoneConfig(retired('r'.repeat(len)),{allowRetirement:true});
  if(ok)assert.deepEqual(run(),M);else assert.throws(run,/retired marker/);
 }
});

test('KILL J29/J30: milestoneRetirements reads live claim state from claimed:true and ignores claimed_by:null',()=>{
 const marked=retired(REASON);
 assert.throws(()=>milestoneRetirements([{...M,claimed:true}],[marked]),/claimed and cannot be retired/);
 assert.deepEqual(milestoneRetirements([{...M,claimed:false,claimed_by:null,merge_commit:null}],[marked]),[{id:M.id,reason:REASON}]);
 assert.deepEqual(milestoneRetirements([{...M,claimed_by:null}],[marked]),[{id:M.id,reason:REASON}]);
});

test('KILL J43: a hand-built malformed gracePolicy is refused even when the claim carries the same junk',t=>{
 const {problem}=movedProblem(t);
 for(const junk of ['nothex','0'.repeat(63),OLD_POLICY_HASH.toUpperCase()])
  assert.throws(()=>validateOpenClaim(claimFor(problem,junk),{...problem,gracePolicy:junk},{now:NOW}),/wrong repository, rules or worker pin/,junk);
});
