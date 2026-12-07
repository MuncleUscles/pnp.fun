// evm-staged-keccak-v1 (keccak-f1600-24r-evm) support in the JS layer: fast static artifact shape checks,
// the bounded on-chain summary (ResearchV6 key set, tools.compiler nesting), pnp ratchet-init / check /
// export-source. Offline; the real checker Python is used only when RATCHET_PYTHON has z3 installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {FULL_LEAN,V7_LIBRARIES} from '../src/full-lean.mjs';
import {MAX_RATCHET_SUMMARY,RATCHET_CHECKERS,RATCHET_SOLC_PIN,ratchetFormalStatement,ratchetSummary,validatePolicyV8Ratchets,validateRatchetArtifact,validateRatchetSummary,validateStagedCompiler} from '../src/ratchet.mjs';
import {checkRatchetArtifact,checkRequiredSource,detectRatchetTools,exportRatchetSource,localRatchetCheck,ratchetTemplate,referenceBytecode,targetSourcePolicy,toolRoot} from '../scripts/open-agent.mjs';

const ID='keccak-f1600-24r-evm';
const wallet='0x'+'1'.repeat(40);
// Values from ratchet.evm_staged_keccak.ratchet_config('keccak-f1600-24r-evm').
const CONFIG={id:ID,metric:'exec_gas',direction:'minimize',baseline_value:40948,min_step_delta:410,hard_bound:12000,checker:'evm-staged-keccak-v1',
 reference_hash:'e5607ab76d300a6fba3759e0adc870f3d6bf2466ba3c3dee7d6f38ce6000ce80'};
const SOLC={language:'Yul',optimize:true,optimize_runs:200,via_ir:false};
const policy={version:8,problem:'pq-ratchets',repository:'MuncleUscles/pq-ratchets',branch:'research',
 objective:'Lower the exact worst-case cost of post-quantum EVM kernels and circuits with checker-proven equivalence.',
 toolchain:FULL_LEAN.toolchain,allowed_axioms:FULL_LEAN.axioms,admission:'open',notes:'Local fixture only; no deployed ledger or research credit is claimed.',
 mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},libraries:structuredClone(V7_LIBRARIES),checker:'equivalence-ratchet-v1',ratchets:[CONFIG]};
const sourcePolicy=targetSourcePolicy(toolRoot,ID);
const reference=()=>structuredClone(ratchetTemplate('kf-ref',wallet,CONFIG,{problem:'pq-ratchets',referenceBytecode:referenceBytecode(toolRoot,ID),sourcePolicy}).artifact);
const PYTHON=process.env.RATCHET_PYTHON||'/tmp/pnp-wave4-venv/bin/python';
const HAS_CHECKER_PY=spawnSync(PYTHON,['-c','import z3'],{encoding:'utf8'}).status===0;
const noPython=()=>({status:3,stdout:'',stderr:'IMPORT-UNAVAILABLE'});

test('the staged checker is a known backend and its config passes the Policy v8 ratchet rules',()=>{
 assert.ok(RATCHET_CHECKERS.includes('evm-staged-keccak-v1'));
 assert.deepEqual(validatePolicyV8Ratchets(policy),[CONFIG]);
 const target=JSON.parse(fs.readFileSync(path.join(toolRoot,'ratchet/targets',ID,'target.json'),'utf8'));
 for(const k of ['baseline_value','min_step_delta','hard_bound','checker'])assert.equal(target[k],CONFIG[k],k);
});

