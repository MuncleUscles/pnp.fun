// Epoch 2 (`require_source: true`) support in pnp: ratchet-init starts from the upstream source +
// compiler settings, pnp check rebuilds the bytecode with the pinned solc, and export-source emits
// the verified upstream-ready source. Offline; the real solc is used only when it is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {RATCHET_SOLC_PIN,ratchetSolcFlags,ratchetSolcInput,validateRatchetArtifact,validateRatchetCompiler} from '../src/ratchet.mjs';
import {checkRequiredSource,exportRatchetSource,ratchetTemplate,rebuildRatchetSource,solcAvailable,targetSourcePolicy} from '../scripts/open-agent.mjs';

const wallet='0x'+'1'.repeat(40);
const ID='epoch2-fixture-evm';
const CONFIG={id:ID,metric:'exec_gas',direction:'minimize',baseline_value:1000,min_step_delta:10,hard_bound:100,checker:'evm-equivalence-v1',reference_hash:'b'.repeat(64)};
const UPSTREAM={repository:'example-org/example-verifier',commit:'0123456789abcdef0123456789abcdef01234567',path:'src/V.sol',function:'f',license:'MIT'};
const SOURCE='// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract V { function f(uint256 x) external pure returns (uint256) { return x * 3 + 1; } }\n';
const COMPILER={language:'Solidity',optimize:true,optimize_runs:200,via_ir:false};
const HAS_SOLC=solcAvailable();

function verifierRoot({requireSource=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'epoch2-root-')),folder=path.join(root,'ratchet/targets',ID);
 fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(folder,'Reference.sol'),SOURCE);
 fs.writeFileSync(path.join(folder,'reference.hex'),'6001\n');
 fs.writeFileSync(path.join(folder,'target.json'),JSON.stringify({id:ID,reference:{file:'reference.hex',source:'Reference.sol',
  compiler:'solc 0.8.37+commit.f401782d --evm-version prague --optimize --optimize-runs 200 --metadata-hash none --no-cbor-metadata'},
  ...(requireSource?{require_source:true,upstream:UPSTREAM}:{})}));
 return root;
}

test('compiler block validation mirrors the Python checker',()=>{
 assert.equal(validateRatchetCompiler(COMPILER),COMPILER);
 for(const bad of [{...COMPILER,language:'Huff'},{...COMPILER,optimize:'yes'},{...COMPILER,optimize_runs:0},{...COMPILER,optimize_runs:1.5},
  {...COMPILER,extra:1},{language:'Yul',optimize:true,optimize_runs:200,via_ir:true},{...COMPILER,contract:'9x'}])
  assert.throws(()=>validateRatchetCompiler(bad),/compiler/);
 const shape=validateRatchetArtifact({format:'evm-equivalence-v1',target:ID,bytecode:'0x6001',source:SOURCE,compiler:COMPILER},CONFIG);
 assert.equal(shape.compiler,'Solidity');
 assert.throws(()=>validateRatchetArtifact({format:'evm-equivalence-v1',target:ID,bytecode:'0x6001',compiler:{...COMPILER,via_ir:1}},CONFIG),/booleans/);
 assert.deepEqual(ratchetSolcFlags({language:'Yul',optimize:false,optimize_runs:200,via_ir:false}),['--strict-assembly','--evm-version','prague','--bin']);
 assert.deepEqual(ratchetSolcInput(SOURCE,COMPILER).settings.metadata,{bytecodeHash:'none',appendCBOR:false});
 assert.equal(ratchetSolcInput('object "o" { code { } }',{language:'Yul',optimize:true,optimize_runs:200,via_ir:false}).settings.metadata,undefined);
});

test('ratchet-init on a require_source target starts from the upstream source and compiler settings',()=>{
 const root=verifierRoot(),policy=targetSourcePolicy(root,ID);
 assert.deepEqual(policy.compiler,COMPILER);
 assert.deepEqual(policy.upstream,UPSTREAM);
 assert.equal(policy.referenceSource,SOURCE);
 const t=ratchetTemplate('epoch2-rung',wallet,CONFIG,{problem:'pq-ratchets',referenceBytecode:'0x6001',sourcePolicy:policy});
 assert.deepEqual(t.artifact,{format:'evm-equivalence-v1',target:ID,bytecode:'0x6001',source:SOURCE,compiler:COMPILER});
 assert.match(t.submission.evidence.reproduce,/solc 0\.8\.37\+commit\.f401782d/);
 assert.match(t.submission.evidence.reproduce,/pnp export-source research\/artifacts\/epoch2-rung\.json/);
 assert.equal(targetSourcePolicy(verifierRoot({requireSource:false}),ID),null);
 assert.equal(ratchetTemplate('epoch1-rung',wallet,CONFIG,{problem:'pq-ratchets',referenceBytecode:'0x6001'}).artifact.compiler,undefined);
});

