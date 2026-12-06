// Policy v8 + ResearchV6 (protocol 6): validation, ratchet evidence, worker 3-tx path,
// superseded-ratchet pre-merge guard, and paged-migration parity with the contract source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {abi} from 'genlayer-js';
import {FULL_LEAN,V7_LIBRARIES} from '../src/full-lean.mjs';
import {
 assertOpenConfiguration,assertOpenUpgradeState,loadOpenProblem,openContractSource,openNativeConfiguration,sha256,
 validateOpenArtifactBytes,validateOpenConstructor,validateOpenSubmission,validatePagedPredecessor,
} from '../src/open-research.mjs';
import {
 MAX_RATCHET_SUMMARY,policyEvidenceKinds,ratchetBeats,validatePolicyV8Ratchets,validateRatchetSummary,
} from '../src/ratchet.mjs';
import {ratchetResult,validateOpenResult,nativeRatchetConfig} from '../github/open-verify.mjs';
import {completeOpenContribution,openReleaseMethod,reconcileOpenImpact,requireOpenRecord,runOpenV6Decision,V6_HEADER_FIELDS} from '../github/open-worker.mjs';
import {StudioAuthorityV6} from '../src/studio.mjs';
import {digest} from '../src/security.mjs';
import {buildMigrationPages,migrationSeed} from '../src/open-v6-migration.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const json=value=>JSON.stringify(value,null,2)+'\n';
const hash=ch=>ch.repeat(64);
const commit=ch=>ch.repeat(40);
const address=ch=>'0x'+ch.repeat(40);
const hex=bytes=>createHash('sha256').update(bytes).digest('hex');

const KECCAK={id:'keccak24',metric:'and_gates',direction:'minimize',baseline_value:38400,min_step_delta:64,hard_bound:1600,
 checker:'keccak24-circuit-v1',reference_hash:'7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'};
const EVM={id:'whir-pcs-fold-evm',metric:'exec_gas',direction:'minimize',baseline_value:127842,min_step_delta:1280,hard_bound:3000,
 checker:'evm-equivalence-v1',reference_hash:'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2'};

function v8Policy(overrides={}){
 return {version:8,problem:'keccak-proving',repository:'MuncleUscles/keccak-proving',branch:'research',
  objective:'Reduce the proving cost of Keccak-f[1600] with machine-checked equivalence to FIPS-202.',
  toolchain:FULL_LEAN.toolchain,allowed_axioms:FULL_LEAN.axioms,admission:'open',
  notes:'Policy v8: Lean v7 pins plus enrolled quantitative equivalence ratchets.',
  mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},
  libraries:structuredClone(V7_LIBRARIES),checker:'hybrid-lean-and-ratchet-v1',ratchets:[KECCAK,EVM],...overrides};
}

function v6Deployment(policyHash,overrides={}){
 return {protocolVersion:6,problem:'keccak-proving',repository:'MuncleUscles/keccak-proving',branch:'research',chainId:61999,
  contract:address('1'),codeHash:sha256(fs.readFileSync(path.join(ROOT,'contracts/research_v6.py'))),verifier:address('2'),executor:address('3'),
  upgrader:address('c'),origin:'https://example.invalid',windowSeconds:300,minimumGitHubAccountAgeDays:30,appId:1,verifierAppId:2,
  legacyLedgers:[],policyHash,...overrides};
}

function writeProblem(dir,policy,deploymentOverrides,{deployment=true}={}){
 fs.mkdirSync(path.join(dir,'.open-math'),{recursive:true});
 const policyBytes=json(policy),policyHash=sha256(policyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),policyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({schemaVersion:5,id:policy.problem,repository:policy.repository,branch:'research',
  configBranch:'main',protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},policy:{path:'.open-math/open-policy.json',sha256:policyHash}}));
 if(deployment)fs.writeFileSync(path.join(dir,'.open-math/open-deployment.json'),json(v6Deployment(policyHash,deploymentOverrides)));
 return policyHash;
}

function tempDir(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'open-v6-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
}

// ------------------------------------------------------------------ policy v8 + protocol 6

