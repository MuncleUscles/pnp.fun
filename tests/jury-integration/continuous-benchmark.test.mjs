import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {abi} from 'genlayer-js';
import {digest} from '../../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH} from '../../src/open-research.mjs';
import {V6_HEADER_FIELDS} from '../../github/open-worker.mjs';
import {config,entries} from '../jury-store-fixture.mjs';
import {harness} from '../jury-stream-fixture.mjs';
import {audit,benchmark,journal,permittedWrite} from './continuous-benchmark.mjs';
// Load the dynamically selected control before replacing the disk with a Map.
import './continuous-control.mjs';

const {ledger,executor,verifier}=config,juries=config.juries.slice(0,2);
const claims=entries('abcdef').map(({id,claim,evidenceJSON})=>{
 const now=Date.now();
 Object.assign(claim,{repository:'fixture/open-research',domain:'jury.localhost',nonce:digest(id).slice(0,32),
  wallet:'0x'+digest(id).slice(0,40),expires:now+300_000});
 const e={...JSON.parse(evidenceJSON),wallet:claim.wallet,repository:claim.repository,claim_digest:digest(claim),
  research_direction:id,claim_comment_created_at:new Date(now).toISOString(),provenance:{mode:'extension',sources:[]}};
 return {id,claim,evidenceJSON:JSON.stringify(e)};
});
const continuous={ledger,juries,claims},serial={ledger,juries:[],claims};
const call=(functionName,args,address=ledger)=>({address,functionName,leaderOnly:false,
 // Journaled signing always round-trips the arguments through the SDK.
 args:abi.calldata.decode(abi.calldata.encode(args))});

test('authorize exact ABI-decoded round zero, ordered witnesses and disposable terminal calls only',()=>{
 const [{id,claim,evidenceJSON},peer]=claims,merge=digest('merge:'+id).slice(0,40);
 const register=call('register_and_assign',[[evidenceJSON,peer.evidenceJSON]]);
 const judge=call('judge',[id,evidenceJSON],juries[0]);
 assert.deepEqual(permittedWrite(continuous,'verifier',register),[id,peer.id]);
 assert.deepEqual(permittedWrite(continuous,'executor',judge),[id]);
 assert.deepEqual(permittedWrite(continuous,'executor',call('accept_batch',[[id],[evidenceJSON]])),[id]);
 assert.deepEqual(permittedWrite(serial,'verifier',call('register',[evidenceJSON])),[id]);
 const review=call('adjudicate',[id,0,evidenceJSON]);
 assert.equal(review.args[1],0n);
 assert.deepEqual(permittedWrite(serial,'executor',review),[id]);
 for(const arm of [serial,continuous]){
  assert.deepEqual(permittedWrite(arm,'executor',call('finalize',[id,0])),[id]);
  assert.deepEqual(permittedWrite(arm,'executor',call('confirm_merge',[id,claim.head,merge])),[id]);
  for(const req of [call('finalize',[id,1]),call('finalize',[id,'0']),
   call('confirm_merge',[id,claim.head,claim.base]),call('confirm_merge',[id,claim.head,merge],juries[1]),
   call('finalize',['absent',0]),call('set_jury_intake',[true])])
   assert.throws(()=>permittedWrite(arm,'executor',req));
 }
 for(const req of [review,register,{...judge,address:ledger},{...judge,address:executor},
  {...judge,leaderOnly:true},{...judge,value:1n},call('judge',[id,peer.evidenceJSON],juries[0]),
  call('accept_batch',[[id],[peer.evidenceJSON]])])
  assert.throws(()=>permittedWrite(continuous,'executor',req));
 assert.throws(()=>permittedWrite(serial,'executor',judge));
 assert.throws(()=>permittedWrite(continuous,'verifier',call('register_and_assign',[[peer.evidenceJSON,evidenceJSON]])));
});

