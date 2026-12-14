import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {abi} from 'genlayer-js';
import {dispatchParallelJuries} from '../github/parallel-jury.mjs';
import {digest} from '../src/security.mjs';

const [ledger,pool,sender,...juries]=['1','2','3','4','5'].map(c=>'0x'+c.repeat(40));
const stages=['reserve','assign_jury','judge','accept_jury'];
const journalKey=id=>ledger+':'+id+':r0';

function candidate(id,overrides={},slug=id){
 const claim={chainId:61999,contract:ledger,submission_path:'research/submissions/'+slug+'.json',
  submission_hash:digest('submission '+id),pr:id.charCodeAt(0)};
 const e={id,contract:ledger,claim_digest:digest(claim),submission_hash:claim.submission_hash,pr:claim.pr,
  github_author_id:claim.pr,evidence_kind:'formal',verification:'verified',kind:'lemma',
  statement_hash:digest('statement '+id),bundle_hash:digest('bundle '+id),artifact_hash:digest('artifact '+id),
  proposition_hash:digest('proposition '+id),artifact_path:'research/artifacts/'+slug+'.json',
  dependencies:[],verified_dependencies:[],...overrides};
 return {id,claim,evidenceJSON:JSON.stringify(e,null,1)+'\n'};
}

// Exercise the real history scan, exact calldata, independent vote and durable
// transaction journal, including the gap between signing and learning a hash.
function harness(claims=[candidate('a')], slots=juries){
 const rows=new Map(),storage=new Map(),calls=[];
 for(const {id,evidenceJSON} of claims){
  const evidence=JSON.parse(evidenceJSON);
  const binding={ledger,pool,key:id,digest:digest(evidenceJSON)};
  rows.set(id,{binding,evidenceJSON,reservation:{},assignment:{},result:{},
   get:{round:'0',status:'submitted',adjudication_started_round:'0',adjudication_finished_round:'-1',
    evidence:{...evidence,verified_trunk_dependencies:[]},digest:binding.digest,evidence_digest:binding.digest}});
 }
 const hooks={};
 let signing=false;
 const client={
  account:{address:sender},getChainId:async()=>61999,
  async readContract({address,functionName:method,args,transactionHashVariant}){
   assert.equal(transactionHashVariant,'latest-final');
   if(method==='jury_config'){assert.equal(address,ledger);return {pool,juries:slots};}
   if(method==='get_executor'){assert.equal(address,pool);return sender;}
   const row=rows.get(args.at(-1));
   assert.equal(address,method==='result'?row.assignment.jury:method==='reservation'?pool:ledger);
   if(method==='reservation')assert.equal(args[0],ledger);
   return structuredClone(method==='jury_assignment'?row.assignment:row[method]);
  },
  async readOperatorHistory({address}){
   if(hooks.lag)return [];
   return calls.filter(c=>c.address===address).map(c=>({hash:c.hash,from_address:sender,to_address:address,
    type:2,data:{calldata:c.data.toString('base64')}}));
  },
  async writeContractWithIntent({address,functionName:method,args,leaderOnly},beforeSign){
   assert.equal(signing,false,'simultaneous signer calls');
   signing=true;
   try{
    const id=method==='reserve'?args[1]:args[0],row=rows.get(id),nonce=calls.length;
    assert.equal(address,method==='judge'?row.assignment.jury:method==='reserve'?pool:ledger);
    assert.deepEqual(args,method==='reserve'?[ledger,id]:[id,row.evidenceJSON]);
    assert.equal(leaderOnly,false);
    await beforeSign({nonce});
    const saved=storage.get(journalKey(id)).transactions[method];
    assert.equal(saved.intent.method,method);
    assert.equal(saved.nonce,nonce);
    assert.equal(saved.hash,undefined);
    await setImmediate();
    const hash='0x'+digest('tx '+nonce),data=Buffer.from(abi.calldata.encode({method,args}));
    calls.push({hash,address,method,id,data});
    if(hooks.lost===method&&id==='a')throw Error('broadcast timed out');
    return hash;
   }finally{signing=false;}
  },
  async getTransaction({hash}){
   const tx=calls.find(c=>c.hash===hash);
   const {id,method,address,data}=tx;
   await hooks.wait?.(tx);
   if(hooks.stalled===method&&id==='a')return {hash,statusName:'UNDETERMINED'};
   if(!tx.executed){
    const row=rows.get(id),e=row.get.evidence;
    if(method==='reserve'){
     row.reservation={...row.binding,statement_hash:e.statement_hash,bundle_hash:e.bundle_hash,artifact_hash:e.artifact_hash};
    }else if(method==='assign_jury'){
     const jury=slots.find(j=>![...rows.values()].some(r=>r.assignment.status==='assigned'&&r.assignment.jury===j));
     assert.ok(jury,'no free jury');
     row.assignment={...row.binding,jury,status:'assigned',round:'0',context:digest('context '+id)};
    }else if(method==='judge'){
     const {status,...route}=row.assignment;
     row.result={...route,verdict:{accept:true,novelty:'1',significance:'2',reusability:'3',
      reason:'A simulated formal judgment',evidence_refs:[id]}};
    }else if(method==='accept_jury'){
     row.assignment.status='consumed';
     const {reason,...verdict}=row.result.verdict;
     Object.assign(row.get,{adjudication_finished_round:'0',status:'provisional',
      verdict:{...verdict,reason_hash:digest(reason),award:verdict.accept?'475':'0'}});
    }
    hooks.after?.(tx,row);
    tx.executed=true;
   }
   const receipt={hash,from_address:sender,to_address:address,statusName:'FINALIZED',result:6,result_name:'MAJORITY_AGREE',
    leader_only:false,data:{calldata:{raw:[...data]}},consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
     validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}};
   hooks.receipt?.(tx,receipt);
   return receipt;
  },
 };
 const io={client,load:key=>structuredClone(storage.get(key)),save:(key,value)=>storage.set(key,structuredClone(value))};
 const run=(changes={})=>dispatchParallelJuries({ledger,pool,sender,juries:slots,claims,io,...changes});
 return {calls,storage,rows,run,hooks,io,methods:id=>calls.filter(c=>c.id===id).map(c=>c.method)};
}