test('policy v8 hybrid + ResearchV6 deployment builds the exact v6 constructor with cold upgrader and ratchets',t=>{
 const dir=tempDir(t);
 writeProblem(dir,v8Policy());
 const problem=loadOpenProblem(dir);
 const config=openNativeConfiguration(problem);
 assert.equal(config.version,6);
 assert.equal(config.upgrader,address('c'));
 assert.deepEqual(config.ratchets,[KECCAK,EVM]);
 assert.equal(Object.hasOwn(config,'predecessor'),false);
 assert.equal(validateOpenConstructor(config),config);
 assert.equal(openContractSource(problem.deployment),'contracts/research_v6.py');
 assert.deepEqual(policyEvidenceKinds(problem.policy),['formal','ratchet','research-note']);
 // Native reads: decimal-string ints, checksum-case roles.
 const native={...config,window:'300',minimum_account_age_days:'30',upgrader:address('C'),verifier:address('2').toUpperCase().replace('0X','0x'),
  ratchets:config.ratchets.map(r=>({...r,baseline_value:String(r.baseline_value),min_step_delta:String(r.min_step_delta),hard_bound:String(r.hard_bound)}))};
 assert.equal(assertOpenConfiguration(native,config),native);
 assert.throws(()=>assertOpenConfiguration({...native,upgrader:address('d')},config),/role mismatch/);
 assert.throws(()=>assertOpenConfiguration({...native,ratchets:[KECCAK]},config),/role mismatch/);
 assert.throws(()=>assertOpenConfiguration({...native,ratchets:[{...KECCAK,reference_hash:hash('0')},EVM]},config),/role mismatch/);
});

test('ResearchV6 deployments require a cold upgrader distinct from both hot CI keys',t=>{
 const dir=tempDir(t);
 for(const [overrides,error] of [
  [{upgrader:undefined},/cold upgrader/],[{upgrader:address('2')},/cold upgrader/],[{upgrader:address('3').toUpperCase().replace('0X','0x')},/cold upgrader/],
  [{upgrader:address('0')},/cold upgrader/],[{predecessor:{address:address('9')}},/pagedPredecessor, not predecessor/],
  [{initialCodeHash:'A'.repeat(64)},/initial code hash/],[{freezeOnDeploy:'yes'},/freezeOnDeploy/],
  [{protocolVersion:5},/policy v8 requires a ResearchV6/],
 ]){
  writeProblem(dir,v8Policy(),overrides);
  assert.throws(()=>loadOpenProblem(dir),error,JSON.stringify(overrides));
 }
 // v5 deployments cannot carry v6-only fields.
 const v7={...v8Policy(),version:7,checker:FULL_LEAN.checker};delete v7.ratchets;
 writeProblem(dir,v7,{protocolVersion:5,codeHash:sha256(fs.readFileSync(path.join(ROOT,'contracts/research_v5.py')))});
 assert.throws(()=>loadOpenProblem(dir),/require protocolVersion 6/);
});

test('policy v8 checker modes and ratchet schema mirror the contract exactly',()=>{
 assert.deepEqual(validatePolicyV8Ratchets(v8Policy()),[KECCAK,EVM]);
 assert.deepEqual(validatePolicyV8Ratchets(v8Policy({checker:'equivalence-ratchet-v1'})).map(r=>r.id),['keccak24','whir-pcs-fold-evm']);
 assert.deepEqual(policyEvidenceKinds(v8Policy({checker:'equivalence-ratchet-v1'})),['ratchet','research-note']);
 const leanOnly=v8Policy({checker:'serialized-kernels-v1'});delete leanOnly.ratchets;
 assert.deepEqual(validatePolicyV8Ratchets(leanOnly),[]);
 assert.deepEqual(policyEvidenceKinds(leanOnly),['formal','research-note']);
 for(const [policy,error] of [
  [v8Policy({checker:'serialized-kernels-v1'}),/Lean-only v8 policy cannot enroll/],
  [v8Policy({checker:'equivalence-ratchet-v1',ratchets:[]}),/at least one ratchet/],
  [v8Policy({checker:'open-mathematics-v5'}),/policy v8 checker/],
  [v8Policy({ratchets:Array.from({length:33},(_,i)=>({...KECCAK,id:'r'+i}))}),/bounded ratchet list/],
  [v8Policy({ratchets:[KECCAK,KECCAK]}),/unique ratchet slug/],
  [v8Policy({ratchets:[{...KECCAK,reference_hash:undefined}]}),/exact ratchet fields/],
  [v8Policy({ratchets:[{...KECCAK,extra:1}]}),/exact ratchet fields/],
  [v8Policy({ratchets:[{...KECCAK,checker:'Bad Checker'}]}),/pinned ratchet checker/],
  [v8Policy({ratchets:[{...KECCAK,hard_bound:38350}]}),/at least one step/],
  [v8Policy({ratchets:[{...KECCAK,min_step_delta:0}]}),/integer ratchet/],
  [v8Policy({ratchets:[{...KECCAK,baseline_value:'38400'}]}),/integer ratchet/],
  [v8Policy({ratchets:[{...KECCAK,checker:'keccak24-circuit-v9'}]}),/unknown ratchet checker backend/],
 ]){
  const clean=JSON.parse(JSON.stringify(policy));
  assert.throws(()=>validatePolicyV8Ratchets(clean),error);
 }
});

