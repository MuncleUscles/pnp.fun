// A live ResearchV6 ledger moved to a new policy in place (rotate_policy): history keeps the
// old policy hash, new claims use only the current one, and the native config check stays exact.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {FULL_LEAN} from '../src/full-lean.mjs';
import {
 loadOpenProblem,openLedgerPolicies,openNativeConfiguration,requireOpenConfiguration,sha256,validateOpenClaim,
 validateOpenRecordOrigin,readOpenRecordInheritance,
} from '../src/open-research.mjs';
import {validateSnapshotRecord} from '../src/open-snapshot.mjs';
import {requireOpenRecord,V6_HEADER_FIELDS} from '../github/open-worker.mjs';
import {collectInitiativeActivity,initiativeIds} from '../public/open/initiative-activity.mjs';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};
import {digest} from '../src/security.mjs';
import {ROOT,json,hash,commit,address,KECCAK,EVM,v8Policy,OLD_POLICY_HASH,writeProblem,tempDir,movedProblem} from './fixtures/open-v6-moved.mjs';


function evidence(problem,policy,extra={}){
 const d=problem.deployment;
 return {id:'pr-3-aaaaaaaaaaaa-bbbbbbbbbbbb',problem:d.problem,policy,protocol_commit:commit('c'),worker_commit:commit('c'),contract:d.contract,
  repository:d.repository,branch:d.branch,pr:3,head:commit('d'),base:commit('e'),wallet:address('a'),claim_digest:hash('1'),
  submission_hash:hash('2'),github_author_id:5,statement_hash:hash('3'),proposition_hash:hash('4'),artifact_hash:hash('6'),bundle_hash:hash('6'),
  kind:'algorithm',evidence_kind:'formal',artifact_path:'research/artifacts/x.json',dependencies:[],verified_dependencies:[],verification:'verified',
  claim:'A reviewed historical claim.',context:'{}',research_direction:'ratchets',formal_statement:'theorem t : True',...extra};
}

// ------------------------------------------------------------------ deployment validation

test('priorPolicyHashes: accepted on protocolVersion 6, exposed with the current policy first',t=>{
 const {problem}=movedProblem(t);
 assert.deepEqual(problem.deployment.priorPolicyHashes,[OLD_POLICY_HASH]);
 assert.deepEqual(openLedgerPolicies(problem),[problem.policyHash,OLD_POLICY_HASH]);
 // Without the field only the current policy belongs to the ledger.
 const dir=tempDir(t);writeProblem(dir,v8Policy([KECCAK,EVM]));
 const plain=loadOpenProblem(dir);
 assert.deepEqual(openLedgerPolicies(plain),[plain.policyHash]);
});

test('priorPolicyHashes: malformed lists are rejected',t=>{
 const dir=tempDir(t),current=sha256(json(v8Policy([KECCAK,EVM])));
 for(const value of [[],'x',OLD_POLICY_HASH,[OLD_POLICY_HASH,OLD_POLICY_HASH],[OLD_POLICY_HASH.toUpperCase()],['0x'+OLD_POLICY_HASH.slice(2)],
  [hash('a').slice(1)],[null],[current],[OLD_POLICY_HASH,current],Array.from({length:17},(_,i)=>i.toString(16).padStart(64,'0'))]){
  writeProblem(dir,v8Policy([KECCAK,EVM]),{priorPolicyHashes:value});
  assert.throws(()=>loadOpenProblem(dir),/priorPolicyHashes/,JSON.stringify(value).slice(0,80));
 }
 writeProblem(dir,v8Policy([KECCAK,EVM]),{priorPolicyHashes:Array.from({length:16},(_,i)=>(i+1).toString(16).padStart(64,'0'))});
 assert.equal(loadOpenProblem(dir).deployment.priorPolicyHashes.length,16);
});