test('ratchet-init starts from the reference bytecode, the Python3 generator source and the reference cuts',()=>{
 assert.equal(sourcePolicy.require_source,true);
 assert.deepEqual(sourcePolicy.compiler,{language:'Python3'});
 assert.equal(sourcePolicy.upstream.repository,'ZKNoxHQ/ETHFALCON');
 assert.equal(sourcePolicy.upstream.commit,'012e08074e8c1a2b79b046ac8eac740122ec3a73');
 const t=ratchetTemplate('kf-rung',wallet,CONFIG,{problem:'pq-ratchets',referenceBytecode:referenceBytecode(toolRoot,ID),sourcePolicy});
 assert.deepEqual(Object.keys(t.artifact),['format','target','bytecode','cuts','source','compiler']);
 assert.equal(t.artifact.format,'evm-staged-keccak-v1');assert.equal(t.artifact.target,ID);
 assert.equal(t.artifact.bytecode,'0x'+fs.readFileSync(path.join(toolRoot,'ratchet/targets',ID,'reference.hex'),'utf8').trim().replace(/^0x/,''));
 assert.equal(t.artifact.source,fs.readFileSync(path.join(toolRoot,'ratchet/targets',ID,'Reference.py'),'utf8'));
 assert.deepEqual(t.artifact.cuts,JSON.parse(fs.readFileSync(path.join(toolRoot,'ratchet/targets',ID,'reference_cuts.json'),'utf8')));
 assert.deepEqual(t.artifact.compiler,{language:'Python3'});
 assert.equal(t.submission.evidence.ratchet,ID);assert.equal(t.artifactPath,'research/artifacts/kf-rung.json');
 assert.match(t.submission.evidence.reproduce,/python-sat \+ anvil/);assert.match(t.submission.evidence.reproduce,/CaDiCaL and Z3/);
 assert.match(t.submission.evidence.reproduce,/pnp export-source research\/artifacts\/kf-rung\.json/);
 assert.ok(t.submission.evidence.reproduce.length<=1000);
 const shape=validateRatchetArtifact(t.artifact,CONFIG);
 assert.deepEqual({...shape,source_chars:undefined},{target:ID,bytecode_bytes:(t.artifact.bytecode.length-2)/2,cuts:t.artifact.cuts.length,stages:t.artifact.cuts.length-1,source_chars:undefined,compiler:'Python3'});
});

test('static staged artifact checks accept the reference and reject malformed shapes',()=>{
 const ok=reference(),cut=ok.cuts[0],last=ok.cuts.at(-1);
 assert.equal(validateRatchetArtifact(ok,CONFIG).compiler,'Python3');
 const {source:_s,compiler:_c,...bare}=ok;assert.equal(validateRatchetArtifact(bare,CONFIG).compiler,undefined);
 assert.equal(validateRatchetArtifact({...ok,compiler:SOLC},CONFIG).compiler,'Yul');
 const mid=(rounds,n)=>Array.from({length:n},()=>({...cut,rounds}));
 for(const [over,pattern] of [
  [{format:'evm-equivalence-v1'},/format must equal/],
  [{target:'keccak24'},/target must equal the ratchet id keccak-f1600-24r-evm/],
  [{extra:1},/exactly format, target, bytecode, cuts/],
  [{cuts:undefined},/exactly format, target, bytecode, cuts/],
  [{bytecode:'0x60AB'},/lowercase even-length hex/],[{bytecode:'0x'+'00'.repeat(24577)},/EIP-170, got 24577/],
  [{cuts:[last]},/2\.\.25 boundary invariants/],[{cuts:[...mid(1,25),last]},/2\.\.25 boundary invariants I_0 \.\. I_S \(got 26\)/],
  [{cuts:[...mid(4,5),{...cut,rounds:3},last]},/sum to 24 \(got 23\)/],
  [{cuts:[...mid(4,6),{...last,rounds:1}]},/exit invariant and carries no rounds/],
  [{cuts:[...mid(4,5),{...cut,rounds:5},last]},/rounds must be an integer in 1\.\.4/],
  [{cuts:[{...cut,msize:33},...mid(4,5),last]},/multiple of 32/],
  [{cuts:[{...cut,msize:65568},...mid(4,5),last]},/multiple of 32 in 0\.\.65,536/],
  [{cuts:[{pc:1,msize:32,stack:[],rounds:4},...mid(4,5),last]},/needs pc, msize, stack\[\] and mem\[\]/],
  [{source:'x'.repeat(65537)},/at most 65,536 UTF-8 bytes/],
  [{compiler:{language:'Python3',version:'3.12'}},/exactly \{"language": "Python3"\}/],
  [{compiler:{language:'Huff'}},/Solidity, Yul or Python3/],
  [{compiler:{...SOLC,via_ir:true}},/Yul compiler blocks/],
 ]){
  const artifact={...ok,...over};for(const k of Object.keys(over))if(over[k]===undefined)delete artifact[k];
  assert.throws(()=>validateRatchetArtifact(artifact,CONFIG),pattern,JSON.stringify(Object.keys(over)));
 }
 assert.deepEqual(validateStagedCompiler({language:'Python3'}),{language:'Python3'});
 // The open-research artifact gate knows the staged format.
 const submission={evidence:{kind:'ratchet',ratchet:ID,artifact_path:'research/artifacts/kf.json'}};
 assert.equal(checkRatchetArtifact({policy,submission,artifactBytes:Buffer.from(JSON.stringify(ok))}).shape.stages,ok.cuts.length-1);
});