test('paged predecessor commitments are validated like the v6 constructor',()=>{
 const p={chain_id:61999,address:address('6'),count:17,pages:2,root:hash('1')};
 assert.equal(validatePagedPredecessor(p,{contract:address('1')}),p);
 assert.throws(()=>validatePagedPredecessor({...p,pages:1}),/pages of sixteen/);
 assert.throws(()=>validatePagedPredecessor({...p,count:4097,pages:257}),/pages of sixteen/);
 assert.throws(()=>validatePagedPredecessor({...p,chain_id:1}),/exact paged predecessor/);
 assert.throws(()=>validatePagedPredecessor(p,{contract:address('6')}),/migrate from itself/);
 assert.throws(()=>validatePagedPredecessor(p,{legacyLedgers:[{address:address('6')}]}),/historical ledger/);
 assert.throws(()=>validatePagedPredecessor({...p,count:0,pages:0}),/empty predecessor root/);
 assert.ok(validatePagedPredecessor({...p,count:0,pages:0,root:migrationSeed(address('6'),0)}));
});

test('live code identity: only the reviewed (or upgraded and re-reviewed) source hash is accepted',()=>{
 const d={codeHash:hash('a'),upgrader:address('c')};
 const base={upgrader:address('C'),upgrades_frozen:false,code_revision:'1',current_code_hash:''};
 assert.ok(assertOpenUpgradeState(base,d));
 assert.ok(assertOpenUpgradeState({...base,current_code_hash:hash('a')},d));
 assert.ok(assertOpenUpgradeState({...base,code_revision:'3',current_code_hash:hash('a')},d));
 assert.throws(()=>assertOpenUpgradeState({...base,code_revision:'2',current_code_hash:''},d),/differs from the reviewed/);
 assert.throws(()=>assertOpenUpgradeState({...base,code_revision:'2',current_code_hash:hash('b')},d),/differs from the reviewed/);
 assert.throws(()=>assertOpenUpgradeState({...base,upgrader:address('d')},d),/live upgrader/);
 assert.ok(assertOpenUpgradeState({...base,upgrader:address('d'),upgrades_frozen:true},d));
});

// ------------------------------------------------------------------ ratchet submissions and evidence

function submission(overrides={}){
 return {schema_version:3,problem:'keccak-proving',kind:'algorithm',title:'Keccak-f[1600] circuit with fewer AND gates',
  claim:'A boolean netlist for Keccak-f[1600] that is miter-equivalent to FIPS-202 with fewer AND gates than the baseline.',
  novelty:'Shares chi-step AND gates across lanes via a basis change that the checker verifies at every round boundary.',
  prior_art:[],research_direction:'Gate-count reduction for Keccak arithmetization',
  provenance:{mode:'discovery',sources:[],discovery_basis:'Independent search over chi-layer basis transformations, verified by the pinned miter; no exhaustive literature search.'},
  evidence:{kind:'ratchet',artifact_path:'research/artifacts/keccak-shared-chi.json',reproduce:'python3 scripts/verify_ratchet.py --checker keccak24-circuit-v1 ...',ratchet:'keccak24'},
  dependencies:[],attribution:{wallet:address('a'),contributions:'Designed the shared chi netlist and ran the pinned checker.'},
  limitations:'Only the AND count is reduced; XOR count and depth are not optimized.',...overrides};
}

test('ratchet submissions require an enrolled ratchet, a ratchet research kind and an artifacts JSON path',t=>{
 const dir=tempDir(t);writeProblem(dir,v8Policy());
 const problem=loadOpenProblem(dir),wallet=address('a');
 assert.ok(validateOpenSubmission(submission(),{wallet,problem}));
 assert.throws(()=>validateOpenSubmission(submission({evidence:{...submission().evidence,ratchet:'unknown'}}),{wallet,problem}),/not enrolled/);
 assert.throws(()=>validateOpenSubmission(submission({kind:'lemma'}),{wallet,problem}),/algorithm, construction or infrastructure/);
 assert.throws(()=>validateOpenSubmission(submission({evidence:{...submission().evidence,artifact_path:'research/notes/x.md'}}),{wallet,problem}),/artifact path/);
 const noRatchet={...submission().evidence};delete noRatchet.ratchet;
 assert.throws(()=>validateOpenSubmission(submission({evidence:noRatchet}),{wallet,problem}),/explicit evidence kind/);
 const ratchetOnly={...problem,policy:v8Policy({checker:'equivalence-ratchet-v1'})};
 const formal=submission({kind:'lemma',evidence:{kind:'formal',artifact_path:'research/artifacts/x.json',reproduce:'pnp check --lean on the bundle artifact'}});
 assert.throws(()=>validateOpenSubmission(formal,{wallet,problem:ratchetOnly}),/not accepted by this track/);
 // Raw ratchet artifacts may be megabytes (data only), unlike formal bundles.
 const big=Buffer.from(JSON.stringify({format:'keccak24-circuit-v1',stages:[],pad:'x'.repeat(3_500_000)}));
 assert.equal(typeof validateOpenArtifactBytes(big,'ratchet'),'string');
 assert.throws(()=>validateOpenArtifactBytes(Buffer.from('{"format":"other"}'),'ratchet'),/known checker format/);
 assert.throws(()=>validateOpenArtifactBytes(big,'formal'),/32,768/);
});

