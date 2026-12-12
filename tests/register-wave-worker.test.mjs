// The whole worker (executeOpenClaim) for a claim in a register wave: its prepare-only pass,
// and its register stage routed through the wave's register_batch call. Then confirm waves:
// a deferred confirm_merge, and the merge stage routed through confirm_merge_batch. The world is the
// one in act-on-accepted-worker.test.mjs, with the batch methods added to its Studio.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {privateKeyToAccount} from 'viem/accounts';
import {abi} from 'genlayer-js';
import {canonical,digest,message} from '../src/security.mjs';
import {sha256,openNativeConfiguration} from '../src/open-research.mjs';
import {readOpenClaimComment} from '../github/open-select.mjs';
import {executeOpenClaim,openEvidenceJSON,V6_HEADER_FIELDS} from '../github/open-worker.mjs';
import {composeWave} from '../github/wave.mjs';

const commit=x=>x.repeat(40);
const hash=x=>x.repeat(64);
const address=x=>'0x'+commit(x);
const json=value=>JSON.stringify(value,null,2)+'\n';
const contributor=privateKeyToAccount('0x'+'29'.repeat(32));
const verifier=privateKeyToAccount('0x'+'36'.repeat(32));
const AUTHOR=17,COMMENT=81,PR=8,CREATED='2025-11-23T00:00:00Z';
const ACCOUNT_CREATED=Date.parse(CREATED)/1000-30*86400;
const attestationDomain='Open Mathematics open research attestation v5\n';
const formalBundle=()=>({version:1,definitions:[],statement:'∀ n : Nat, n = n',proof:'by\n  intro n\n  rfl',dependencies:[]});

// The signed claim and verifier attestation of a formal fixture (as in open-worker.test.mjs).
async function fixture(){
 const policy={version:5,problem:'p-vs-np',repository:'Owner/problem',branch:'research',
  objective:'Explore useful work on either side of the P versus NP research problem.',
  toolchain:'lean4:4.19.0',allowed_axioms:['propext','Quot.sound'],admission:'open',
  notes:'Research notes are reviewed arguments and have no kernel proof status.'};
 const policyHash=digest(json(policy));
 const deployment={protocolVersion:5,problem:policy.problem,repository:policy.repository,branch:policy.branch,chainId:61999,
  contract:address('9'),origin:'https://example.test',verifier:verifier.address,executor:address('2'),
  windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[],policyHash};
 const problem={policy,policyHash,deployment,descriptor:{id:policy.problem,repository:policy.repository,branch:'research',configBranch:'main',protocol:{commit:commit('1')}}};
 const artifactPath='research/artifacts/fixture.json';
 const submission={schema_version:3,problem:policy.problem,kind:'lemma',title:'Controlled mathematical fixture',
  claim:'Test the exact formal or documentary handling of a result about natural numbers.',
  novelty:'The new fixture tests open admission and introduces no claim of mathematical discovery.',
  prior_art:[],research_direction:'Reusable bounded proof components',
  provenance:{mode:'extension',sources:[],discovery_basis:'A familiar mathematical example, with no priority claim or fresh discovery.'},
  evidence:{kind:'formal',artifact_path:artifactPath,reproduce:'Run the matching verifier in the pinned environment.'},
  dependencies:[],attribution:{wallet:contributor.address,contributions:'The test fixture contributor supplied the exact artifact and record.'},
  limitations:'This fixture exercises a narrow component and offers no full problem resolution.'};
 const recordBytes=Buffer.from(json(submission));
 const artifactText=json(formalBundle()),artifactBytes=Buffer.from(artifactText);
 const claim={version:4,domain:deployment.origin,chainId:61999,problem:policy.problem,repository:policy.repository,
  pr:PR,head:commit('8'),base:commit('9'),branch:policy.branch,contract:deployment.contract,policy:policyHash,
  submission_path:'research/submissions/fixture.json',submission_hash:digest(recordBytes),wallet:contributor.address,
  nonce:'7'.repeat(32),expires:Date.parse(CREATED)+300000,protocol_commit:problem.descriptor.protocol.commit};
 const envelope={claim,signature:await contributor.signMessage({message:message(claim)})};
 const comment={id:COMMENT,user:{id:AUTHOR},created_at:CREATED,updated_at:CREATED,
  issue_url:`https://api.github.com/repos/${claim.repository}/issues/${claim.pr}`,
  body:[`Open-Mathematics-Claim: ${digest(claim)}`,'```json',json(envelope).trimEnd(),'```'].join('\n')};
 const candidate=await readOpenClaimComment({comment,problem,commentId:COMMENT});
 const pr={number:PR,state:'open',merged:false,user:{id:AUTHOR},head:{sha:claim.head},
  base:{ref:claim.branch,sha:claim.base,repo:{full_name:claim.repository}}};
 const {head,base,protocol_commit,repository}=claim;
 const result={result:'pass',mode:'isolated',production_verified:true,verified:true,verification:'verified',
  checker:'open-mathematics-v5',problem:policy.problem,repository,head,base,protocol_commit,policy:policyHash,
  statement_hash:sha256({definitions:[],statement:formalBundle().statement,dependencies:[]}),
  proposition_hash:sha256(formalBundle().statement),formal_statement:formalBundle().statement,
  bundle_hash:digest(artifactBytes),artifact_hash:digest(artifactBytes),assembly_hash:hash('2'),
  toolchain:policy.toolchain,image:'sha256:'+hash('3'),proof_hash:sha256(formalBundle().proof),theorem:`B_${digest(artifactBytes)}.result`,
  dependency_bundle_hashes:{},dependency_artifact_hashes:{},axioms:[],sorry:false,proof_body_uses:[],verified_dependencies:[]};
 const evidence={...result,chainId:61999,contract:claim.contract,branch:claim.branch,worker_commit:protocol_commit,
  wallet:claim.wallet,pr:PR,claim_digest:digest(claim),github_author_id:AUTHOR,comment_id:COMMENT,comment_created_at:CREATED,
  github_account_created_at:ACCOUNT_CREATED,github_account_type:'User',
  submission_path:claim.submission_path,submission_hash:claim.submission_hash,submission_text:recordBytes.toString('utf8'),
  evidence_kind:'formal',artifact_path:artifactPath,proof:artifactText,submission};
 const attestation={claimDigest:digest(claim),evidence,verifier:verifier.address,
  signature:await verifier.signMessage({message:attestationDomain+canonical(evidence)})};
 return {problem,claim,candidate,comment,pr,attestation};
}