function summaryFor(artifact,{report={baseline_value:40948,stage_rounds:[4,4,4,4,4,4],entry_gas:300,stage_gas:[6700,6700],exit_gas:500}}={}){
 const artifactBytes=Buffer.from(JSON.stringify(artifact)),artifactHash=crypto.createHash('sha256').update(artifactBytes).digest('hex');
 const artifactPath='research/artifacts/kf-rung.json',ratchet={id:ID,checker:CONFIG.checker,metric:CONFIG.metric,metric_value:40000,reference_hash:CONFIG.reference_hash};
 const result={ratchet,report,tools:{'z3-solver':'5.5.0.0','python-sat':'1.9.dev25',cadical:'1.9.5',python3:'3.12'}};
 const text=ratchetSummary({result,config:CONFIG,artifactBytes,artifactPath});
 const evidence={ratchet,artifact_hash:artifactHash,artifact_path:artifactPath,formal_statement:ratchetFormalStatement({config:CONFIG,metricValue:40000,artifactHash}),
  bundle_hash:crypto.createHash('sha256').update(text).digest('hex')};
 return {text,summary:validateRatchetSummary(text,evidence)};
}

test('staged summaries only use ResearchV6 summary keys and nest the compiler under tools',()=>{
 const contract=fs.readFileSync(new URL('../contracts/research_v6.py',import.meta.url),'utf8');
 const pySet=name=>[...contract.match(new RegExp(`^${name} = \\{([^}]*)\\}`,'m'))[1].matchAll(/"([a-z_0-9]+)"/g)].map(m=>m[1]);
 const allowed=new Set([...pySet('RATCHET_SUMMARY_REQUIRED'),...pySet('RATCHET_SUMMARY_OPTIONAL')]);
 assert.ok(allowed.has('tools')&&!allowed.has('compiler')&&!allowed.has('cuts'));
 const ok=reference();
 const {text,summary}=summaryFor(ok);
 for(const key of Object.keys(summary))assert.ok(allowed.has(key),`summary key ${key} is not accepted by ResearchV6`);
 assert.equal(summary.compiler,undefined);assert.equal(summary.cuts,undefined);
 assert.deepEqual(summary.tools.compiler,{language:'Python3',python3:'3.12'});
 assert.equal(summary.tools.cadical,'1.9.5');
 assert.equal(summary.target,ID);
 assert.equal(summary.source_sha256,crypto.createHash('sha256').update(ok.source).digest('hex'));
 assert.ok(ok.source.length>12000);assert.equal(summary.source_excerpt,ok.source.slice(0,12000));   // Reference.py (~16.5 KB) is truncated
 assert.ok(Buffer.byteLength(text)<=MAX_RATCHET_SUMMARY);
 // Solidity/Yul staged sources carry the solc pin instead.
 assert.deepEqual(summaryFor({...ok,compiler:SOLC}).summary.tools.compiler,{...SOLC,solc:RATCHET_SOLC_PIN});
 // An oversized report is dropped before the summary can exceed 32 KiB; the source excerpt goes first.
 const big=summaryFor({...ok,source:'#'+'é'.repeat(30000)},{report:Object.fromEntries(Array.from({length:60},(_,i)=>['k'+i,'x'.repeat(250)]))});
 assert.ok(Buffer.byteLength(big.text)<=MAX_RATCHET_SUMMARY);assert.equal(big.summary.source_excerpt,undefined);assert.ok(big.summary.source_sha256);
});

