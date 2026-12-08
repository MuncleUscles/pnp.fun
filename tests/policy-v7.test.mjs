import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {FULL_LEAN,LEGACY_V7_LIBRARIES,V7_LIBRARIES,estimateBundleRisks,fullLeanLimits,policyNoSelfDefsInStatement,validateFullLeanBundle} from '../src/full-lean.mjs';
import {loadOpenProblem,validateOpenArtifactBytes,sha256,stableJSON} from '../src/open-research.mjs';
import {formalBundleTemplate,formalReuseReference} from '../scripts/open-agent.mjs';
import {resolveOpenDependencies,validateOpenResult,writeOpenDependencyManifest} from '../github/open-verify.mjs';

const json=value=>JSON.stringify(value,null,2)+'\n';
const hash=ch=>ch.repeat(64);
const commit=ch=>ch.repeat(40);
const address=ch=>'0x'+ch.repeat(40);

function v7Policy(overrides={}){
 return {
  version:7,
  problem:'post-quantum-signatures',
  repository:'MuncleUscles/post-quantum-signatures',
  branch:'research',
  objective:'Establish machine-checked post-quantum signature security bounds over EthLib.',
  toolchain:FULL_LEAN.toolchain,
  allowed_axioms:FULL_LEAN.axioms,
  admission:'open',
  notes:'Policy v7 pinned EthLib single-workspace baseline with six serialized kernels.',
  mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},
  libraries:structuredClone(V7_LIBRARIES),
  checker:FULL_LEAN.checker,
  ...overrides,
 };
}

test('v7 bundle validation supports EthLib ecosystem prefixes, PnpTrunk checkpoints, 16 imports and 8 direct dependencies while preserving v6',()=>{
 assert.equal(fullLeanLimits(6).maxDirect,4);
 assert.deepEqual(fullLeanLimits(6).prefixes,['Mathlib.']);
 assert.equal(fullLeanLimits(7).maxDirect,8);
 assert.equal(fullLeanLimits(7).maxImported,32);
 assert.equal(fullLeanLimits(7).maxDepth,16);
 assert.equal(fullLeanLimits(7).maxClosure,1048576);
 assert.equal(fullLeanLimits(7).maxClosureImports,96);
 assert.deepEqual(fullLeanLimits(7).prefixes,[
  'Mathlib.','EthLib.','VCVio.','QuantumFoundations.','PolyFun.',
  'CompPoly.','FastFields.','Statement.','Common.','LeanXmss.','XmssSecurity.',
  'Sphincs.','FORS.','LeanDa.','PqDas.','LeanVM.','OptimalOTS.','RiscvZkvm.',
  'PnpTrunk.',
 ]);

 const b={
  version:2,
  imports:[
   'Mathlib.Data.Nat.Basic',
   'EthLib.Cryptography.Proofs.Xmss.Unforgeability.MultiKey',
   'VCVio.OracleComp.QueryBound',
   'QuantumFoundations.Basic',
   'PolyFun.Basic',
   'CompPoly.Fields.Binary.BF64',
   'Statement.Theorems',
   'LeanXmss.Codec',
   'Sphincs.Security',
   'LeanDa.End',
   'OptimalOTS.OracleAlgorithm',
   'RiscvZkvm.Rv64',
   `PnpTrunk.Epoch_1.B_${hash('a')}`,
  ],
  source:'namespace MultiKeyGoals\ntheorem result : True := trivial\nend MultiKeyGoals\n',
  theorem:'MultiKeyGoals.result',
  dependencies:Array.from({length:8},(_,i)=>({id:`pr-${i+1}-${'a'.repeat(12)}-${'b'.repeat(12)}`,bundle_hash:String(i+1).repeat(64)})),
 };
 assert.throws(()=>validateFullLeanBundle(b),/Mathlib/);
 assert.equal(validateFullLeanBundle(b,{policyVersion:7}),b);
 const bytes=Buffer.from(json(b));
 assert.throws(()=>validateOpenArtifactBytes(bytes,'formal'));
 assert.equal(validateOpenArtifactBytes(bytes,'formal',{policyVersion:7}),json(b));

 const sixteen=Array.from({length:16},(_,i)=>`EthLib.Mod${i}`);
 assert.equal(validateFullLeanBundle({...b,imports:sixteen,dependencies:[]},{policyVersion:7}).imports.length,16);
 assert.throws(()=>validateFullLeanBundle({...b,imports:[...sixteen,'EthLib.Mod16'],dependencies:[]},{policyVersion:7}),/sixteen/);
 assert.throws(()=>validateFullLeanBundle({...b,dependencies:[...b.dependencies,{id:`pr-9-${'a'.repeat(12)}-${'b'.repeat(12)}`,bundle_hash:hash('9')}]},{policyVersion:7}),/eight direct/);
 for(const bad of ['EthLib','PnpTrunk','Statement','OptimalOTS','Lean.Expr','System.IO','Extern.C','Cslib.Basic','Batteries.Data.List']){
  assert.throws(()=>validateFullLeanBundle({...b,imports:[bad],dependencies:[]},{policyVersion:7}));
 }
});

