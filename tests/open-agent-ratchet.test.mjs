// pnp ratchet-init / pnp check for Policy v8 ratchet records (pq-ratchets): static artifact checks,
// tool detection with preflight fallback, and the --local-dev checker result contract. Offline, mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {FULL_LEAN,V7_LIBRARIES} from '../src/full-lean.mjs';
import {sha256,validateOpenSubmission} from '../src/open-research.mjs';
import {MAX_RATCHET_ARTIFACT,validatePolicyV8Ratchets} from '../src/ratchet.mjs';
import {toolRoot,artifactLimit,checkRatchetArtifact,detectRatchetTools,enrolledRatchet,localRatchetCheck,ratchetTemplate} from '../scripts/open-agent.mjs';

const json=value=>JSON.stringify(value,null,2)+'\n';
const address=ch=>'0x'+ch.repeat(40);
const wallet=address('1');
const EVM={id:'whir-pcs-fold-evm',metric:'exec_gas',direction:'minimize',baseline_value:130000,min_step_delta:1300,hard_bound:8000,checker:'evm-equivalence-v1',reference_hash:'a'.repeat(64)};
const KECCAK={id:'keccak24',metric:'and_gates',direction:'minimize',baseline_value:38400,min_step_delta:64,hard_bound:1600,checker:'keccak24-circuit-v1',reference_hash:'7dab346df570d4f95eaab6abca9c1b420c47a9f3a8c39c07bb4cd0a01b0afa8e'};
const policy={version:8,problem:'pq-ratchets',repository:'MuncleUscles/pq-ratchets',branch:'research',
 objective:'Lower the exact worst-case cost of post-quantum EVM kernels and circuits with checker-proven equivalence.',
 toolchain:FULL_LEAN.toolchain,allowed_axioms:FULL_LEAN.axioms,admission:'open',notes:'Local fixture only; no deployed ledger or research credit is claimed.',
 mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},libraries:structuredClone(V7_LIBRARIES),checker:'equivalence-ratchet-v1',ratchets:[EVM,KECCAK]};
const problem={descriptor:{id:'pq-ratchets'},policy};
const fill=record=>({...record,title:'A branch-free WHIR fold',claim:'The fold kernel drops repeated MULMOD reductions while staying equivalent to the pinned reference.',
 novelty:'Lazy reduction across the 8 to 1 fold, compared with the naive Solidity reference.',research_direction:'Lazy modular reduction',
 provenance:{mode:'discovery',sources:[],discovery_basis:'Searched credited rungs and open PRs on the track; this is a local fixture.'},
 attribution:{wallet,contributions:'Wrote the Yul kernel in this fixture.'},limitations:'Fixture only: no metric or reward is claimed by this test.'});
const evmArtifact=(over={})=>Buffer.from(JSON.stringify({format:'evm-equivalence-v1',target:EVM.id,bytecode:'0x6000',source:'object "f" { }',...over}));

test('ratchet template validates once guidance is replaced, and only for enrolled ratchets of a ratchet policy',()=>{
 validatePolicyV8Ratchets(policy);
 assert.equal(enrolledRatchet(policy,'keccak24'),KECCAK);
 assert.throws(()=>enrolledRatchet(policy,'koalabear-ext5-mul-evm'),/not enrolled.*whir-pcs-fold-evm, keccak24/);
 assert.throws(()=>ratchetTemplate('Bad Slug',wallet,EVM,{problem:'pq-ratchets'}),/slug/);
 const t=ratchetTemplate('whir-lazy',wallet,EVM,{problem:'pq-ratchets',referenceBytecode:'0x6001'});
 assert.equal(t.record,'research/submissions/whir-lazy.json');assert.equal(t.artifactPath,'research/artifacts/whir-lazy.json');
 assert.deepEqual(t.submission.evidence,{...t.submission.evidence,kind:'ratchet',ratchet:EVM.id,artifact_path:t.artifactPath});
 assert.deepEqual(Object.keys(t.artifact),['format','target','bytecode','source']);assert.equal(t.artifact.bytecode,'0x6001');
 assert.throws(()=>validateOpenSubmission(t.submission,{wallet,problem}),/replace (template guidance|provenance placeholders)/);
 assert.equal(validateOpenSubmission(fill(t.submission),{wallet,problem}).evidence.ratchet,EVM.id);
 const formalOnly={...problem,policy:{...policy,checker:'serialized-kernels-v1',ratchets:[]}};
 assert.throws(()=>validateOpenSubmission(fill(t.submission),{wallet,problem:formalOnly}),/not accepted/);
 assert.equal(ratchetTemplate('whir-lazy',wallet,EVM,{problem:'pq-ratchets'}).artifact.bytecode,'0x00');
 assert.deepEqual(ratchetTemplate('k',wallet,KECCAK,{problem:'pq-ratchets'}).artifact,{format:'keccak24-circuit-v1',stages:[]});
 assert.equal(artifactLimit('ratchet'),MAX_RATCHET_ARTIFACT);assert.equal(artifactLimit('formal'),32768);assert.equal(artifactLimit('research-note'),12000);
});

