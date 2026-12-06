// Shared fixture: a ResearchV6 problem before and after enroll_ratchets moved it to a new policy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {FULL_LEAN,V7_LIBRARIES} from '../../src/full-lean.mjs';
import {loadOpenProblem,sha256} from '../../src/open-research.mjs';

export const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
export const json=value=>JSON.stringify(value,null,2)+'\n';
export const hash=ch=>ch.repeat(64);
export const commit=ch=>ch.repeat(40);
export const address=ch=>'0x'+ch.repeat(40);
export const CODE_HASH=sha256(fs.readFileSync(path.join(ROOT,'contracts/research_v6.py')));

export const KECCAK={id:'keccak24',metric:'and_gates',direction:'minimize',baseline_value:38400,min_step_delta:64,hard_bound:1600,
 checker:'keccak24-circuit-v1',reference_hash:'7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'};
export const EVM={id:'whir-pcs-fold-evm',metric:'exec_gas',direction:'minimize',baseline_value:127842,min_step_delta:1280,hard_bound:3000,
 checker:'evm-equivalence-v1',reference_hash:'fbd19fd02097cb690a78095a7327bd212d01ee2c8994dd92a87a35903ff0dde2'};

export function v8Policy(ratchets){
 return {version:8,problem:'keccak-proving',repository:'MuncleUscles/keccak-proving',branch:'research',
  objective:'Reduce the proving cost of Keccak-f[1600] with machine-checked equivalence to FIPS-202.',
  toolchain:FULL_LEAN.toolchain,allowed_axioms:FULL_LEAN.axioms,admission:'open',
  notes:'Policy v8: Lean v7 pins plus enrolled quantitative equivalence ratchets.',
  mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},
  libraries:structuredClone(V7_LIBRARIES),checker:'hybrid-lean-and-ratchet-v1',ratchets};
}
export const OLD_POLICY_HASH=sha256(json(v8Policy([KECCAK])));

export function writeProblem(dir,policy,overrides={}){
 fs.mkdirSync(path.join(dir,'.open-math'),{recursive:true});
 const policyBytes=json(policy),policyHash=sha256(policyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open-policy.json'),policyBytes);
 fs.writeFileSync(path.join(dir,'.open-math/open.json'),json({schemaVersion:5,id:policy.problem,repository:policy.repository,branch:'research',
  configBranch:'main',protocol:{repository:'MuncleUscles/pnp.fun',commit:commit('1')},policy:{path:'.open-math/open-policy.json',sha256:policyHash}}));
 fs.writeFileSync(path.join(dir,'.open-math/open-deployment.json'),json({protocolVersion:6,problem:policy.problem,repository:policy.repository,
  branch:'research',chainId:61999,contract:address('1'),codeHash:CODE_HASH,verifier:address('2'),executor:address('3'),upgrader:address('c'),
  origin:'https://example.invalid',windowSeconds:300,minimumGitHubAccountAgeDays:30,appId:1,verifierAppId:2,legacyLedgers:[],
  initialCodeHash:hash('5'),policyHash,...overrides}));
 return policyHash;
}

export function tempDir(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'open-v6-prior-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
}

/** The pre-enrollment ledger and the problem after it moved to [KECCAK, EVM] under a new policy. */
export function movedProblem(t){
 const before=tempDir(t),after=tempDir(t);
 writeProblem(before,v8Policy([KECCAK]));
 writeProblem(after,v8Policy([KECCAK,EVM]),{priorPolicyHashes:[OLD_POLICY_HASH]});
 return {old:loadOpenProblem(before),problem:loadOpenProblem(after)};
}

