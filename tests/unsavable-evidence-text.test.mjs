// Text in the form of a Studio API key may not enter the evidence branch. The whole worker, the
// real queue selection and the real batch drain run here over a scripted GitHub and Studio, to
// show that a claim with such text ends like any other failed claim and holds nobody up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {privateKeyToAccount} from 'viem/accounts';
import {abi} from 'genlayer-js';
import {canonical,digest,message} from '../src/security.mjs';
import {FULL_LEAN,PRIOR_V7_LIBRARIES} from '../src/full-lean.mjs';
import {sha256,openNativeConfiguration} from '../src/open-research.mjs';
import {MAX_EVIDENCE_BYTES,serializeEvidenceFile} from '../github/evidence-file.mjs';
import {readOpenClaimComment,selectReadyClaim,selectOpenClaimOrQueue,selectOpenClaim,selectedBuildPlan} from '../github/open-select.mjs';
import {drainClaimExecutor,drainOpenClaimPipeline,drainOpenClaimBatch} from '../github/open-batch-drain.mjs';
import {executeOpenClaim,openEvidenceJSON,isSettledClaimFailure,writeOpenReport,forgetOpenIndexWrites,V6_HEADER_FIELDS} from '../github/open-worker.mjs';
import {noteResult} from '../github/open-verify.mjs';

// Built from two parts, so that this file does not hold the text itself.
const KEY_TEXT='glk_'+'examplenotakey12';
const REASON=/^Submission cannot be published: it has text that looks like a Studio API key \(glk_ and then eight or more characters\)/;
const commit=x=>x.repeat(40),hash=x=>x.repeat(64),address=x=>'0x'+commit(x);
const json=v=>JSON.stringify(v,null,2)+'\n';
const verifier=privateKeyToAccount('0x'+'36'.repeat(32));
const CREATED0=Date.parse('2025-11-23T00:00:00Z');
// Waits advance this clock instead of taking real time.
const RealDate=Date,realTimeout=globalThis.setTimeout;let offset=0;
const advance=ms=>{offset+=ms;};
globalThis.Date=class extends RealDate{constructor(...a){a.length?super(...a):super(RealDate.now()+offset);}static now(){return RealDate.now()+offset;}};
globalThis.setTimeout=(fn,ms,...a)=>{if(ms>=500&&ms<3e6)offset+=ms;return realTimeout(fn,ms>=3e6?ms:0,...a);};
console.log=console.warn=console.error=()=>{};
const gitBlob=b=>createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const zipOf=(id,attestation)=>{const data=Buffer.from(JSON.stringify({version:1,id,ok:true,attestation})),name=Buffer.from('preverify.json');
 const local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt16LE(name.length,26);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(name.length,28);
 for(const [b,o] of [[local,14],[central,16]]){b.writeUInt32LE(crc32(data),o);b.writeUInt32LE(data.length,o+4);b.writeUInt32LE(data.length,o+8);}
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+data.length,16);
 return Buffer.concat([local,name,data,central,name,end]);};