test('pnp check: staged tools, required source, and the local-dev checker invocation',()=>{
 const seen=[],spawn=ok=>(command,args)=>{seen.push([command,...args].join(' '));return ok(command)?{status:0}:{status:1};};
 assert.deepEqual(detectRatchetTools('evm-staged-keccak-v1',{python:'py',anvil:'anv',spawn:spawn(()=>true)}),{python:'py',available:true,missing:[]});
 assert.deepEqual(seen,['py -c import z3,pysat','anv --version']);
 assert.deepEqual(detectRatchetTools('evm-staged-keccak-v1',{python:'py',anvil:'anv',spawn:spawn(()=>false)}).missing,['py with z3-solver + python-sat','anvil (Foundry v1.7.1)']);
 const ok=reference(),bytes=o=>Buffer.from(JSON.stringify({...ok,...o}));
 assert.throws(()=>checkRequiredSource(CONFIG,bytes({source:'REPLACE: x'}),toolRoot),/requires reproducible source/);
 const {compiler:_,...noCompiler}=ok;
 assert.throws(()=>checkRequiredSource(CONFIG,Buffer.from(JSON.stringify(noCompiler)),toolRoot),/requires artifact\.compiler/);
 const skipped=checkRequiredSource(CONFIG,bytes({}),toolRoot,{spawn:noPython});
 assert.equal(skipped.rebuild,'skipped');assert.equal(skipped.language,'Python3');assert.equal(skipped.solc,undefined);assert.match(skipped.command,/python3 3\.12 -I -B/);
 // localRatchetCheck: Python3 sources never demand solc; the checker runs with --checker evm-staged-keccak-v1.
 const submission={evidence:{kind:'ratchet',ratchet:ID,artifact_path:'research/artifacts/kf.json'}},artifactBytes=bytes({}),calls=[];
 const detect=(checker,options)=>{calls.push({checker,options});return {python:'/opt/py',available:true,missing:[]};};
 const run=(command,args,options)=>{
  if(args[0]==='-B'&&args[1]==='-c')return noPython();
  calls.push({command,args,options});
  return {status:0,stderr:'',stdout:JSON.stringify({result:'pass',mode:'local-dev',production_verified:false,verification:'local-dev-unverified',artifact_hash:'0'.repeat(64),
   ratchet:{id:ID,checker:CONFIG.checker,metric:'exec_gas',metric_value:40000,reference_hash:CONFIG.reference_hash},report:{stage_rounds:[4,4,4,4,4,4]},tools:{}})};
 };
 const passed=localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,detect,spawn:run});
 assert.equal(calls[0].checker,'evm-staged-keccak-v1');assert.equal(calls[0].options.requireSource,false);
 assert.equal(calls[1].args[calls[1].args.indexOf('--checker')+1],'evm-staged-keccak-v1');assert.ok(calls[1].args.includes('--local-dev'));
 assert.equal(passed.localChecker,'passed');assert.equal(passed.beats_frontier,true);assert.equal(passed.source.language,'Python3');
});