// Keep even the durability tests off disk. Exercise the exact serialization,
// rename and verification used by the runner, including a failed replacement.
function disk(t){
 const files=new Map();
 const methods={existsSync:path=>files.has(path),readFileSync:path=>files.get(path),
  writeFileSync(path,value,options){
   assert.equal(options.mode,0o600);
   assert.equal(options.flush,true);
   files.set(path,value);
  },
  renameSync(from,to){files.set(to,files.get(from));files.delete(from);},
  openSync:()=>99,fsyncSync:fd=>assert.equal(fd,99),closeSync:fd=>assert.equal(fd,99)};
 for(const [name,fn] of Object.entries(methods))t.mock.method(fs,name,fn);
 return files;
}

test('journal detects changed contents, wrong key and an interrupted replacement',t=>{
 const files=disk(t),store=journal('/fixture');
 assert.equal(store.load('one'),null);
 store.save('one',{round:0});
 const [[path,original]]=files;
 fs.renameSync.mock.mockImplementationOnce(()=>{throw Error('interrupted rename');});
 assert.throws(()=>store.save('one',{round:1}),/interrupted rename/);
 assert.deepEqual(store.load('one'),{round:0});
 const doc=JSON.parse(original);
 files.set(path,JSON.stringify({...doc,value:{round:2}}));
 assert.throws(()=>store.load('one'));
 files.set(path,JSON.stringify({...doc,id:'other'}));
 assert.throws(()=>store.load('one'));
});