function blob(bytes){
 const sha=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
 return {sha,size:bytes.length,encoding:'base64',content:bytes.toString('base64')};
}

const REGISTER='0x'+hash('4'),REVIEW='0x'+hash('a'),RELEASE='0x'+hash('e');
const BATCH='0x'+hash('5');
const CONFIRM='0x'+hash('6'),CONFIRM_BATCH='0x'+hash('7'),MERGE=commit('f');
const HASHES={register:REGISTER,adjudicate:REVIEW,register_batch:BATCH,confirm_merge:CONFIRM,confirm_merge_batch:CONFIRM_BATCH};
// The reason a register can fail with in a finalized receipt (a known registration error).
const REJECTION='statement already reserved or credited';

// A ResearchV6 world: a claim whose saved report already holds the verifier attestation and
// its evidence bytes, and no `register` stage, so the pass goes straight to registration.
async function waveWorld(){
 const f=await fixture(),{problem:base,claim,candidate,attestation}=f;
 // The worker checks that it runs from the track's pinned commit of the contract source.
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'open-accepted-')),root=path.join(temp,'protocol');
 fs.mkdirSync(path.join(root,'contracts'),{recursive:true});
 fs.copyFileSync(new URL('../contracts/research_v6.py',import.meta.url),path.join(root,'contracts/research_v6.py'));
 const git=(...args)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.test','-c','commit.gpgsign=false',...args],{cwd:root,encoding:'utf8'}).trim();
 git('init','-q');git('add','contracts');git('commit','-q','-m','pin');
 const d={...base.deployment,protocolVersion:6,upgrader:address('c'),appId:1,verifierAppId:2,
  codeHash:sha256(fs.readFileSync(path.join(root,'contracts/research_v6.py')))};
 const problem={...base,deployment:d,gracePolicy:null,descriptor:{...base.descriptor,
  protocol:{commit:git('rev-parse','HEAD'),previousCommits:[claim.protocol_commit]}}};
 const evidenceJSON=await openEvidenceJSON({attestation,problem,candidate,authorId:AUTHOR});
 const id=candidate.id,file=`reports/${id}.json`;
 const report={id,mode:'live-github-studio',commentId:COMMENT,commentCreatedAt:CREATED,contract:d.contract,chainId:d.chainId,
  repository:d.repository,pr:PR,head:claim.head,base:claim.base,claim:candidate.envelope,attestation,evidenceJSON,
  status:'verifying',startedAt:CREATED,updatedAt:'2025-11-23T00:05:00Z',transactions:{}};
 const files=new Map([[file,report],['index.json',{entries:[{id,contract:d.contract,chainId:d.chainId,
  repository:d.repository,commentId:COMMENT,status:report.status,needsResume:true,updatedAt:CREATED}]}]]);
 // Studio. `script[method]` is the queue of statuses the next transaction of that method moves
 // through, one per read; the last one it reached stays. `fail[method]` makes a FINALIZED
 // receipt of that method a failed execution; `writeFails[method]` makes its broadcast throw.
 const state={pr:{...f.pr},events:[],txs:[],script:{},fail:{},writeFails:{},item:'registered',confirmItem:'credited'};
 const tx=method=>state.txs.find(t=>t.method===method||(method==='release'&&t.method.startsWith('release_')));
 // Move the transaction of `method` along `statuses` on its next reads (or at once with now=true).
 const script=(method,statuses,{now=false}={})=>{
  const t=tx(method);
  if(!t){state.script[method]=[...statuses];return;}
  t.queue=[...statuses];
  if(now)t.status=t.queue.pop(),t.queue=[];
 };
 const leader=failed=>failed?[{mode:'leader',execution_result:'ERROR',result:{status:'contract_error',payload:state.rejection??REJECTION}}]
  :[{mode:'leader',execution_result:'SUCCESS'}];
 // The receipt shape hosted Studio returns (act-on-accepted.test.mjs), at the transaction's status.
 const receipt=t=>{
  const failed=t.status==='FINALIZED'&&t.failed;
  return {hash:t.hash,from_address:t.from,to_address:d.contract,status:t.status,result:1,result_name:'MAJORITY_AGREE',
   txExecutionResult:failed?2:1,txExecutionResultName:failed?'FINISHED_WITH_ERROR':'FINISHED_WITH_RETURN',
   leader_only:false,appealed:false,appeal_failed:0,data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method:t.method,args:t.args}))]}},
   consensus_data:{leader_receipt:leader(failed),validators:[{mode:'validator',vote:'agree',execution_result:failed?'ERROR':'SUCCESS'}]}};
 };
 const getTransaction=from=>async({hash})=>{
  const t=state.txs.find(item=>item.hash===hash);assert(t,'unknown transaction '+hash);assert.equal(t.from,from);
  if(t.queue.length)t.status=t.queue.shift();
  if(t.status==='FINALIZED'&&state.fail[t.method])t.failed=true;
  state.events.push(`read:${t.method}:${t.status}`);
  return receipt(t);
 };
 const writeContract=from=>async call=>{
  state.events.push('write:'+call.functionName);
  if(state.writeFails[call.functionName])throw state.writeFails[call.functionName];
  const hash=HASHES[call.functionName]??RELEASE;
  const queue=state.script[call.functionName]??state.script[call.functionName.startsWith('release_')?'release':'']??['FINALIZED'];
  state.txs.push({hash,from,method:call.functionName,args:call.args,status:'PENDING',queue:[...queue],failed:false,
   deadline:Math.floor(Date.now()/1000)+300});
  return hash;
 };
 // Contract state from the transactions Studio has FINALIZED (and, for accepted state, ACCEPTED).
 const record=withAccepted=>{
  const applied=t=>t&&!t.failed&&(t.status==='FINALIZED'||(withAccepted&&t.status==='ACCEPTED'));
  const batch=tx('register_batch');
  if(!applied(tx('register'))&&!(applied(batch)&&state.item==='registered'))return null;
  // `otherDigest`: a record under this id that binds other evidence.
  const e=JSON.parse(evidenceJSON),dg=state.otherDigest?hash('0'):digest(evidenceJSON);
  const r={evidence:{...Object.fromEntries(V6_HEADER_FIELDS.map(k=>[k,e[k]])),verified_trunk_dependencies:[]},digest:dg,evidence_digest:dg,
   status:'submitted',round:0,verdict:null,deadline:0,adjudication_started_round:0,adjudication_finished_round:-1};
  const review=tx('adjudicate');
  if(applied(review))Object.assign(r,{status:'provisional',verdict:{accept:true,award:'400',reason_excerpt:'Useful'},deadline:review.deadline,adjudication_finished_round:0});
  if(applied(tx('release')))r.status='expired';
  // confirm_merge (single, or this claim's item of a confirm batch) credits it with the merge commit.
  const confirmed=[tx('confirm_merge'),state.confirmItem==='credited'?tx('confirm_merge_batch'):null].find(applied);
  // `rejectSettlement`: the confirm (single or batch) settles as a duplicate rejection instead.
  if(r.status==='provisional'&&confirmed&&Date.now()/1000>=r.deadline&&state.rejectSettlement)Object.assign(r,{status:'rejected',superseded:true,
   verdict:{...r.verdict,accept:false,award:'0',settlement_reason:'Duplicate of an earlier credited result.'}});
  else if(r.status==='provisional'&&confirmed&&Date.now()/1000>=r.deadline)Object.assign(r,{status:'credited',credited_points:'400',award_budget:'400',initial_paid:'320',
   impact_reserve:'80',reserve_returned:'80',reserve_settled:true,merge_commit:(confirmed.method==='confirm_merge'?confirmed.args:confirmed.args[0][0])[2]});
  return r;
 };
 const reader=(name,withAccepted)=>async(method,args)=>{
  if(method==='get')assert.deepEqual(args,[id]);
  if(method==='get_batch_records'){
   assert.equal(name,'native','batch items are read from finalized state');
   assert.deepEqual(args,[[id]]);
   state.beforeBatchRead?.();
   const r=record(false);
   state.events.push(`native:get_batch_records:${r?.status??'none'}`);
   return [{id,record:r,failures:typeof state.confirmItem==='object'?{confirm_merge:state.confirmItem}:{}}];
  }
  if(method==='get_batch_failure'){
   assert.deepEqual(args,['register','sha256:'+digest(evidenceJSON)]);
   state.events.push('native:get_batch_failure');
   return typeof state.item==='object'?{method:'register',lookup:args[1],input_hash:digest(evidenceJSON),internal:false,at:1,...state.item}:{};
  }
  if(method==='get_impact'){
   const r=record(false);
   return {downstream:id,source_digest:r.digest,status:'settled',budget:80,returned_points:'80',eligible:[],round:0};
  }
  const r=record(withAccepted);
  state.events.push(`${name}:get:${r?.status??'missing'}`);
  if(!r)throw Error('Unknown contribution '+id);
  return r;
 };
 const clients={
  // `history`: the verifier's own transactions are listed in its Studio history.
  verifier:{account:{address:verifier.address},readOperatorHistory:async()=>state.history?state.txs.filter(t=>t.from===verifier.address).map(t=>({hash:t.hash,
   from_address:t.from,to_address:d.contract,type:2,data:{calldata:Buffer.from(abi.calldata.encode({method:t.method,args:t.args})).toString('base64')}})):[],getTransaction:getTransaction(verifier.address),writeContract:writeContract(verifier.address)},
  executor:{account:{address:d.executor},readOperatorHistory:async()=>[],getTransactionCount:async()=>5,getTransaction:getTransaction(d.executor),writeContract:writeContract(d.executor)},
  reader:{getChainId:async()=>61999,readContract:async({functionName})=>{
   if(functionName==='get_config')return openNativeConfiguration(problem);
   if(functionName==='get_upgrade_state')return {upgrader:d.upgrader,current_code_hash:'',upgrades_frozen:false,code_revision:'1'};
   assert.fail(functionName);
  }},
  native:reader('native',false),nativeAccepted:reader('accepted',true)};
 const blobOf=data=>({...blob(Buffer.from(JSON.stringify(data)+'\n')),type:'file'});
 const github={repository:d.repository,pr:async()=>structuredClone(state.pr),branchHead:async()=>claim.base,
  bindAuthor:async()=>structuredClone(state.pr),
  request:async(endpoint,options={})=>{
   if(endpoint===`/issues/comments/${COMMENT}`)return f.comment;
   const read=endpoint.match(/^\/contents\/(.+?)\?ref=evidence$/),write=options.method==='PUT'&&endpoint.match(/^\/contents\/(.+)$/);
   if(read){if(!files.has(read[1]))throw Error('GitHub 404');return {...blobOf(files.get(read[1])),path:read[1]};}
   if(write){files.set(write[1],JSON.parse(Buffer.from(options.body.content,'base64').toString()));return {};}
   if(endpoint==='/check-runs'){state.checks=[...(state.checks??[]),options.body];return {app:{id:options.body.name==='open-mathematics/evidence'?2:1}};}
   if(endpoint===`/issues/${PR}/comments?per_page=100`||endpoint.startsWith('/pulls?'))return [];
   if(endpoint===`/issues/${PR}/comments`&&options.method==='POST'){state.tracker=options.body.body;return {id:999};}
   if(endpoint==='/issues/comments/999'&&options.method==='PATCH'){state.tracker=options.body.body;return {};}
   assert.fail(endpoint);
  }};
 // Studio's finality polls sleep 2.5-10 s between reads and executeOpenClaim offers no way
 // to inject the wait, so each run fires the worker's timers at once. Poll budgets still
 // count the time they would have waited, so a timeout is reached after the same reads.
 const fast=async run=>{
  const {warn,log}=console,realTimeout=globalThis.setTimeout;
  console.warn=console.log=()=>{};
  globalThis.setTimeout=(fn,ms,...args)=>realTimeout(fn,0,...args);
  try{return await run();}finally{Object.assign(console,{warn,log});globalThis.setTimeout=realTimeout;}
 };
 const saved=()=>files.get(file);
 // Studio events since a mark.
 let mark=0;
 const since=()=>{const events=state.events.slice(mark);mark=state.events.length;return events;};
 return {state,saved,id,tx,script,since,index:()=>files.get('index.json').entries.find(entry=>entry.id===id),
  cleanup:()=>fs.rmSync(temp,{recursive:true,force:true}),
  files,problem,evidenceJSON,report,claim,
  // One worker pass for this comment. Resolves to the pass's result, or {error} for a failed pass.
  run:(options={})=>{
   since();
   return fast(()=>executeOpenClaim({commentId:String(COMMENT),problem,github,clients,protocolRoot:root,pipeline:true,actOnAccepted:true,
    intake:{contract:address('7'),has:async()=>true},...options,env:{GITHUB_RUN_ID:'1',GITHUB_EVENT_NAME:'schedule'}}))
    .then(result=>result,error=>({error:String(error.message).split('\n')[0],failure:String(error.message)}));
  },
 };
}