test('export-source accepts staged artifacts and writes Python3 generators as .py',t=>{
 const worktree=fs.mkdtempSync(path.join(os.tmpdir(),'staged-export-'));t.after(()=>fs.rmSync(worktree,{recursive:true,force:true}));
 const ok=reference();
 fs.mkdirSync(path.join(worktree,'research/artifacts'),{recursive:true});
 fs.writeFileSync(path.join(worktree,'research/artifacts/kf.json'),JSON.stringify(ok));
 const shown=exportRatchetSource({worktree,file:'research/artifacts/kf.json',verifierRoot:toolRoot,spawn:noPython});
 assert.equal(shown.source,ok.source);assert.equal(shown.epoch,2);assert.equal(shown.python3,'3.12');assert.equal(shown.solc,undefined);
 assert.equal(shown.command,'python3 -I -B Candidate.py');assert.equal(shown.verified.rebuild,'skipped');
 assert.match(shown.next,/ZKNoxHQ\/ETHFALCON/);
 const written=exportRatchetSource({worktree,file:'research/artifacts/kf.json',outFile:'export/f1600',verifierRoot:toolRoot,spawn:noPython});
 assert.equal(written.written,'export/f1600.py');assert.equal(fs.readFileSync(path.join(worktree,'export/f1600.py'),'utf8'),ok.source);
 fs.writeFileSync(path.join(worktree,'research/artifacts/kf-yul.json'),JSON.stringify({...ok,source:'object "f" { code { } }',compiler:SOLC}));
 const yul=exportRatchetSource({worktree,file:'research/artifacts/kf-yul.json',outFile:'export/f1600-yul',verifierRoot:toolRoot,spawn:()=>({status:1,stdout:'',stderr:''})});
 assert.equal(yul.written,'export/f1600-yul.yul');assert.match(yul.command,/Candidate\.yul$/);
});

test('real checker Python: the reference generator reproduces the bytecode and a tampered bytecode is caught',{skip:!HAS_CHECKER_PY&&`${PYTHON} with z3 not available`},()=>{
 const ok=reference();
 const prev=process.env.RATCHET_PYTHON;process.env.RATCHET_PYTHON=PYTHON;
 try{
  assert.equal(checkRequiredSource(CONFIG,Buffer.from(JSON.stringify(ok)),toolRoot).rebuild,'matches');
  assert.throws(()=>checkRequiredSource(CONFIG,Buffer.from(JSON.stringify({...ok,bytecode:ok.bytecode+'00'})),toolRoot),/does not print artifact\.bytecode/);
  assert.throws(()=>checkRequiredSource(CONFIG,Buffer.from(JSON.stringify({...ok,source:'import subprocess\nprint("00")\n'})),toolRoot),/imports 'subprocess'/);
 }finally{if(prev===undefined)delete process.env.RATCHET_PYTHON;else process.env.RATCHET_PYTHON=prev;}
});