const problemFor=()=>({policy:v8Policy(),policyHash:hash('p'),descriptor:{id:'keccak-proving',protocol:{commit:commit('c')}},
 deployment:{protocolVersion:6,contract:address('1')}});
const claimFor=()=>({problem:'keccak-proving',repository:'MuncleUscles/keccak-proving',head:commit('a'),base:commit('b'),protocol_commit:commit('c')});
const IMAGE='open-ratchet@sha256:'+hash('e');

function verifierOutput(artifactBytes,metricValue,cfg=KECCAK){
 return {result:'pass',mode:'isolated',checker:cfg.checker,verified:true,production_verified:true,verification:'verified',image:IMAGE,
  artifact_hash:hex(artifactBytes),ratchet:{id:cfg.id,checker:cfg.checker,metric:cfg.metric,metric_value:metricValue,reference_hash:cfg.reference_hash},
  report:{stages:24,and_gates:metricValue,proof:{cadical:'unsat',z3:'unsat'}},tools:{'z3-solver':'5.5.0.0'}};
}

test('a 3.5 MB 24-round circuit becomes a bounded on-chain summary bound to sha256(raw artifact)',()=>{
 const raw=Buffer.from(JSON.stringify({format:'keccak24-circuit-v1',stages:Array.from({length:24},(_,i)=>({rounds:1,gates:[['AND',i,i+1]],pad:'0'.repeat(145000)}))}));
 assert.ok(raw.length>3_400_000);
 const sub=submission(),problem=problemFor(),claim=claimFor();
 const result=ratchetResult({problem,claim,config:KECCAK,verifierResult:verifierOutput(raw,38240),artifactBytes:raw,submission:sub,image:IMAGE});
 assert.ok(Buffer.byteLength(result.proof)<=MAX_RATCHET_SUMMARY);
 assert.equal(result.artifact_hash,hex(raw));
 assert.equal(result.bundle_hash,hex(Buffer.from(result.proof)));
 const summary=validateRatchetSummary(result.proof,{...result,artifact_path:sub.evidence.artifact_path});
 assert.equal(summary.artifact_bytes,raw.length);
 assert.equal(summary.artifact_sha256,result.artifact_hash);
 assert.equal(validateOpenResult(result,{problem,claim,submission:sub}),result);
 // Tampering anywhere breaks the binding.
 assert.throws(()=>validateOpenResult({...result,artifact_hash:hash('0')},{problem,claim,submission:sub}),/mismatch|differs/);
 assert.throws(()=>validateOpenResult({...result,ratchet:{...result.ratchet,metric_value:38000}},{problem,claim,submission:sub}),/mismatch|differs/);
 assert.throws(()=>validateOpenResult({...result,ratchet:{...result.ratchet,reference_hash:hash('1')}},{problem,claim,submission:sub}),/reviewed policy/);
 assert.throws(()=>validateOpenResult({...result,axioms:[]},{problem,claim,submission:sub}),/Lean kernel results/);
 assert.throws(()=>validateRatchetSummary(result.proof,{...result,bundle_hash:hash('2'),artifact_path:sub.evidence.artifact_path}),/bundle_hash/);
 // Verifier output must be production, pinned and bound to the raw bytes.
 for(const bad of [{production_verified:false},{mode:'local-dev'},{image:'open-ratchet:latest'},{artifact_hash:hash('3')},{checker:'evm-equivalence-v1'}]){
  assert.throws(()=>ratchetResult({problem,claim,config:KECCAK,verifierResult:{...verifierOutput(raw,38240),...bad},artifactBytes:raw,submission:sub,image:IMAGE}));
 }
 assert.throws(()=>ratchetResult({problem,claim,config:KECCAK,verifierResult:verifierOutput(raw,1599),artifactBytes:raw,submission:sub,image:IMAGE}),/hard bound/);
});