test('pnp check refuses require_source artifacts without source or compiler, before any checker run',()=>{
 const root=verifierRoot(),bytes=o=>Buffer.from(JSON.stringify({format:'evm-equivalence-v1',target:ID,bytecode:'0x6001',...o}));
 assert.throws(()=>checkRequiredSource(CONFIG,bytes({}),root),/requires reproducible source/);
 assert.throws(()=>checkRequiredSource(CONFIG,bytes({source:'REPLACE: x'}),root),/requires reproducible source/);
 assert.throws(()=>checkRequiredSource(CONFIG,bytes({source:SOURCE}),root),/requires artifact\.compiler/);
 const noSolc=()=>({status:1,stdout:'',stderr:''});
 const skipped=checkRequiredSource(CONFIG,bytes({source:SOURCE,compiler:COMPILER}),root,{spawn:noSolc});
 assert.equal(skipped.rebuild,'skipped');
 assert.equal(skipped.command,'solc --evm-version prague --metadata-hash none --no-cbor-metadata --optimize --optimize-runs 200 --bin-runtime');
 assert.equal(checkRequiredSource(CONFIG,bytes({}),verifierRoot({requireSource:false})),null);
});

test('real solc: rebuild matches, a stale bytecode is caught, and export-source emits the verified source',{skip:!HAS_SOLC&&`solc ${RATCHET_SOLC_PIN} not installed`},()=>{
 const root=verifierRoot(),worktree=fs.mkdtempSync(path.join(os.tmpdir(),'epoch2-work-'));
 const input=JSON.stringify(ratchetSolcInput(SOURCE,COMPILER));
 const run=spawnSync(process.env.RATCHET_SOLC||'solc',['--standard-json'],{input,encoding:'utf8'});
 const bytecode='0x'+JSON.parse(run.stdout).contracts['Candidate.sol'].V.evm.deployedBytecode.object;
 const artifact={format:'evm-equivalence-v1',target:ID,bytecode,source:SOURCE,compiler:COMPILER};
 assert.deepEqual(rebuildRatchetSource(artifact),{contract:'V',bytecode,matches:true,bytes:(bytecode.length-2)/2});
 assert.equal(checkRequiredSource(CONFIG,Buffer.from(JSON.stringify(artifact)),root).rebuild,'matches');
 assert.throws(()=>checkRequiredSource(CONFIG,Buffer.from(JSON.stringify({...artifact,bytecode:bytecode+'00'})),root),/does not reproduce/);
 fs.mkdirSync(path.join(worktree,'research/artifacts'),{recursive:true});
 fs.writeFileSync(path.join(worktree,'research/artifacts/epoch2-rung.json'),JSON.stringify(artifact));
 const shown=exportRatchetSource({worktree,file:'research/artifacts/epoch2-rung.json',verifierRoot:root});
 assert.equal(shown.source,SOURCE);
 assert.equal(shown.verified.rebuild,'matches');
 assert.equal(shown.epoch,2);
 assert.deepEqual(shown.upstream,UPSTREAM);
 assert.match(shown.next,/example-org\/example-verifier/);
 const written=exportRatchetSource({worktree,file:'research/artifacts/epoch2-rung.json',outFile:'export/V.sol',verifierRoot:root});
 assert.equal(fs.readFileSync(path.join(worktree,'export/V.sol'),'utf8'),SOURCE);
 assert.equal(written.written,'export/V.sol');
 assert.throws(()=>exportRatchetSource({worktree,file:'research/artifacts/epoch2-rung.json',outFile:'export/V.sol',verifierRoot:root}),/Refusing to overwrite/);
 fs.writeFileSync(path.join(worktree,'research/artifacts/stale.json'),JSON.stringify({...artifact,bytecode:'0x6001'}));
 assert.throws(()=>exportRatchetSource({worktree,file:'research/artifacts/stale.json',verifierRoot:root}),/nothing exported/);
});

test('an Epoch 2 artifact with a compiler block yields a summary that passes the exact field check',async()=>{
 const {ratchetSummary,validateRatchetSummary,ratchetFormalStatement}=await import('../src/ratchet.mjs');
 const {createHash}=await import('node:crypto');
 const artifact={format:'evm-equivalence-v1',target:ID,bytecode:'0x6001',source:SOURCE,compiler:COMPILER};
 const bytes=Buffer.from(JSON.stringify(artifact)),artifactPath='research/artifacts/epoch2-fixture.json';
 const ratchet={id:ID,checker:CONFIG.checker,metric:CONFIG.metric,metric_value:900,reference_hash:CONFIG.reference_hash};
 const text=ratchetSummary({result:{ratchet,report:{},tools:{}},config:CONFIG,artifactBytes:bytes,artifactPath});
 const parsed=JSON.parse(text);
 assert.deepEqual(parsed.compiler,{...COMPILER,solc:RATCHET_SOLC_PIN});
 const artifactHash=createHash('sha256').update(bytes).digest('hex');
 const evidence={ratchet,artifact_hash:artifactHash,artifact_path:artifactPath,
  formal_statement:ratchetFormalStatement({config:CONFIG,metricValue:900,artifactHash}),
  bundle_hash:createHash('sha256').update(Buffer.from(text)).digest('hex')};
 assert.doesNotThrow(()=>validateRatchetSummary(text,evidence));
});