// CLI: pnp ratchet-init / check / export-source on an isolated protocol checkout that pins the staged target.
test('pnp ratchet-init, check and export-source work offline for keccak-f1600-24r-evm',t=>{
 const json=value=>JSON.stringify(value,null,2)+'\n',sha=b=>crypto.createHash('sha256').update(b).digest('hex');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'open-agent-staged-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const protocol=path.join(root,'protocol'),problemDir=path.join(root,'problem'),work=path.join(root,'contribution');
 fs.mkdirSync(protocol);fs.mkdirSync(work);fs.mkdirSync(path.join(problemDir,'.open-math'),{recursive:true});
 for(const folder of ['src','scripts','github','lean','contracts'])fs.cpSync(path.join(toolRoot,folder),path.join(protocol,folder),{recursive:true});
 fs.cpSync(path.join(toolRoot,'ratchet/targets',ID),path.join(protocol,'ratchet/targets',ID),{recursive:true});
 fs.copyFileSync(path.join(toolRoot,'package.json'),path.join(protocol,'package.json'));
 fs.symlinkSync(path.join(toolRoot,'node_modules'),path.join(protocol,'node_modules'));
 fs.writeFileSync(path.join(protocol,'.gitignore'),'node_modules\n__pycache__\n');
 const git=(...args)=>spawnSync('git',args,{cwd:protocol,encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).stdout.trim();
 git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','Isolated staged CLI fixture');
 const commit=git('rev-parse','HEAD'),policyHash=sha(json(policy));
 const write=(name,value)=>fs.writeFileSync(path.join(problemDir,'.open-math',name),json(value));
 write('open-policy.json',policy);
 write('open.json',{schemaVersion:5,id:'pq-ratchets',repository:policy.repository,branch:'research',configBranch:'main',protocol:{repository:'MuncleUscles/pnp.fun',commit},policy:{path:'.open-math/open-policy.json',sha256:policyHash}});
 write('open-deployment.json',{protocolVersion:6,problem:'pq-ratchets',repository:policy.repository,branch:'research',chainId:61999,contract:'0x'+'a'.repeat(40),codeHash:sha(fs.readFileSync(path.join(protocol,'contracts/research_v6.py'))),
  verifier:'0x'+'2'.repeat(40),executor:'0x'+'3'.repeat(40),upgrader:'0x'+'4'.repeat(40),origin:'https://example.invalid',windowSeconds:300,minimumGitHubAccountAgeDays:30,appId:1,verifierAppId:2,legacyLedgers:[],policyHash});
 const blocker=path.join(root,'no-network.mjs');fs.writeFileSync(blocker,'globalThis.fetch=async()=>{throw Error("Network access forbidden by offline regression");};');
 const invoke=(...args)=>spawnSync(process.execPath,['--import',blocker,path.join(protocol,'scripts/open-agent.mjs'),'--problem',problemDir,...args],
  {cwd:work,encoding:'utf8',timeout:30000,env:{...process.env,GITHUB_TOKEN:'',GH_TOKEN:'',RATCHET_PYTHON:'/nonexistent/python3',OPEN_MATH_VERIFIER_DIR:''}});
 let r=invoke('ratchet-init',ID,wallet,'kf-rung');assert.equal(r.status,0,r.stderr);
 const out=JSON.parse(r.stdout);
 assert.equal(out.record,'research/submissions/kf-rung.json');assert.equal(out.artifact,'research/artifacts/kf-rung.json');
 assert.deepEqual(out.ratchet,CONFIG);assert.equal(out.epoch,2);assert.equal(out.require_source,true);assert.deepEqual(out.compiler,{language:'Python3'});
 assert.equal(out.upstream.repository,'ZKNoxHQ/ETHFALCON');assert.match(out.next,/cut invariants/);assert.match(out.next,/CaDiCaL and Z3/);
 const artifact=JSON.parse(fs.readFileSync(path.join(work,out.artifact),'utf8'));
 assert.deepEqual(artifact,reference());assert.equal(out.cuts,artifact.cuts.length);
 const record=JSON.parse(fs.readFileSync(path.join(work,out.record),'utf8'));
 assert.equal(record.evidence.ratchet,ID);
 const file=path.join(work,out.record);
 fs.writeFileSync(file,json({...record,title:'A staged Keccak-f[1600] helper',claim:'The helper permutes 25 clean lanes with fewer stack shuffles while staying equivalent to the pinned reference.',
  novelty:'Fewer DUP/SWAP per round compared with the upstream generator.',research_direction:'Stack scheduling',
  provenance:{mode:'discovery',sources:[],discovery_basis:'Searched credited rungs and open PRs on the track; this is a local fixture.'},
  attribution:{wallet,contributions:'Wrote the generator change in this fixture.'},limitations:'Fixture only: no metric or reward is claimed by this test.'}));
 r=invoke('check',out.record);assert.equal(r.status,0,r.stderr);
 const checked=JSON.parse(r.stdout);
 assert.equal(checked.checker,'evm-staged-keccak-v1');assert.equal(checked.localChecker,'skipped');assert.equal(checked.production_verified,false);
 assert.equal(checked.shape.stages,artifact.cuts.length-1);assert.equal(checked.source.language,'Python3');assert.equal(checked.source.rebuild,'skipped');
 assert.equal(checked.frontier.best,CONFIG.baseline_value);assert.match(checked.next,/pnp preflight PR_NUMBER --wait/);
 fs.writeFileSync(path.join(work,out.artifact),JSON.stringify({...artifact,cuts:artifact.cuts.slice(1)}));
 r=invoke('check',out.record);assert.notEqual(r.status,0);assert.match(r.stderr,/sum to 24/);
 fs.writeFileSync(path.join(work,out.artifact),JSON.stringify(artifact));
 r=invoke('export-source',out.record,'export/f1600');assert.equal(r.status,0,r.stderr);
 assert.equal(JSON.parse(r.stdout).written,'export/f1600.py');assert.equal(fs.readFileSync(path.join(work,'export/f1600.py'),'utf8'),artifact.source);
});