test('EVM ratchet summaries carry a bounded Yul source excerpt for the jury',()=>{
 const source='object "Candidate" { code { /* optimized */ } }\n'+'// '.repeat(20000);
 const raw=Buffer.from(JSON.stringify({format:'evm-equivalence-v1',target:EVM.id,bytecode:'0x6000',source}));
 const sub=submission({evidence:{...submission().evidence,ratchet:EVM.id,artifact_path:'research/artifacts/chain-yul.json'}});
 const result=ratchetResult({problem:problemFor(),claim:claimFor(),config:EVM,verifierResult:verifierOutput(raw,121633,EVM),artifactBytes:raw,submission:sub,image:IMAGE});
 const summary=JSON.parse(result.proof);
 assert.equal(summary.target,EVM.id);
 assert.equal(summary.source_sha256,hex(Buffer.from(source)));
 assert.ok(summary.source_excerpt.length<=12000&&Buffer.byteLength(result.proof)<=MAX_RATCHET_SUMMARY);
});

test('the verifier requires the native ratchet config to equal the reviewed policy entry',async()=>{
 const problem=problemFor(),sub=submission();
 const live={...KECCAK,baseline_value:'38400',hard_bound:'1600',min_step_delta:'64',best_metric:'38000',best_record:'pr-1',improvements_count:'1'};
 const {config,best}=await nativeRatchetConfig({problem,submission:sub,readNative:async()=>live});
 assert.deepEqual(config,KECCAK);
 assert.equal(ratchetBeats(config,37936,best),true);
 assert.equal(ratchetBeats(config,37937,best),false);
 await assert.rejects(nativeRatchetConfig({problem,submission:sub,readNative:async()=>({...live,reference_hash:hash('9')})}),/differs from the reviewed policy/);
});

// ------------------------------------------------------------------ worker: ResearchV6 3-tx path

function evidenceJSONFor(id,{ratchet}={}){
 const e={id,problem:'keccak-proving',policy:hash('p'),protocol_commit:commit('c'),worker_commit:commit('c'),contract:address('1'),repository:'MuncleUscles/keccak-proving',
  branch:'research',pr:7,head:commit('a'),base:commit('b'),wallet:address('a'),claim_digest:hash('d'),submission_hash:hash('5'),github_author_id:11,
  claim_comment_id:12,claim_comment_created_at:'2026-12-01T00:00:00Z',github_account_created_at:1,github_account_type:'User',statement_hash:hash('6'),
  proposition_hash:hash('7'),artifact_hash:hash('8'),bundle_hash:hash('9'),verification:'verified',claim:'c'.repeat(40),kind:'algorithm',
  research_direction:'Gate-count reduction',provenance:{mode:'original',sources:[],discovery_basis:'x'},dependencies:[],verified_dependencies:[],
  formal_statement:'stmt',proof:'{}',context:'{}',evidence_kind:ratchet?'ratchet':'formal',artifact_path:'research/artifacts/x.json',
  ...(ratchet?{ratchet}:{}),related_contributions:[]};
 return JSON.stringify(e);
}

function nativeRecord(evidenceJSON,changes={}){
 const e=JSON.parse(evidenceJSON),d=digest(evidenceJSON);
 const header={...Object.fromEntries(V6_HEADER_FIELDS.map(k=>[k,e[k]])),verified_trunk_dependencies:[],provenance:{mode:'original'},...(e.ratchet?{ratchet:e.ratchet}:{})};
 return {evidence:header,digest:d,evidence_digest:d,status:'submitted',round:0,verdict:null,deadline:0,adjudication_started_round:0,adjudication_finished_round:-1,...changes};
}