test('priorPolicyHashes: rejected on a protocolVersion 5 deployment',t=>{
 const dir=tempDir(t);
 const v7={...v8Policy([]),version:7,checker:FULL_LEAN.checker};delete v7.ratchets;
 writeProblem(dir,v7,{protocolVersion:5,codeHash:sha256(fs.readFileSync(path.join(ROOT,'contracts/research_v5.py'))),upgrader:undefined,initialCodeHash:undefined,priorPolicyHashes:[OLD_POLICY_HASH]});
 assert.throws(()=>loadOpenProblem(dir),/require protocolVersion 6/);
 writeProblem(dir,v7,{protocolVersion:5,codeHash:sha256(fs.readFileSync(path.join(ROOT,'contracts/research_v5.py'))),upgrader:undefined,initialCodeHash:undefined});
 assert.equal(loadOpenProblem(dir).deployment.protocolVersion,5);
});

// ------------------------------------------------------------------ historical records

test('a record credited under a listed prior policy validates as this ledger\'s own history',async t=>{
 const {problem}=movedProblem(t);
 const record={evidence:evidence(problem,OLD_POLICY_HASH),status:'credited',credited_points:'10',digest:hash('8'),verdict:null};
 assert.deepEqual(validateOpenRecordOrigin(record,record.evidence.id,problem),{inherited:false});
 assert.deepEqual(await readOpenRecordInheritance(record,record.evidence.id,problem),{inherited:false});
 const impact={downstream:record.evidence.id,status:'not-requested'};
 // get(key) returns the compact v6 header plus the credited prior card, never the claim text itself.
 const {claim,context,research_direction,formal_statement,...header}=record.evidence;
 const compact={...record,evidence:header,prior_card:{id:header.id,claim,formal_statement,statement_hash:header.statement_hash,artifact_hash:header.artifact_hash,evidence_kind:'formal'}};
 assert.equal(validateSnapshotRecord(compact,impact,record.evidence.id,problem),compact);
 assert.throws(()=>validateSnapshotRecord(record,impact,record.evidence.id,problem),/not a compact header/);
 // Current-policy records still validate.
 const current={...record,evidence:{...record.evidence,policy:problem.policyHash}};
 assert.deepEqual(validateOpenRecordOrigin(current,current.evidence.id,problem),{inherited:false});
});

test('a record under an unknown policy, or a prior policy the deployment does not list, is rejected',async t=>{
 const {problem,old}=movedProblem(t);
 const record={evidence:evidence(problem,hash('e')),status:'credited',credited_points:'10',digest:hash('8'),verdict:null};
 assert.throws(()=>validateOpenRecordOrigin(record,record.evidence.id,problem),/record policy mismatch/);
 await assert.rejects(readOpenRecordInheritance(record,record.evidence.id,problem),/record policy mismatch/);
 const unlisted={...problem,deployment:{...problem.deployment,priorPolicyHashes:undefined}};
 const historical={...record,evidence:{...record.evidence,policy:OLD_POLICY_HASH}};
 assert.throws(()=>validateOpenRecordOrigin(historical,historical.evidence.id,unlisted),/record policy mismatch/);
 // The new policy is not a "prior" of the old deployment.
 const future={...record,evidence:{...record.evidence,policy:problem.policyHash}};
 assert.throws(()=>validateOpenRecordOrigin(future,future.evidence.id,old),/record policy mismatch/);
 // priorPolicyHashes is a ResearchV6-only field even when a caller builds the object by hand.
 const v5={...problem,deployment:{...problem.deployment,protocolVersion:5}};
 assert.throws(()=>validateOpenRecordOrigin(historical,historical.evidence.id,v5),/record policy mismatch/);
 // A foreign ledger's record cannot borrow a prior policy.
 const foreign={...historical,evidence:{...historical.evidence,contract:address('9')}};
 assert.throws(()=>validateOpenRecordOrigin(foreign,foreign.evidence.id,problem),/foreign contract/);
});

