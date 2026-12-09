import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
import test from 'node:test';import assert from 'node:assert/strict';
import {FULL_LEAN,V7_LIBRARIES} from '../src/full-lean.mjs';
import {loadOpenProblem,sha256,validateOpenSubmission,decodeOpenSubmission,openSubmissionBlobs,validateOpenClaim,requireOpenConfiguration,openNativeConfiguration,validateOpenConstructor,validateOpenPredecessor,openMigrationHash,SUBMISSION_LICENSE_SPDX,shouldRequireSubmissionLicense} from '../src/open-research.mjs';
import {intakeConfig} from '../src/wallet-intake.mjs';
import {loadWorkflowOpenProblem} from '../github/open-select.mjs';
import {deploymentIntent} from '../scripts/manage-open.mjs';
import {claimFor,submissionTemplate} from '../scripts/open-agent.mjs';
const wallet='0x'+'1'.repeat(40),contract='0x'+'2'.repeat(40),hash='a'.repeat(64),head='b'.repeat(40),base='c'.repeat(40),worker='d'.repeat(40);
const problem={descriptor:{id:'p-vs-np',protocol:{commit:worker}},policyHash:hash,policy:{objective:'Resolve P versus NP; useful work toward either outcome is welcome.'},deployment:{problem:'p-vs-np',repository:'owner/problem',branch:'research',chainId:61999,contract,origin:'https://example.com',verifier:'0x'+'3'.repeat(40),executor:'0x'+'4'.repeat(40),windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[]}};
function record(){return {schema_version:3,problem:'p-vs-np',kind:'failed-approach',title:'A concrete limitation of this research direction',claim:'This note identifies a precise missing premise in the proposed constructive reduction.',novelty:'It isolates an assumption not established by the existing repository results.',prior_art:[],research_direction:'A new direction proposed by the contributor',provenance:{mode:'extension',sources:[],discovery_basis:'This pilot checks repository context only; no claim of a globally novel mathematical discovery is made.'},evidence:{kind:'research-note',artifact_path:'research/notes/new-direction.md',reproduce:'Read the exact note and follow each stated assumption and implication.'},dependencies:[],attribution:{wallet,contributions:'I supplied the argument and documented its limitations.'},limitations:'This is a reviewed argument, not a formal Lean proof or a solution to P versus NP.'};}
test('open submissions accept a new direction without any task or goal registry',()=>{
 const s=record();assert.equal(validateOpenSubmission(s,{wallet,problem}).research_direction,s.research_direction);
 const bytes=Buffer.from(JSON.stringify(s,null,2)+'\n');assert.deepEqual(decodeOpenSubmission(bytes,{wallet,problem}),s);
 assert.throws(()=>decodeOpenSubmission(Buffer.from(JSON.stringify(s).replace('"schema_version":3','"schema_version":2,"schema_version":3')),{wallet,problem}),/normalized/);
});
test('research notes cannot masquerade as a formal result, reject positive theorem kinds, and bind the signer',()=>{
 const s=record();s.kind='research-note';s.evidence={kind:'formal',artifact_path:'research/artifacts/new-direction.json',reproduce:s.evidence.reproduce};assert.throws(()=>validateOpenSubmission(s,{wallet,problem}),/cannot claim/);
 for(const kind of ['lemma','algorithm','construction','infrastructure'])assert.throws(()=>validateOpenSubmission({...record(),kind},{wallet,problem}),/counterexample, failed-approach or research-note/);
 for(const kind of ['counterexample','failed-approach','research-note'])assert.equal(validateOpenSubmission({...record(),kind},{wallet,problem}).kind,kind);
 assert.throws(()=>validateOpenSubmission(record(),{wallet:contract,problem}),/attribution/);
 const t=submissionTemplate('new-direction',wallet);assert.throws(()=>validateOpenSubmission(t,{wallet,problem}),/replace|placeholder/);
});
test('claims bind exact release and policy without a curator-chosen goal',()=>{
 const bytes=Buffer.from(JSON.stringify(record(),null,2)+'\n'),now=Date.now(),c=claimFor(problem,{pr:3,head,base,recordPath:'research/submissions/new-direction.json',recordBytes:bytes,wallet,now});
 assert.equal(c.version,4);assert.equal(Object.hasOwn(c,'goal'),false);assert.equal(validateOpenClaim(c,problem,{now}),c);
 for(const mutation of [{goal:'enrolled'}, {protocol_commit:'f'.repeat(40)},{policy:'f'.repeat(64)},{contract:wallet},{expires:now-1}])assert.throws(()=>validateOpenClaim({...c,...mutation},problem,{now}));
});
test('only two new regular files directly on the signed base can be submitted',()=>{
 const claim={base,submission_path:'research/submissions/new-direction.json'},entry=p=>({path:p,type:'blob',mode:'100644',sha:'e'.repeat(40)}),old=entry('README.md'),artifact=entry('research/notes/new-direction.md'),record=entry(claim.submission_path),tree={truncated:false,tree:[old,artifact,record]},baseTree={truncated:false,tree:[old]},commit={parents:[{sha:base}]};
 const args={claim,tree,baseTree,head:commit};assert.equal(openSubmissionBlobs(args).artifactPath,artifact.path);
 assert.throws(()=>openSubmissionBlobs({...args,tree:{...tree,tree:[...tree.tree,entry('.github/workflows/attack.yml')]}}),/exactly/);
 assert.throws(()=>openSubmissionBlobs({...args,tree:{...tree,tree:[old,{...artifact,mode:'120000'},record]}}),/regular/);
 assert.throws(()=>openSubmissionBlobs({...args,baseTree:{...baseTree,tree:[old,artifact]}}),/exactly/);
 assert.throws(()=>openSubmissionBlobs({...args,head:{parents:[{sha:head}]}}),/signed/);
 assert.throws(()=>openSubmissionBlobs({...args,tree:{...tree,tree:[...tree.tree,old]}}),/unique/);
});
test('native open rules and service identities must match local reviewed configuration',async()=>{
 const d=problem.deployment,config={version:'5',problem:d.problem,repository:d.repository,branch:d.branch,verifier:d.verifier,executor:d.executor,window:'300',minimum_account_age_days:'30',policy:hash,objective:problem.policy.objective,legacy_ledgers:[]};
 assert.equal(await requireOpenConfiguration(problem,async()=>config),config);
 await assert.rejects(requireOpenConfiguration(problem,async()=>({...config,policy:'f'.repeat(64)})),/mismatch/);
 await assert.rejects(requireOpenConfiguration(problem,async()=>({...config,verifier:wallet})),/role/);
});

