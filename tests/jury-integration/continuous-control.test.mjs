import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {abi} from 'genlayer-js';
import {digest} from '../../src/security.mjs';
import {juryResources} from '../../github/jury-resources.mjs';
import {WINDOW_MARGIN_MS,V6_HEADER_FIELDS} from '../../github/open-worker.mjs';
import {config,entries} from '../jury-store-fixture.mjs';
import {controlArm} from './continuous-control.mjs';
import {mixedFixtures} from './continuous-fixtures.mjs';

const {ledger,verifier,executor}=config;
const terminal=method=>['confirm_merge','finalize'].includes(method);

function fixture(t,input){
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const claims=input??entries('abcdef').map(({id,claim,evidenceJSON})=>{
    Object.assign(claim,{repository:'fixture/open-research',domain:'jury.localhost',nonce:digest(id).slice(0,32),
      expires:Date.now()+300_000,wallet:'0x'+digest(id).slice(0,40)});
    const e={...JSON.parse(evidenceJSON),wallet:claim.wallet,repository:claim.repository,claim_digest:digest(claim),
      research_direction:id,claim_comment_created_at:new Date().toISOString()};
    return {id,claim,evidenceJSON:JSON.stringify(e)};
  });
  const calls=[],events=[],logs=[],files=new Map(),rows=new Map(),impacts=new Map(),hooks={};
  const store={load:k=>files.has(k)?JSON.parse(files.get(k)):null,save(k,v){
    hooks.save?.(k,v);files.set(k,JSON.stringify(v));
  }};
  let settling=false;
  function apply(tx){
    const {id,method,args}=tx;
    const entry=claims.find(c=>c.id===id),e=JSON.parse(entry.evidenceJSON);
    if(method==='register')assert.deepEqual(args,[entry.evidenceJSON]);
    else if(method==='adjudicate'){
      assert.deepEqual(args,[id,0n,entry.evidenceJSON]);
      const accept=![claims[2].id,claims[4].id].includes(id);
      rows.set(id,{status:'provisional',round:0,adjudication_started_round:0,adjudication_finished_round:0,
        evidence:{...Object.fromEntries(V6_HEADER_FIELDS.map(k=>[k,e[k]])),verified_trunk_dependencies:[]},
        digest:digest(entry.evidenceJSON),evidence_digest:digest(entry.evidenceJSON),
        verdict:{accept,award:accept?'225':'0',novelty:accept?1:0,significance:2,reusability:1},
        credited_points:'0',challenges:[],challenge_reviews:[],deadline:Math.floor(Date.now()/1000)+10});
    }else{
      const r=rows.get(id);
      assert.equal(r.status,'provisional');
      assert.ok(Date.now()>r.deadline*1000+WINDOW_MARGIN_MS);
      assert.ok(calls.filter(c=>c.id===id&&!terminal(c.method)).every(c=>c.final));
      if(r.verdict.accept){
        assert.equal(method,'confirm_merge');
        assert.deepEqual(args,[id,e.head,digest('merge:'+id).slice(0,40)]);
        Object.assign(r,{status:'credited',initial_paid:'180',award_budget:'225',credited_points:'225',
          reserve_settled:true,reserve_returned:'45',impact_reserve:'45',merge_commit:args[2]});
        impacts.set(id,{downstream:id,source_digest:r.digest,status:'settled',budget:45,returned_points:'45',
          paid_points:'0',eligible:[],allocations:[],recipient_allocations:[]});
      }else{
        assert.equal(method,'finalize');
        assert.deepEqual(args,[id,0n]);
        r.status='rejected';
      }
      settling=false;
    }
  }
  async function getTransaction({hash}){
    const tx=calls.find(c=>c.hash===hash),{id,method,args,sender}=tx;
    const early=!terminal(method)&&!tx.accepted;
    if(early){
      tx.accepted=true;
      events.push('accepted '+method+' '+id);
    }else if(!tx.final){
      await hooks.beforeFinal?.(tx);
      apply(tx);
      tx.final=true;
      events.push('final '+method+' '+id);
    }
    const r={hash,from_address:sender,to_address:ledger,statusName:early?'ACCEPTED':'FINALIZED',result:1,
      result_name:'MAJORITY_AGREE',leader_only:false,appealed:false,txExecutionResult:1,
      txExecutionResultName:'FINISHED_WITH_RETURN',lifecycle:{state:early?'accepted':'finalized',outcome:'accepted'},
      data:{calldata:{raw:[...abi.calldata.encode({method,args})]}},
      consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
        validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}};
    hooks.receipt?.(tx,r);
    return r;
  }
  function signer(sender){
    return {account:{address:sender},getChainId:async()=>61999,getTransaction,readOperatorHistory:async()=>[],
      async writeContractWithIntent({address,functionName:method,args,leaderOnly},beforeSign){
        const id=method==='register'?JSON.parse(args[0]).id:args[0];
        assert.equal(sender,method==='register'?verifier:executor);
        assert.equal(address,ledger);assert.equal(leaderOnly,false);
        assert.ok(!calls.some(c=>c.id===id&&c.method===method));
        if(terminal(method)){assert.equal(settling,false);settling=true;}
        await beforeSign({nonce:calls.length});
        const tx={id,method,args,sender,hash:'0x'+digest(id+method)};
        calls.push(tx);
        events.push('sent '+method+' '+id);
        hooks.sent?.(tx);
        return tx.hash;
      }};
  }
  const reader={getChainId:async()=>61999,getTransaction};
  const clients=juryResources({reader,verifier:signer(verifier),executor:signer(executor)},ledger);
  const view=async(address,method,id)=>{
    assert.equal(address,ledger);
    if(method==='get_points')return {points:rows.get(claims.find(c=>c.claim.wallet===id).id).credited_points};
    assert.ok(calls.filter(c=>c.id===id&&!terminal(c.method)).every(c=>c.final));
    const r=structuredClone(method==='get'?rows.get(id):impacts.get(id));
    hooks.view?.(method,id,r);
    return r;
  };
  const options={ledger,verifier,executor,clients,store,view,claims,log:(event,data)=>logs.push({event,data}),
    wait:async ms=>t.mock.timers.tick(ms)};
  return {calls,events,files,hooks,logs,options,run:()=>controlArm(options)};
}