// The mock explorer sees no prior operation. Any duplicate send, including on
// the second pass through the coordinator, must fail independently of history.
for(const arm of [continuous,serial])test((arm===serial?'serial':'continuous')+
 ' benchmark uses finalized SDK reads, replays its journal and audits the terminal receipts',async t=>{
 disk(t);
 const h=harness(claims,juries);
 const {rows,hooks,calls,options:{clients,view}}=h;
 let histories=0,reads=0,receipts=0,chains=0;
 const impacts=new Map();
 for(const client of Object.values(clients))client.getChainId=async()=>{chains++;return 61999;};
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url.origin,'https://explorer-studio.genlayer.com');
  assert.equal(url.pathname,'/api/transactions');
  assert.ok([ledger,...juries].includes(url.searchParams.get('address')));
  assert.ok([executor,verifier].includes(url.searchParams.get('search')));
  histories++;
  return Response.json({transactions:[],pagination:{total:0,totalPages:0,page:1,limit:Number(url.searchParams.get('limit'))}});
 });
 Object.assign(hooks,{atomic:true,continuous:true,enrolled:()=>true});
 hooks.after=tx=>{
  if(['register_and_assign','register'].includes(tx.method))for(const s of tx.method==='register'?tx.args:tx.args[0]){
   const e=JSON.parse(s);
   rows.get(e.id).record.evidence={...Object.fromEntries(V6_HEADER_FIELDS.map(k=>[k,e[k]])),
    verified_trunk_dependencies:[],provenance:{mode:'extension',references:[]}};
  }
  if(tx.method==='judge')rows.get(tx.args[0]).result.verdict.accept=!['c','e'].includes(tx.args[0]);
  if(tx.method==='accept_batch'){
   const {record,result}=rows.get(tx.args[0][0]);
   const {reason,...verdict}=result.verdict;
   Object.assign(record,{deadline:Math.floor(Date.now()/1000)-10,credited_points:'0',challenges:[],challenge_reviews:[],
    verdict:{...verdict,award:verdict.accept?'225':'0',reason_hash:digest(reason),reason_excerpt:reason}});
  }
 };
 const read=clients.executor.getTransaction;
 clients.executor.getTransaction=async req=>{
  receipts++;
  const tx=calls.find(c=>c.hash===req.hash);
  if(tx.sender===verifier)return clients.verifier.getTransaction(req);
  if(tx.method==='adjudicate'&&!tx.final){
   const [id,round]=tx.args;
   assert.equal(round,0n);
   const accept=!['c','e'].includes(id);
   Object.assign(rows.get(id).record,{deadline:Math.floor(Date.now()/1000)-10,credited_points:'0',
    status:'provisional',adjudication_finished_round:0,challenges:[],challenge_reviews:[],
    verdict:{accept,award:accept?'225':'0',novelty:1,significance:1,reusability:2}});
   tx.final=true;
  }
  if(tx.method==='confirm_merge'&&!tx.final){
   const [id,,merge]=tx.args,{record}=rows.get(id);
   Object.assign(record,{status:'credited',merge_commit:merge,credited_points:'225',award_budget:'225',
    initial_paid:'180',impact_reserve:'45',reserve_returned:'45',reserve_settled:true});
   impacts.set(id,{downstream:id,source_digest:record.digest,status:'settled',budget:45,returned_points:'45',
    paid_points:'0',band_points:15,eligible:[],allocations:[],recipient_allocations:[],round:0});
   tx.final=true;
  }
  if(tx.method==='finalize'&&!tx.final){
   assert.equal(tx.args[1],0n);
   rows.get(tx.args[0]).record.status='rejected';
   tx.final=true;
  }
  return read(req);
 };
 clients.executor.readContract=async({address,functionName:method,args,transactionHashVariant})=>{
  reads++;
  assert.equal(transactionHashVariant,'latest-final');
  if(method==='get_upgrade_state')return {current_code_hash:CONTINUOUS_JURY_LEDGER_HASH};
  if(method==='jury_cutover')return {enabled:true,records:rows.size,credits:impacts.size,indexed_records:0,indexed_credits:0,
   pending:[...rows.values()].filter(r=>!['credited','rejected'].includes(r.record.status)).length};
  if(method==='get_impact')return impacts.get(args[0]);
  if(method==='get_points'){
   const total=String(impacts.size*225);
   const points=rows.get(claims.find(c=>c.claim.wallet===args[0]).id).record.credited_points;
   return {points,total_awarded:total,total_reserved_points:'0',total_award_budgets:total,transferable:false};
  }
  if(method==='binding')return {ledger,executor};
  const value=await view(address.toLowerCase(),method,...args);
  if(method==='jury_settlement')value.get_config={...claims[0].claim,version:6,verifier,executor};
  return value;
 };
 const events=[],sent=[];
 await benchmark({...arm,executor,verifier,clients,dir:'/fixture',
  log:(event,details)=>events.push({event,details}),sent:(...args)=>sent.push(args)});
 assert.equal(events.at(-1).event,'verified');
 assert.equal(events.at(-1).details.rejections,2);
 assert.equal(events.at(-1).details.credits,4);
 assert.equal(events.at(-1).details.points,'900');
 if(arm===serial)assert.equal(events.find(e=>e.event==='control-replay').details.completed,6);
 else assert.equal(events.find(e=>e.event==='continuous-replay').details.counts.newDecisions,0);
 assert.equal(events.filter(e=>e.event==='audited').length,sent.length);
 assert.equal(sent.filter(([,method])=>method==='finalize').length,2);
 assert.equal(sent.filter(([,method])=>method==='confirm_merge').length,4);
 assert.equal(sent.length,histories);
 assert.equal(new Set(sent.map(([,method,,id])=>method+':'+id)).size,sent.length);
 t.diagnostic(JSON.stringify({reads,receipts,histories,chains,sends:sent.length}));
 const result=events.at(-1).details;
 const finalized=(address,functionName,...args)=>clients.executor.readContract({address,functionName,args,transactionHashVariant:'latest-final'});
 const changed=structuredClone(result);
 changed.reports[0].points='123';
 await assert.rejects(audit({...arm,...changed,view:finalized}));
 rows.get('a').record.status='provisional';
 await assert.rejects(audit({...arm,...result,view:finalized}));
});