test('only two to four distinct deployed slots are supported',async()=>{
 const slots=[...juries,...['6','7','8'].map(s=>'0x'+s.repeat(40))];
 for(const size of [1,5])await assert.rejects(harness([],slots.slice(0,size)).run(),/distinct/);
 for(const size of [3,4]){
  const rows=await harness([candidate('a')],slots.slice(0,size)).run();
  assert.equal(rows[0].status,'provisional');
 }
});

test('two judge waits overlap; the free jury settles and refills before its slow peer', {timeout:3000},async()=>{
 const h=harness(['a','b','c'].map(id=>candidate(id)));
 const slow=Promise.withResolvers(),assigning=Promise.withResolvers(),reserving=Promise.withResolvers();
 h.hooks.wait=async({id,method})=>{
  if(id==='a'&&method==='assign_jury'){assigning.resolve();await reserving.promise;}
  if(id==='b'&&method==='reserve'){reserving.resolve();await assigning.promise;}
  if(id==='a'&&method==='judge')await slow.promise;
  if(id==='c'&&method==='accept_jury')slow.resolve();
 };
 const rows=await h.run();
 assert.deepEqual(rows.map(r=>[r.id,r.status,r.jury]),[
  ['a','provisional',juries[0]],['b','provisional',juries[1]],['c','provisional',juries[1]]]);
 assert.deepEqual(h.calls.filter(c=>c.method==='accept_jury').map(c=>c.id),['b','c','a']);
 for(const {id} of rows){
  assert.deepEqual(h.methods(id),stages);
  const {transactions}=h.storage.get(journalKey(id));
  for(const name of stages){
   assert.equal(transactions[name].receipt.hash,transactions[name].hash);
   assert.equal(transactions[name].intent.independent,name==='judge');
  }
 }
 assert.deepEqual(await h.run(),rows);
 assert.equal(h.calls.length,12);
});