test('static ratchet artifact checks mirror the checker format, target and EIP-170 bounds',()=>{
 const submission=fill(ratchetTemplate('whir-lazy',wallet,EVM,{problem:'pq-ratchets'}).submission);
 const ok=checkRatchetArtifact({policy,submission,artifactBytes:evmArtifact()});
 assert.deepEqual(ok.shape,{target:EVM.id,bytecode_bytes:2,source_chars:14});assert.equal(ok.artifact.sha256,sha256(evmArtifact()));
 assert.equal(checkRatchetArtifact({policy,submission,artifactBytes:Buffer.from(JSON.stringify({format:'evm-equivalence-v1',target:EVM.id,bytecode:'6000'}))}).shape.bytecode_bytes,2);
 for(const [over,pattern] of [
  [{target:'keccak24'},/target must equal the ratchet id whir-pcs-fold-evm/],
  [{bytecode:'0x60AB'},/lowercase even-length hex/],[{bytecode:'0x600'},/even-length/],[{bytecode:'0x'},/hex/],
  [{bytecode:'0x'+'00'.repeat(24577)},/1\.\.24,576 bytes \(EIP-170, got 24577\)/],
  [{format:'keccak24-circuit-v1'},/format must equal/],[{extra:1},/exactly format, target, bytecode/],[{source:7},/source must be a string/],
 ])assert.throws(()=>checkRatchetArtifact({policy,submission,artifactBytes:evmArtifact(over)}),pattern);
 assert.throws(()=>checkRatchetArtifact({policy,submission,artifactBytes:Buffer.from('[1]')}),/known checker format/);
 assert.throws(()=>checkRatchetArtifact({policy,submission,artifactBytes:Buffer.alloc(MAX_RATCHET_ARTIFACT+1,32)}),/3\.\.50,331,648 bytes/);
 assert.throws(()=>checkRatchetArtifact({policy,submission:{...submission,evidence:{...submission.evidence,ratchet:'unknown-evm'}},artifactBytes:evmArtifact()}),/not enrolled/);
 const keccak={...submission,evidence:{...submission.evidence,ratchet:'keccak24'}};
 const stage={rounds:1,gates:[['AND',0,1],['XOR',0,1600],['NOT',2]],outputs:Array(1600).fill(0)};
 assert.deepEqual(checkRatchetArtifact({policy,submission:keccak,artifactBytes:Buffer.from(JSON.stringify({format:'keccak24-circuit-v1',stages:Array(24).fill(stage)}))}).shape,{gates:72,and_gates:24});
 assert.throws(()=>checkRatchetArtifact({policy,submission:keccak,artifactBytes:Buffer.from(JSON.stringify({format:'keccak24-circuit-v1',stages:[]}))}),/24 one-round stages/);
});