const writes=events=>events.filter(event=>event.startsWith('write:'));
const OTHER='pr-9-'+'d'.repeat(12)+'-'+'e'.repeat(12);

// Put this claim at index 0 of a sealed two-claim wave, with its pointer and placeholder.
function joinWave(w,{sealed=true}={}){
 const {file,wave}=composeWave({deployment:w.problem.deployment,now:()=>Date.parse('2025-11-23T00:06:00Z'),members:[
  {id:w.id,commentId:81,input:w.evidenceJSON},{id:OTHER,commentId:82,input:JSON.stringify({id:OTHER,claim:'another claim'})}]});
 if(sealed)wave.sealedAt=wave.createdAt;
 w.files.set(file,wave);
 const report=w.saved();
 report.wave={register:{file,index:0}};
 report.transactions.register={wave:{file,index:0}};
 return file;
}

test('prepare-only: the pass stops before register, sends nothing and returns the exact evidence',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 const outcome=await w.run({prepareWave:true});
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.equal(outcome.prepared,true);
 assert.equal(outcome.evidenceJSON,w.evidenceJSON);
 assert.deepEqual(writes(w.since()),[]);
 assert.equal(Object.hasOwn(w.saved().transactions,'register'),false);
 assert.equal(w.saved().wave,undefined);
 // Without the option the same claim registers as today.
 const normal=await w.run({actOnAccepted:false});
 assert.equal(normal.error,undefined,normal.failure);
 assert.deepEqual(writes(w.since()),['write:register','write:adjudicate']);
});