test('optional predecessor configuration is exact and bound without changing older deployments',async()=>{
 const old=openNativeConfiguration(problem);assert.equal(Object.hasOwn(old,'predecessor'),false);assert.equal(validateOpenConstructor(old),old);
 const predecessor={address:wallet,snapshot_hash:'f'.repeat(64)},successor={...problem,deployment:{...problem.deployment,predecessor}},config=openNativeConfiguration(successor);
 assert.deepEqual(config.predecessor,predecessor);assert.equal(validateOpenConstructor(config),config);
 await requireOpenConfiguration(successor,async()=>({...config,version:'5',window:'300',minimum_account_age_days:'30'}));
 await assert.rejects(requireOpenConfiguration(successor,async()=>old),/mismatch/);
 await assert.rejects(requireOpenConfiguration(problem,async()=>config),/mismatch/);
 await assert.rejects(requireOpenConfiguration(successor,async()=>({...config,predecessor:{...predecessor,snapshot_hash:'e'.repeat(64)}})),/mismatch/);
 for(const invalid of [null,undefined,{address:wallet},{...predecessor,extra:true},{...predecessor,address:'0x'+'0'.repeat(40)},{...predecessor,snapshot_hash:'bad'}])assert.throws(()=>validateOpenConstructor({...old,predecessor:invalid}),/predecessor/);
 assert.throws(()=>validateOpenPredecessor({...predecessor,address:contract},problem.deployment),/current or a separate historical/);
 const legacy={chain_id:61999,address:wallet,reserved_statement_hashes:[],reserved_proposition_hashes:[],description:'A separately scoped historical ledger.'};
 assert.throws(()=>validateOpenConstructor({...config,legacy_ledgers:[legacy]}),/current or a separate historical/);
 const claim=claimFor(successor,{pr:3,head,base,recordPath:'research/submissions/new-direction.json',recordBytes:Buffer.from('{}'),wallet});
 assert.equal(claim.contract,contract);
 assert.throws(()=>validateOpenClaim({...claim,contract:predecessor.address},successor),/contract/);
});