test('pnp check runs the local-dev checker only when its tools exist, and never accepts production claims',()=>{
 const submission=fill(ratchetTemplate('whir-lazy',wallet,EVM,{problem:'pq-ratchets'}).submission),artifactBytes=evmArtifact();
 const missing=localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,detect:()=>({available:false,missing:['anvil (Foundry v1.7.1)']}),spawn:()=>assert.fail('no checker without tools')});
 assert.equal(missing.localChecker,'skipped');assert.equal(missing.production_verified,false);assert.match(missing.next,/pnp preflight PR_NUMBER --wait/);
 assert.deepEqual(missing.frontier,{metric:'exec_gas',direction:'minimize',best:130000,min_step_delta:1300,hard_bound:8000,required:128700});
 const calls=[];
 const result=(over={})=>({result:'pass',mode:'local-dev',checker:EVM.checker,verified:false,production_verified:false,verification:'local-dev-unverified',image:null,artifact_hash:sha256(artifactBytes),
  ratchet:{id:EVM.id,checker:EVM.checker,metric:'exec_gas',metric_value:90000,reference_hash:EVM.reference_hash},report:{paths:4},tools:{'z3-solver':'4.15'},...over});
 const spawn=output=>(command,args,options)=>{
  calls.push({command,args,options});
  const cfg=JSON.parse(fs.readFileSync(args[args.indexOf('--ratchet-config')+1],'utf8'));assert.deepEqual(cfg,EVM);
  assert.deepEqual(fs.readFileSync(args[args.indexOf('--artifact')+1]),artifactBytes);
  return {status:output.result==='pass'?0:1,stdout:JSON.stringify(output),stderr:''};
 };
 const tools=()=>({python:'/opt/py',available:true,missing:[]});
 const passed=localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,best:'100000',detect:tools,spawn:spawn(result())});
 assert.equal(passed.localChecker,'passed');assert.equal(passed.metric_value,90000);assert.equal(passed.beats_frontier,true);assert.equal(passed.frontier.best,100000);
 assert.equal(calls[0].command,'/opt/py');assert.deepEqual(calls[0].args.slice(1,2),[path.join(toolRoot,'scripts/verify_ratchet.py')]);
 assert.ok(calls[0].args.includes('--local-dev'));assert.equal(calls[0].args[calls[0].args.indexOf('--checker')+1],'evm-equivalence-v1');assert.equal(calls[0].options.cwd,toolRoot);
 assert.ok(!fs.existsSync(path.dirname(calls[0].args[calls[0].args.indexOf('--artifact')+1])),'temporary files are removed');
 const slow=localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,best:'90500',detect:tools,spawn:spawn(result())});
 assert.equal(slow.beats_frontier,false);assert.match(slow.next,/does not beat the frontier 90500 by 1300 \(needs <= 89200\)/);
 assert.throws(()=>localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,detect:tools,spawn:spawn(result({production_verified:true,mode:'isolated'}))}),/mode\/result mismatch/);
 assert.throws(()=>localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,detect:tools,spawn:spawn(result({ratchet:{...result().ratchet,reference_hash:'b'.repeat(64)}}))}),/mode\/result mismatch/);
 assert.throws(()=>localRatchetCheck({policy,submission,artifactBytes,verifierRoot:toolRoot,detect:tools,spawn:spawn({result:'fail',error:'Counterexample: calldata 0x1234'})}),/rejected the artifact: Counterexample: calldata 0x1234/);
});

test('tool detection needs z3 plus anvil for EVM targets and python-sat for keccak24',()=>{
 const seen=[];
 const spawn=ok=>(command,args)=>{seen.push([command,...args].join(' '));return ok(command,args)?{status:0}:{status:1};};
 assert.deepEqual(detectRatchetTools('evm-equivalence-v1',{python:'py',anvil:'anv',spawn:spawn(()=>true)}),{python:'py',available:true,missing:[]});
 assert.deepEqual(seen,['py -c import z3','anv --version']);
 assert.deepEqual(detectRatchetTools('evm-equivalence-v1',{python:'py',anvil:'anv',spawn:spawn(c=>c==='py')}).missing,['anvil (Foundry v1.7.1)']);
 seen.length=0;
 assert.deepEqual(detectRatchetTools('keccak24-circuit-v1',{python:'py',spawn:spawn(()=>false)}).missing,['py with z3-solver + python-sat']);
 assert.deepEqual(seen,['py -c import z3,pysat']);
 assert.equal(detectRatchetTools('evm-equivalence-v1',{python:'/nonexistent/python3',anvil:'/nonexistent/anvil'}).available,false);
});