test('prepare-only: a claim that cannot join a wave (already registered) runs as a normal pass',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 // Already registered: nothing to prepare, so the pass simply goes on.
 await w.run({actOnAccepted:false});
 w.since();
 w.script('adjudicate',['FINALIZED'],{now:true});
 const again=await w.run({prepareWave:true,actOnAccepted:false});
 assert.equal(again.prepared,undefined);
 assert.equal(again.windowDeferred,true);
});

test('a member registers through the batch call, waited for until FINALIZED even with act-on-accepted on',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 const file=joinWave(w);
 w.script('register_batch',['PENDING','ACCEPTED','ACCEPTED','FINALIZED']);
 w.script('adjudicate',['PENDING','ACCEPTED']);
 const outcome=await w.run();
 const events=w.since();
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.equal(outcome.windowDeferred,true);
 assert.deepEqual(writes(events),['write:register_batch','write:adjudicate']);
 const at=event=>events.indexOf(event);
 assert.ok(at('read:register_batch:FINALIZED')<at('native:get_batch_records:submitted'),'the item is read after FINALIZED');
 assert.ok(at('native:get_batch_records:submitted')<at('native:get:submitted'),'the record is read from finalized state');
 assert.ok(at('native:get:submitted')<at('write:adjudicate'));
 const report=w.saved();
 const register=report.transactions.register;
 assert.deepEqual(Object.keys(register).sort(),['hash','receipt','wave']);
 assert.deepEqual(register.wave,{file,index:0});
 assert.equal(register.hash,BATCH);
 assert.equal(register.receipt.status,'FINALIZED');
 assert.equal(register.receipt.data,undefined,'the stored receipt is compact');
 assert.equal(register.acceptedAt,undefined);
 assert.ok(report.timings.register.finalityMs>=0,'the member keeps a timing for its register stage');
 assert.equal(w.files.get(file).transactions.call.hash,BATCH);
 // The next pass only re-verifies the batch receipt.
 w.script('adjudicate',['FINALIZED'],{now:true});
 const resumed=await w.run();
 assert.equal(resumed.error,undefined,resumed.failure);
 assert.deepEqual(writes(w.since()),[]);
});

