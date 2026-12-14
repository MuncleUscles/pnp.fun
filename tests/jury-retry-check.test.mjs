import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {abi} from 'genlayer-js';
import {privateKeyToAccount} from 'viem/accounts';
import {digest,message} from '../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH as codeHash,FAST_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {canRetryShard,retryableReview} from '../src/wallet-intake.mjs';
import {sendResearchRequest} from '../scripts/research-request.mjs';
import {gitBlobSha} from '../github/evidence-file.mjs';

const ledger='0x10092e065ea4cdbc29be45fc832e987b12192899',chainId=61999;
const account=privateKeyToAccount('0x'+'23'.repeat(32)),wallet=account.address;
const [executor,verifier,upgrader,jury,...peers]=['1','2','3','4','5','6','7'].map(n=>'0x'+n.repeat(40));
const juries=[jury,...peers],policy=digest('policy'),protocolSha='c'.repeat(40);
const repository='MuncleUscles/verified-ethereum',branch='research',origin='https://pnp.fun';
const hash='0x'+digest('attempt'),createdAt='2026-12-01T10:00:00Z',commentId=123,pr=42;
const hint={problem:'verified-ethereum',repository,branch,policy};
const config={repository,chainId,ledger,pool:null,juries,verifier,executor,policy,protocolSha,continuous:true,maxClaims:8};

function fixture(){
 const deployment={...hint,contract:ledger,protocolVersion:6,chainId,codeHash,origin,executor,verifier,upgrader,
  policyHash:policy,protocolCommit:protocolSha};
 const problem={deployment,policyHash:policy,descriptor:{protocol:{commit:protocolSha}}};
 const fields={...hint,pr,contract:ledger,wallet,head:'a'.repeat(40),base:'b'.repeat(40),
  submission_hash:digest('submission'),protocol_commit:protocolSha};
 const claim={...fields,chainId,version:4,domain:origin,submission_path:'research/submissions/example.json',
  nonce:'4'.repeat(32),expires:Date.parse(createdAt)+300_000};
 const id='pr-'+pr+'-'+claim.head.slice(0,12)+'-'+digest(claim).slice(0,12);
 const header={...fields,id,worker_commit:protocolSha,claim_digest:digest(claim),github_author_id:17,
  statement_hash:digest('statement'),bundle_hash:digest('bundle'),artifact_hash:digest('artifact'),
  proposition_hash:digest('proposition'),kind:'lemma',evidence_kind:'formal',artifact_path:'research/artifacts/example.json',
  dependencies:[],verified_dependencies:[],verification:'verified'};
 const evidenceJSON=JSON.stringify({...header,claim_comment_id:commentId,claim_comment_created_at:createdAt,
  provenance:{mode:'extension',sources:[]},proof:'test'});
 const candidate={id,claim,commentId,createdAt};
 const args=[id,evidenceJSON],raw=abi.calldata.encode({'':'judge',args});
 const receipt={hash,from_address:executor,to_address:jury,status:7,statusName:'FINALIZED',leader_only:false,
  lifecycle:{state:'finalized',outcome:'undetermined'},result:2,resultName:'MAJORITY_DISAGREE',data:{calldata:{raw}}};
 const get={status:'submitted',round:'0',adjudication_started_round:'0',adjudication_finished_round:'-1',
  digest:digest(evidenceJSON),evidence_digest:digest(evidenceJSON),evidence:{...header,verified_trunk_dependencies:[]}};
 const snapshot={get,get_config:{...hint,version:6,executor},jury_config:{juries:[...juries]},jury_enrolled:true,
  jury_assignment:{ledger,jury,key:id,digest:get.digest,round:'0',context:digest('context'),status:'assigned'}};
 const views={get,jury_settlement:snapshot,get_upgrade_state:{current_code_hash:codeHash},binding:{ledger,executor},result:{}};
 const client={getChainId:async()=>chainId,getTransaction:async query=>{assert.deepEqual(query,{hash});return receipt;},
  readContract:async({address,functionName,args,transactionHashVariant})=>{
   assert.equal(transactionHashVariant,'latest-final');
   assert.equal(address,['result','binding'].includes(functionName)?jury:ledger);
   assert.deepEqual(args,['get','jury_settlement','result'].includes(functionName)?[id]:[]);
   assert.ok(Object.hasOwn(views,functionName));return views[functionName];
  }};
 return {input:{client,problem,candidate,hash,jury,evidenceJSON},views,receipt,snapshot,args};
}

test('only the assigned continuous shard qualifies, and only through the dedicated worker check',async()=>{
 const {input}=fixture();
 assert.equal(await canRetryShard(input),true);
 assert.equal(await retryableReview(input.client,input.problem,ledger,input.candidate,hash,0),false);
});