// A small ResearchV6 state machine driven by the worker's exact calls.
function harness({ratchet,accept=true,best=38400,round=0,status='submitted'}={}){
 const id='pr-7-aaaaaaaaaaaa-bbbbbbbbbbbb';
 const evidenceJSON=evidenceJSONFor(id,{ratchet});
 const state={record:nativeRecord(evidenceJSON,{round,status}),impact:{downstream:id,status:'not-requested'},best};
 const sent=[],recovered=[],merges=[];
 const report={evidenceJSON,transactions:{register:{hash:'0xreg'}}};
 const verdict={accept,award:'400',reason_excerpt:accept?'Useful':'Not novel',evidence_refs:[id]};
 const tx=async(stage,method,args,recoverOnly=false)=>{
  if(recoverOnly){
   if(!report.transactions[stage])throw Object.assign(Error('missing '+stage),{code:'RECOVERY_STAGE_MISSING'});
   recovered.push({stage,method,args});return report.transactions[stage].hash;
  }
  sent.push({stage,method,args});report.transactions[stage]={hash:'0x'+sent.length,args};
  const r=state.record;
  if(method==='begin_adjudication'){assert.equal(args[1],r.round);r.adjudication_started_round=r.round;}
  else if(method==='adjudicate'){assert.equal(args.length,3);assert.equal(args[2],evidenceJSON);
   Object.assign(r,{status:'provisional',verdict,deadline:100,adjudication_finished_round:r.round});}
  else if(method==='finalize'){
   const superseded=accept&&r.evidence.ratchet&&!ratchetBeats(KECCAK,r.evidence.ratchet.metric_value,state.best);
   r.status=accept&&!superseded?'approved':'rejected';if(superseded)r.superseded=true;}
  else if(method==='confirm_merge'){assert.ok(['provisional','approved'].includes(r.status));
   // Mirrors ResearchV6.confirm_merge + _settle_reserve with no dependency: credited = initial_paid + returned = award_budget.
   Object.assign(r,{status:'credited',credited_points:'400',award_budget:'400',initial_paid:'320',impact_reserve:'80',reserve_returned:'80',reserve_settled:true,merge_commit:args[2]});
   state.impact={downstream:id,source_digest:r.digest,status:'settled',budget:80,returned_points:'80',eligible:[],round:0};}
  else if(method==='review_impact')throw Error('review_impact must not be sent on the auto-settled path');
  else throw Error('unexpected '+method);
  return report.transactions[stage].hash;
 };
 const native=async(method,args)=>{
  if(method==='get')return structuredClone(state.record);
  if(method==='get_impact')return structuredClone(state.impact);
  if(method==='get_ratchet')return {...KECCAK,best_metric:state.best,best_record:null,improvements_count:0};
  throw Error('unexpected read '+method);
 };
 const recordState=async({settledImpact}={})=>{
  const record=requireOpenRecord(await native('get',[id]),evidenceJSON,{settledImpact,protocolVersion:6});
  report.record=record;report.status=record.status;if(settledImpact)report.impact=settledImpact;return record;
 };
 const github={pr:async()=>({merged:false,head:{sha:commit('a')},base:{sha:commit('b'),ref:'research'}})};
 const mergeAccepted=async record=>{
  merges.push(record.status);report.mergeCommit=commit('f');
  await tx('merge','confirm_merge',[id,commit('a'),commit('f')]);
  return {status:'credited',mergeCommit:commit('f')};
 };
 const save=async()=>{};
 const run=()=>runOpenV6Decision({id,report,claim:{pr:7,head:commit('a')},native,tx,recordState,waitWindow:async()=>{},github,
  expireIfStale:async()=>false,mergeAccepted,
  reconcileImpact:record=>reconcileOpenImpact({id,record,report,native,tx,waitWindow:async()=>{},recordState,save,witness:evidenceJSON})});
 return {id,state,sent,recovered,merges,report,run,evidenceJSON};
}

test('ResearchV6 worker happy path is register -> adjudicate(witness) -> confirm_merge (no begin, finalize or review_impact)',async()=>{
 const h=harness();
 const {record,rejected}=await h.run();
 assert.equal(rejected,false);
 assert.equal(record.status,'credited');
 const methods=['register',...h.sent.map(s=>s.method)];
 assert.deepEqual(methods,['register','adjudicate','confirm_merge']);
 assert.deepEqual(h.sent[0].args,[h.id,0,h.evidenceJSON]);
 for(const forbidden of ['begin_adjudication','finalize','review_impact'])assert.equal(h.sent.some(s=>s.method===forbidden),false,forbidden);
 assert.deepEqual(h.merges,['provisional']);
 assert.equal(h.report.impact.status,'settled');
 assert.equal(h.report.record.reserve_settled,true);
});