test('an item the finalized batch did not register falls back to today\'s single register call',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 joinWave(w);
 w.state.item={error:'unknown ratchet'};
 const outcome=await w.run({actOnAccepted:false});
 const events=w.since();
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.deepEqual(writes(events),['write:register_batch','write:register','write:adjudicate']);
 const report=w.saved();
 assert.equal(report.wave.register.single.reason,'unknown ratchet');
 assert.equal(report.wave.register.single.hash,BATCH);
 assert.equal(report.transactions.register.hash,REGISTER);
 assert.equal(report.transactions.register.wave,undefined);
 assert.ok(report.transactions.register.receipt.data,'the single call keeps its full receipt as today');
});

test('a batch call that finalized as failed sends the single register call',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 joinWave(w);
 w.state.fail.register_batch=true;
 const outcome=await w.run({actOnAccepted:false});
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.deepEqual(writes(w.since()),['write:register_batch','write:register','write:adjudicate']);
 assert.match(w.saved().wave.register.single.reason,/^batch call failed: /);
});

test('an internal check error stops the member for an operator: no single call, no second batch, then it clears',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 joinWave(w);
 w.state.item={error:'internal check error: KeyError',internal:true};
 const first=await w.run({actOnAccepted:false});
 assert.match(first.error,/An operator must look before it is sent again\. Contract reason: internal check error: KeyError/);
 assert.deepEqual(writes(w.since()),['write:register_batch']);
 let report=w.saved();
 assert.equal(report.wave.register.internal.reason,'internal check error: KeyError');
 assert.deepEqual(Object.keys(report.transactions.register),['wave']);
 assert.equal(report.status,'registration-pending','not a contributor-facing rejection');
 assert.equal(report.registrationRejection,undefined);
 assert.notEqual(report.blockedConsensus,true);
 assert.equal(w.index().needsResume,true);
 const second=await w.run({actOnAccepted:false});
 assert.match(second.error,/operator must look/);
 assert.deepEqual(writes(w.since()),[]);
 // The contract no longer reports it and a record binds the evidence: the claim goes on.
 w.state.item='registered';
 const third=await w.run({actOnAccepted:false});
 assert.equal(third.error,undefined,third.failure);
 assert.deepEqual(writes(w.since()),['write:adjudicate']);
 report=w.saved();
 assert.equal(report.wave.register.internal,undefined);
 assert.equal(report.transactions.register.hash,BATCH);
});

test('an unsent wave on a pass that may not send (no wallet submission) is voided; the register stage is missing as today',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 const file=joinWave(w);
 const outcome=await w.run({intake:{contract:'0x'+'7'.repeat(40),has:async()=>false}});
 assert.match(outcome.failure,/No existing call found for recovery-only journal stage register/);
 assert.deepEqual(writes(w.since()),[]);
 assert.match(w.files.get(file).void.reason,/recovery-only/);
 const report=w.saved();
 assert.match(report.wave.register.single.reason,/wave void/);
 assert.equal(Object.hasOwn(report.transactions,'register'),false);
});