test('rejects changed identity, code, witness, shard, result, round, sender, method or finality',async()=>{
 for(const change of [
  f=>f.input.problem.deployment.codeHash=FAST_JURY_LEDGER_HASH,
  f=>f.views.get_upgrade_state.current_code_hash=FAST_JURY_LEDGER_HASH,
  f=>f.input.candidate.commentId++,f=>f.input.candidate.claim.wallet=executor,
  f=>f.input.evidenceJSON+=' ',f=>f.views.binding.executor=verifier,f=>f.views.result={verdict:{}},
  f=>f.snapshot.jury_assignment.jury=peers[0],f=>f.snapshot.jury_assignment.status='consumed',
  f=>f.snapshot.jury_assignment.key='other',f=>f.snapshot.jury_enrolled=false,
  f=>f.snapshot.get.evidence.wallet=executor,f=>f.snapshot.get.evidence_digest=digest('other'),
  f=>f.snapshot.get.round=1,f=>f.snapshot.get.adjudication_finished_round=0,
  f=>f.snapshot.get.status='challenged',f=>f.receipt.statusName='ACCEPTED',
  f=>f.receipt.from_address=verifier,f=>f.receipt.to_address=ledger,f=>f.receipt.hash='0x'+digest('another'),
  f=>f.receipt.lifecycle.outcome='accepted',f=>f.receipt.resultName='MAJORITY_AGREE',f=>f.receipt.leader_only=true,
  f=>f.receipt.data.calldata.raw=abi.calldata.encode({method:'adjudicate',args:f.args}),
  f=>f.receipt.data.calldata.raw=abi.calldata.encode({method:'judge',args:[f.args[0],f.args[1]+' ']}),
 ]){
  const f=fixture();change(f);
  assert.equal(await canRetryShard(f.input),false,String(change));
 }
});

test('a read outage propagates instead of authorizing a replacement',async()=>{
 const {input}=fixture();
 input.client.getTransaction=async()=>{throw Error('offline');};
 await assert.rejects(canRetryShard(input),/offline/);
});

test('pnp retry resolves only the active journal attempt and retains the original funded intake call',async t=>{
 const {input:{client,candidate,problem,evidenceJSON},args}=fixture();
 const {id,claim}=candidate;
 const signature=await account.signMessage({message:message(claim)}),envelope={claim,signature};
 problem.root=fs.mkdtempSync(path.join(os.tmpdir(),'jury-retry-check-'));
 t.after(()=>fs.rmSync(problem.root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(problem.root,'.open-math'));
 const manifest={version:2,maxClaims:config.maxClaims,depth:2,ledger,pool:null,juries,policy,protocolSha};
 fs.writeFileSync(path.join(problem.root,'.open-math/jury-canary.json'),JSON.stringify(manifest,null,2));
 const entry={id,claim,evidenceJSON},key=ledger+':cycle:judge:'+id;
 const report={id,commentId,commentCreatedAt:createdAt,contract:ledger,chainId,repository,pr,
  head:claim.head,base:claim.base,claim:envelope,transactions:{},evidenceCheck:{id:123},juryCanary:digest({config,entry}),evidenceJSON};
 const intent={address:jury,sender:executor,method:'judge',argsSha256:digest(abi.calldata.encode(args)),independent:true};
 const operation={intent,hash};
 const identity={ledger,pool:null,juries,stage:'judge:0:'+id,ids:[id],sender:executor,address:jury,method:'judge',
  argsDigest:digest(args),compatible:true};
 const journal={format:'jury-store-v1',pin:config,key,revision:2,value:{identity,transactions:{operation}}};
 const comment={id:commentId,user:{id:17},created_at:createdAt,updated_at:createdAt,
  issue_url:'https://api.github.com/repos/'+repository+'/issues/'+pr,
  body:['Open-Mathematics-Claim: '+digest(claim),'\x60\x60\x60json',JSON.stringify(envelope),'\x60\x60\x60'].join('\n')};
 const github={repository,pr:async()=>({number:pr,state:'open',merged:false,user:{id:17},head:{sha:claim.head},
  base:{ref:branch,sha:claim.base,repo:{full_name:repository}}}),branchHead:async()=>claim.base,
  request:async route=>{
   if(route==='/issues/comments/'+commentId)return comment;
   const files={['reports/'+id+'.json']:report,
    ['reports/jury-'+ledger.slice(2)+'-'+digest(key)+'.json']:{...journal,checksum:digest(journal)}};
   const file=Object.keys(files).find(file=>route==='/contents/'+file+'?ref=evidence');
   assert.ok(file,route);
   const bytes=Buffer.from(JSON.stringify(files[file]));
   return {type:'file',path:file,sha:gitBlobSha(bytes),size:bytes.length,encoding:'base64',content:bytes.toString('base64')};
  }};
 const log=t.mock.method(console,'log',()=>{});
 let originalFunded=true;
 const run=()=>sendResearchRequest(['retry',String(commentId),hash],{problem,signerRoots:[]},{
  makeClient:()=>client,makeGitHub:()=>github,loadSigner:assert.fail,makeSigner:assert.fail,
  makeIntake:()=>({contract:upgrader,has:async(_candidate,prior)=>prior===undefined&&originalFunded,canRetry:assert.fail}),
 });
 await run();
 const request=JSON.parse(log.mock.calls[0].arguments[0]);
 assert.equal(request.sender,wallet);
 assert.equal(request.method,'request_retry');
 assert.deepEqual(request.args,[digest(claim),pr,commentId,hash]);
 originalFunded=false;
 await assert.rejects(run(),/latest finalized undetermined review/);
 originalFunded=true;
 operation.undeterminedAttempts=[hash];
 await assert.rejects(run(),/latest finalized undetermined review/);
 operation.undeterminedAttempts=['0x'+digest('previous attempt')];
 await run();
 operation.hash='0x'+digest('more recent');
 await assert.rejects(run(),/latest finalized undetermined review/);
 operation.hash=hash;
 identity.argsDigest=digest('other');
 await assert.rejects(run(),/latest finalized undetermined review/);
 identity.argsDigest=digest(args);
 report.commentId++;
 await assert.rejects(run(),/latest finalized undetermined review/);
});