test('ResearchV6 completion reports points clarity (auto-settled reserve: credited == budget) and notifies stale sibling claims',async()=>{
 const h=harness();
 await h.run();
 const calls=[],posted=[];
 const native=async(method,args)=>{calls.push([method,args]);if(method==='get_points')return '915';throw Error('unexpected '+method);};
 // One sibling PR is still based on the pre-merge head; the GitHub double records the notifier's reads.
 const github={
  branchHead:async()=>commit('f'),
  request:async(url,opts)=>{
   if(url.startsWith('/pulls?state=open&base=research'))return [{number:7,base:{sha:commit('b')},user:{id:11}},{number:9,base:{sha:commit('b')},user:{id:12}}];
   if(url==='/issues/9/comments?per_page=100')return [];
   if(opts?.method==='POST'){posted.push(url);return {};}
   throw Error('unexpected '+url);
  }};
 let saves=0;
 const problem={deployment:{branch:'research',protocolVersion:6}};
 await completeOpenContribution({report:h.report,claim:{pr:7,wallet:address('a')},native,save:async()=>{saves++;},github,problem,readEvidence:async()=>null});
 assert.deepEqual(calls,[['get_points',[address('a')]]]);
 assert.equal(h.report.walletTotalPoints,'915');
 assert.equal(h.report.points,'915');
 assert.equal(h.report.prAwardBudget,'400');
 assert.equal(h.report.prCreditedPoints,h.report.prAwardBudget);
 assert.equal(h.report.mergeCommit,commit('f'));
 assert.ok(saves>=1);
 assert.deepEqual(posted,[],'sibling without a signed claim is read but not commented on');
 assert.equal(h.report.supersededNotified,true);
 // Siblings are scanned once per merge: a later completion pass does not re-scan them.
 const notifier=[];const tracing={...github,request:async(url,opts)=>{notifier.push(url);return github.request(url,opts);}};
 await completeOpenContribution({report:h.report,claim:{pr:7,wallet:address('a')},native,save:async()=>{},github:tracing,problem,readEvidence:async()=>null});
 assert.deepEqual(notifier,[]);
 // The notifier ran: it listed open PRs and read the stale sibling's comments (not the merged PR's).
 delete h.report.supersededNotified;
 await completeOpenContribution({report:h.report,claim:{pr:7,wallet:address('a')},native,save:async()=>{},github:tracing,problem,readEvidence:async()=>null});
 assert.deepEqual(notifier,['/pulls?state=open&base=research&per_page=100&page=1','/issues/9/comments?per_page=100']);
 delete h.report.supersededNotified;
 // A notifier failure never fails the completed merge.
 const broken={request:async()=>{throw Error('GitHub 502');}};
 await completeOpenContribution({report:h.report,claim:{pr:7,wallet:address('a')},native,save:async()=>{},github:broken,problem,readEvidence:async()=>null});
});