// Confirm waves. GitHub's merge path is not modelled here, so the pass gets an executeDecision
// that does what src/github.mjs does once the PR is mergeable: merge, save the merge commit
// (journal.record), then call chain.confirmMerge last.
const decide=w=>async({id,chain,journal})=>{
 if(!w.state.pr.merged){w.state.pr={...w.state.pr,merged:true,state:'closed',merge_commit_sha:MERGE};w.state.events.push('github:merge');}
 await journal.record(id,MERGE);
 await chain.confirmMerge(id,w.claim.head,MERGE);
 return {status:'credited',mergeCommit:MERGE};
};
// A registered claim whose challenge window has closed.
async function windowClosed(){
 const w=await waveWorld();
 const first=await w.run({actOnAccepted:false});
 assert.equal(first.windowDeferred,true,first.failure);
 w.tx('adjudicate').deadline=Math.floor(Date.now()/1000)-10;
 w.since();
 return w;
}
// Put this claim at index 0 of a sealed two-claim confirm wave, as composeConfirmWave leaves it.
function joinConfirmWave(w,{sealed=true}={}){
 const other=[OTHER,commit('3'),commit('4')];
 const {file,wave}=composeWave({kind:'confirm',deployment:w.problem.deployment,now:()=>Date.parse('2025-11-23T00:16:00Z'),members:[
  {id:w.id,commentId:81,input:[w.id,w.claim.head,MERGE]},{id:OTHER,commentId:82,input:other}]});
 if(sealed)wave.sealedAt=wave.createdAt;
 w.files.set(file,wave);
 const report=w.saved();
 report.wave={...report.wave,merge:{file,index:0}};
 report.transactions.merge={wave:{file,index:0}};
 return file;
}

test('a deferred confirm: the PR is merged, nothing is sent, and the next plain pass confirms singly',async t=>{
 const w=await windowClosed();t.after(w.cleanup);
 const outcome=await w.run({actOnAccepted:false,deferConfirm:true,executeDecision:decide(w)});
 const events=w.since();
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.deepEqual({confirmDeferred:outcome.confirmDeferred,head:outcome.head,mergeCommit:outcome.mergeCommit},
  {confirmDeferred:true,head:w.claim.head,mergeCommit:MERGE});
 assert.ok(events.includes('github:merge'));
 assert.deepEqual(writes(events),[]);
 let report=w.saved();
 assert.equal(report.status,'provisional');
 assert.equal(report.mergeCommit,MERGE);
 assert.deepEqual({head:report.confirmDeferred.head,mergeCommit:report.confirmDeferred.mergeCommit},{head:w.claim.head,mergeCommit:MERGE});
 assert.equal(report.outcome,undefined,'a deferral is not an outcome');
 assert.equal(Object.hasOwn(report.transactions,'merge'),false);
 assert.equal(w.index().needsResume,true,'the claim stays in flight');
 // A later pass without the option resumes the merged PR and sends today's single confirm_merge.
 const later=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.equal(later.error,undefined,later.failure);
 assert.deepEqual(writes(w.since()),['write:confirm_merge']);
 report=w.saved();
 assert.equal(report.status,'credited');
 assert.equal(report.transactions.merge.hash,CONFIRM);
 assert.deepEqual(w.tx('confirm_merge').args,[w.id,w.claim.head,MERGE]);
 assert.equal(report.confirmDeferred,undefined,'the deferral note goes once the merge is confirmed');
});

test('never deferred with the merge journal started, with a wave pointer, or without the pipeline',async t=>{
 const w=await windowClosed();t.after(w.cleanup);
 // A merge stage that exists (here: a confirm wave placeholder) is followed, never deferred.
 joinConfirmWave(w);
 const outcome=await w.run({actOnAccepted:false,deferConfirm:true,executeDecision:decide(w)});
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.equal(outcome.confirmDeferred,undefined);
 assert.deepEqual(writes(w.since()),['write:confirm_merge_batch']);
 // Without the pipeline the option does nothing.
 const v=await windowClosed();t.after(v.cleanup);
 const plain=await v.run({actOnAccepted:false,deferConfirm:true,pipeline:false,executeDecision:decide(v)});
 assert.equal(plain.confirmDeferred,undefined,plain.failure);
 assert.deepEqual(writes(v.since()),['write:confirm_merge']);
});

test('the first member sends the confirm batch; a member found credited resolves its placeholder without sending',async t=>{
 const w=await windowClosed();t.after(w.cleanup);
 const file=joinConfirmWave(w);
 const outcome=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.equal(outcome.error,undefined,outcome.failure);
 const events=w.since();
 assert.deepEqual(writes(events),['write:confirm_merge_batch']);
 const at=event=>events.indexOf(event);
 assert.ok(at('read:confirm_merge_batch:FINALIZED')<at('native:get_batch_records:credited'));
 let report=w.saved();
 assert.equal(report.status,'credited');
 assert.deepEqual(report.transactions.merge.wave,{file,index:0});
 assert.equal(report.transactions.merge.hash,CONFIRM_BATCH);
 assert.deepEqual(w.tx('confirm_merge_batch').args,[[[w.id,w.claim.head,MERGE],[OTHER,commit('3'),commit('4')]]]);
 // Another member's pass: its record is already credited by the batch. Simulate by resetting
 // this claim's merge entry to the placeholder, as the second member's report holds it.
 report.transactions.merge={wave:{file,index:0}};
 report.confirmDeferred={head:w.claim.head,mergeCommit:MERGE,at:'2025-11-23T00:15:00Z'};
 report.status='provisional';delete report.completedAt;
 w.index().needsResume=true;w.index().status='provisional';
 const second=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.equal(second.error,undefined,second.failure);
 assert.deepEqual(writes(w.since()),[]);
 report=w.saved();
 assert.equal(report.transactions.merge.hash,CONFIRM_BATCH);
 assert.equal(report.confirmDeferred,undefined);
});

