// Protocol-owned pins and input shapes. Validation here is not proof checking.
export const V7_LIBRARIES = Object.freeze([
 Object.freeze({prefix:'EthLib',repository:'ethereum/EthLib',commit:'212d502f4cdecf59985e427a7c31e5a623be5416'}),
 Object.freeze({prefix:'VCVio',repository:'Verified-zkEVM/VCVio',commit:'de1c84d6a948a3f7f6b379d94dd4358904188b34'}),
 Object.freeze({prefix:'QuantumFoundations',repository:'lean-crypto-foundations/QuantumFoundations',commit:'5ecbeec205ce3e9e4a5b7cb900c181884856ba19'}),
 Object.freeze({prefix:'PolyFun',repository:'Verified-zkEVM/PolyFun',commit:'7f64d8b21a0e52d5f84b1a9477e9e65e44edf429'}),
]);
export const FULL_LEAN = Object.freeze({
 toolchain:'lean4:4.36.0',
 leanCommit:'611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9',
 mathlibCommit:'fc4f59e577feb1a4956671bc04ac18aaaf8cd842',
 ethlibCommit:'212d502f4cdecf59985e427a7c31e5a623be5416',
 vcvioCommit:'de1c84d6a948a3f7f6b379d94dd4358904188b34',
 quantumFoundationsCommit:'5ecbeec205ce3e9e4a5b7cb900c181884856ba19',
 polyFunCommit:'7f64d8b21a0e52d5f84b1a9477e9e65e44edf429',
 v7Libraries:V7_LIBRARIES,
 checker:'serialized-kernels-v1',
 axioms:Object.freeze(['propext','Classical.choice','Quot.sound']),
});
const V6_LIMITS=Object.freeze({maxImports:8,maxClosureImports:32,maxDirect:4,maxImported:8,maxDepth:4,maxClosure:262144,prefixes:Object.freeze(['Mathlib.'])});
const V7_LIMITS=Object.freeze({maxImports:16,maxClosureImports:64,maxDirect:8,maxImported:16,maxDepth:12,maxClosure:524288,prefixes:Object.freeze(['Mathlib.','EthLib.','VCVio.','QuantumFoundations.','PolyFun.','PnpTrunk.'])});
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const need=(ok,msg)=>{if(!ok)throw Error('Full Lean: '+msg);};
const name=/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/;
export function fullLeanLimits(policyVersion=6){
 need(policyVersion===6||policyVersion===7,'unsupported full Lean policy version');
 return policyVersion===7?V7_LIMITS:V6_LIMITS;
}
export function validateFullLeanBundle(bundle,{policyVersion=6}={}){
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
 return bundle;
}
export function fullLeanTheorem(bundle,hash){
 return `B_${hash}.${bundle.version===2?bundle.theorem:'result'}`;
}
