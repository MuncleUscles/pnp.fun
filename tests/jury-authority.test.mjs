import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {FAST_JURY_LEDGER_HASH,JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {verifyFinalizedJuryDecision,verifyJuryAppealOrigin} from '../github/jury-authority.mjs';

const [ledger,pool,sender,jury,peer,wallet]=['1','2','3','4','5','6'].map(c=>'0x'+c.repeat(40));
const juries=[jury,peer],policy=digest('formal'),id='proof-a',chainId=61999;
const judgeTx='0x'+digest('judge'),importTx='0x'+digest('import');
const reason='A verified result supports the following reasoning. '+'𐐷'.repeat(590)+' end.';
const call=({method,args,...rest})=>abi.calldata.encode({'':method,args,...rest});
const other=key=>JSON.stringify({id:key});

function receipt(hash,address,operation){
 return {hash,to_address:address,from_address:sender,status:7,statusName:'FINALIZED',result:1,resultName:'MAJORITY_AGREE',
  lifecycle:{state:'finalized',outcome:'accepted'},leader_only:false,txExecutionResult:1,txExecutionResultName:'FINISHED_WITH_RETURN',
  consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],validators:hash===judgeTx?
   [{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]:[]},data:{calldata:{raw:call(operation)}}};
}

function fixture(method='accept_jury',accept=true){
 const identity={policy,problem:'verified-ethereum',repository:'fixture/formal',branch:'research'};
 const fields={...identity,pr:23,contract:ledger,wallet,head:'a'.repeat(40),base:'b'.repeat(40),
  submission_hash:digest('submission'),protocol_commit:'c'.repeat(40)};
 const claim={...fields,chainId,version:4,submission_path:'research/submissions/proof-a.json'};
 const header={...fields,id,worker_commit:'d'.repeat(40),claim_digest:digest(claim),github_author_id:22,
  statement_hash:digest('statement'),bundle_hash:digest('bundle'),artifact_hash:digest('artifact'),
  proposition_hash:digest('proposition'),kind:'lemma',evidence_kind:'formal',artifact_path:'research/artifacts/proof-a.json',
  dependencies:[],verified_dependencies:[],verification:'verified'};
 const evidenceJSON=JSON.stringify({...header,proof:'fixture',provenance:{mode:'extension',sources:[]}},null,1)+'\n';
 const binding={ledger,pool,key:id,digest:digest(evidenceJSON)};
 const route={...binding,jury,context:digest('prior cards and rules'),round:0};
 const verdict={accept,novelty:accept?1:0,significance:2,reusability:3,evidence_refs:[id,'historical-ledger']};
 const views={
  get_config:{...identity,version:'6',executor:sender},jury_config:{pool,juries:[...juries]},jury_enrolled:true,
  get_executor:sender,members:[ledger],binding:{ledger,executor:sender},
  reservation:{...binding,statement_hash:header.statement_hash,bundle_hash:header.bundle_hash,artifact_hash:header.artifact_hash},
  jury_assignment:{...route,round:'0',status:'consumed'},result:{...route,verdict:{...structuredClone(verdict),reason}},
  get:{digest:binding.digest,evidence_digest:binding.digest,round:0n,adjudication_started_round:0,adjudication_finished_round:'0',
   challenges:[],challenge_reviews:[],status:'provisional',deadline:'1777000000',
   evidence:{...header,pr:'23',verified_trunk_dependencies:[],provenance:{mode:'extension',references:[]}},
   verdict:{...verdict,significance:'2',award:accept?'475':'0',reason_hash:digest(reason),reason_excerpt:[...reason].slice(0,600).join('')}},
 };
 const columns=[['before',id],[other('before'),evidenceJSON]];
 const args=method==='accept_pair'?columns:method==='advance_juries'?
  [...columns,['next'],[other('next')],['older'],['d'.repeat(40)],['e'.repeat(40)]]:[id,evidenceJSON];
 const importCall={method,args};
 const input={ledger,pool,sender,juries:[...juries],policy,id,claim,evidenceJSON,chainId,route,judgeTx,importTx,importCall};
 const judge=receipt(judgeTx,jury,{method:'judge',args:[id,evidenceJSON]}),ready=receipt(importTx,ledger,importCall);
 const reads=[];
 const client={
  getChainId:async()=>chainId,
  async getTransaction({hash}){assert.ok([judgeTx,importTx].includes(hash));return hash===judgeTx?judge:ready;},
  async readContract({address,functionName:name,args,transactionHashVariant}){
   assert.equal(transactionHashVariant,'latest-final');
   assert.equal(address,['members','get_executor','reservation'].includes(name)?pool:['binding','result'].includes(name)?jury:ledger);
   assert.deepEqual(args,name==='reservation'?[ledger,id]:['result','jury_settlement'].includes(name)?[id]:[]);
   reads.push(name);
   if(name==='jury_settlement')return new Map(['get','get_config','jury_assignment','jury_config','jury_enrolled'].map(k=>[k,views[k]]));
   return views[name];
  },
 };
 return {input,views,judge,ready,client,reads,run:()=>verifyFinalizedJuryDecision({client,...input})};
}

