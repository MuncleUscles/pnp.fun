// Protocol-owned pins and input shapes. Validation here is not proof checking.
import {assertEthlibContributingCompliance,bundleImportsEthlib,lintEthlibSource,policyEthlibLint} from './ethlib-lint.mjs';
export {bundleImportsEthlib,policyEthlibLint};
export const LEGACY_V7_LIBRARIES = Object.freeze([
 Object.freeze({prefix:'EthLib',repository:'ethereum/EthLib',commit:'212d502f4cdecf59985e427a7c31e5a623be5416'}),
 Object.freeze({prefix:'VCVio',repository:'Verified-zkEVM/VCVio',commit:'de1c84d6a948a3f7f6b379d94dd4358904188b34'}),
 Object.freeze({prefix:'QuantumFoundations',repository:'lean-crypto-foundations/QuantumFoundations',commit:'5ecbeec205ce3e9e4a5b7cb900c181884856ba19'}),
 Object.freeze({prefix:'PolyFun',repository:'Verified-zkEVM/PolyFun',commit:'7f64d8b21a0e52d5f84b1a9477e9e65e44edf429'}),
]);
export const V7_LIBRARIES = Object.freeze([
 Object.freeze({prefix:'EthLib',repository:'ethereum/EthLib',commit:'7e6e4b9152463e04e21d1597bcfcd17cd3ca823c'}),
 Object.freeze({prefix:'VCVio',repository:'Verified-zkEVM/VCVio',commit:'de1c84d6a948a3f7f6b379d94dd4358904188b34'}),
 Object.freeze({prefix:'QuantumFoundations',repository:'lean-crypto-foundations/QuantumFoundations',commit:'5ecbeec205ce3e9e4a5b7cb900c181884856ba19'}),
 Object.freeze({prefix:'PolyFun',repository:'Verified-zkEVM/PolyFun',commit:'7f64d8b21a0e52d5f84b1a9477e9e65e44edf429'}),
 Object.freeze({prefix:'CompPoly',repository:'Verified-zkEVM/CompPoly',commit:'afb9b1363984a70f10e24bd597f6ff40ebc8afbb'}),
 Object.freeze({prefix:'LeanVM',repository:'leanEthereum/leanVM',commit:'b813e6792f81be77b6b6bef8baae539a0426fe48'}),
 Object.freeze({prefix:'OptimalOTS',repository:'leanEthereum/ots.golf-dev',commit:'8b140a99afa5b3e0bc785ab202c7b0a9c1f7fe7c'}),
 Object.freeze({prefix:'RiscvZkvm',repository:'Verified-zkEVM/riscv-zkvm',commit:'b878729f3e58629819283635240d021b5f6c21ac'}),
]);
export const FULL_LEAN = Object.freeze({
 toolchain:'lean4:4.36.0',
 leanCommit:'611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9',
 mathlibCommit:'fc4f59e577feb1a4956671bc04ac18aaaf8cd842',
 ethlibCommit:'7e6e4b9152463e04e21d1597bcfcd17cd3ca823c',
 legacyEthlibCommit:'212d502f4cdecf59985e427a7c31e5a623be5416',
 vcvioCommit:'de1c84d6a948a3f7f6b379d94dd4358904188b34',
 quantumFoundationsCommit:'5ecbeec205ce3e9e4a5b7cb900c181884856ba19',
 polyFunCommit:'7f64d8b21a0e52d5f84b1a9477e9e65e44edf429',
 compPolyCommit:'afb9b1363984a70f10e24bd597f6ff40ebc8afbb',
 leanVmCommit:'b813e6792f81be77b6b6bef8baae539a0426fe48',
 optimalOtsCommit:'8b140a99afa5b3e0bc785ab202c7b0a9c1f7fe7c',
 riscvZkvmCommit:'b878729f3e58629819283635240d021b5f6c21ac',
 v7Libraries:V7_LIBRARIES,
 legacyV7Libraries:LEGACY_V7_LIBRARIES,
 checker:'serialized-kernels-v1',
 axioms:Object.freeze(['propext','Classical.choice','Quot.sound']),
});
const V6_LIMITS=Object.freeze({maxImports:8,maxClosureImports:32,maxDirect:4,maxImported:8,maxDepth:4,maxClosure:262144,prefixes:Object.freeze(['Mathlib.'])});
const V7_LIMITS=Object.freeze({maxImports:16,maxClosureImports:96,maxDirect:8,maxImported:32,maxDepth:16,maxClosure:1048576,prefixes:Object.freeze([
 'Mathlib.','EthLib.','VCVio.','QuantumFoundations.','PolyFun.',
 'CompPoly.','FastFields.','Statement.','Common.','LeanXmss.','XmssSecurity.',
 'Sphincs.','FORS.','LeanDa.','PqDas.','LeanVM.','OptimalOTS.','RiscvZkvm.',
 'PnpTrunk.',
])});
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
export function isReviewedV7Libraries(libraries){
 if(!Array.isArray(libraries))return false;
 return [V7_LIBRARIES,LEGACY_V7_LIBRARIES].some(pinned=>
  libraries.length===pinned.length&&libraries.every((entry,i)=>
   exact(entry,['prefix','repository','commit'])&&
   entry.prefix===pinned[i].prefix&&
   entry.repository===pinned[i].repository&&
   entry.commit===pinned[i].commit));
}
const need=(ok,msg)=>{if(!ok)throw Error('Full Lean: '+msg);};
const name=/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/;
export function fullLeanLimits(policyVersion=6){
 // Policy v8 (quantitative ratchets) keeps the reviewed v7 Lean pins and limits.
 if(policyVersion===8)policyVersion=7;
 need(policyVersion===6||policyVersion===7,'unsupported full Lean policy version');
 return policyVersion===7?V7_LIMITS:V6_LIMITS;
}
export function validateFullLeanBundle(bundle,{policyVersion=6,ethlibLint=false}={}){
 if(policyVersion===8)policyVersion=7;
 const limits=fullLeanLimits(policyVersion);
 need(exact(bundle,['version','imports','source','theorem','dependencies'])&&bundle.version===2,'exact version-two source bundle required');
 need(Array.isArray(bundle.imports)&&bundle.imports.length<=limits.maxImports&&new Set(bundle.imports).size===bundle.imports.length&&bundle.imports.every(m=>typeof m==='string'&&m.length<=160&&limits.prefixes.some(p=>m.startsWith(p))&&name.test(m)),
  policyVersion===7?'up to sixteen specific pinned library imports required':'up to eight specific pinned Mathlib imports required');
 need(typeof bundle.source==='string'&&bundle.source.trim().length>0&&Buffer.byteLength(bundle.source)<=30000,'bounded Lean source required');
 need(typeof bundle.theorem==='string'&&bundle.theorem.length<=160&&!bundle.theorem.startsWith('B_')&&name.test(bundle.theorem),'explicit relative theorem name required');
 need(Array.isArray(bundle.dependencies)&&bundle.dependencies.length<=limits.maxDirect,
  policyVersion===7?'at most eight direct dependencies':'at most four direct dependencies');
 const ids=new Set(),hashes=new Set();
 for(const d of bundle.dependencies){
  need(exact(d,['id','bundle_hash'])&&typeof d.id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(d.id)&&typeof d.bundle_hash==='string'&&/^[a-f0-9]{64}$/.test(d.bundle_hash)&&!ids.has(d.id)&&!hashes.has(d.bundle_hash),'unique exact dependency ID and bundle hash required');
  ids.add(d.id);hashes.add(d.bundle_hash);
 }
 if(ethlibLint)assertEthlibContributingCompliance(bundle.source);
 return bundle;
}
export function policyNoSelfDefsInStatement(policy){
 return Boolean(policy&&(policy.noSelfDefsInStatement===true||policy.no_self_defs_in_statement===true));
}
export function fullLeanTheorem(bundle,hash){
 return `B_${hash}.${bundle.version===2?bundle.theorem:'result'}`;
}

