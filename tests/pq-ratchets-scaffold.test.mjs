// scripts/build-pq-ratchets-scaffold.mjs with a stubbed checker config source (no Python needed):
// the generated Policy v8 loads through the full open-policy validator and every pinned file is copied.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadOpenProblem,sha256} from '../src/open-research.mjs';
import {policyEvidenceKinds,validatePolicyV8Ratchets} from '../src/ratchet.mjs';
import {LAUNCH_RATCHET_IDS,POLICY_OBJECTIVE,PQ_RATCHET_TARGETS,buildPqRatchetsScaffold,checkerConfigs} from '../scripts/build-pq-ratchets-scaffold.mjs';

const json=value=>JSON.stringify(value,null,2)+'\n';
// sha256 of get_config().objective on the live pq-ratchets ledger 0xb8b9102Db3777C43113046E4470e33e5fa358A53.
const LIVE_OBJECTIVE_SHA256='da9c0694b0b9ffde27b62e6cec635050dcd1e7a9264302a1a5c5470420dbd121';
const SPECS={
 'ethfalcon-ntt64-norm-evm':{abi:'verify(uint256[64],uint256[64],uint256[64],uint256[64])',selector:'71a98004',baseline_value:365268,min_step_delta:3650,hard_bound:12000},
 'mldsa-ntt64-norm-evm':{abi:'verify(uint256[64],uint256[64],uint256[64],uint256[64])',selector:'71a98004',baseline_value:231892,min_step_delta:2300,hard_bound:10000},
 'sphincs-fors-wots-evm':{abi:'verify(bytes32,bytes32,uint256,uint256,bytes32[70],bytes32[16],bytes32[8])',selector:'920c83b2',baseline_value:138223,min_step_delta:1380,hard_bound:8000},
 'whir-pcs-fold-evm':{abi:'fold(bytes32,bytes32,uint256[5][8])',selector:'c9bd4263',baseline_value:127842,min_step_delta:1280,hard_bound:3000},
 'whir-johnson128-coset8-evm':{abi:'foldCoset8(bytes32,bytes32,uint256[8],uint256)',selector:'debe7441',baseline_value:62699,min_step_delta:630,hard_bound:1500,max_codesize:2048},
 'shake256-keccak-perm-evm':{abi:'permute(uint256[7],uint256)',selector:'99319c97',baseline_value:71420,min_step_delta:720,hard_bound:2000,max_codesize:2048},
 'mldsa-nttfw256-packed-evm':{abi:'nttFw(uint256[64])',selector:'5b69892b',baseline_value:48810,min_step_delta:490,hard_bound:6000,upstream:{repository:'ZKNoxHQ/ETHDILITHIUM',commit:'f85ca80c446c2d59fcd68b5efe565275599bb1f9',path:'src/ZKNOX_NTT_dilithium_mont.sol',function:'f',license:'MIT'}},
 'mldsa-nttinv256-packed-evm':{abi:'nttInv(uint256[64])',selector:'b67233f5',baseline_value:52828,min_step_delta:530,hard_bound:6000,upstream:{repository:'ZKNoxHQ/ETHDILITHIUM',commit:'f85ca80c446c2d59fcd68b5efe565275599bb1f9',path:'src/ZKNOX_NTT_dilithium_mont.sol',function:'f',license:'MIT'}},
 'mldsa-unpackz256-packed-evm':{abi:'unpackZ(bytes32[72])',selector:'7bdef709',baseline_value:76592,min_step_delta:770,hard_bound:6000,upstream:{repository:'ZKNoxHQ/ETHDILITHIUM',commit:'f85ca80c446c2d59fcd68b5efe565275599bb1f9',path:'src/ZKNOX_NTT_dilithium_mont.sol',function:'f',license:'MIT'}},
 'ethfalcon-nttfw512-evm':{abi:'nttFw(uint256[32])',selector:'49996d54',baseline_value:555221,min_step_delta:5550,hard_bound:12000,max_codesize:2145,upstream:{repository:'ZKNoxHQ/ETHFALCON',commit:'5d60fa17f98fc1ca5f1791d9145c5d81a18b6152',path:'src/ZKNOX_NTT_falcon.sol',function:'_ZKNOX_NTTFW_vectorized',license:'MIT',enforce_spdx:true}},
 'ethfalcon-nttinv512-evm':{abi:'nttInv(uint256[32])',selector:'d9f1b61d',baseline_value:590382,min_step_delta:5900,hard_bound:12000,max_codesize:2378,upstream:{repository:'ZKNoxHQ/ETHFALCON',commit:'5d60fa17f98fc1ca5f1791d9145c5d81a18b6152',path:'src/ZKNOX_NTT_falcon.sol',function:'_ZKNOX_NTTINV_vectorized',license:'MIT',enforce_spdx:true}},
 'ethfalcon-normalize512-evm':{abi:'normalize(uint256[32],uint256[32],uint256[32])',selector:'34a92c17',baseline_value:301812,min_step_delta:3000,hard_bound:4000,max_codesize:989,upstream:{repository:'ZKNoxHQ/ETHFALCON',commit:'5d60fa17f98fc1ca5f1791d9145c5d81a18b6152',path:'src/ZKNOX_falcon_core.sol',function:'falcon_normalize',license:'MIT',enforce_spdx:true}},
 'ethfalcon-core-evm':{abi:'core(uint256[32],uint256[32],uint256[32])',selector:'ce975f03',baseline_value:1305990,min_step_delta:13000,hard_bound:25000,max_codesize:4045,upstream:{repository:'ZKNoxHQ/ETHFALCON',commit:'5d60fa17f98fc1ca5f1791d9145c5d81a18b6152',path:'src/ZKNOX_falcon_core.sol',function:'falcon_core',license:'MIT',enforce_spdx:true}},
 'ethdilithium-nttfw256-evm':{abi:'nttFw(uint256[32])',selector:'49996d54',baseline_value:265723,min_step_delta:2650,hard_bound:6000,max_codesize:2353,upstream:{repository:'ZKNoxHQ/ETHDILITHIUM',commit:'f9f4fe1d84e68304b425e054c273c276fe44ba11',path:'src/ZKNOX_NTT_dilithium.sol',function:'nttFw',license:'MIT',enforce_spdx:true}},
 'ethdilithium-nttinv256-evm':{abi:'nttInv(uint256[32])',selector:'d9f1b61d',baseline_value:281604,min_step_delta:2800,hard_bound:6000,max_codesize:2397,upstream:{repository:'ZKNoxHQ/ETHDILITHIUM',commit:'f9f4fe1d84e68304b425e054c273c276fe44ba11',path:'src/ZKNOX_NTT_dilithium.sol',function:'nttInv',license:'MIT',enforce_spdx:true}},
 'ethdilithium-bitunpack-evm':{abi:'bitUnpack18(bytes32[18])',selector:'8d640b84',baseline_value:142586,min_step_delta:1450,hard_bound:2500,max_codesize:1153,upstream:{repository:'ZKNoxHQ/ETHDILITHIUM',commit:'f9f4fe1d84e68304b425e054c273c276fe44ba11',path:'src/ZKNOX_dilithium_utils.sol',function:'bitUnpackAtOffset',license:'MIT',enforce_spdx:true}},
 'leanpcs-gf128-mulfield-coset8-evm':{abi:'foldCoset8(uint256[8],uint256[3],uint256)',selector:'90d2a0df',baseline_value:161193,min_step_delta:1600,hard_bound:3000,max_codesize:2048,upstream:{repository:'leanEthereum/leanPCS',commit:'38432076ad4b8154f427f4e0eb851e8f799d8dc3',path:'eip-draft-mulfield.md',function:'mulfield + foldCoset8',license:'MIT',enforce_spdx:true}},
 'leanpcs-privacy-piop-sumcheck-evm':{abi:'verifyPrivacyPiop(bytes32,bytes32,bytes32,uint256,uint256[18],uint256)',selector:'791cd9d1',baseline_value:276027,min_step_delta:2750,hard_bound:3500,max_codesize:2048,upstream:{repository:'leanEthereum/leanPCS',commit:'38432076ad4b8154f427f4e0eb851e8f799d8dc3',path:'eip-draft_leanPCS.md',function:'verifyPrivacyPiop',license:'MIT',enforce_spdx:true}},
 'leansphincs-144bit-wotsc-leaf-evm':{abi:'verifyWotsC144(bytes32,uint256,bytes32,uint256,bytes32[16])',selector:'1b2cacbb',baseline_value:75701,min_step_delta:760,hard_bound:2500,max_codesize:2048,upstream:{repository:'leanEthereum/leanVM',commit:'b813e6792f81be77b6b6bef8baae539a0426fe48',path:'formal/Statement/LeanSphincs.lean',function:'Verification.otsLeaf',license:'MIT',enforce_spdx:true}},
 'quorum-precomputed-quotient-evm':{abi:'quotient(uint256[7],uint256)',selector:'a8a42b73',baseline_value:4148,min_step_delta:40,hard_bound:400,max_codesize:2048,upstream:{repository:'glaux-eth/pq-stark-prover',commit:'6c03b1df0789f31151723ff8309159eeb2ab0f08',path:'quorum/contracts/src/generated/QuorumPrecomputed.sol',function:'QuorumPrecomputed.quotient',license:'MIT',enforce_spdx:true}},
 'fndsa512-product-evm':{abi:'product(uint256[128],bytes32[28])',selector:'3f3ba6bd',baseline_value:44206,min_step_delta:440,hard_bound:4000,max_codesize:2048,upstream:{repository:'nconsigny/evm-pq-verifiers',commit:'1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff',path:'src/fndsa/yul/lib/FNDSACore.yul',function:'FNDSACore.product',license:'MIT',enforce_spdx:true}},
 'mldsa65-unpackz-evm':{abi:'unpackZ65(bytes32[20])',selector:'26f651cd',baseline_value:12345,min_step_delta:120,hard_bound:1500,max_codesize:2048,upstream:{repository:'nconsigny/evm-pq-verifiers',commit:'1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff',path:'src/mldsa/yul/lib/MLDSA65Z.yul',function:'MLDSA65Z.zfields/zlast + MLDSACore.readZ',license:'MIT',enforce_spdx:true}},
 'keccak4y-round-evm':{abi:'round4(uint256[25],uint256)',selector:'97b8d45d',baseline_value:3151,min_step_delta:30,hard_bound:400,max_codesize:4096,upstream:{repository:'nconsigny/evm-pq-verifiers',commit:'1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff',path:'src/keccak/yul/lib/Keccak4y.yul',function:'keccak4y (1-round 4-way Keccak-f[1600])',license:'MIT',enforce_spdx:true}},
 'p521-field-mul-evm':{abi:'mulP521(uint256[5],uint256[5])',selector:'99478cb0',baseline_value:1037,min_step_delta:10,hard_bound:150,max_codesize:2048,upstream:{repository:'nconsigny/evm-pq-verifiers',commit:'1329b29e7bb8516b7821fa4ab6043696b4d321e76a5bb60c354fb9800a017fff',path:'src/p521/yul/lib/P521Field.yul',function:'p521Multiply',license:'MIT',enforce_spdx:true}},
};
// Epoch 2 staged target (evm-staged-keccak-v1): no ABI, Python3 generator source and reference cuts.
const STAGED={id:'keccak-f1600-24r-evm',baseline_value:40948,min_step_delta:410,hard_bound:12000,
 upstream:{repository:'ZKNoxHQ/ETHFALCON',commit:'012e08074e8c1a2b79b046ac8eac740122ec3a73',path:'test/f1600_zknox.hex',function:'f1600',license:'MIT'}};