test('loadOpenProblem and CLI helpers accept exact v7 policy pins (including pq-evm-blueprints) and reject tampered libraries',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'policy-v7-problem-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.mkdirSync(path.join(dir,'.open-math'),{recursive:true});
 const policy=v7Policy(),policyBytes=json(policy),policyHash=sha256(policyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),policyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
  schemaVersion:5,id:'post-quantum-signatures',repository:policy.repository,
  branch:'research',configBranch:'main',
  protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},
  policy:{path:'.open-math/open-policy.json',sha256:policyHash},
 }));
 const loaded=loadOpenProblem(dir,{requireDeployment:false});
 assert.equal(loaded.policy.version,7);
 assert.equal(stableJSON(loaded.policy.libraries),stableJSON(V7_LIBRARIES));

 const bpPolicy=v7Policy({problem:'pq-evm-blueprints',repository:'MuncleUscles/pq-evm-blueprints'}),bpBytes=json(bpPolicy);
 fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),bpBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
  schemaVersion:5,id:'pq-evm-blueprints',repository:bpPolicy.repository,
  branch:'research',configBranch:'main',
  protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},
  policy:{path:'.open-math/open-policy.json',sha256:sha256(bpBytes)},
 }));
 assert.equal(loadOpenProblem(dir,{requireDeployment:false}).descriptor.id,'pq-evm-blueprints');

 const starter=formalBundleTemplate({policyVersion:7});
 assert.equal(starter.version,2);
 assert.ok(starter.imports.includes('EthLib.Cryptography.Xmss.Types'));
 const ethlibBundle={...starter,imports:['EthLib.Cryptography.Proofs.Xmss.Unforgeability.MultiKey']};
 const proof=json(ethlibBundle),bh=sha256(proof);
 assert.equal(formalReuseReference({evidence_kind:'formal',proof,bundle_hash:bh},{policyVersion:7}).theorem,`B_${bh}.Contribution.result`);

 // Existing deployed v7/v8 policies with the reviewed 4-library EthLib@212d502f baseline stay valid.
 const legacyPolicy=v7Policy({libraries:structuredClone(LEGACY_V7_LIBRARIES)}),legacyBytes=json(legacyPolicy);
 fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),legacyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
  schemaVersion:5,id:'post-quantum-signatures',repository:legacyPolicy.repository,
  branch:'research',configBranch:'main',
  protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},
  policy:{path:'.open-math/open-policy.json',sha256:sha256(legacyBytes)},
 }));
 assert.equal(stableJSON(loadOpenProblem(dir,{requireDeployment:false}).policy.libraries),stableJSON(LEGACY_V7_LIBRARIES));

 // Optional noSelfDefsInStatement / no_self_defs_in_statement boolean flags validate strictly.
 for(const [flagObj,expected] of [[{noSelfDefsInStatement:true},true],[{no_self_defs_in_statement:true},true],[{noSelfDefsInStatement:false},false]]){
  const pol=v7Policy(flagObj),bytes=json(pol);
  fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),bytes);
  fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
   schemaVersion:5,id:'post-quantum-signatures',repository:pol.repository,
   branch:'research',configBranch:'main',
   protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},
   policy:{path:'.open-math/open-policy.json',sha256:sha256(bytes)},
  }));
  const pLoaded=loadOpenProblem(dir,{requireDeployment:false});
  assert.equal(policyNoSelfDefsInStatement(pLoaded.policy),expected);
 }
 for(const badFlags of [{noSelfDefsInStatement:'yes'},{noSelfDefsInStatement:true,no_self_defs_in_statement:true}]){
  const pol=v7Policy(badFlags),bytes=json(pol);
  fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),bytes);
  fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
   schemaVersion:5,id:'post-quantum-signatures',repository:pol.repository,
   branch:'research',configBranch:'main',
   protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},
   policy:{path:'.open-math/open-policy.json',sha256:sha256(bytes)},
  }));
  assert.throws(()=>loadOpenProblem(dir,{requireDeployment:false}),/boolean|at most one/);
 }

 const withStmtDef=estimateBundleRisks({
  version:2,imports:['EthLib.Cryptography.Xmss.Types'],
  source:'namespace Contribution\ndef MyClaim : Prop := True\ntheorem result : MyClaim := trivial\nend Contribution\n',
  theorem:'Contribution.result',dependencies:[],
 },{policyVersion:7,noSelfDefsInStatement:true});
 assert.ok(withStmtDef.warnings.some(w=>w.code==='self-defs-in-statement'));
 const withProofOnlyDef=estimateBundleRisks({
  version:2,imports:['EthLib.Cryptography.Xmss.Types'],
  source:'namespace Contribution\nprivate def helperVal : Nat := 1556\ntheorem result : EthLib.Cryptography.Xmss.XMSS_SIGNATURE_SIZE = 1556 := by\n  have _h : Nat := helperVal\n  decide\nend Contribution\n',
  theorem:'Contribution.result',dependencies:[],
 },{policyVersion:7,noSelfDefsInStatement:true});
 assert.ok(!withProofOnlyDef.warnings.some(w=>w.code==='self-defs-in-statement'));

 const bad=v7Policy({libraries:[{...V7_LIBRARIES[0],commit:commit('0')},...V7_LIBRARIES.slice(1)]});
 const badBytes=json(bad);
 fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),badBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
  schemaVersion:5,id:'post-quantum-signatures',repository:policy.repository,
  branch:'research',configBranch:'main',
  protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},
  policy:{path:'.open-math/open-policy.json',sha256:sha256(badBytes)},
 }));
 assert.throws(()=>loadOpenProblem(dir,{requireDeployment:false}),/upstream library pins/);
});