const STATEMENT_LIMIT_BYTES=32768;
const STATEMENT_WARN_BYTES=20000;
const EVIDENCE_WARN_BYTES=42000;
const EVIDENCE_LIMIT_BYTES=65536;
const VERIFIER_TIMEOUT_SECONDS=1100;
const KERNEL_EXPANSION_FACTOR=5;

function stripLeanComments(source){
 let out='',i=0,depth=0;
 while(i<source.length){
  if(depth===0&&source[i]==='-'&&source[i+1]==='-'){
   while(i<source.length&&source[i]!=='\n')i++;
   continue;
  }
  if(source[i]==='/'&&source[i+1]==='-'){depth++;i+=2;out+='  ';continue;}
  if(depth>0&&source[i]==='-'&&source[i+1]==='/'){depth--;i+=2;out+='  ';continue;}
  out+=depth>0?(source[i]==='\n'?'\n':' '):source[i];
  i++;
 }
 return out;
}

function splitTopDeclarations(cleanSource){
 const declRe=/^[ \t]*(?:@(?:[^\n]+)\s+)*(?:private\s+|protected\s+|noncomputable\s+|unsafe\s+|partial\s+)*(def|abbrev|structure|inductive|class|opaque|theorem|lemma)\s+([A-Za-z_][A-Za-z0-9_']*)/gm;
 const matches=[...cleanSource.matchAll(declRe)];
 return matches.map((m,idx)=>{
  const start=m.index,end=idx+1<matches.length?matches[idx+1].index:cleanSource.length;
  const text=cleanSource.slice(start,end).replace(/\n[ \t]*end[ \t]+[A-Za-z0-9_.]+\s*$/,'').trim();
  const byMatch=/:\=\s*by\b|:=\s*/.exec(text);
  const head=byMatch?text.slice(0,byMatch.index):text;
  const body=byMatch?text.slice(byMatch.index):'';
  return {kind:m[1],shortName:m[2],text,head,body};
 });
}

function extractIdentifiers(text){
 return new Set(text.match(/[A-Za-z_][A-Za-z0-9_']*/g)||[]);
}

export function estimateBundleRisks(bundle,{policyVersion=6,noSelfDefsInStatement=false,ethlibLint=false}={}){
 if(!bundle||bundle.version!==2||typeof bundle.source!=='string')return null;
 const sourceBytes=Buffer.byteLength(bundle.source,'utf8');
 const bundleBytes=Buffer.byteLength(JSON.stringify(bundle,null,2)+'\n','utf8');
 const clean=stripLeanComments(bundle.source);
 const decls=splitTopDeclarations(clean);
 const targetShort=String(bundle.theorem||'').split('.').pop();
 const targetDecl=decls.find(d=>(d.kind==='theorem'||d.kind==='lemma')&&d.shortName===targetShort)
  ||decls.filter(d=>d.kind==='theorem'||d.kind==='lemma').at(-1);
 const dataByName=new Map();
 for(const d of decls){
  if(['def','abbrev','structure','inductive','class','opaque'].includes(d.kind)){
   const existing=dataByName.get(d.shortName)||[];
   existing.push(d);
   dataByName.set(d.shortName,existing);
  }
 }
 const reachable=new Set(),queue=[];
 const seedIds=extractIdentifiers(targetDecl?targetDecl.head:clean);
 for(const id of seedIds)if(dataByName.has(id)){reachable.add(id);queue.push(id);}
 while(queue.length){
  const current=queue.shift();
  for(const decl of dataByName.get(current)||[]){
   for(const id of extractIdentifiers(decl.text)){
    if(dataByName.has(id)&&!reachable.has(id)){reachable.add(id);queue.push(id);}
   }
  }
 }
 const reachableDefinitions=[...reachable];
 const specTexts=[targetDecl?targetDecl.head:''];
 let defBytes=0,inductiveOverhead=0;
 for(const name of reachableDefinitions){
  for(const decl of dataByName.get(name)||[]){
   defBytes+=Buffer.byteLength(decl.text,'utf8');
   specTexts.push(decl.text);
   if(decl.kind==='structure'||decl.kind==='inductive'){
    inductiveOverhead+=/\bderiving\b/.test(decl.text)?6000:2500;
   }
  }
 }
 const sigBytes=Buffer.byteLength(targetDecl?targetDecl.head:'','utf8');
 const rawSpecBytes=sigBytes+defBytes;
 const combinedSpec=specTexts.join('\n');
 const typeclassOps=(combinedSpec.match(/(?:\+|\*|-|\/|%|\^|&&&|\|\|\||\^\^\^|<<<|>>>|<=|>=|==)/g)||[]).length;
 // Kernel S-expressions render each curried HAdd/HMul/OfNat application explicitly without DAG sharing (~110 B/op).
 const estimatedStatementBytes=Math.round(rawSpecBytes*5+typeclassOps*110+inductiveOverhead);
 const estimatedEvidenceBytes=bundleBytes+estimatedStatementBytes+2500;
 const warnings=[];

 if(ethlibLint||bundleImportsEthlib(bundle)){
  const ethlibViolations=lintEthlibSource(bundle.source);
  if(ethlibViolations.length>0){
   const summary=ethlibViolations.slice(0,5).map(v=>`line ${v.line}:${v.column} [${v.rule}] ${JSON.stringify(v.snippet)} (${v.advice})`).join('; ');
   const more=ethlibViolations.length>5?`; +${ethlibViolations.length-5} more`:'';
   warnings.push({
    code:'ethlib-contributing-violation',
    message:`EthLib CONTRIBUTING.md preflight found ${ethlibViolations.length} violation${ethlibViolations.length===1?'':'s'}${ethlibLint?' (enforced by track policy ethlib_lint)':''}: ${summary}${more}.`,
    violations:ethlibViolations,
   });
  }
 }
 if(noSelfDefsInStatement&&reachableDefinitions.length>0){
  warnings.push({
   code:'self-defs-in-statement',
   message:`Policy forbids candidate-defined declarations in the theorem statement (no_self_defs_in_statement), but theorem head references local declaration(s): ${reachableDefinitions.slice(0,8).join(', ')}. State the theorem strictly over pinned upstream modules or credited dependencies; keep helper defs/lemmas inside the proof only.`,
  });
 }
 if(estimatedStatementBytes>STATEMENT_LIMIT_BYTES){
  warnings.push({
   code:'statement-bloat-high',
   message:`Estimated rendered formal_statement (~${estimatedStatementBytes} B from ${rawSpecBytes} B across theorem signature + ${reachableDefinitions.length} reachable local definition(s): ${reachableDefinitions.slice(0,6).join(', ')}) is likely to exceed the ${STATEMENT_LIMIT_BYTES}-byte kernel audit limit. Keep large helper definitions/tables out of the theorem signature or prove intermediate properties via lemmas.`,
  });
 }else if(estimatedStatementBytes>=STATEMENT_WARN_BYTES){
  warnings.push({
   code:'statement-bloat-warn',
   message:`Estimated rendered formal_statement (~${estimatedStatementBytes} B from ${rawSpecBytes} B of theorem + reachable local definitions) approaches the ${STATEMENT_LIMIT_BYTES}-byte limit (target < ${STATEMENT_WARN_BYTES} B). Run "pnp preflight PR_NUMBER" (Open-Mathematics-Check) before signing a claim.`,
  });
 }
 if(estimatedEvidenceBytes>=EVIDENCE_WARN_BYTES){
  warnings.push({
   code:'evidence-budget-warn',
   message:`Combined bundle (${bundleBytes} B) + estimated rendered statement (~${estimatedStatementBytes} B) + metadata (~${estimatedEvidenceBytes} B) approaches GenVM/contract storage limits (${EVIDENCE_LIMIT_BYTES} B hard cap, < 44,000 B recommended).`,
  });
 }
 const mentionsRat=/\bRat\b|ℚ/.test(clean)||(Array.isArray(bundle.imports)&&bundle.imports.some(m=>/Rat/.test(m)));
 if(mentionsRat&&/\bdecide\b/.test(clean)){
  warnings.push({
   code:'kernel-rat-decide',
   message:'External kernel hazard: using `decide` when `Rat` (`ℚ`) is in scope frequently triggers a stack overflow in `nanoda` on rational division/equality. Prove `Rat` obligations with `Rat.ext`, `norm_num`, or `linarith` instead.',
  });
 }
 if(/\bdecide\s*\+\s*kernel\b/.test(clean)||(/\bdecide\b/.test(clean)&&/\b(?:Fin\s+[3-9][0-9]{2,}|Fin\s+[1-9][0-9]{3,}|List\.range\s+[3-9][0-9]{2,}|2\s*\^\s*(?:1[2-9]|[2-9][0-9]))\b/.test(clean))){
  warnings.push({
   code:'kernel-large-decide',
   message:'External kernel hazard: large `decide` / `decide +kernel` reflection terms may pass C++ `lean` locally yet overflow `nanoda` stack or exhaust `con-leche`/`con-ron` WHNF fuel. Test with `pnp preflight PR_NUMBER` (`Open-Mathematics-Check`) before signing.',
  });
 }
 const longProof=decls.find(d=>(d.kind==='theorem'||d.kind==='lemma')&&d.body.split('\n').length>140);
 if(/maxHeartbeats/.test(clean)||longProof||(Array.isArray(bundle.dependencies)&&bundle.dependencies.length>=(policyVersion>=7?5:3))){
  warnings.push({
   code:'verifier-timeout-risk',
   message:`Verifier wall-clock budget is ${VERIFIER_TIMEOUT_SECONDS}s (18m 20s, -DmaxHeartbeats=2000000) across all dependency stages and all 6 checkers. Split >140-line tactic blocks into small helper lemmas with explicit types and run "pnp preflight PR_NUMBER" before signing.`,
  });
 }
 return {
  sourceBytes,
  bundleBytes,
  reachableDefinitions,
  rawSpecBytes,
  estimatedStatementBytes,
  statementLimitBytes:STATEMENT_LIMIT_BYTES,
  estimatedEvidenceBytes,
  evidenceLimitBytes:EVIDENCE_LIMIT_BYTES,
  verifierTimeoutSeconds:VERIFIER_TIMEOUT_SECONDS,
  warnings,
 };
}