test('an item the confirm batch did not apply falls back to today\'s single confirm_merge with the same arguments',async t=>{
 const w=await windowClosed();t.after(w.cleanup);
 joinConfirmWave(w);
 w.state.confirmItem={error:'pull request is not merged at this commit',at:1};
 const outcome=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.deepEqual(writes(w.since()),['write:confirm_merge_batch','write:confirm_merge']);
 assert.deepEqual(w.tx('confirm_merge').args,[w.id,w.claim.head,MERGE]);
 const report=w.saved();
 assert.equal(report.wave.merge.single.reason,'pull request is not merged at this commit');
 assert.equal(report.transactions.merge.hash,CONFIRM);
 assert.equal(report.status,'credited');
});

test('an internal confirm error stops the member for an operator: no single confirm_merge',async t=>{
 const w=await windowClosed();t.after(w.cleanup);
 joinConfirmWave(w);
 w.state.confirmItem={error:'internal check error: KeyError',internal:true,at:1};
 const outcome=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.match(outcome.error,/^Confirm wave .* An operator must look before it is sent again/);
 assert.deepEqual(writes(w.since()),['write:confirm_merge_batch']);
 const report=w.saved();
 assert.equal(report.wave.merge.internal.reason,'internal check error: KeyError');
 assert.deepEqual(Object.keys(report.transactions.merge),['wave']);
});

// The fields a settled pass leaves in its report: what the tracker and the index read.
const settledView=report=>({status:report.status,recordStatus:report.record?.status,superseded:report.record?.superseded,
 confirmDeferred:report.confirmDeferred,outcome:report.outcome,mergeCommit:report.mergeCommit,merge:Boolean(report.transactions.merge?.hash),
 placeholder:Object.keys(report.transactions.merge??{}).length===1&&Boolean(report.transactions.merge?.wave),error:report.error,
 completed:Boolean(report.completedAt),registrationRejection:report.registrationRejection});

test('a settlement rejection the confirm batch applied ends each member exactly as a single confirm_merge rejection ends',async t=>{
 // Today's single path: the confirm_merge itself settles as a duplicate rejection.
 const single=await windowClosed();t.after(single.cleanup);
 single.state.rejectSettlement=true;
 const plain=await single.run({actOnAccepted:false,executeDecision:decide(single)});
 assert.equal(plain.error,undefined,plain.failure);
 assert.deepEqual(writes(single.since()),['write:confirm_merge']);
 const today=single.saved();
 assert.equal(today.status,'rejected');
 const todayCheck=single.state.checks.at(-1);
 assert.deepEqual([todayCheck.name,todayCheck.output.title,todayCheck.external_id],['open-mathematics/finalized','GenLayer rejected contribution',CONFIRM]);
 // The first member of a confirm wave sends the batch; the batch settles it as a rejection.
 const w=await windowClosed();t.after(w.cleanup);
 const file=joinConfirmWave(w);
 w.saved().confirmDeferred={head:w.claim.head,mergeCommit:MERGE,at:'2025-11-23T00:15:00Z'};
 w.saved().mergeCommit=MERGE;
 w.state.rejectSettlement=true;
 const first=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.equal(first.error,undefined,first.failure);
 assert.deepEqual(writes(w.since()),['write:confirm_merge_batch']);
 let report=w.saved();
 assert.deepEqual({...settledView(report),merge:undefined},{...settledView(today),merge:undefined});
 assert.deepEqual(report.transactions.merge.wave,{file,index:0});
 assert.equal(report.transactions.merge.hash,CONFIRM_BATCH);
 assert.equal(report.confirmDeferred,undefined,'the deferral note goes once the merge is settled');
 let check=w.state.checks.at(-1);
 assert.deepEqual([check.name,check.output.title,check.output.summary,check.external_id],
  ['open-mathematics/finalized','GenLayer rejected contribution',todayCheck.output.summary,CONFIRM_BATCH]);
 assert.equal(w.state.tracker,single.state.tracker,'the same tracker text');
 // Another member: its pass finds the record already rejected by the batch and only resolves its placeholder.
 report.transactions.merge={wave:{file,index:0}};
 report.confirmDeferred={head:w.claim.head,mergeCommit:MERGE,at:'2025-11-23T00:15:00Z'};
 report.status='provisional';delete report.completedAt;delete report.outcome;
 w.index().needsResume=true;w.index().status='provisional';
 const second=await w.run({actOnAccepted:false,executeDecision:decide(w)});
 assert.equal(second.error,undefined,second.failure);
 const events=w.since();
 assert.deepEqual(writes(events),[],'no single confirm_merge, no second batch');
 report=w.saved();
 assert.deepEqual(settledView(report),settledView(today));
 assert.equal(report.transactions.merge.hash,CONFIRM_BATCH);
 assert.equal(report.wave.merge.single,undefined);
 check=w.state.checks.at(-1);
 assert.deepEqual([check.output.title,check.external_id],['GenLayer rejected contribution',CONFIRM_BATCH]);
 assert.equal(w.state.tracker,single.state.tracker);
});