test('v7 dependency resolver accepts 8 direct deps, depth 12 and 16 closure artifacts while validateOpenResult binds libraries',async t=>{
 const policy=v7Policy(),policyHash=sha256(json(policy));
 const problem={
  policy,policyHash,
  descriptor:{id:policy.problem,repository:policy.repository,branch:'research',protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('c')}},
  deployment:{problem:policy.problem,repository:policy.repository,branch:'research',chainId:61999,contract:address('1'),verifier:address('2'),executor:address('3')},
 };
 // Build a 12-deep chain + 4 extra leaves = 16 total closure artifacts, with 5 direct dependencies on the root!
 const items=[];
 const mkBlobSha=bytes=>{
  const {createHash}=awaitImportCrypto;
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
 };
 const cryptoMod=await import('node:crypto');
 const awaitImportCrypto=cryptoMod;
 for(let i=0;i<16;i++){
  const id=`pr-${i+1}-${String((i%9)+1).repeat(12)}-${'a'.repeat(12)}`;
  const deps=i>0&&i<12?[{id:items[i-1].id,bundle_hash:items[i-1].bundle_hash}]:[];
  const b={version:2,imports:['EthLib.Cryptography.Xmss.Constants'],source:`namespace C${i}\ntheorem result : True := trivial\nend C${i}\n`,theorem:`C${i}.result`,dependencies:deps};
  const text=json(b),bytes=Buffer.from(text),bundle_hash=sha256(text);
  const idx=String(i+1).padStart(2,'0');
  const head=('a0'+idx).repeat(10),base=('b0'+idx).repeat(10),merge=('c0'+idx).repeat(10),tree=('d0'+idx).repeat(10);
  const artifact_path=`research/artifacts/dep-${i}.json`,blobSha=mkBlobSha(bytes);
  const statement_hash=sha256(`stmt-${i}`),export_closure_hash=sha256(`closure-${i}`);
  items.push({
   id,bundle_hash,bytes,head,base,merge,tree,artifact_path,blobSha,statement_hash,export_closure_hash,
   record:{
    status:'credited',merge_commit:merge,
    evidence:{
     id,repository:policy.repository,branch:'research',problem:policy.problem,contract:problem.deployment.contract,
     policy:policyHash,evidence_kind:'formal',verification:'verified',artifact_path,
     head,base,bundle_hash,artifact_hash:bundle_hash,proof:text,formal_statement:'theorem : True',
     statement_hash,dependencies:deps.map(d=>d.id),
    },
   },
  });
 }
 // Sign a saved attestation report on the evidence branch for item[11] so export_closure_hash recovery is exercised!
 const {privateKeyToAccount}=await import('viem/accounts');
 const {canonical}=await import('../src/security.mjs');
 const verifierAccount=privateKeyToAccount('0x'+'22'.repeat(32));
 problem.deployment.verifier=verifierAccount.address;
 const signedEvidence={bundle_hash:items[11].bundle_hash,export_closure_hash:items[11].export_closure_hash};
 const signature=await verifierAccount.signMessage({message:'Open Mathematics open research attestation v5\n'+canonical(signedEvidence)});
 const reportBytes=Buffer.from(JSON.stringify({attestation:{evidence:signedEvidence,signature}})+'\n');
 const reportSha=mkBlobSha(reportBytes);

 // Root depends directly on chain tip (depth 12) + 4 extra leaves = 5 direct dependencies (>4 v6 cap, <=8 v7 cap) and 16 total artifacts!
 const directItems=[items[11],items[12],items[13],items[14],items[15]];
 const rootBundle={
  version:2,
  imports:['EthLib.Cryptography.Proofs.Xmss.Unforgeability.MultiKey'],
  source:'namespace MultiKeyGoals\ntheorem result : True := trivial\nend MultiKeyGoals\n',
  theorem:'MultiKeyGoals.result',
  dependencies:directItems.map(x=>({id:x.id,bundle_hash:x.bundle_hash})),
 };
 const artifactText=json(rootBundle),bundleHash=sha256(artifactText);
 const submission={
  evidence:{kind:'formal',artifact_path:'research/artifacts/root.json'},
  dependencies:directItems.map(x=>({id:x.id,use:'Used directly in proof body to establish bound.',importance:'Essential intermediate step in chain.'})),
 };
 const github={
  commit:async sha=>{
   const hit=items.find(x=>x.head===sha||x.merge===sha);
   if(hit&&hit.head===sha)return {sha,parents:[{sha:hit.base}],tree:{sha:hit.tree}};
   if(hit&&hit.merge===sha)return {sha,parents:[{sha:hit.base},{sha:hit.head}],tree:{sha:hit.tree}};
   throw Error('unexpected commit '+sha);
  },
  canonicalMerge:async()=>true,
  request:async url=>{
   if(url===`/contents/reports/${items[11].id}.json?ref=evidence`){
    return {type:'file',path:`reports/${items[11].id}.json`,sha:reportSha,size:reportBytes.length,encoding:'base64',content:reportBytes.toString('base64')};
   }
   if(url.startsWith('/contents/reports/'))throw Error('GitHub 404');
   const treeHit=items.find(x=>url===`/git/trees/${x.tree}?recursive=1`);
   if(treeHit)return {sha:treeHit.tree,truncated:false,tree:[{path:treeHit.artifact_path,type:'blob',mode:'100644',sha:treeHit.blobSha}]};
   const blobHit=items.find(x=>url===`/git/blobs/${x.blobSha}`);
   if(blobHit)return {sha:blobHit.blobSha,encoding:'base64',size:blobHit.bytes.length,content:blobHit.bytes.toString('base64')};
   throw Error('unexpected request '+url);
  },
 };
 const resolved=await resolveOpenDependencies({
  github,problem,submission,artifactText,
  readRecord:async id=>items.find(x=>x.id===id).record,
 });
 assert.equal(resolved.artifacts.length,16);
 assert.equal(resolved.direct.length,5);
 assert.equal(resolved.direct[0].export_closure_hash,items[11].export_closure_hash);

 const claim={problem:policy.problem,repository:policy.repository,head:commit('a'),base:commit('b'),protocol_commit:commit('c'),policy:policyHash};
 const canonical_semantics={version:1,type:'0'.repeat(64),definitions:[],levelParams:[]};
 const depMap=Object.fromEntries(resolved.artifacts.map(a=>[a.id,a.bundle_hash]));
 const depStmtMap=Object.fromEntries(items.map(a=>[a.id,a.statement_hash]));
 const depClosureMap=Object.fromEntries(items.map(a=>[a.id,a.export_closure_hash]));
 const result={
  result:'pass',mode:'isolated',verified:true,production_verified:true,verification:'verified',sorry:false,
  checker:'open-mathematics-v5',problem:policy.problem,repository:policy.repository,
  head:claim.head,base:claim.base,protocol_commit:claim.protocol_commit,policy:policyHash,
  toolchain:FULL_LEAN.toolchain,image:'ghcr.io/muncleuscles/open-math-full-lean-v7@sha256:'+hash('d'),
  bundle_hash:bundleHash,artifact_hash:bundleHash,assembly_hash:hash('e'),proof_hash:sha256(rootBundle.source),
  theorem:`B_${bundleHash}.MultiKeyGoals.result`,formal_statement:'theorem : True',
  proposition_hash:sha256('theorem : True'),canonical_semantics,statement_hash:sha256(canonical_semantics),
  export_closure_hash:hash('7'),
  axioms:['propext','Classical.choice','Quot.sound'],
  proof_body_uses:directItems.map(x=>x.id),
  verified_dependencies:directItems.map((x,idx)=>({id:x.id,artifact_hash:x.bundle_hash,proof_body_use:true,constant:`B_${x.bundle_hash}.C${11+idx}.result`})),
  dependency_bundle_hashes:depMap,dependency_artifact_hashes:depMap,
  dependency_statement_hashes:depStmtMap,dependency_export_closure_hashes:depClosureMap,
  legacy_adapters:{},
  full_kernel:{
   version:1,lean_commit:FULL_LEAN.leanCommit,mathlib_commit:FULL_LEAN.mathlibCommit,
   libraries:structuredClone(V7_LIBRARIES),
   export_hash:hash('1'),baseline_hash:hash('2'),
   checker_set:['leanchecker','leanchecker-paranoid','lean4lean','nanoda','con-leche','con-ron'],
  },
 };
 assert.equal(validateOpenResult(result,{problem,claim,artifactText,submission,direct:resolved.direct,closure:resolved.artifacts}),result);
 const missingLibs=structuredClone(result);delete missingLibs.full_kernel.libraries;
 assert.throws(()=>validateOpenResult(missingLibs,{problem,claim,artifactText,submission,direct:resolved.direct,closure:resolved.artifacts}),/upstream library baseline/);
 const tamperedStmt=structuredClone(result);tamperedStmt.dependency_statement_hashes[items[11].id]=hash('9');
 assert.throws(()=>validateOpenResult(tamperedStmt,{problem,claim,artifactText,submission,direct:resolved.direct,closure:resolved.artifacts}),/statement commitment differs/);
 const tamperedClosure=structuredClone(result);tamperedClosure.dependency_export_closure_hashes[items[11].id]=hash('8');
 assert.throws(()=>validateOpenResult(tamperedClosure,{problem,claim,artifactText,submission,direct:resolved.direct,closure:resolved.artifacts}),/export closure differs/);

 // Same-policy v1 predecessor inheritance (!sameAddress(e.contract, d.contract)) with a rotated verifier key
 // must NOT fail on reports/<id>.json signed by the old verifier!
 const {openMigrationHash}=await import('../src/open-snapshot.mjs');
 const predAddr=address('9');
 const inheritedItem=structuredClone(items[12]);
 inheritedItem.record.evidence.contract=predAddr;
 const migHash=openMigrationHash(inheritedItem.record);
 const predProblem={
  ...problem,
  deployment:{...problem.deployment,verifier:address('8'),predecessor:{address:predAddr,snapshot_hash:hash('a')}},
 };
 const oldVerifier=privateKeyToAccount('0x'+'33'.repeat(32));
 const oldReportEvidence={bundle_hash:inheritedItem.bundle_hash,export_closure_hash:inheritedItem.export_closure_hash};
 const oldSig=await oldVerifier.signMessage({message:'Open Mathematics open research attestation v5\n'+canonical(oldReportEvidence)});
 const oldReportBytes=Buffer.from(JSON.stringify({attestation:{evidence:oldReportEvidence,signature:oldSig}})+'\n');
 const oldReportSha=mkBlobSha(oldReportBytes);
 const predGithub={
  ...github,
  request:async url=>{
   if(url===`/contents/reports/${inheritedItem.id}.json?ref=evidence`){
    return {type:'file',path:`reports/${inheritedItem.id}.json`,sha:oldReportSha,size:oldReportBytes.length,encoding:'base64',content:oldReportBytes.toString('base64')};
   }
   return github.request(url);
  },
 };
 const singleBundle={...rootBundle,dependencies:[{id:inheritedItem.id,bundle_hash:inheritedItem.bundle_hash}]};
 const singleSub={...submission,dependencies:[submission.dependencies[1]]};
 const predResolved=await resolveOpenDependencies({
  github:predGithub,problem:predProblem,submission:singleSub,artifactText:json(singleBundle),
  readRecord:async()=>inheritedItem.record,
  readInheritance:async()=>({inherited:true,predecessor:predAddr,snapshot_hash:hash('a'),record_hash:migHash,original_record_hash:migHash}),
 });
 assert.equal(predResolved.direct[0].export_closure_hash,undefined);
 assert.equal(predResolved.direct[0].statement_hash,inheritedItem.statement_hash);
 // Inherited (!own) records keep their predecessor-ledger (policy <= 6) disclosure under policy v7;
 // records credited on this ledger never carry the flag.
 assert.equal(predResolved.direct[0].legacy_disclosure,true);
 assert.ok(resolved.artifacts.every(item=>!Object.hasOwn(item,'legacy_disclosure')));
 const manifestDir=fs.mkdtempSync(path.join(os.tmpdir(),'manifest-v7-'));
 t.after(()=>fs.rmSync(manifestDir,{recursive:true,force:true}));
 const written=JSON.parse(fs.readFileSync(writeOpenDependencyManifest(manifestDir,{artifacts:[predResolved.artifacts[0],resolved.artifacts[0]]}),'utf8'));
 assert.equal(written.artifacts[0].legacy_disclosure,true);
 assert.deepEqual(Object.keys(written.artifacts[1]).sort(),['artifact_hash','bundle_hash','id','path']);
});