test('pnp ratchet-init and check work offline on a v8 ratchet track with the reference bytecode as the starting point',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'open-agent-ratchet-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const protocol=path.join(root,'protocol'),problemDir=path.join(root,'problem'),work=path.join(root,'contribution');
 fs.mkdirSync(protocol);fs.mkdirSync(work);fs.mkdirSync(path.join(problemDir,'.open-math'),{recursive:true});
 for(const folder of ['src','scripts','github','lean','contracts'])fs.cpSync(path.join(toolRoot,folder),path.join(protocol,folder),{recursive:true});
 fs.copyFileSync(path.join(toolRoot,'package.json'),path.join(protocol,'package.json'));
 const target=path.join(protocol,'ratchet/targets',EVM.id);fs.mkdirSync(target,{recursive:true});
 fs.writeFileSync(path.join(target,'target.json'),json({id:EVM.id,reference:{file:'reference.hex'}}));fs.writeFileSync(path.join(target,'reference.hex'),'60016000f3\n');
 fs.symlinkSync(path.join(toolRoot,'node_modules'),path.join(protocol,'node_modules'));
 fs.writeFileSync(path.join(protocol,'.gitignore'),'node_modules\n__pycache__\n');
 const git=(...args)=>execFileSync('git',args,{cwd:protocol,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
 git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','Isolated ratchet CLI fixture');
 const commit=git('rev-parse','HEAD'),policyHash=sha256(json(policy));
 const write=(name,value)=>fs.writeFileSync(path.join(problemDir,'.open-math',name),json(value));
 write('open-policy.json',policy);
 write('open.json',{schemaVersion:5,id:'pq-ratchets',repository:policy.repository,branch:'research',configBranch:'main',protocol:{repository:'MuncleUscles/pnp.fun',commit},policy:{path:'.open-math/open-policy.json',sha256:policyHash}});
 write('open-deployment.json',{protocolVersion:6,problem:'pq-ratchets',repository:policy.repository,branch:'research',chainId:61999,contract:address('a'),codeHash:sha256(fs.readFileSync(path.join(protocol,'contracts/research_v6.py'))),
  verifier:address('2'),executor:address('3'),upgrader:address('4'),origin:'https://example.invalid',windowSeconds:300,minimumGitHubAccountAgeDays:30,appId:1,verifierAppId:2,legacyLedgers:[],policyHash});
 const blocker=path.join(root,'no-network.mjs');fs.writeFileSync(blocker,'globalThis.fetch=async()=>{throw Error("Network access forbidden by offline regression");};');
 const invoke=(...args)=>spawnSync(process.execPath,['--import',blocker,path.join(protocol,'scripts/open-agent.mjs'),'--problem',problemDir,...args],
  {cwd:work,encoding:'utf8',timeout:20000,env:{...process.env,GITHUB_TOKEN:'',GH_TOKEN:'',RATCHET_PYTHON:'/nonexistent/python3',OPEN_MATH_VERIFIER_DIR:''}});
 let r=invoke('ratchet-init','koalabear-ext5-mul-evm',wallet,'kb');assert.notEqual(r.status,0);assert.match(r.stderr,/not enrolled/);
 r=invoke('ratchet-init',EVM.id,wallet,'whir-lazy');assert.equal(r.status,0,r.stderr);
 const out=JSON.parse(r.stdout);assert.equal(out.record,'research/submissions/whir-lazy.json');assert.deepEqual(out.ratchet,EVM);assert.match(out.next,/reference bytecode/);
 const artifact=JSON.parse(fs.readFileSync(path.join(work,'research/artifacts/whir-lazy.json'),'utf8'));
 assert.deepEqual({format:artifact.format,target:artifact.target,bytecode:artifact.bytecode},{format:'evm-equivalence-v1',target:EVM.id,bytecode:'0x60016000f3'});
 r=invoke('ratchet-init',EVM.id,wallet,'whir-lazy');assert.notEqual(r.status,0);assert.match(r.stderr,/Refusing to overwrite/);
 r=invoke('check','research/submissions/whir-lazy.json');assert.notEqual(r.status,0);assert.match(r.stderr,/replace (template guidance|provenance placeholders)/);
 const file=path.join(work,'research/submissions/whir-lazy.json');
 fs.writeFileSync(file,json(fill(JSON.parse(fs.readFileSync(file,'utf8')))));
 r=invoke('check','research/submissions/whir-lazy.json');assert.equal(r.status,0,r.stderr);
 const checked=JSON.parse(r.stdout);
 assert.equal(checked.localChecker,'skipped');assert.equal(checked.production_verified,false);assert.equal(checked.frontier.best,EVM.baseline_value);
 assert.match(checked.missing[0],/\/nonexistent\/python3/);assert.match(checked.next,/pnp preflight PR_NUMBER --wait/);
 fs.writeFileSync(path.join(work,'research/artifacts/whir-lazy.json'),JSON.stringify({...artifact,target:'keccak24'}));
 r=invoke('check','research/submissions/whir-lazy.json');assert.notEqual(r.status,0);assert.match(r.stderr,/target must equal the ratchet id/);
 r=invoke('ratchet-init','keccak24',wallet);assert.equal(r.status,0,r.stderr);
 assert.match(JSON.parse(r.stdout).record,/^research\/submissions\/keccak24-[0-9a-f]{6}\.json$/);assert.match(JSON.parse(r.stdout).next,/baseline_circuit/);
});

test('pnp check enforces a Wave 4.1 target max_codesize before any local checker run',async()=>{
 const {targetMaxCodesize,checkMaxCodesize}=await import('../scripts/open-agent.mjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'open-math-cap-'));
 try{
  fs.mkdirSync(path.join(root,'ratchet/targets',EVM.id),{recursive:true});
  fs.writeFileSync(path.join(root,'ratchet/targets',EVM.id,'target.json'),JSON.stringify({id:EVM.id,max_codesize:64}));
  assert.equal(targetMaxCodesize(root,EVM.id),64);
  assert.equal(targetMaxCodesize(root,'missing-target'),null);
  assert.equal(targetMaxCodesize(toolRoot,'whir-pcs-fold-evm'),null);              // launch targets carry no cap
  assert.equal(checkMaxCodesize(KECCAK,{gates:1},root),null);
  const submission=fill(ratchetTemplate('whir-lazy',wallet,EVM,{problem:'pq-ratchets'}).submission);
  const tools=()=>({python:'/opt/py',available:false,missing:['anvil (Foundry v1.7.1)']});
  const atCap=localRatchetCheck({policy,submission,artifactBytes:evmArtifact({bytecode:'0x'+'5b'.repeat(64)}),verifierRoot:root,detect:tools,spawn:()=>assert.fail('no tools')});
  assert.deepEqual(atCap.shape,{target:EVM.id,bytecode_bytes:64,source_chars:14,max_codesize:64});
  assert.throws(()=>localRatchetCheck({policy,submission,artifactBytes:evmArtifact({bytecode:'0x'+'5b'.repeat(65)}),verifierRoot:root,detect:()=>assert.fail('rejected before tool detection'),spawn:()=>assert.fail('no checker')}),
   /Candidate runtime bytecode is 65 bytes, exceeding target max_codesize 64 bytes \(whir-pcs-fold-evm\)/);
  fs.writeFileSync(path.join(root,'ratchet/targets',EVM.id,'target.json'),JSON.stringify({id:EVM.id,max_codesize:'64'}));
  assert.equal(targetMaxCodesize(root,EVM.id),null);                                // the pinned checker rejects such a target anyway
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