test('ResearchV6 main() routes both protocol paths through the shared completion step',()=>{
 const src=fs.readFileSync(path.join(ROOT,'github/open-worker.mjs'),'utf8');
 const main=src.slice(src.indexOf('async function main(){'));
 assert.equal((main.match(/await completeContribution\(/g)||[]).length,2);
 assert.doesNotMatch(main,/report\.points=await native\('get_points'/);
});

test('superseded ratchet rung is finalized on chain and never merged into the canonical branch',async()=>{
 const ratchet={id:'keccak24',checker:KECCAK.checker,metric:'and_gates',metric_value:38000,reference_hash:KECCAK.reference_hash};
 const h=harness({ratchet,best:37900});            // a rival moved the frontier to 37,900; 38,000 no longer beats it by 64
 const {record,rejected}=await h.run();
 assert.equal(rejected,true);
 assert.equal(record.status,'rejected');
 assert.deepEqual(h.sent.map(s=>s.method),['adjudicate','finalize']);
 assert.deepEqual(h.merges,[]);
 assert.equal(h.report.superseded,true);
 // The same rung still merges while it beats the live best.
 const live=harness({ratchet,best:38400});
 assert.equal((await live.run()).record.status,'credited');
 assert.deepEqual(live.sent.map(s=>s.method),['adjudicate','confirm_merge']);
});

test('rejected verdicts are finalized, and challenged rounds still begin adjudication explicitly',async()=>{
 const rejectedRun=harness({accept:false});
 assert.equal((await rejectedRun.run()).rejected,true);
 assert.deepEqual(rejectedRun.sent.map(s=>s.method),['adjudicate','finalize']);
 assert.deepEqual(rejectedRun.merges,[]);
 const challenged=harness({round:1,status:'challenged'});
 await challenged.run();
 assert.deepEqual(challenged.sent.map(s=>s.method),['begin_adjudication','adjudicate','confirm_merge']);
 assert.deepEqual(challenged.sent[1].args.slice(0,2),[challenged.id,1]);
});

test('compact v6 records are bound by digest and header; stale claims release the right way',()=>{
 const id='pr-1-aaaaaaaaaaaa-bbbbbbbbbbbb',evidenceJSON=evidenceJSONFor(id);
 const record=nativeRecord(evidenceJSON,{pr:'7'});
 assert.ok(requireOpenRecord({...record,evidence:{...record.evidence,pr:'7'}},evidenceJSON,{protocolVersion:6}));
 assert.throws(()=>requireOpenRecord({...record,evidence:{...record.evidence,head:commit('9')}},evidenceJSON,{protocolVersion:6}),/fields differ/);
 assert.throws(()=>requireOpenRecord({...record,digest:hash('0')},evidenceJSON,{protocolVersion:6}),/differs from signed/);
 assert.throws(()=>requireOpenRecord({...record,evidence_digest:undefined},evidenceJSON,{protocolVersion:6}),/evidence digest/);
 assert.equal(openReleaseMethod(6,{register:{}}),'release_unadjudicated');
 assert.equal(openReleaseMethod(6,{register:{},'adjudicate-r0':{}}),'release_unmerged');
 assert.equal(openReleaseMethod(6,{register:{},'begin-adjudicate-r1':{}}),'release_unmerged');
 assert.equal(openReleaseMethod(5,{register:{}}),'release_unmerged');
});

test('StudioAuthorityV6 binds the independent adjudicate(id, round, witness) receipt and the window',async()=>{
 const id='pr-7-aaaaaaaaaaaa-bbbbbbbbbbbb',evidenceJSON=evidenceJSONFor(id),contract=address('1');
 const receipt=args=>({hash:'0xadj',to_address:contract,statusName:'FINALIZED',result:6,result_name:'MAJORITY_AGREE',leader_only:false,
  data:{calldata:{raw:[...abi.calldata.encode({method:'adjudicate',args})]}},
  consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}});
 const record=nativeRecord(evidenceJSON,{status:'provisional',deadline:100,verdict:{accept:true,reason_excerpt:'ok'}});
 const make=(args,now)=>new StudioAuthorityV6({client:{getChainId:async()=>61999,readContract:async()=>record,getTransaction:async()=>receipt(args)},
  contract,chainId:61999,policy:hash('p'),branch:'research',now:()=>now,
  registry:new Map([[id,{mode:'live',evidenceJSON,evidenceDigest:digest(evidenceJSON),adjudicationTx:'0xadj',round:0}]])});
 const d=await make([id,0n,evidenceJSON],100_000).finalizedDecision(id);
 assert.equal(d.status,'approved');assert.equal(d.receiptHash,'0xadj');assert.equal(d.reason,'ok');
 assert.equal((await make([id,0n,evidenceJSON],99_999).finalizedDecision(id)).status,'provisional');
 await assert.rejects(make([id,0n,evidenceJSON.replace('stmt','STMT')],100_000).finalizedDecision(id),/Wrong contract method/);
 await assert.rejects(make([id,0n],100_000).finalizedDecision(id),/Wrong contract method/);
});

// ------------------------------------------------------------------ paged migration parity

test('paged migration builder matches the contract source hash chain bit for bit',t=>{
 const script=`
import ast, hashlib, json, sys
src = open(sys.argv[1]).read()
tree = ast.parse(src)
names = {"canonical_digest", "migration_normalize", "migration_digest", "canonical_json", "migration_seed", "migration_link"}
mod = ast.Module(body=[n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names], type_ignores=[])
env = {"json": json, "hashlib": hashlib}
exec(compile(mod, "research_v6", "exec"), env)
data = json.loads(sys.stdin.read())
head = env["migration_seed"](data["address"], len(data["records"]))
pages = []
for i in range(0, len(data["records"]), 16):
    items = [{"id": r["id"], "record_hash": env["migration_digest"](r["record"]), "impact_hash": env["migration_digest"](r["impact"])} for r in data["records"][i:i+16]]
    page = env["canonical_json"]({"index": i // 16, "items": items})
    pages.append(page)
    head = env["migration_link"](head, page)
print(json.dumps({"root": head, "pages": pages}))
`;
 const records=Array.from({length:21},(_,i)=>({id:`pr-${i+1}-${'a'.repeat(12)}-${'b'.repeat(12)}`,
  record:{status:i%3?'credited':'rejected',round:i,evidence:{id:`pr-${i+1}`,note:'Δ ∀ 😀  ',pr:i+1,flag:i%2===0},credited_points:String(10*i)},
  impact:{downstream:`pr-${i+1}`,status:'settled',budget:i,eligible:[]}}));
 const addr='0xabcdef0123456789abcdef0123456789abcdef01';
 const run=spawnSync('python3',['-I','-c',script,path.join(ROOT,'contracts/research_v6.py')],{input:JSON.stringify({address:addr,records}),encoding:'utf8'});
 if(run.error||run.status!==0){t.skip('python3 unavailable: '+(run.error?.message||run.stderr));return;}
 const py=JSON.parse(run.stdout);
 const js=buildMigrationPages({address:addr,records});
 assert.deepEqual(js.pages,py.pages);
 assert.equal(js.paged_predecessor.root,py.root);
 assert.deepEqual(js.paged_predecessor,{chain_id:61999,address:addr,count:21,pages:2,root:py.root});
 assert.equal(validatePagedPredecessor(js.paged_predecessor,{contract:address('1')}),js.paged_predecessor);
});