test('FIFO includes blocked predecessors and exact content while unrelated work can pass',async()=>{
 const first=candidate('a'),e=JSON.parse(first.evidenceJSON);
 const h=harness([first,candidate('b',{github_author_id:e.github_author_id}),candidate('c',{dependencies:['b']}),
  candidate('d',{artifact_hash:e.artifact_hash}),candidate('e',{proposition_hash:e.proposition_hash}),
  candidate('f',{statement_hash:e.statement_hash}),candidate('g',{bundle_hash:e.bundle_hash}),
  candidate('h',{},'a'),candidate('i')]);
 const rows=await h.run();
 assert.deepEqual(rows.map(r=>r.status),['provisional',...Array(7).fill('blocked'),'provisional']);
 assert.match(rows[1].reason,/same GitHub author/);
 assert.match(rows[2].reason,/depends on b/);
 assert.match(rows[3].reason,/artifact/);
 assert.match(rows[4].reason,/proposition/);
 assert.deepEqual([...new Set(h.calls.map(c=>c.id))],['a','i']);
});

test('a shared research direction does not serialize claims, and a negative decision is still imported',async()=>{
 const h=harness(['a','b'].map(id=>candidate(id,{research_direction:'The same mathematical objective'})));
 h.hooks.after=({id,method},row)=>{
  if(id==='a'&&method==='judge')Object.assign(row.result.verdict,{accept:false,novelty:0});
 };
 assert.deepEqual((await h.run()).map(r=>r.status),['provisional','provisional']);
 assert.equal(h.rows.get('a').get.verdict.accept,false);
 assert.equal(h.rows.get('b').get.verdict.accept,true);
});

for(const lost of stages)test('lost '+lost+' acknowledgment recovers only the original transaction',async()=>{
 const h=harness([candidate('a'),candidate('b')]);
 h.hooks.lost=lost;
 const [pending,peer]=await h.run();
 assert.equal(pending.status,'pending');
 assert.match(pending.reason,/broadcast timed out/);
 assert.equal(peer.status,'provisional');
 assert.equal(h.storage.get(journalKey('a')).transactions[lost].hash,undefined);
 h.hooks.lost=undefined;
 h.hooks.lag=true;
 assert.equal((await h.run())[0].status,'pending');
 h.hooks.lag=false;
 assert.equal((await h.run())[0].status,'provisional');
 assert.deepEqual(h.methods('a'),stages);
 assert.deepEqual(h.methods('b'),stages);
});

test('a known unresolved jury hash remains fenced, peers finish, and a restart reuses the hash',async()=>{
 const h=harness(['a','b','c'].map(id=>candidate(id)));
 h.hooks.stalled='judge';
 assert.deepEqual((await h.run()).map(r=>r.status),['pending','provisional','provisional']);
 const journal=h.storage.get(journalKey('a'));
 assert.ok(journal.transactions.judge.hash);
 assert.equal(journal.transactions.judge.receipt,undefined);
 assert.equal((await h.run())[0].status,'pending');
 h.hooks.stalled=undefined;
 assert.equal((await h.run())[0].status,'provisional');
 assert.deepEqual(h.methods('a'),stages);
});

