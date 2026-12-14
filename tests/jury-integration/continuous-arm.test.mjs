import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import test from 'node:test';
import {digest} from '../../src/security.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH} from '../../src/open-research.mjs';
import {V6_HEADER_FIELDS,WINDOW_MARGIN_MS} from '../../github/open-worker.mjs';
import {entries,config} from '../jury-store-fixture.mjs';
import {harness} from '../jury-stream-fixture.mjs';
import {continuousArm} from './continuous-arm.mjs';
import {mixedFixtures} from './continuous-fixtures.mjs';

const {ledger,executor,verifier}=config,juries=config.juries.slice(0,2);
const terminal=tx=>['finalize','confirm_merge'].includes(tx.method);

// Use the signing and receipt harness for the jury, adding only the native
// compact V6 record, finalized settlement and a JSON-only disk substitute.
function fixture(t,input){
 t.mock.timers.enable({apis:['Date'],now:1_800_000_000_000});
 const claims=input??entries('abcdef').map(({id,claim,evidenceJSON})=>{
  Object.assign(claim,{repository:'fixture/open-research',domain:'jury.localhost',
   nonce:digest(id).slice(0,32),expires:Date.now()+300_000,wallet:'0x'+digest(id).slice(0,40)});
  const e={...JSON.parse(evidenceJSON),wallet:claim.wallet,repository:claim.repository,claim_digest:digest(claim),
   research_direction:id,claim_comment_created_at:new Date().toISOString(),provenance:{mode:'extension',sources:[]}};
  return {id,claim,evidenceJSON:JSON.stringify(e)};
 });
 const h=harness(claims,juries);
 const {rows,hooks,calls,storage}=h;
 const {clients}=h.options;
 const impacts=new Map(),logs=[];
 Object.assign(hooks,{atomic:true,continuous:true,enrolled:()=>true,reject:'b'});
 hooks.after=tx=>{
  if(tx.method==='judge'&&['s3','s5'].includes(tx.args[0]))
   Object.assign(rows.get(tx.args[0]).result.verdict,{accept:false,novelty:0});
  if(tx.method==='register_and_assign')for(const s of tx.args[0]){
   const e=JSON.parse(s);
   rows.get(e.id).record.evidence={...Object.fromEntries(V6_HEADER_FIELDS.map(k=>[k,e[k]])),
    verified_trunk_dependencies:[],provenance:{mode:'extension',references:[]}};
  }
  if(tx.method==='accept_batch'){
   const {record,result}=rows.get(tx.args[0][0]);
   const {reason,...verdict}=result.verdict;
   Object.assign(record,{deadline:Math.floor(Date.now()/1000)+(input?10:30),credited_points:'0',challenges:[],challenge_reviews:[],
    verdict:{...verdict,award:verdict.accept?'225':'0',reason_hash:digest(reason),reason_excerpt:reason}});
  }
 };
 const read=clients.executor.getTransaction;
 clients.executor.getTransaction=async req=>{
  const tx=calls.find(c=>c.hash===req.hash);
  if(terminal(tx)&&!tx.final){
   const [id,head,merge]=tx.args,{record}=rows.get(id);
   assert.equal(record.status,'provisional');
   assert.ok(Date.now()>record.deadline*1000+WINDOW_MARGIN_MS);
   assert.equal(tx.method,record.verdict.accept?'confirm_merge':'finalize');
   if(tx.method==='confirm_merge'){
    assert.equal(head,record.evidence.head);
    assert.equal(merge,digest('merge:'+id).slice(0,40));
    Object.assign(record,{status:'credited',merge_commit:merge,credited_points:'225',award_budget:'225',
     initial_paid:'180',impact_reserve:'45',reserve_returned:'45',reserve_settled:true});
    impacts.set(id,{downstream:id,source_digest:record.digest,status:'settled',budget:45,returned_points:'45',
     paid_points:'0',band_points:15,eligible:[],allocations:[],recipient_allocations:[],round:0});
   }else record.status='rejected';
   tx.final=true;
  }
  return read(req);
 };
 const view=async(address,method,...args)=>{
  if(method==='get_upgrade_state')return {current_code_hash:CONTINUOUS_JURY_LEDGER_HASH};
  if(method==='jury_cutover')return {enabled:true,records:rows.size,credits:impacts.size,indexed_records:0,indexed_credits:0,
   pending:[...rows.values()].filter(r=>!['credited','rejected'].includes(r.record.status)).length};
  if(method==='get_points')return {points:rows.get(claims.find(c=>c.claim.wallet===args[0]).id).record.credited_points};
  if(method==='get_impact')return structuredClone(impacts.get(args[0]));
  if(method==='binding')return {ledger,executor};
  const value=await h.options.view(address,method,...args);
  if(method==='jury_settlement')value.get_config={...claims[0].claim,version:6,verifier,executor};
  return value;
 };
 clients.reader={
  getChainId:async()=>61999,
  getTransaction:req=>(calls.find(c=>c.hash===req.hash).sender===executor?clients.executor:clients.verifier).getTransaction(req),
  readContract({address,functionName,args,transactionHashVariant}){
   assert.equal(transactionHashVariant,'latest-final');
   return view(address,functionName,...args);
  },
 };
 const store={
  load:key=>storage.has(key)?JSON.parse(storage.get(key)):null,
  save(key,value){hooks.onSave?.(key,value);storage.set(key,JSON.stringify(value));},
 };
 const options={ledger,verifier,executor,juries,clients,store,view,claims,
  log:(event,details)=>logs.push({event,details}),wait:async ms=>t.mock.timers.tick(ms)};
 return {...h,store,logs,run:()=>continuousArm(options),options};
}