test('requireOpenRecord binds a historical compact header to its signed evidence, whatever its policy',t=>{
 const {problem}=movedProblem(t);
 const full={...evidence(problem,OLD_POLICY_HASH),verified_trunk_dependencies:[]};
 const evidenceJSON=JSON.stringify(full),header=Object.fromEntries([...V6_HEADER_FIELDS,'verified_trunk_dependencies'].map(key=>[key,full[key]]));
 const record={digest:digest(evidenceJSON),evidence_digest:digest(evidenceJSON),evidence:{...header,pr:'3',github_author_id:'5'}};
 assert.equal(requireOpenRecord(record,evidenceJSON,{protocolVersion:6}),record);
 // Restamping the header with the new policy would break the binding.
 assert.throws(()=>requireOpenRecord({...record,evidence:{...record.evidence,policy:problem.policyHash}},evidenceJSON,{protocolVersion:6}),/differ from signed verifier evidence/);
});

test('new claims must use the current policy hash; a prior policy is history only',t=>{
 const {problem}=movedProblem(t),d=problem.deployment,now=Date.now();
 const claim={version:4,domain:d.origin,chainId:d.chainId,problem:d.problem,repository:d.repository,pr:7,head:commit('a'),base:commit('b'),
  branch:d.branch,contract:d.contract,policy:problem.policyHash,submission_path:'research/submissions/x.json',submission_hash:hash('2'),
  wallet:address('a'),nonce:'0'.repeat(32),expires:now+300000,protocol_commit:problem.descriptor.protocol.commit};
 assert.equal(validateOpenClaim(claim,problem,{now}),claim);
 assert.throws(()=>validateOpenClaim({...claim,policy:OLD_POLICY_HASH},problem,{now}),/wrong repository, rules or worker pin/);
});

// ------------------------------------------------------------------ live configuration after rotate_policy

const upgradeState=problem=>({upgrader:problem.deployment.upgrader,upgrades_frozen:false,code_revision:'2',current_code_hash:problem.deployment.codeHash});
const nativeRead=(config,state)=>async method=>method==='get_config'?config:method==='get_upgrade_state'?state:assert.fail(method);
const nativeInts=config=>({...config,window:String(config.window),minimum_account_age_days:String(config.minimum_account_age_days),
 ratchets:config.ratchets.map(r=>({...r,baseline_value:String(r.baseline_value),min_step_delta:String(r.min_step_delta),hard_bound:String(r.hard_bound)}))});

test('the post-rotate_policy live config (constructor + new policy + appended ratchets) passes the exact check',async t=>{
 const {old,problem}=movedProblem(t);
 const constructor=openNativeConfiguration(old);
 assert.deepEqual(constructor.ratchets,[KECCAK]);
 assert.equal(constructor.policy,OLD_POLICY_HASH);
 // a ratchets-only rotate_policy rewrites just policy and ratchets; every other constructor field stays.
 const enrolled=nativeInts({...constructor,policy:problem.policyHash,ratchets:[...constructor.ratchets,EVM]});
 assert.equal(await requireOpenConfiguration(problem,nativeRead(enrolled,upgradeState(problem))),enrolled);
 // Before enrollment the moved problem does not match the live ledger (the worker must stop).
 await assert.rejects(requireOpenConfiguration(problem,nativeRead(nativeInts(constructor),upgradeState(problem))),/native configuration or role mismatch/);
 // Policy moved without the ratchets, or ratchets without the policy.
 await assert.rejects(requireOpenConfiguration(problem,nativeRead(nativeInts({...constructor,policy:problem.policyHash}),upgradeState(problem))),/mismatch/);
 await assert.rejects(requireOpenConfiguration(problem,nativeRead(nativeInts({...constructor,ratchets:[KECCAK,EVM]}),upgradeState(problem))),/mismatch/);
 // A prior policy is never accepted as the live policy.
 await assert.rejects(requireOpenConfiguration(problem,nativeRead({...enrolled,policy:OLD_POLICY_HASH},upgradeState(problem))),/mismatch/);
});