test('migration hash matches the native canonical Unicode and integer golden vector',()=>{
 const value={z:true,a:[4,-1,false,null,{'α':'∀ n, n = n',count:400}],numeric_string:'400'};
 assert.equal(openMigrationHash(value),'63713c1301338e9ea85cef15250dcd4faa20c306e3330d1d82f8d8ac5f92674b');
 assert.equal(openMigrationHash(value),openMigrationHash({numeric_string:'400',a:['4',-1n,false,null,{count:'400','α':'∀ n, n = n'}],z:true}));
 assert.equal(value.a[0],4);assert.equal(value.a[2],false);
 assert.notEqual(openMigrationHash(value),openMigrationHash({...value,z:'true'}));
});

test('each mission accepts its own contributions and rejects another mission’s signed claim',()=>{
 for(const id of ['yang-mills','navier-stokes','post-quantum-signatures','pq-theory']){
  const mission={...problem,descriptor:{...problem.descriptor,id},deployment:{...problem.deployment,problem:id,repository:'owner/'+id}};
  const native=openNativeConfiguration(mission);
  assert.equal(validateOpenConstructor(native).problem,id);
  const submission={...record(),problem:id};
  assert.equal(validateOpenSubmission(submission,{wallet,problem:mission}).problem,id);
  assert.throws(()=>validateOpenSubmission(record(),{wallet,problem:mission}),/schema/);
  const claim=claimFor(mission,{pr:1,head,base,recordPath:'research/submissions/result.json',recordBytes:Buffer.from('content'),wallet});
  assert.throws(()=>validateOpenClaim({...claim,problem:'p-vs-np'},mission));
 }
});