function fastFixture(count=4,accept=true){
 const f=fixture('accept_jury',accept),{input,views}=f;
 input.pool=null;
 input.juries.push(...['7','8'].map(n=>'0x'+n.repeat(40)));
 for(const r of [input.route,views.jury_assignment,views.result])delete r.pool;
 views.get_upgrade_state={current_code_hash:FAST_JURY_LEDGER_HASH};
 views.jury_config={juries:[...input.juries]};
 const keys=['proof-a','proof-b','proof-c','proof-d'].slice(0,count);
 const values=keys.map((key,i)=>{
  if(i===0)return input.evidenceJSON;
  const c={...input.claim,pr:23+i,wallet:'0x'+digest(key).slice(0,40),head:digest(key+'head').slice(0,40),
   submission_path:'research/submissions/'+key+'.json',submission_hash:digest(key+'submission')};
  const {pr,wallet,head,submission_hash}=c;
  return JSON.stringify({...JSON.parse(input.evidenceJSON),id:key,pr,wallet,head,submission_hash,
   github_author_id:22+i,claim_digest:digest(c),statement_hash:digest(key+'statement'),
   bundle_hash:digest(key+'artifact'),artifact_hash:digest(key+'artifact'),proposition_hash:digest(key+'prop'),
   artifact_path:'research/artifacts/'+key+'.json'});
 });
 input.importCall={method:'accept_batch',args:[keys,values]};
 f.ready.data.calldata.raw=call(input.importCall);
 return f;
}

test('single-ledger imports bind one to four witnesses with no pool reads and preserve negative votes',async()=>{
 for(const count of [1,2,3,4]){
  const accept=count!==3,f=fastFixture(count,accept);
  if(!accept)f.views.get.status='rejected';
  assert.deepEqual(await f.run(),{id,route:f.input.route,judgeTx,importTx,status:accept?'provisional':'rejected',
   deadlineSeconds:1777000000,accept});
  assert.deepEqual(f.reads,['binding','result','get_upgrade_state','jury_settlement']);
 }
});

test('a single-ledger appeal revalidates the code, enrollment and original ordered import',async()=>{
 const f=fastFixture(3);
 Object.assign(f.views.get,{status:'challenged',round:1,challenges:[{}]});
 const appeal=()=>verifyJuryAppealOrigin({client:f.client,...f.input});
 assert.deepEqual(await appeal(),{id,round:1,judgeTx,importTx});
 await assert.rejects(f.run(),/round-zero decision/);
 f.views.get_upgrade_state.current_code_hash=JURY_LEDGER_HASH;
 await assert.rejects(appeal(),/jury code/);
 f.views.get_upgrade_state.current_code_hash=FAST_JURY_LEDGER_HASH;
 f.views.jury_enrolled=false;
 await assert.rejects(appeal(),/unenrolled/);
});

test('single-ledger mode requires explicit null, the reviewed build, exact roster and a pool-free route',async()=>{
 for(const change of [
  f=>delete f.input.pool,f=>f.input.pool='',f=>f.input.pool=pool,
  f=>f.views.get_upgrade_state.current_code_hash=JURY_LEDGER_HASH,f=>delete f.views.get_upgrade_state,
  f=>f.views.jury_config.pool=null,f=>f.views.jury_config.juries.reverse(),
  f=>f.input.route.pool=null,f=>f.views.result.pool=pool,f=>f.views.jury_assignment.pool=null,
  f=>f.views.binding.executor=peer,f=>f.judge.consensus_data.validators=[],
  f=>f.ready.from_address=wallet,f=>f.ready.statusName='ACCEPTED',
 ]){
  const f=fastFixture();
  change(f);
  await assert.rejects(f.run(),undefined,String(change));
 }
 const pooled=fixture();
 pooled.input.importCall={method:'accept_batch',args:[[id],[pooled.input.evidenceJSON]]};
 pooled.ready.data.calldata.raw=call(pooled.input.importCall);
 await assert.rejects(pooled.run(),/import method/);
});