test('next registration starts at prior review acceptance, then all six close and replay without sends',async t=>{
  const f=fixture(t),gate=Promise.withResolvers();
  f.hooks.beforeFinal=async tx=>{if(!terminal(tx.method))await gate.promise;};
  f.hooks.sent=tx=>{if(tx.method==='adjudicate'&&tx.id==='f')gate.resolve();};
  const result=await f.run();
  assert.ok(f.events.indexOf('sent register b')>f.events.indexOf('accepted adjudicate a'));
  assert.ok(f.events.indexOf('sent adjudicate f')<f.events.indexOf('final register a'));
  assert.equal(f.calls.length,18);
  assert.ok(result.elapsedMs>=11_500);
  assert.deepEqual(result.decisions,[true,true,false,true,false,true]);
  assert.deepEqual(result.reports.map(r=>r.status),['credited','credited','rejected','credited','rejected','credited']);
  assert.deepEqual(result.reports.map(r=>r.points),['225','225','0','225','0','225']);
  assert.ok(result.reports.every(r=>Number.isFinite(Date.parse(r.completedAt))));
  assert.equal(new Set(result.reports.map(r=>r.terminalTx)).size,6);
  assert.deepEqual(f.logs.map(e=>e.event),['control-complete','control-replay']);
  assert.doesNotMatch(JSON.stringify(f.logs),/evidenceJSON|calldata|submission_hash/);
  t.mock.timers.tick(100_000);
  assert.deepEqual(await f.run(),result);
  assert.equal(f.calls.length,18);
});

test('a damaged next journal still drains earlier accepted receipts before returning',async t=>{
  const f=fixture(t),gate=Promise.withResolvers(),{load}=f.options.store;
  f.hooks.beforeFinal=()=>gate.promise;
  let failed=false,settled=false;
  f.options.store.load=key=>{
    if(key===ledger+':control:b'){failed=true;throw Error('damaged row');}
    return load(key);
  };
  const result=assert.rejects(f.run(),/damaged row/).then(()=>{settled=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(failed,true);
  assert.equal(settled,false);
  gate.resolve();
  await result;
  assert.deepEqual(f.calls.map(c=>[c.method,c.final]),[['register',true],['adjudicate',true]]);
});

test('a finalized receipt without an independent vote cannot trigger settlement',async t=>{
  const f=fixture(t);
  f.hooks.receipt=(tx,r)=>{
    if(tx.id==='a'&&tx.method==='adjudicate'&&tx.final)r.consensus_data.validators=[];
  };
  await assert.rejects(f.run(),/Independent adjudication required/);
  assert.ok(!f.calls.some(c=>terminal(c.method)));
});

test('interruption after a terminal receipt recovers its exact hash and settles remaining work',async t=>{
  const f=fixture(t);
  f.hooks.save=(_,v)=>{if(v.completedAt)throw Error('interrupted summary');};
  await assert.rejects(f.run(),/interrupted summary/);
  const original=f.calls.find(c=>terminal(c.method));
  delete f.hooks.save;
  const result=await f.run();
  assert.equal(result.reports.find(r=>r.id===original.id).terminalTx,original.hash);
  assert.equal(f.calls.length,18);
  f.options.claims.reverse();
  await assert.rejects(f.run(),/deep-equal/);
  assert.equal(f.calls.length,18);
});

test('completed replay fails closed if a returned reserve no longer matches the impact',async t=>{
  const f=fixture(t);
  await f.run();
  f.hooks.view=(method,id,r)=>{if(method==='get_impact'&&id==='a')r.returned_points='0';};
  await assert.rejects(f.run(),/reserve settlement do not agree/);
  assert.equal(f.calls.length,18);
});

test('pinned six-claim mixed workload reaches six verified outcomes in the serial control',{
  skip:!existsSync(new URL('../../.data/jury-fast/fixture-614.json',import.meta.url))&&'Requires the four pinned public extracts',
},async t=>{
  const [upgrader,...owners]=[...'29abcde'].map(c=>'0x'+c.repeat(40));
  const {claims}=mixedFixtures({ledger,verifier,executor,upgrader,owners});
  const f=fixture(t,claims);
  const result=await f.run();
  assert.deepEqual(result.reports.map(r=>r.id),claims.map(c=>c.id));
  assert.equal(result.bands.length,6);
  assert.equal(f.calls.length,18);
});