test('loadOpenProblem and validateOpenConstructor accept pq-theory and still reject unknown track slugs',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pq-theory-supported-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const codeHash=sha256(fs.readFileSync(path.join(root,'contracts/research_v6.py')));
 const json=value=>JSON.stringify(value,null,2)+'\n';
 fs.mkdirSync(path.join(dir,'.open-math'),{recursive:true});

 const writeTrack=(id,{withDeployment=true}={})=>{
  const repository=`MuncleUscles/${id}`;
  const policy={
   version:7,
   problem:id,
   repository,
   branch:'research',
   objective:'Establish machine-checked post-quantum theory bounds over pinned Lean libraries.',
   toolchain:FULL_LEAN.toolchain,
   allowed_axioms:FULL_LEAN.axioms,
   admission:'open',
   notes:'Policy v7 pinned EthLib single-workspace baseline with six serialized kernels.',
   mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},
   libraries:structuredClone(V7_LIBRARIES),
   checker:FULL_LEAN.checker,
  };
  const policyBytes=json(policy),policyDigest=sha256(policyBytes);
  fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),policyBytes);
  fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
   schemaVersion:5,
   id,
   repository,
   branch:'research',
   configBranch:'main',
   protocol:{repository:'MuncleUscles/pnp.fun',commit:'1'.repeat(40)},
   policy:{path:'.open-math/open-policy.json',sha256:policyDigest},
  }));
  if(withDeployment){
   fs.writeFileSync(path.join(dir,'.open-math/open-deployment.json'),json({
    protocolVersion:6,
    problem:id,
    repository,
    branch:'research',
    chainId:61999,
    contract:'0x'+'a'.repeat(40),
    codeHash,
    verifier:'0x'+'b'.repeat(40),
    executor:'0x'+'c'.repeat(40),
    upgrader:'0x'+'d'.repeat(40),
    origin:'https://pnp.fun',
    windowSeconds:300,
    minimumGitHubAccountAgeDays:30,
    appId:1,
    verifierAppId:2,
    legacyLedgers:[],
    policyHash:policyDigest,
   }));
  }
 };

 writeTrack('pq-theory',{withDeployment:false});
 assert.equal(loadOpenProblem(dir,{requireDeployment:false}).descriptor.id,'pq-theory');

 writeTrack('pq-theory',{withDeployment:true});
 const loaded=loadOpenProblem(dir);
 assert.equal(loaded.descriptor.id,'pq-theory');
 assert.equal(loaded.deployment.problem,'pq-theory');
 const v6Config=openNativeConfiguration(loaded);
 assert.equal(validateOpenConstructor(v6Config).problem,'pq-theory');
 assert.equal(deploymentIntent(Buffer.from('contract'),v6Config,'1'.repeat(40)).config.problem,'pq-theory');
 assert.equal(intakeConfig(loaded).problem,'pq-theory');
 assert.equal(loadWorkflowOpenProblem({OPEN_MATH_PROBLEM_DIR:dir,GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'MuncleUscles/pq-theory'}).descriptor.id,'pq-theory');
 assert.equal(submissionTemplate('pq-theory-lemma',wallet,{problem:'pq-theory'}).problem,'pq-theory');

 const v5Config=openNativeConfiguration({...problem,descriptor:{...problem.descriptor,id:'pq-theory'},deployment:{...problem.deployment,problem:'pq-theory',repository:'MuncleUscles/pq-theory'}});
 assert.equal(validateOpenConstructor(v5Config).problem,'pq-theory');

 writeTrack('unknown-track',{withDeployment:false});
 assert.throws(()=>loadOpenProblem(dir,{requireDeployment:false}),/problem and canonical branches required/);
 writeTrack('unknown-track',{withDeployment:true});
 assert.throws(()=>loadOpenProblem(dir),/problem and canonical branches required/);
 assert.throws(()=>loadWorkflowOpenProblem({OPEN_MATH_PROBLEM_DIR:dir,GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'MuncleUscles/unknown-track'}),/problem and canonical branches required/);
 assert.throws(()=>validateOpenConstructor({...v6Config,problem:'unknown-track',repository:'MuncleUscles/unknown-track'}),/constructor problem identity required/);
 assert.throws(()=>validateOpenConstructor({...v5Config,problem:'unknown-track',repository:'MuncleUscles/unknown-track'}),/constructor problem identity required/);
 assert.throws(()=>deploymentIntent(Buffer.from('contract'),{...v6Config,problem:'unknown-track',repository:'MuncleUscles/unknown-track'},'1'.repeat(40)),/constructor problem identity required/);
});

test('prospective CC0-1.0 OR MIT OR Apache-2.0 license gate preserves legacy replay and enforces new submissions',()=>{
 const t=submissionTemplate('licensed-lemma',wallet);
 assert.equal(t.attribution.license,SUBMISSION_LICENSE_SPDX);
 const licensed={...record(),attribution:{...record().attribution,license:SUBMISSION_LICENSE_SPDX}};
 assert.equal(validateOpenSubmission(licensed,{wallet,problem}).attribution.license,SUBMISSION_LICENSE_SPDX);
 assert.throws(()=>validateOpenSubmission({...record(),attribution:{...record().attribution,license:'MIT'}},{wallet,problem}),/CC0-1\.0 OR MIT OR Apache-2\.0/);
 const gated={...problem,descriptor:{...problem.descriptor,requireLicense:true}};
 assert.equal(shouldRequireSubmissionLicense(gated),true);
 assert.equal(shouldRequireSubmissionLicense(gated,worker),true);
 assert.equal(shouldRequireSubmissionLicense(gated,'f'.repeat(40)),false);
 assert.throws(()=>validateOpenSubmission(record(),{wallet,problem:gated}),/attribution\.license must equal CC0-1\.0 OR MIT OR Apache-2\.0/);
 assert.equal(validateOpenSubmission(record(),{wallet,problem:gated,requireLicense:false}).problem,'p-vs-np');
 assert.equal(validateOpenSubmission(licensed,{wallet,problem:gated}).attribution.license,SUBMISSION_LICENSE_SPDX);
});