test('two occupied juries fence new admissions and are recovered before a new queue head',async()=>{
 const h=harness(['a','b','c'].map(id=>candidate(id)));
 h.hooks.receipt=({method},r)=>{if(method==='judge')r.consensus_data.validators=[];};
 assert.deepEqual((await h.run()).map(r=>r.status),['pending','pending','blocked']);
 const reordered={claims:['c','b','a'].map(id=>candidate(id))};
 assert.deepEqual((await h.run(reordered)).map(r=>r.status),['blocked','pending','pending']);
 assert.deepEqual(h.methods('c'),[]);
 h.hooks.receipt=undefined;
 assert.deepEqual((await h.run(reordered)).map(r=>r.status),['provisional','provisional','provisional']);
 for(const id of ['a','b','c'])assert.deepEqual(h.methods(id),stages);
});

test('a failed intent save stops signing, and a concurrent executor pass is refused',async()=>{
 const h=harness();
 const save=h.io.save;
 h.io.save=()=>{throw Error('journal unavailable');};
 const pass=h.run();
 await assert.rejects(h.run(),/already in use/);
 assert.equal((await pass)[0].status,'pending');
 assert.equal(h.calls.length,0);
 h.io.save=save;
 assert.equal((await h.run())[0].status,'provisional');
});

test('formal evidence, exact bytes, identity and round are required before reserving',async()=>{
 for(const bad of [{evidence_kind:'research-note'},{evidence_kind:'ratchet'},{verification:'not-formal'},
  {artifact_hash:''},{proposition_hash:''},{claim_digest:digest('other')}]){
  const h=harness([candidate('a',bad)]);
  assert.equal((await h.run())[0].status,'blocked');
  assert.equal(h.calls.length,0);
 }
 const h=harness();
 const a=candidate('a');
 assert.equal((await h.run({claims:[{...a,evidenceJSON:a.evidenceJSON+' '}]}))[0].status,'pending');
 h.rows.get('a').get.round='1';
 assert.equal((await h.run())[0].status,'pending');
 assert.equal(h.calls.length,0);
 await assert.rejects(h.run({claims:[a,a]}),/Unique/);
 await assert.rejects(h.run({juries:[juries[0],juries[0]]}),/distinct/);
 await assert.rejects(h.run({juries:[...juries].reverse()}),/configuration/);
 h.io.client.getChainId=async()=>1;
 await assert.rejects(h.run(),/Wrong pilot chain/);
});

test('mismatched pool, assignment, context or independent receipt cannot advance',async()=>{
 for(const [stage,change] of [
  ['reserve',row=>row.reservation.digest=digest('other')],
  ['assign_jury',row=>row.assignment.jury=pool],
  ['judge',row=>row.result.context=digest('wrong')],
  ['judge',row=>row.result.round=1],
  ['accept_jury',row=>row.get.verdict.significance=3],
  ['accept_jury',row=>row.assignment.status='assigned'],
 ]){
  const h=harness();
  h.hooks.after=({method},row)=>{if(method===stage)change(row);};
  assert.equal((await h.run())[0].status,'pending');
  assert.deepEqual(h.methods('a'),stages.slice(0,stages.indexOf(stage)+1));
 }
 for(const change of [r=>r.consensus_data.validators=[],r=>r.to_address=pool,r=>r.data.calldata.raw=[]]){
  const h=harness();
  h.hooks.receipt=({method},r)=>{if(method==='judge')change(r);};
  assert.equal((await h.run())[0].status,'pending');
  assert.deepEqual(h.methods('a'),stages.slice(0,3));
 }
});

test('a consumed assignment replays read-only after an appeal, settlement or journal loss',async()=>{
 const h=harness();
 await h.run();
 h.storage.clear();
 const record=h.rows.get('a').get;
 for(const status of ['challenged','provisional','credited']){
  Object.assign(record,{round:'1',status,verdict:{accept:false}});
  assert.equal((await h.run())[0].status,'closed');
 }
 assert.deepEqual(h.methods('a'),stages);
 h.storage.get(journalKey('a')).identity.digest=digest('other');
 assert.equal((await h.run())[0].status,'pending');
 assert.deepEqual(h.methods('a'),stages);
});