// specs: [{kind, put:(submission)=>void, source, note, printed, preverified}]. `review` is the
// verdict of every review, and `receiptText` is put in every receipt.
async function world(t,specs,{review={accept:true,award:'400',reason_excerpt:'Useful'},receiptText=''}={}){
 const repository='Owner/problem';forgetOpenIndexWrites();
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'open-key-text-')),root=path.join(temp,'protocol');
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'contracts'),{recursive:true});fs.copyFileSync(new URL('../contracts/research_v6.py',import.meta.url),path.join(root,'contracts/research_v6.py'));
 const git=(...a)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.test','-c','commit.gpgsign=false',...a],{cwd:root,encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
 git('init','-q');git('add','contracts');git('commit','-q','-m','pin');const pin=git('rev-parse','HEAD');
 const policy={version:7,problem:'p-vs-np',repository,branch:'research',objective:'Explore useful work on either side of the P versus NP research problem.',
  toolchain:FULL_LEAN.toolchain,allowed_axioms:FULL_LEAN.axioms,admission:'open',notes:'Research notes are reviewed arguments and have no kernel proof status.',
  mathlib:{repository:'leanprover-community/mathlib4',commit:FULL_LEAN.mathlibCommit},checker:FULL_LEAN.checker,libraries:PRIOR_V7_LIBRARIES};
 const policyHash=digest(json(policy));
 const d={protocolVersion:6,problem:policy.problem,repository,branch:'research',chainId:61999,contract:address('9'),origin:'https://example.test',verifier:verifier.address,
  executor:address('2'),upgrader:address('c'),appId:1,verifierAppId:2,windowSeconds:300,minimumGitHubAccountAgeDays:30,legacyLedgers:[],policyHash,codeHash:sha256(fs.readFileSync(path.join(root,'contracts/research_v6.py')))};
 const problem={policy,policyHash,deployment:d,gracePolicy:null,descriptor:{id:policy.problem,repository,branch:'research',configBranch:'main',protocol:{commit:pin}}};
 const BASE=commit('9'),claims=[];
 for(let i=0;i<specs.length;i++){
  const s={kind:'formal',...specs[i]},n=i+1,key=privateKeyToAccount('0x'+createHash('sha256').update('w'+n).digest('hex')),author=s.author??100+n,CID=1000+n,created=new RealDate(CREATED0+n*60000).toISOString().replace('.000','');
  const slug='fixture-'+n,note=s.kind==='research-note',artifactPath=note?`research/notes/${slug}.md`:`research/artifacts/${slug}.json`;
  const sub={schema_version:3,problem:policy.problem,kind:note?'failed-approach':'lemma',title:'Controlled mathematical fixture '+n,claim:'Test the exact formal or documentary handling of a result about natural numbers.',
   novelty:'The new fixture tests open admission and introduces no claim of mathematical discovery.',prior_art:[],research_direction:'Reusable bounded proof components',
   provenance:{mode:'extension',sources:[],discovery_basis:'A familiar mathematical example, with no priority claim or fresh discovery.'},
   evidence:{kind:s.kind,artifact_path:artifactPath,reproduce:'Run the matching verifier in the pinned environment.'},dependencies:[],
   attribution:{wallet:key.address,contributions:'The test fixture contributor supplied the exact artifact and record.'},limitations:'This fixture exercises a narrow component and offers no full problem resolution.'};
  s.put?.(sub);
  const recordBytes=Buffer.from(json(sub));
  const statement=`∀ (n : Nat), n = ${n} → True`;
  const bundle={version:2,imports:[],source:(s.source??'')+`theorem result : ${statement} := by intros; trivial`,theorem:'result',dependencies:[]};
  const artifactText=note?(s.note??`# Note ${n}\n\nA short argument about natural numbers that did not work.\n`):json(bundle),artifactBytes=Buffer.from(artifactText);
  const head=createHash('sha1').update('head'+n).digest('hex');
  const claim={version:4,domain:d.origin,chainId:61999,problem:policy.problem,repository,pr:n,head,base:BASE,branch:'research',contract:d.contract,policy:policyHash,
   submission_path:`research/submissions/${slug}.json`,submission_hash:digest(recordBytes),wallet:key.address,nonce:createHash('md5').update('n'+n).digest('hex'),expires:Date.parse(created)+300000,protocol_commit:pin};
  const envelope={claim,signature:await key.signMessage({message:message(claim)})};
  const comment={id:CID,user:{id:author},created_at:created,updated_at:created,issue_url:`https://api.github.com/repos/${repository}/issues/${n}`,
   body:[`Open-Mathematics-Claim: ${digest(claim)}`,'```json',json(envelope).trimEnd(),'```'].join('\n')};
  const candidate=await readOpenClaimComment({comment,problem,commentId:CID});
  const pr={number:n,state:'open',merged:false,draft:false,title:'PR '+n,user:{id:author},created_at:created,mergeable:true,mergeable_state:'clean',head:{sha:head},base:{ref:'research',sha:BASE,repo:{full_name:repository}}};
  const sem={type:['forall','Nat',['implies',['Eq','Nat',0,n],'True']],definitions:[]};
  const result=note?noteResult(problem,claim,artifactText):{result:'pass',mode:'isolated',production_verified:true,verified:true,verification:'verified',checker:'open-mathematics-v5',problem:policy.problem,repository,head,base:BASE,protocol_commit:pin,policy:policyHash,
   statement_hash:sha256(sem),proposition_hash:sha256(s.printed??statement),formal_statement:s.printed??statement,bundle_hash:digest(artifactBytes),artifact_hash:digest(artifactBytes),assembly_hash:hash('2'),toolchain:policy.toolchain,
   image:'ghcr.io/muncleuscles/open-math-full-lean-v7@sha256:ba418ed153df7860f7e42dd2d1bac0f94513c6b27a8518174c01b3e24521de2b',proof_hash:sha256(bundle.source),theorem:`B_${digest(artifactBytes)}.result`,
   dependency_bundle_hashes:{},dependency_artifact_hashes:{},axioms:[],sorry:false,proof_body_uses:[],verified_dependencies:[],canonical_semantics:sem,legacy_adapters:{},export_closure_hash:hash('e'),dependency_statement_hashes:{},dependency_export_closure_hashes:{},
   full_kernel:{version:1,lean_commit:FULL_LEAN.leanCommit,mathlib_commit:FULL_LEAN.mathlibCommit,export_hash:hash('a'),baseline_hash:hash('b'),libraries:PRIOR_V7_LIBRARIES,checker_set:['leanchecker','leanchecker-paranoid','lean4lean','nanoda','con-leche','con-ron']}};
  const evidence={...result,chainId:61999,contract:d.contract,branch:'research',worker_commit:pin,wallet:claim.wallet,pr:n,claim_digest:digest(claim),github_author_id:author,comment_id:CID,comment_created_at:created,
   github_account_created_at:CREATED0/1000-60*86400,github_account_type:'User',submission_path:claim.submission_path,submission_hash:claim.submission_hash,submission_text:recordBytes.toString('utf8'),
   evidence_kind:s.kind,artifact_path:artifactPath,proof:artifactText,submission:JSON.parse(recordBytes)};
  const attestation={claimDigest:digest(claim),evidence,verifier:verifier.address,signature:await verifier.signMessage({message:'Open Mathematics open research attestation v5\n'+canonical(evidence)})};
  fs.writeFileSync(path.join(temp,CID+'.json'),JSON.stringify(attestation));
  claims.push({n,id:candidate.id,CID,author,claim,comment,candidate,pr,attestation,recordBytes,preverified:s.preverified??true,merge:createHash('sha1').update('m'+n).digest('hex')});
 }
 const byId=id=>claims.find(c=>c.id===id),byPr=n=>claims.find(c=>c.n===Number(n)),byCid=n=>claims.find(c=>c.CID===Number(n));
 const files=new Map(),trackers=[],checks=[],txs=[];
 const put=(f,data)=>files.set(f,Buffer.from(JSON.stringify(data)+'\n'));
 const get=f=>files.has(f)?JSON.parse(files.get(f)):null;
 const receipt=t=>({hash:t.hash,from_address:t.from,to_address:d.contract,status:'FINALIZED',result:1,result_name:'MAJORITY_AGREE',txExecutionResult:1,txExecutionResultName:'FINISHED_WITH_RETURN',leader_only:false,appealed:false,appeal_failed:0,
  data:{calldata:{raw:[...Buffer.from(abi.calldata.encode({method:t.method,args:t.args}))]}},consensus_data:{leader_receipt:[{mode:'leader',execution_result:'SUCCESS',...(receiptText?{note:receiptText}:{})}],validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}});
 const getTransaction=async({hash:h})=>receipt(txs.find(t=>t.hash===h));
 const write=from=>async call=>{const h='0x'+createHash('sha256').update('t'+txs.length).digest('hex');
  const id=call.functionName==='register'?JSON.parse(call.args[0]).id:call.args[0];
  txs.push({hash:h,from,method:call.functionName,args:call.args,id,deadline:Math.floor(Date.now()/1000)+300});return h;};
 const native=async(method,args)=>{
  if(method==='get_points')return '400';
  if(method==='get_impact'){const e=txs.find(t=>t.method==='register'&&t.id===args[0]);return {status:'settled',downstream:args[0],source_digest:digest(e.args[0]),budget:'0',returned_points:'0'};}
  if(method!=='get')throw Error('unexpected native '+method);
  const mine=txs.filter(t=>t.id===args[0]),reg=mine.find(t=>t.method==='register');if(!reg)throw Error('Unknown contribution '+args[0]);
  const e=JSON.parse(reg.args[0]),dg=digest(reg.args[0]),adj=mine.find(t=>t.method==='adjudicate');
  const r={evidence:{...Object.fromEntries(V6_HEADER_FIELDS.map(k=>[k,e[k]])),verified_trunk_dependencies:[]},digest:dg,evidence_digest:dg,status:'submitted',round:0,verdict:null,deadline:0,adjudication_started_round:0,adjudication_finished_round:-1};
  if(adj)Object.assign(r,{status:'provisional',verdict:review,deadline:adj.deadline,adjudication_finished_round:0});
  if(mine.some(t=>t.method==='confirm_merge'))Object.assign(r,{status:'credited',credited_points:'400',award_budget:'400',reserve_settled:true,impact_reserve:'0',reserve_returned:'0'});
  if(mine.some(t=>t.method==='finalize'))r.status='rejected';
  return r;};
 const nonces={};const withIntent=f=>async(call,before)=>{await before({nonce:5+(nonces[f]=(nonces[f]??0)+1),signedAt:new Date().toISOString()});return write(f)(call);};
 const chain=async()=>61999,hist=async()=>[];
 const clients={verifier:{account:{address:verifier.address},readOperatorHistory:hist,getTransaction,writeContract:write(verifier.address),writeContractWithIntent:withIntent(verifier.address)},
  executor:{account:{address:d.executor},readOperatorHistory:hist,getTransactionCount:async()=>6+(nonces[d.executor]??0),getChainId:chain,getTransaction,writeContract:write(d.executor),writeContractWithIntent:withIntent(d.executor)},
  reader:{getChainId:chain,getTransaction,readContract:async({functionName,args})=>{
   if(functionName==='get_config')return openNativeConfiguration(problem);
   if(functionName==='get_upgrade_state')return {upgrader:d.upgrader,current_code_hash:'',upgrades_frozen:false,code_revision:'1'};
   return native(functionName,args);}},native,nativeAccepted:native};
 const github={repository,protection:async()=>({enforce_admins:{enabled:true},required_status_checks:{strict:true,checks:[{context:'open-mathematics/finalized',app_id:1},{context:'open-mathematics/evidence',app_id:2}]}}),
  commit:async sha=>{const m=claims.find(c=>c.merge===sha);return {sha,parents:(m?[BASE,m.claim.head]:[BASE]).map(sha=>({sha})),tree:{sha:commit('6')}};},
  canonicalMerge:async(b,sha)=>claims.some(c=>c.merge===sha),
  merge:async(n)=>{const c=byPr(n);Object.assign(c.pr,{merged:true,state:'closed',merge_commit_sha:c.merge});return {merged:true,sha:c.merge};},
  pr:async n=>structuredClone(byPr(n).pr),branchHead:async()=>BASE,bindAuthor:async e=>structuredClone(byPr(e.claim.pr).pr),
  checks:async(head,name)=>checks.filter(c=>c.head_sha===head&&c.name===name).slice(-1),
  request:async(ep,o={})=>{
   let m;
   if((m=ep.match(/^\/issues\/comments\/(\d+)$/))){
    if(o.method==='PATCH'){trackers.find(t=>t.id===Number(m[1])).body=o.body.body;return {id:Number(m[1])};}
    const c=byCid(m[1]);if(!c||c.deleted)throw Error('GitHub 404');return structuredClone(c.comment);}
   if((m=ep.match(/^\/contents\/(.+?)\?ref=evidence$/))){if(!files.has(m[1]))throw Error('GitHub 404');const b=files.get(m[1]);return {type:'file',path:m[1],sha:gitBlob(b),size:b.length,encoding:'base64',content:b.toString('base64')};}
   if((m=ep.match(/^\/contents\/(research\/submissions\/fixture-(\d+)\.json)\?ref=/))){const b=byPr(m[2]).recordBytes;return {type:'file',path:m[1],sha:gitBlob(b),size:b.length,encoding:'base64',content:b.toString('base64')};}
   if(o.method==='PUT'&&(m=ep.match(/^\/contents\/(.+)$/))){const cur=files.has(m[1])?gitBlob(files.get(m[1])):undefined;if(o.body.sha!==cur)throw Error('GitHub 409');
    const b=Buffer.from(o.body.content,'base64');files.set(m[1],b);return {content:{sha:gitBlob(b)}};}
   if(ep==='/check-runs'){const ev=o.body.name!=='open-mathematics/finalized',c={...o.body,id:checks.length+1,app:{id:ev?2:1}};checks.push(c);return c;}
   if((m=ep.match(/^\/issues\/(\d+)\/comments/))){
    if(o.method==='POST'){const t={id:5000+trackers.length,pr:Number(m[1]),body:o.body.body,user:{id:1,type:'Bot'},created_at:new Date().toISOString()};trackers.push(t);return t;}
    const c=byPr(m[1]);return /[?&]page=(?!1\b)/.test(ep)?[]:structuredClone([...(c.deleted?[]:[c.comment]),...trackers.filter(t=>t.pr===c.n)]);}
   if((m=ep.match(/^\/pulls\/(\d+)$/))){const c=byPr(m[1]);if(o.method==='PATCH')Object.assign(c.pr,o.body);return structuredClone(c.pr);}
   if((m=ep.match(/^\/pulls\/(\d+)\/files/)))return [{filename:`research/submissions/fixture-${m[1]}.json`,status:'added'},{filename:`research/artifacts/fixture-${m[1]}.json`,status:'added'}];
   if(ep.startsWith('/pulls?'))return /[?&]page=(?!1\b)/.test(ep)?[]:structuredClone(claims.filter(c=>c.pr.state==='open'&&!c.hidden).map(c=>c.pr));
   if((m=ep.match(/^\/actions\/artifacts\?name=open-preverify-(pr-.+?)&/))){const c=byId(decodeURIComponent(m[1]));return c?.preverified?{total_count:1,artifacts:[{name:'open-preverify-'+c.id,id:c.n,size_in_bytes:9,expired:false,created_at:c.comment.created_at}]}:{total_count:0,artifacts:[]};}
   if(ep.startsWith('/actions/'))return {total_count:0,artifacts:[],workflow_runs:[]};
   if(ep.includes('/rules/'))return [];
   if(ep.startsWith('/compare/'))return {status:'identical'};
   throw Error('unmocked '+ep);}};
 globalThis.fetch=async url=>{const m=String(url).match(/actions\/artifacts\/(\d+)\/zip/);if(!m)throw Error('network blocked '+url);const c=byPr(m[1]);return new Response(zipOf(c.id,c.attestation));};
 const intake={contract:address('7'),has:async()=>true,canRetry:async()=>false};
 const readEvidence=async f=>get(f);
 return {problem,d,root,claims,files,get,put,trackers,checks,txs,clients,github,intake,readEvidence,byCid,
  report:c=>get(`reports/${c.id}.json`),index:c=>get('index.json')?.entries.find(e=>e.id===c.id),
  tracker:c=>trackers.find(t=>t.pr===c.n&&t.body.includes('open-mathematics-status:'+c.CID))?.body,judged:()=>claims.filter(c=>txs.some(t=>t.method==='adjudicate'&&t.id===c.id)).map(c=>c.n)};
}
// The isolated verifier, for a claim without a pre-verification result.
const verifierBin=fs.mkdtempSync(path.join(os.tmpdir(),'open-key-verifier-'));
test.after(()=>fs.rmSync(verifierBin,{recursive:true,force:true}));
fs.writeFileSync(path.join(verifierBin,'node'),'#!/bin/sh\nexec /bin/cat "$OPEN_MATH_VERIFIER_DIR/../$CLAIM_COMMENT_ID.json"\n',{mode:0o755});
process.execPath=path.join(verifierBin,'node');
const baseEnv=x=>({PATH:'/usr/bin:/bin',GITHUB_RUN_ID:String(x.run??1),GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/main',TRUSTED_LEAN_IMAGE:x.lean?'image':'',OPEN_WORKER_JOB_START_MS:String(Date.now()),...x.env});
async function workerPass(w,c,x={}){
 return executeOpenClaim({commentId:String(c.CID),problem:w.problem,github:w.github,clients:w.clients,protocolRoot:w.root,pipeline:x.pipeline??true,actOnAccepted:false,intake:w.intake,env:baseEnv(x)})
  .then(result=>({result}),err=>({error:String(err.message),err}));
}
// One worker job as render-open-workflows.mjs lays it out: select, build, primary, drain only after success or a settled claim failure.
async function job(w,x={}){
 const ev=x.trigger?{eventName:'issue_comment',event:{action:'created',issue:{number:x.trigger.n,pull_request:{}},comment:structuredClone(x.trigger.comment),repository:{full_name:w.d.repository}}}:{eventName:'schedule',event:{}};
 const start=Date.now(),env0=baseEnv(x);
 const q=await selectReadyClaim({selectFirst:()=>selectOpenClaimOrQueue({github:w.github,problem:w.problem,...ev,readEvidence:w.readEvidence,intake:w.intake,pollIntake:false,preferOlder:x.preferOlder??false,primaryScan:{env:env0}}),
  scan:exclude=>selectOpenClaim({github:w.github,problem:w.problem,eventName:'schedule',event:{},readEvidence:w.readEvidence,intake:w.intake,pollIntake:false,excludeCommentIds:exclude,env:env0}),
  plan:c=>selectedBuildPlan({github:w.github,problem:w.problem,selected:c,readEvidence:w.readEvidence}),pending:async()=>false});
 const out={primary:q.selected?w.byCid(q.selected.commentId).n:null,needsLean:q.plan?.needs_lean!==false};
 const lean=Boolean(q.selected)&&out.needsLean;let drain=true;
 if(q.selected){
  const p=await workerPass(w,w.byCid(q.selected.commentId),{...x,lean});out.primaryError=p.error;
  if(p.error){const r=w.get(`reports/${q.selected.id}.json`);drain=isSettledClaimFailure({report:r,error:p.err});}
 }
 out.drainRan=drain;
 if(drain){
  const env={...baseEnv({...x,lean}),OPEN_WORKER_JOB_START_MS:String(start)};const pipeline=x.pipeline??true;
  const execute=drainClaimExecutor({env,problem:w.problem,github:w.github,clients:w.clients,protocolRoot:w.root,pipeline,actOnAccepted:false});
  const res=await (pipeline?drainOpenClaimPipeline:drainOpenClaimBatch)({github:w.github,problem:w.problem,readEvidence:w.readEvidence,intake:w.intake,primaryCommentId:q.selected?.commentId,env,strictBranch:async()=>false,
   wait:async ms=>{advance(ms);},executeClaim:execute,log:{log(){},warn(){}}});
  out.stop=res.stopReason;out.steps=res.outcomes.map(o=>`${w.byCid(o.commentId)?.n}:${o.kind??''}:${o.status}`);
 }
 return out;
}

const run=(w,c)=>workerPass(w,c,{lean:!c.preverified});
// Nothing this run published may hold the text: evidence files, check runs or tracker comments.
// The one exception is the finalized check of an accepted claim. src/studio.mjs puts the
// validators' own reason there, and that is not evidence.
function assertUnpublished(w,name){
 for(const [file,bytes] of w.files)assert(!bytes.includes(KEY_TEXT),name+': '+file);
 assert(!JSON.stringify([w.checks.filter(check=>check.name!=='open-mathematics/finalized'||check.conclusion!=='success'),w.trackers]).includes(KEY_TEXT),name+': check run or tracker');
}
function assertEnded(w,c,name){
 const report=w.report(c),row=w.index(c);
 assert.equal(report.status,'invalid',name);assert.match(report.error,REASON,name);
 assert(report.completedAt,name);assert.equal(report.temporaryFailure,false,name);assert.equal(report.blockedConsensus,false,name);
 assert.equal(report.attestation,undefined,name);assert.equal(report.evidenceJSON,undefined,name);assert.deepEqual(report.transactions,{},name);
 assert.equal(row.status,'invalid',name);assert.equal(row.needsResume,false,name);assert.equal(row.title,'Submission PR #'+c.n,name);
 const checks=w.checks.filter(check=>check.head_sha===c.claim.head);
 assert.deepEqual(checks.map(check=>[check.name,check.conclusion]),[['open-mathematics/evidence','failure']],name);
 assert.match(checks[0].output.summary,REASON,name);
 assert.match(w.tracker(c),/no retry is scheduled/,name);assert.match(w.tracker(c),/revoke it, because this pull request is public/,name);
 assert.equal(w.txs.some(tx=>tx.id===c.id),false,name);
 assertUnpublished(w,name);
}
const refused={
 'record field':{put:s=>{s.title+=' '+KEY_TEXT;}},
 'record field outside the registered evidence':{put:s=>{s.evidence.reproduce+=' '+KEY_TEXT;}},
 'Lean comment':{source:'-- '+KEY_TEXT+'\n'},
 'printed statement':{printed:'∀ (n : Nat), '+KEY_TEXT+' = n'},
 'note record field':{kind:'research-note',put:s=>{s.limitations+=' '+KEY_TEXT;}},
 'note body':{kind:'research-note',note:'# Note\n\nText with '+KEY_TEXT+' inside it.\n'},
};

test('a claim with text like a Studio API key ends as an ordinary failure and the claim next to it registers',async t=>{
 for(const [name,spec] of Object.entries(refused))for(const preverified of [true,false]){
  const w=await world(t,[{...spec,preverified},{kind:spec.kind??'formal',preverified}]),[bad,clean]=w.claims,label=name+(preverified?', pre-verified':'');
  const pass=await run(w,bad);
  assert.match(pass.error,REASON,label);assert(!pass.error.includes(KEY_TEXT),label);
  assert.equal(isSettledClaimFailure({report:w.report(bad),error:pass.err}),true,label);
  assertEnded(w,bad,label);
  const next=await run(w,clean);
  assert.equal(next.error,undefined,label);assert.equal(next.result.windowDeferred,true,label);
  assert.equal(w.report(clean).attestation.evidence.pr,clean.n,label);assert(w.report(clean).transactions.register.receipt,label);
 }
});

test('text that only looks similar still registers unchanged',async t=>{
 for(const text of ['glk_'+'abcdefg','glk-'+'examplenotakey12','glk_ '+'examplenotakey12'])for(const kind of ['formal','research-note']){
  const w=await world(t,[{kind,put:s=>{s.title+=' '+text;}}]),[c]=w.claims,pass=await run(w,c);
  assert.equal(pass.error,undefined,text);assert.equal(pass.result.windowDeferred,true,text);
  assert(w.report(c).attestation.evidence.submission.title.endsWith(text));assert(w.index(c).title.endsWith(text));
 }
});

test('an unfinished claim that earlier workers could not save ends on its next pass',async t=>{
 const w=await world(t,[refused['record field']]),[c]=w.claims;
 await run(w,c);
 const {error:_,completedAt,invalidBeforeRegistration,temporaryFailure,blockedConsensus,...first}=w.report(c);
 // The first checkpoint, and a report whose evidence was saved before the guard existed.
 for(const extra of [{},{attestation:c.attestation}]){
  w.put(`reports/${c.id}.json`,{...first,...extra,status:'verifying'});
  w.put('index.json',{entries:[{...w.index(c),status:'verifying',needsResume:true}]});
  w.checks.length=0;forgetOpenIndexWrites();
  assert.match((await run(w,c)).error,REASON);
  assertEnded(w,c,JSON.stringify(Object.keys(extra)));
 }
});

test('a registered claim whose review or receipts bring such text goes on, with the saved copy redacted',async t=>{
 const text='The validator wrote '+KEY_TEXT+' here.';
 for(const accept of [true,false]){
  const w=await world(t,[{}],{review:{accept,award:accept?'400':'0',reason_excerpt:text,reason:text},receiptText:text}),[c]=w.claims;
  const first=await run(w,c);
  assert.equal(first.error,undefined);assert.equal(first.result.windowDeferred,true);
  const saved=w.report(c),registration=w.txs.find(tx=>tx.method==='register');
  assert.equal(saved.status,'provisional');assert.equal(saved.error,undefined);
  assert.equal(saved.record.verdict.reason,'The validator wrote [redacted] here.');
  // What the registration binds is saved exactly.
  assert.equal(saved.evidenceJSON,registration.args[0]);assert.deepEqual(saved.attestation,c.attestation);
  assert.deepEqual(saved.claim,c.candidate.envelope);assert.equal(saved.transactions.register.hash,registration.hash);
  assert.equal(w.index(c).needsResume,true);assertUnpublished(w,'first pass');
  advance(400_000);
  const last=await run(w,c);
  assert.equal(last.error,undefined);
  assert.equal(w.report(c).status,accept?'credited':'rejected');assert.equal(w.index(c).needsResume,false);
  assert.equal(w.txs.filter(tx=>tx.method==='register').length,1);
  assert.equal(w.report(c).evidenceJSON,registration.args[0]);assertUnpublished(w,'last pass');
  if(!accept)assert.match(w.tracker(c),/The validator wrote \[redacted\] here\./);
 }
});

test('a registered claim whose evidence itself holds such text is never ended or altered',async t=>{
 // Only a report from before the guard can be in this state. Nothing can be saved for it.
 const w=await world(t,[refused['record field']]),[c]=w.claims,file=`reports/${c.id}.json`;
 await run(w,c);
 const {error:_,completedAt,invalidBeforeRegistration,temporaryFailure,blockedConsensus,...first}=w.report(c);
 const evidenceJSON=await openEvidenceJSON({attestation:c.attestation,problem:w.problem,candidate:c.candidate,authorId:c.author});
 assert(evidenceJSON.includes(KEY_TEXT));
 const hash=await w.clients.verifier.writeContract({functionName:'register',args:[evidenceJSON]});
 w.put(file,{...first,status:'submitted',attestation:c.attestation,evidenceJSON,transactions:{register:{hash}}});
 w.put('index.json',{entries:[{...w.index(c),status:'submitted',needsResume:true}]});
 forgetOpenIndexWrites();
 const before=w.files.get(file);
 assert.match((await run(w,c)).error,/Studio API key must not appear in evidence/);
 assert(w.files.get(file).equals(before));assert.equal(w.index(c).status,'submitted');
});

test('a failure after registration saves its record and keeps the registration',async t=>{
 const w=await world(t,[{}],{review:{accept:true,award:'400',reason_excerpt:KEY_TEXT}}),[c]=w.claims;
 await run(w,c);advance(400_000);
 w.github.merge=async()=>{throw Error('Merge refused');};
 assert.match((await run(w,c)).error,/Merge refused/);
 const report=w.report(c);
 assert.equal(report.status,'provisional');assert.match(report.error,/Merge refused/);assert.equal(report.completedAt,undefined);
 assert(report.transactions.register.receipt);assert.equal(w.index(c).needsResume,true);assertUnpublished(w,'failure');
});

test('only a refusal for such text changes a saved report',async()=>{
 const problem={deployment:{contract:address('9'),chainId:61999,repository:'Owner/problem'}},claim={pr:1};
 const save=async report=>{const files={};await writeOpenReport({report,problem,claim,id:'pr-1',commentId:1,env:{},getFile:async()=>null,putFile:async(file,data)=>{files[file]=data;return {};}});return files['reports/pr-1.json'];};
 for(const report of [{status:'verifying',transactions:{}},{status:'verifying',transactions:{},note:'x'.repeat(MAX_EVIDENCE_BYTES)}])assert.equal(await save(report),report);
 const key='k '+KEY_TEXT,report={status:'submitted',transactions:{},record:{[key]:1,list:[KEY_TEXT+'"\n']}};
 assert.deepEqual((await save(report)).record,{'k [redacted]':1,list:['[redacted]"\n']});
 assert.equal(report.record[key],1);
});

// Saves one report through writeOpenReport and returns what it handed over for each file.
async function handedOver(report,check=()=>{}){
 const problem={deployment:{contract:address('9'),chainId:61999,repository:'Owner/problem'}},files={};
 await writeOpenReport({report,problem,claim:{pr:1},id:'pr-1',commentId:1,env:{},getFile:async()=>null,putFile:async(file,data)=>{files[file]=data;check(file,data);return {};}});
 return files;
}

// The evidence file's guard still refuses such a save as a whole, so nothing altered is written.
for(const [field,value] of Object.entries({claim:{claim:{note:KEY_TEXT},signature:'0x1'},attestation:{evidence:{note:KEY_TEXT}},evidenceJSON:JSON.stringify({note:KEY_TEXT})}))
 test(`${field} is never redacted, so a save with such text in it is refused`,async()=>{
  const report={status:'submitted',transactions:{},[field]:value,record:{reason:KEY_TEXT},error:KEY_TEXT},before=JSON.stringify(value),handed={};
  await assert.rejects(handedOver(report,(file,data)=>{handed[file]=data;serializeEvidenceFile(file,data);}),/Studio API key must not appear in evidence/);
  assert.deepEqual(Object.keys(handed),['reports/pr-1.json']);
  const saved=handed['reports/pr-1.json'];
  assert.equal(JSON.stringify(saved[field]),before);
  assert.deepEqual([saved.record,saved.error],[{reason:'[redacted]'},'[redacted]']);
 });

test('the index row is built from the redacted report',async()=>{
 const files=await handedOver({status:'rejected',transactions:{},registrationRejection:{reason:KEY_TEXT},impact:{reason:KEY_TEXT},record:{evidence:{dependencies:[KEY_TEXT]}}});
 const [row]=files['index.json'].entries;
 assert.deepEqual([row.reason,row.impact.reason,row.dependencies],['[redacted]','[redacted]',['[redacted]']]);
 assert(!JSON.stringify(files).includes(KEY_TEXT));
});

test('honest claims behind such a claim are judged in the same job, as primary claim or inside the drain',async t=>{
 const long={OPEN_WORKER_BUDGET_MINUTES:'300',OPEN_WORKER_PIPELINE:'1'};
 for(const [name,x] of Object.entries({serial:{pipeline:false},pipeline:{},'long pipeline':{env:long}}))for(const inside of [false,true]){
  const bad=refused['record field'],w=await world(t,inside?[{},bad,{},{}]:[bad,{},{},{}]),c=w.claims[inside?1:0];
  const result=await job(w,x),label=name+(inside?', inside the drain':', primary');
  assert.equal(result.primary,1,label);assert.equal(result.drainRan,true,label);
  assert.deepEqual(w.judged(),inside?[1,3,4]:[2,3,4],label);
  assertEnded(w,c,label);
 }
 // Without a pre-verification result the primary step runs the verifier once, then drains the rest.
 const w=await world(t,[{...refused['record field'],preverified:false},{},{}]),result=await job(w);
 assert.equal(result.drainRan,true);assert.deepEqual(w.judged(),[2,3]);assertEnded(w,w.claims[0],'cold');
});