const config=(id,i)=>id===STAGED.id
 ?{id,metric:'exec_gas',direction:'minimize',baseline_value:STAGED.baseline_value,min_step_delta:STAGED.min_step_delta,hard_bound:STAGED.hard_bound,checker:'evm-staged-keccak-v1',reference_hash:'e'.repeat(64)}
 :id==='keccak24'
 ?{id,metric:'and_gates',direction:'minimize',baseline_value:38400,min_step_delta:64,hard_bound:1600,checker:'keccak24-circuit-v1',reference_hash:'7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'}
 :{id,metric:'exec_gas',direction:'minimize',baseline_value:SPECS[id].baseline_value,min_step_delta:SPECS[id].min_step_delta,hard_bound:SPECS[id].hard_bound,checker:'evm-equivalence-v1',reference_hash:(i+1).toString(16).padStart(2,'0').repeat(32)};
const CONFIGS=PQ_RATCHET_TARGETS.map((t,i)=>config(t.id,i));

function fakeProtocol(root){
 for(const [id,spec] of Object.entries(SPECS)){
  const dir=path.join(root,'ratchet/targets',id);fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'Reference.sol'),`// SPDX-License-Identifier: Apache-2.0\ncontract Reference { /* ${id} */ }\n`);
  fs.writeFileSync(path.join(dir,'reference.hex'),'6080\n');
  fs.writeFileSync(path.join(dir,'target.json'),json({id,checker:'evm-equivalence-v1',metric:'exec_gas',direction:'minimize',abi:spec.abi,selector:spec.selector,hardfork:'prague',
   reference:{file:'reference.hex',sha256:'0'.repeat(64),source:'Reference.sol',compiler:'solc 0.8.37 --evm-version prague --optimize'},corpus:{generator:'x',valid:1,behavior:1},
   baseline_value:spec.baseline_value,min_step_delta:spec.min_step_delta,hard_bound:spec.hard_bound,description:'fixture',...(spec.max_codesize?{max_codesize:spec.max_codesize}:{}),...(spec.upstream?{require_source:true,upstream:spec.upstream}:{})}));
 }
 const sdir=path.join(root,'ratchet/targets',STAGED.id);fs.mkdirSync(sdir,{recursive:true});
 fs.writeFileSync(path.join(sdir,'Reference.py'),'print("6080")\n');fs.writeFileSync(path.join(sdir,'reference.hex'),'6080\n');
 fs.writeFileSync(path.join(sdir,'reference_cuts.json'),'[]\n');
 fs.writeFileSync(path.join(sdir,'target.json'),json({id:STAGED.id,checker:'evm-staged-keccak-v1',metric:'exec_gas',direction:'minimize',hardfork:'prague',interface:'f1600: calldata = 800 bytes, 25 clean lanes',
  reference:{file:'reference.hex',sha256:'0'.repeat(64),source:'Reference.py',cuts:'reference_cuts.json',cuts_sha256:'0'.repeat(64),compiler:{language:'Python3'}},
  baseline_value:STAGED.baseline_value,min_step_delta:STAGED.min_step_delta,hard_bound:STAGED.hard_bound,require_source:true,upstream:STAGED.upstream,description:'fixture'}));
 const k=path.join(root,'ratchet/targets/keccak24');fs.mkdirSync(k,{recursive:true});
 const {metric,direction,...pin}=config('keccak24');
 fs.writeFileSync(path.join(k,'keccak24.json'),json({...pin,metric,direction,baseline_netlist_sha256:'9'.repeat(64),description:'fixture'}));
}