test('even finalized calldata cannot substitute malformed or conflicting single-ledger import columns',async()=>{
 for(const mutate of [
  a=>a[0].reverse(),a=>a[1].reverse(),a=>a[1].pop(),a=>a.push([]),
  a=>a.forEach(c=>c.shift()),a=>a.forEach(c=>c.push(c[0])),a=>a.forEach(c=>c[2]=c[3]),
  a=>a[1][0]+=' ',a=>a[1][1]=other(a[0][1]),a=>a[1][1]+=' '.repeat(65536),
  ...['wallet','pr','github_author_id','claim_digest','statement_hash','bundle_hash','artifact_hash',
   'proposition_hash','artifact_path'].map(k=>a=>{
    a[1][1]=JSON.stringify({...JSON.parse(a[1][1]),[k]:JSON.parse(a[1][0])[k]});
   }),
  a=>a[1][2]=JSON.stringify({...JSON.parse(a[1][2]),contract:pool}),
  a=>a[1][2]=JSON.stringify({...JSON.parse(a[1][2]),policy:digest('other policy')}),
 ]){
  const f=fastFixture();
  mutate(f.input.importCall.args);
  f.ready.data.calldata.raw=call(f.input.importCall);
  await assert.rejects(f.run(),undefined,String(mutate));
 }
 const f=fastFixture();
 f.input.importCall.args.forEach(c=>c.reverse());
 await assert.rejects(f.run(),/method|calldata/);
 const g=fastFixture();
 g.input.importCall={method:'accept_jury',args:[id,g.input.evidenceJSON]};
 g.ready.data.calldata.raw=call(g.input.importCall);
 await assert.rejects(g.run(),/batch import/);
});

for(const method of ['accept_jury','accept_pair','advance_juries']){
 test(method+' validates both receipts and preserves provisional status even past the deadline',async()=>{
  const f=fixture(method);
  assert.deepEqual(await f.run(),{id,route:f.input.route,judgeTx,importTx,status:'provisional',deadlineSeconds:1777000000,accept:true});
  assert.equal(f.reads.at(-1),'jury_settlement');
  assert.equal(f.reads.length,6);
 });
}

test('a partial native snapshot never falls back to individually timed ledger reads',async()=>{
 const f=fixture('accept_jury');
 const read=f.client.readContract;
 f.client.readContract=async req=>{
  const response=await read(req);
  if(req.functionName==='jury_settlement')response.delete('jury_enrolled');
  return response;
 };
 await assert.rejects(f.run(),/Incomplete jury settlement snapshot/);
 assert.deepEqual(f.reads.filter(k=>k.startsWith('jury_')),['jury_settlement']);
});

test('SDK receipts with an omitted chain still require the connected chain and every supplied ID to match',async()=>{
 const f=fixture('accept_pair');
 f.judge.chainId=undefined;
 f.ready.chainId=undefined;
 assert.equal((await f.run()).id,id);
 for(const bad of [1,null,'',false,'061999']){
  f.ready.chain_id=bad;
  await assert.rejects(f.run(),/Wrong receipt chain/);
 }
 f.ready.chain_id=61999;
 f.ready.chainId=1;
 await assert.rejects(f.run(),/Wrong receipt chain/);
 f.ready.chainId=undefined;
 f.client.getChainId=async()=>1;
 await assert.rejects(f.run(),/Wrong Studio chain/);
});

test('a finalized negative vote is evidence of rejection, never an approval',async()=>{
 const f=fixture('accept_pair',false);
 f.views.get.status='rejected';
 const result=await f.run();
 assert.equal(result.accept,false);
 assert.equal(result.status,'rejected');
 f.views.get.status='approved';
 await assert.rejects(f.run(),/round-zero decision/);
});

test('a challenge arriving during receipt checks supersedes the earlier proof',async()=>{
 const f=fixture();
 const lookup=f.client.getTransaction;
 f.client.getTransaction=async request=>{
  if(request.hash===importTx)Object.assign(f.views.get,{status:'challenged',round:1});
  return lookup(request);
 };
 await assert.rejects(f.run(),/round-zero decision/);
});

for(const [target,label] of [['judge','Jury judgment'],['ready','Ledger import']]){
 test(label+' must be the exact finalized call from the executor',async()=>{
  for(const patch of [
   {hash:'0x'+digest('other')},{from_address:wallet},{to_address:peer},{chain_id:1},
   {status:5},{statusName:'ACCEPTED'},{resultName:'UNDETERMINED'},{txExecutionResult:2},{leader_only:true},
   {lifecycle:{state:'finalized',outcome:'rejected'}},{consensus_data:{leader_receipt:[{execution_result:'ERROR'}]}},
  ]){
   const f=fixture();
   Object.assign(f[target],patch);
   await assert.rejects(f.run(),undefined,JSON.stringify(patch));
  }
  for(const change of [{method:'adjudicate'},{args:[id,'wrong bytes']},{kwargs:{extra:true}}]){
   const f=fixture();
   f[target].data.calldata.raw=call({method:target==='judge'?'judge':'accept_jury',args:[id,f.input.evidenceJSON],...change});
   await assert.rejects(f.run(),/method|calldata/);
  }
 });
}