test('workflow renderer binds policy v7 image digest and packages permission while keeping v6/v5 unchanged',t=>{
 const pinnedImage='ghcr.io/muncleuscles/open-math-full-lean-v7@sha256:'+hash('f');
 for(const [version,expected,image] of [[8,'github/build-full-lean-v7.sh',pinnedImage],[7,'github/build-full-lean-v7.sh',pinnedImage],[6,'github/build-full-lean.sh',undefined],[5,'github/build-verifier.sh',undefined]]){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-v7-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'.open-math'));
  fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({
   schemaVersion:5,policy:{path:'.open-math/open-policy.json'},
   protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('6')},
  }));
  fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),json({version,...(image?{image}:{})}));
  execFileSync(process.execPath,['scripts/render-open-workflows.mjs',dir,commit('6')],{encoding:'utf8'});
  const research=fs.readFileSync(path.join(dir,'.github/workflows/research.yml'),'utf8');
  assert.ok(research.includes(`run: bash ${expected}`),`expected ${expected} for v${version}`);
  assert.match(research,/^permissions:\n  contents: write\n  pull-requests: write\n  checks: write\n  actions: read\n/m);
  if(version>=7){
   assert.ok(research.includes('packages: read'));
   assert.ok(research.includes(`FULL_LEAN_V7_IMAGE: ${pinnedImage}`));
  }else{
   assert.ok(!research.includes('packages: read'));
   assert.ok(!research.includes('FULL_LEAN_V7_IMAGE'));
  }
 }
});