test('scaffold writes a valid Policy v8 ratchet-only policy, baselines and agent guides from the checker configs',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pq-ratchets-scaffold-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const protocol=path.join(root,'protocol'),out=path.join(root,'out');fakeProtocol(protocol);
 const result=buildPqRatchetsScaffold({out,protocolRoot:protocol,configs:structuredClone(CONFIGS)});
 const policyBytes=fs.readFileSync(path.join(out,'.open-math/open-policy.json'));
 assert.equal(result.policyHash,sha256(policyBytes));
 const policy=JSON.parse(policyBytes);
 assert.equal(policy.version,8);assert.equal(policy.checker,'equivalence-ratchet-v1');assert.equal(policy.problem,'pq-ratchets');assert.equal(policy.repository,'MuncleUscles/pq-ratchets');
 assert.deepEqual(policy.ratchets,CONFIGS);assert.deepEqual(validatePolicyV8Ratchets(policy),CONFIGS);assert.deepEqual(policyEvidenceKinds(policy),['ratchet','research-note']);
 // Full open-policy validator: identity, Lean pins, v8 checker/ratchet coherence and normalized JSON.
 fs.writeFileSync(path.join(out,'.open-math/open.json'),json({schemaVersion:5,id:'pq-ratchets',repository:'MuncleUscles/pq-ratchets',branch:'research',configBranch:'main',
  protocol:{repository:'MuncleUscles/pnp.fun',commit:'1'.repeat(40)},policy:{path:'.open-math/open-policy.json',sha256:result.policyHash}}));
 const loaded=loadOpenProblem(out,{requireDeployment:false});assert.equal(loaded.policyHash,result.policyHash);assert.equal(loaded.deployment,null);
 for(const id of Object.keys(SPECS))for(const file of ['Reference.sol','target.json','reference.hex'])
  assert.deepEqual(fs.readFileSync(path.join(out,'baselines',id,file)),fs.readFileSync(path.join(protocol,'ratchet/targets',id,file)));
 for(const file of ['Reference.py','target.json','reference.hex','reference_cuts.json'])
  assert.deepEqual(fs.readFileSync(path.join(out,'baselines',STAGED.id,file)),fs.readFileSync(path.join(protocol,'ratchet/targets',STAGED.id,file)));
 assert.ok(!fs.existsSync(path.join(out,'baselines',STAGED.id,'Reference.sol')));
 assert.deepEqual(fs.readFileSync(path.join(out,'baselines/keccak24/keccak24.json')),fs.readFileSync(path.join(protocol,'ratchet/targets/keccak24/keccak24.json')));
 const readme=fs.readFileSync(path.join(out,'README.md'),'utf8'),agents=fs.readFileSync(path.join(out,'AGENTS.md'),'utf8');
 for(const text of [readme,agents]){
  for(const c of CONFIGS){assert.ok(text.includes('`'+c.id+'`'));assert.ok(text.includes(c.baseline_value.toLocaleString('en-US')));assert.ok(text.includes(c.reference_hash));}
  for(const [id,s] of Object.entries(SPECS)){assert.ok(text.includes(s.abi));assert.ok(text.includes('0x'+s.selector));assert.ok(text.includes(`baselines/${id}/Reference.sol`));}
  assert.match(text,/symbolic worst case/);assert.match(text,/fails closed/);assert.match(text,/AND`\/`XOR` masks/);
  assert.match(text,/\| Max code \|/);assert.match(text,/\| 2,048 B \|/);assert.match(text,/\*\*`max_codesize`: 2,048 bytes\*\* of runtime code \(reference: 2 bytes\)/);
  assert.equal((text.match(/24,576 B \(EIP-170\)/g)??[]).length,4);           // launch EVM targets carry no cap
  // Epoch framing: upstream-pinned Epoch 2 first (require_source), Epoch 1 calibration kernels after, keccak24 closed.
  assert.ok(text.indexOf('### Epoch 3 — Active-Main Upstream-Pinned Targets')<text.indexOf('### Epoch 2 — Upstream-Pinned Production Targets'));
  assert.ok(text.indexOf('### Epoch 2 — Upstream-Pinned Production Targets')<text.indexOf('### Epoch 1 — Synthetic Calibration Kernels'));
  assert.match(text,/enforce_spdx: true/);
  assert.match(text,/\[leanEthereum\/leanPCS@38432076\]\(https:\/\/github\.com\/leanEthereum\/leanPCS\/blob\/38432076ad4b8154f427f4e0eb851e8f799d8dc3\/eip-draft-mulfield\.md\)/);
  assert.match(text,/\[ZKNoxHQ\/ETHDILITHIUM@f85ca80c\]\(https:\/\/github\.com\/ZKNoxHQ\/ETHDILITHIUM\/blob\/f85ca80c446c2d59fcd68b5efe565275599bb1f9\//);
  assert.match(text,/solc `0\.8\.37\+commit\.f401782d`/);assert.match(text,/"compiler": \{"language": "Solidity" \| "Yul"/);
  assert.match(text,/`keccak24` \*\*\(closed: proved tight, PR #8\)\*\*/);
  // Staged Epoch 2 target: upstream ETHFALCON pin, staged artifact format, cut invariants, dual SAT proof, Python3 source.
  assert.match(text,/\[ZKNoxHQ\/ETHFALCON@012e0807\]\(https:\/\/github\.com\/ZKNoxHQ\/ETHFALCON\/blob\/012e08074e8c1a2b79b046ac8eac740122ec3a73\/test\/f1600_zknox\.hex\)/);
  assert.match(text,/"format": "evm-staged-keccak-v1", "target": "keccak-f1600-24r-evm"/);
  assert.match(text,/\[Reference\.py\]\(baselines\/keccak-f1600-24r-evm\/Reference\.py\)/);
  assert.match(text,/CaDiCaL and with Z3/);assert.match(text,/\{"language": "Python3"\}/);assert.match(text,/they sum to 24/);
  assert.ok(text.indexOf('### `keccak-f1600-24r-evm`')<text.indexOf('### Epoch 1')||text.indexOf('### `keccak-f1600-24r-evm`')<text.indexOf('### `ethfalcon-ntt64-norm-evm`'));assert.match(text,/Closed — proved tight in the 1-round staged model/);
 }
 assert.deepEqual(policy.ratchets.slice(0,5).map(r=>r.id),LAUNCH_RATCHET_IDS);
 for(const step of ['pnp ratchet-init','pnp check','pnp preflight PR_NUMBER --wait','pnp sign PR_NUMBER','pnp submit "$COMMENT_ID" --send','sim_fundAccount','61999','studionet','1 credited note per GitHub account'])assert.ok(agents.includes(step),step);
 assert.ok(readme.includes(result.policyHash));assert.doesNotMatch(readme+agents,/undefined|NaN|\[object/);
 assert.deepEqual(result.files.slice(0,1),['.open-math/open-policy.json']);assert.ok(result.files.includes('AGENTS.md'));
});

test('scaffold refuses configs that drift from the target pins or miss a launch ratchet',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pq-ratchets-scaffold-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const protocol=path.join(root,'protocol');fakeProtocol(protocol);
 const build=configs=>buildPqRatchetsScaffold({out:path.join(root,'out'),protocolRoot:protocol,configs});
 assert.throws(()=>build(CONFIGS.slice(1)),/cover exactly/);
 assert.throws(()=>build(CONFIGS.map(c=>c.id==='whir-pcs-fold-evm'?{...c,baseline_value:c.baseline_value+1}:c)),/whir-pcs-fold-evm baseline_value differs/);
 assert.throws(()=>build(CONFIGS.map(c=>c.id==='keccak24'?{...c,reference_hash:'f'.repeat(64)}:c)),/keccak24 reference_hash differs/);
 assert.throws(()=>build(CONFIGS.map(c=>({...c,hard_bound:c.baseline_value}))),/at least one step/);
 const capped=path.join(protocol,'ratchet/targets/whir-johnson128-coset8-evm/target.json'),cap=JSON.parse(fs.readFileSync(capped,'utf8'));
 fs.writeFileSync(capped,json({...cap,max_codesize:1}));
 assert.throws(()=>build(structuredClone(CONFIGS)),/whir-johnson128-coset8-evm must pin a max_codesize that fits its reference/);
 const {max_codesize:_,...uncapped}=cap;fs.writeFileSync(capped,json(uncapped));
 assert.throws(()=>build(structuredClone(CONFIGS)),/must pin a max_codesize/);
 fs.writeFileSync(capped,json(cap));
 const launch=path.join(protocol,'ratchet/targets/mldsa-ntt64-norm-evm/target.json');
 fs.writeFileSync(launch,json({...JSON.parse(fs.readFileSync(launch,'utf8')),max_codesize:4096}));
 assert.throws(()=>build(structuredClone(CONFIGS)),/mldsa-ntt64-norm-evm is a live launch target/);
});

// The objective lives in the live ResearchV6 config; a ratchets-only rotate_policy moves just policy + ratchets.
test('the policy objective stays byte-identical to the live ledger objective',()=>{
 assert.equal(sha256(Buffer.from(POLICY_OBJECTIVE)),LIVE_OBJECTIVE_SHA256);
});

test('checker configs are read through RATCHET_PYTHON-style executables in one call',()=>{
 const ids=PQ_RATCHET_TARGETS.map(t=>t.id),calls=[];
 const spawn=(command,args,options)=>{calls.push({command,args,options});return {status:0,stdout:JSON.stringify(Object.fromEntries(CONFIGS.map(c=>[c.id,c])))};};
 assert.deepEqual(checkerConfigs(ids,{protocolRoot:'/trusted',python:'/venv/python',spawn}),CONFIGS);
 assert.equal(calls.length,1);assert.equal(calls[0].command,'/venv/python');assert.deepEqual(calls[0].args.slice(3),['/trusted',...ids]);assert.equal(calls[0].options.cwd,'/trusted');
 assert.match(calls[0].args[2],/E\.ratchet_config\(i\)/);assert.match(calls[0].args[2],/SK\.ratchet_config\(i\) if staged\(i\)/);assert.match(calls[0].args[2],/K\.ratchet_config\(\)/);
 assert.throws(()=>checkerConfigs(ids,{python:'/venv/python',spawn:()=>({status:1,stderr:'keccak24 pin file is stale'})}),/stale/);
 assert.throws(()=>checkerConfigs(ids,{python:'/venv/python',spawn:()=>({status:0,stdout:'{}'})}),/different ratchet ids/);
});