test('judge needs independent agreement from a successful validator',async()=>{
 for(const patch of [{mode:'leader'},{vote:'disagree'},{execution_result:'ERROR'}]){
  const f=fixture();
  Object.assign(f.judge.consensus_data.validators[0],patch);
  await assert.rejects(f.run(),/Independent/);
 }
});

test('batch receipt binds the entire call and the exact claim in the finished group only',async()=>{
 const f=fixture('advance_juries');
 f.input.importCall.args[6][0]='a'.repeat(40);
 await assert.rejects(f.run(),/method/);
 for(const modify of [
  a=>{a[0][1]='other';a[1][1]=other('other');a[2]=[id];a[3]=[f.input.evidenceJSON];},
  a=>{a[0][1]='other';a[1][1]=other('other');a[4]=[id];},
  a=>{a[2]=[id];a[3]=[f.input.evidenceJSON];},
  a=>a[1].reverse(),a=>a[1].pop(),a=>a[4].push('more'),a=>a.push([]),
  a=>{a[1][1]=a[1][1].trim();},a=>{a[1][0]=other('wrong');},
 ]){
  const h=fixture('advance_juries');
  modify(h.input.importCall.args);
  h.ready.data.calldata.raw=call(h.input.importCall);
  await assert.rejects(h.run(),/import|witness/);
 }
 const h=fixture('accept_pair');
 h.input.importCall.args=[[id,id],[h.input.evidenceJSON,h.input.evidenceJSON]];
 h.ready.data.calldata.raw=call(h.input.importCall);
 await assert.rejects(h.run(),/import groups/);
});

test('an advance can finish a singleton alongside an older settlement without a fresh assignment',async()=>{
 const f=fixture('advance_juries');
 const {importCall}=f.input;
 importCall.args=[[id],[f.input.evidenceJSON],[],[],['older'],['a'.repeat(40)],['b'.repeat(40)]];
 f.ready.data.calldata.raw=call(importCall);
 assert.equal((await f.run()).id,id);
 importCall.args.splice(4,3,[],[],[]);
 f.ready.data.calldata.raw=call(importCall);
 await assert.rejects(f.run(),/import groups/);
});

test('deployment, route, evidence and cutover enrollment cannot be inferred or substituted',async()=>{
 for(const change of [
  f=>f.client.getChainId=async()=>1,f=>f.input.chainId=1,f=>f.input.policy=digest('other'),
  f=>f.input.claim.head='0'.repeat(40),f=>f.input.evidenceJSON+=' ',f=>f.input.juries=[jury,jury],
  f=>f.input.importTx=judgeTx,f=>f.input.judgeTx=undefined,f=>f.input.route.context=digest('other'),
  f=>f.views.get_config.executor=peer,f=>f.views.jury_enrolled='true',f=>f.views.jury_config.juries.reverse(),
  f=>f.views.jury_config.pool=wallet,f=>f.views.members.push(wallet),f=>f.views.get_executor=wallet,
  f=>f.views.binding.ledger=wallet,f=>f.views.reservation.artifact_hash=digest('other'),
  f=>f.views.get.evidence_digest=digest('other'),f=>f.views.get.evidence.head='bad',
  f=>f.views.get.evidence.provenance.references.push('other'),f=>f.views.jury_assignment.status='assigned',
  f=>f.views.jury_assignment.jury=peer,f=>f.views.jury_assignment.round=1,f=>f.views.result.key='other',
  f=>f.views.result.pool=peer,f=>f.views.result.context=digest('other'),f=>f.views.result.round=false,
 ]){
  const f=fixture();
  change(f);
  await assert.rejects(f.run(),undefined,String(change));
 }
});

test('rejects stale, disputed, incomplete and inconsistent ledger records and votes',async()=>{
 for(const change of [
  r=>r.status='challenged',r=>r.status='expired',r=>r.status='rejected',r=>r.challenges.push({}),
  r=>r.challenge_reviews.push({}),r=>r.round=1,r=>r.adjudication_started_round=null,r=>r.adjudication_finished_round='-1',
  r=>r.deadline='0',r=>r.deadline='001',r=>r.superseded=true,r=>r.verdict.reason_hash=digest('changed'),
  r=>r.verdict.reason_excerpt=reason.slice(0,600),r=>r.verdict.accept=false,r=>r.verdict.reusability=1,
  r=>r.verdict.evidence_refs.reverse(),r=>r.verdict.award='650',r=>r.verdict.extra=true,
  (r,v)=>v.reason='x'.repeat(10),(r,v)=>v.reusability='03',(r,v)=>v.evidence_refs=[],
  (r,v)=>v.extra=true,(r,v)=>v.accept=1,
 ]){
  const f=fixture();
  change(f.views.get,f.views.result.verdict);
  await assert.rejects(f.run(),undefined,String(change));
 }
});