// Put the register batch of a void wave into Studio, as a broadcast that was judged dropped and landed after all.
function landedVoidWave(w,{status='FINALIZED'}={}){
 const file=joinWave(w);
 const wave=w.files.get(file);
 wave.void={at:'2025-11-23T00:07:00Z',reason:'a recovery-only pass found the wave unsent'};
 w.state.txs.push({hash:BATCH,from:verifier.address,method:'register_batch',args:wave.call.args,status,queue:[],failed:false,deadline:0});
 w.state.history=true;
 return file;
}

test('a void wave that landed after all: the claim is registered from the batch receipt, no single register, no rejection',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 const file=landedVoidWave(w);
 const outcome=await w.run({actOnAccepted:false});
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.deepEqual(writes(w.since()),['write:adjudicate']);
 const report=w.saved();
 assert.equal(report.wave.register.single.void,true);
 assert.deepEqual(report.transactions.register.wave,{file,index:0});
 assert.equal(report.transactions.register.hash,BATCH);
 assert.equal(report.transactions.register.receipt.data,undefined,'the batch receipt is kept compact');
 assert.equal(report.registrationRejection,undefined);
 // The next pass re-verifies the same receipt and sends nothing on any register path.
 w.script('adjudicate',['FINALIZED'],{now:true});
 const again=await w.run({actOnAccepted:false});
 assert.equal(again.error,undefined,again.failure);
 assert.deepEqual(writes(w.since()),[]);
 assert.equal(w.saved().transactions.register.hash,BATCH);
});

test('a void wave that lands while the single register is in flight: the duplicate is not a rejection',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 landedVoidWave(w,{status:'PENDING'});
 // The batch finalizes between the first record read and the second.
 let reads=0;
 w.state.beforeBatchRead=()=>{if(++reads===2)w.tx('register_batch').status='FINALIZED';};
 w.state.fail.register=true;w.state.rejection='duplicate or invalid contribution id';
 // Studio would show the single register ACCEPTED before it finalizes as failed.
 w.script('register',['PENDING','ACCEPTED','FINALIZED']);
 const outcome=await w.run({actOnAccepted:true});
 assert.equal(outcome.error,undefined,outcome.failure);
 assert.deepEqual(writes(w.since()),['write:register','write:adjudicate'],'the single register was waited for until FINALIZED');
 const report=w.saved();
 assert.equal(report.status,'provisional');
 assert.equal(report.registrationRejection,undefined);
 assert.equal(report.transactions.register.hash,BATCH);
 assert.deepEqual(report.wave.register.single.duplicateSingle,{hash:REGISTER},'the failed single call is kept as a note');
});

test('a void wave member whose id holds other evidence keeps today\'s outcome: a registration rejection',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 landedVoidWave(w);
 w.state.otherDigest=true;
 w.state.fail.register=true;w.state.rejection='duplicate or invalid contribution id';
 const outcome=await w.run({actOnAccepted:false});
 assert.match(outcome.failure,/duplicate or invalid contribution id/);
 assert.deepEqual(writes(w.since()),['write:register']);
 const report=w.saved();
 assert.equal(report.status,'rejected');
 assert.equal(report.registrationRejection.hash,REGISTER);
});

test('a void wave member registered with no batch call in history is parked for an operator, nothing sent',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 landedVoidWave(w);
 w.state.history=false;
 const outcome=await w.run({actOnAccepted:false});
 assert.match(outcome.error,/registered with this evidence, but neither its void register wave .* nor a single register call was found/);
 assert.deepEqual(writes(w.since()),[]);
 const report=w.saved();
 assert.equal(report.registrationRejection,undefined);
 assert.notEqual(report.status,'rejected');
 assert.equal(Object.hasOwn(report.transactions,'register'),false);
});

test('an internal hold survives the eviction of its contract entry: passes stay parked, no single register, no rejection',async t=>{
 const w=await waveWorld();t.after(w.cleanup);
 joinWave(w);
 w.state.item={error:'internal check error: KeyError',internal:true};
 await w.run({actOnAccepted:false});
 w.since();
 // 64 later failures pushed it out of the contract's failure slots.
 w.state.item='none';
 for(let pass=0;pass<3;pass++){
  const outcome=await w.run({actOnAccepted:false});
  assert.match(outcome.error,/operator must look.*Contract reason: internal check error: KeyError/);
  assert.deepEqual(writes(w.since()),[]);
 }
 const report=w.saved();
 assert.equal(report.status,'registration-pending');
 assert.equal(report.registrationRejection,undefined);
 assert.equal(report.wave.register.single,undefined);
 assert.deepEqual(Object.keys(report.transactions.register),['wave']);
});