test('continuous arm drains real deadline callbacks, credit and rejection logic before measuring and replaying',async t=>{
 const f=fixture(t);
 const result=await f.run();
 assert.ok(result.elapsedMs>=31_500);
 assert.deepEqual(result.decisions,[true,false,true,true,true,true]);
 assert.deepEqual(result.counts.closed,{credited:5,rejected:1,expired:0});
 assert.equal(result.counts.newDecisions,6);
 assert.equal(result.reports[1].points,'0');
 assert.equal(f.calls.filter(terminal).length,6);
 assert.equal(f.calls.filter(c=>c.method==='accept_batch').length,6);
 assert.deepEqual(f.logs.map(e=>e.event),['continuous-complete','continuous-replay']);
 assert.equal(f.logs[1].details.counts.newDecisions,0);
 assert.doesNotMatch(JSON.stringify(f.logs),/evidenceJSON|calldata|submission_hash/);
 const count=f.calls.length;
 assert.equal((await f.run()).counts.newDecisions,0);
 assert.equal(f.calls.length,count);
});

test('disposable mixed proof payloads pass the two-shard arm with simulated verdicts and short native windows',{
 skip:!existsSync(new URL('../../.data/jury-fast/fixture-614.json',import.meta.url))&&'Requires the four pinned public extracts',
},async t=>{
 const [upgrader,...owners]=[...'29abcde'].map(c=>'0x'+c.repeat(40));
 const {claims}=mixedFixtures({ledger,verifier,executor,upgrader,owners});
 const f=fixture(t,claims);
 const result=await f.run();
 assert.deepEqual(result.decisions,[true,true,false,true,false,true]);
 assert.deepEqual(result.counts.closed,{credited:4,rejected:2,expired:0});
 assert.equal(f.calls.filter(terminal).length,6);
 assert.ok(result.elapsedMs>=11_500);
});

test('an interrupted local index write recovers the terminal report without repeating its transaction',async t=>{
 const f=fixture(t);
 f.hooks.onSave=key=>{
  if(key.endsWith(':fixture-index')){delete f.hooks.onSave;throw Error('interrupted index');}
 };
 await assert.rejects(f.run(),/interrupted index/);
 const result=await f.run();
 assert.equal(result.counts.recoveredThisRun.credited+result.counts.recoveredThisRun.rejected,1);
 assert.equal(f.calls.filter(terminal).length,6);
 assert.equal(f.store.load(ledger+':fixture-index').length,6);
});

for(const method of ['confirm_merge','finalize']){
 test('a lost '+method+' acknowledgment reuses the original transaction on restart',async t=>{
  const f=fixture(t);
  f.hooks.lost=tx=>{
   if(tx.method===method){delete f.hooks.lost;return true;}
  };
  await assert.rejects(f.run(),/acknowledgment lost/);
  const lost=f.calls.find(tx=>tx.method===method);
  const result=await f.run();
  assert.equal(result.reports.find(r=>r.id===lost.args[0]).terminalTx,lost.hash);
  assert.equal(f.calls.filter(terminal).length,6);
 });
}

test('a mismatched wallet readback cannot produce a completed result',async t=>{
 const f=fixture(t),{view}=f.options;
 f.options.view=(address,method,...args)=>method==='get_points'?{points:'1'}:view(address,method,...args);
 await assert.rejects(f.run());
 assert.equal(f.logs.length,0);
 assert.equal(f.store.load(ledger+':fixture-index'),null);
});

test('the adapter refuses non-fixture claims before sending and conflicting durable reports on replay',async t=>{
 const f=fixture(t),{claim}=f.options.claims[5],repository=claim.repository;
 claim.repository='other/research';
 await assert.rejects(f.run(),/wrong repository/);
 assert.equal(f.calls.length,0);
 claim.repository=repository;
 await f.run();
 const key=ledger+':fixture-report:b',report=f.store.load(key);
 report.prCreditedPoints='99';
 f.store.save(key,report);
 const count=f.calls.length;
 await assert.rejects(f.run());
 assert.equal(f.calls.length,count);
});