test('a live config whose enrolled ratchet prefix was altered or reordered is rejected',async t=>{
 const {problem}=movedProblem(t);
 const config=openNativeConfiguration(problem),state=upgradeState(problem);
 for(const ratchets of [[{...KECCAK,min_step_delta:65},EVM],[{...KECCAK,reference_hash:hash('0')},EVM],[EVM,KECCAK],[KECCAK],[KECCAK,EVM,{...EVM,id:'extra-evm'}]])
  await assert.rejects(requireOpenConfiguration(problem,nativeRead({...config,ratchets},state)),/native configuration or role mismatch/,JSON.stringify(ratchets.map(r=>r.id)));
 // Other constructor fields stay pinned too.
 await assert.rejects(requireOpenConfiguration(problem,nativeRead({...config,initial_code_hash:hash('6')},state)),/mismatch/);
});

// ------------------------------------------------------------------ public initiative counts

test('initiative activity counts ratchet records instead of failing the whole track',async()=>{
 const track='pq-ratchets';
 assert.ok(initiativeIds.includes(track));
 const readers=Object.fromEntries(initiativeIds.map(id=>[id,async(method,args)=>{
  const count=id===track?1:0;
  if(method==='list_contributions')return {total:count,items:Array.from({length:count},(_,n)=>'key-'+n).slice(args[0],args[0]+args[1])};
  return {status:'credited',evidence:{id:args[0],repository:'MuncleUscles/'+id,problem:id,branch:'research',contract:deployments[id].ledger,
   policy:deployments[id].policy,evidence_kind:'ratchet',verification:'verified',github_author_id:'7'}};
 }]));
 const activity=await collectInitiativeActivity(readers);
 assert.deepEqual(activity.tracks[track].rows.map(row=>[row.id,row.creditedProof,row.final]),[['key-0',false,true]]);
});

test('initiative activity counts a record the ledger inherited from its paged predecessor, and no other foreign record',async()=>{
 // keccak-proving moved to a ResearchV6 ledger that imported the earlier ledger's records as filed:
 // they name the earlier contract and its policy. An expired one is read again on every build.
 const track=initiativeIds.find(id=>deployments[id].pagedPredecessor);
 assert.ok(track,'a track with a paged predecessor');
 const from=deployments[track].pagedPredecessor.address,earlierPolicy='2'.repeat(64),calls=[];
 const readersFor=(contract,origin)=>Object.fromEntries(initiativeIds.map(id=>[id,async(method,args)=>{
  const count=id===track?1:0;
  if(method==='list_contributions')return {total:count,items:Array.from({length:count},(_,n)=>'key-'+n).slice(args[0],args[0]+args[1])};
  if(method==='get_inheritance'){calls.push(args[0]);return origin;}
  return {status:'expired',evidence:{id:args[0],repository:'MuncleUscles/'+id,problem:id,branch:'research',contract,
   policy:earlierPolicy,evidence_kind:'formal',verification:'verified',github_author_id:'7'}};
 }]));
 const page={inherited:true,predecessor:from.toLowerCase(),page:3,original_record_hash:'a'.repeat(64),original_impact_hash:'b'.repeat(64),record_hash:'c'.repeat(64)};
 const activity=await collectInitiativeActivity(readersFor(from,page));
 assert.deepEqual(activity.tracks[track].rows.map(row=>[row.id,row.creditedProof,row.final]),[['key-0',false,false]]);
 assert.deepEqual(calls,['key-0']);
 // The RPC may hand the answer back as a map.
 assert.equal((await collectInitiativeActivity(readersFor(from,new Map(Object.entries(page))))).tracks[track].rows.length,1);
 // Not when the ledger does not vouch for it, names another predecessor, or the record names a third contract.
 const rejected=/belongs to another ledger/;
 await assert.rejects(collectInitiativeActivity(readersFor(from,{inherited:false})),rejected);
 await assert.rejects(collectInitiativeActivity(readersFor(from,{...page,predecessor:'0x'+'9'.repeat(40)})),rejected);
 await assert.rejects(collectInitiativeActivity(readersFor(from,undefined)),rejected);
 calls.length=0;
 await assert.rejects(collectInitiativeActivity(readersFor('0x'+'8'.repeat(40),page)),rejected);
 assert.deepEqual(calls,[]);
 // A record on the track's own ledger still needs one of its own policies.
 await assert.rejects(collectInitiativeActivity(readersFor(deployments[track].ledger,page)),rejected);
});
