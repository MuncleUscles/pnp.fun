import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {digest} from '../src/security.mjs';
import {juryWriter} from '../github/jury-pipeline.mjs';
import {runContinuousJury} from '../github/jury-continuous.mjs';
import {shortReceipt} from '../github/receipt-form.mjs';
import {ledger} from './jury-stream-fixture.mjs';
import {fixture as durableFixture} from './jury-store-fixture.mjs';
import {fixture} from './jury-outbox-fixture.mjs';

const key=ledger+':outbox:v1', copy=structuredClone;
const pinFor=entry=>digest({ledger,entry});
const none={credited:0,rejected:0,expired:0};
const replayCounts=closed=>({closed,finishedThisRun:none,recoveredThisRun:none,newDecisions:0});

test('releases slots while earlier imports and serialized settlement remain blocked',async()=>{
  const f=fixture('abc'), importGate=Promise.withResolvers(), mergeGate=Promise.withResolvers();
  const merging=Promise.withResolvers(), slow=Promise.withResolvers();
  f.hooks.reject='b';
  await f.register(0,2);
  const box=await f.open();
  f.hooks.wait=async tx=>{
    if(tx.method==='accept_batch'&&tx.args[0][0]==='a'){slow.resolve();await importGate.promise;}
  };
  f.hooks.finish=async entry=>{
    if(entry.id==='b'){merging.resolve();await mergeGate.promise;}
  };
  await box.enqueue(f.votes[0]);
  await slow.promise;
  await box.enqueue(f.votes[1]);
  await merging.promise;
  assert.equal(f.rows.get('a').assignment.status,'assigned');
  await f.register(2,1);
  await box.enqueue(f.votes[2]);
  assert.equal(await box.waitForSlot(),true);
  assert.equal(f.rows.get('c').assignment.status,'consumed');
  assert.deepEqual(f.finishes,['b']);
  importGate.resolve();
  await box.waitForSlot();
  assert.equal(f.rows.get('a').assignment.status,'consumed');
  mergeGate.resolve();
  const result=await box.flush();
  const closed={credited:2,rejected:1,expired:0};
  assert.deepEqual(result,{completed:['a','b','c'],deferred:[],pending:0,imported:3,due:null,
    counts:{closed,finishedThisRun:closed,recoveredThisRun:none,newDecisions:3}});
  assert.deepEqual(f.finishes,['b','c','a']);
  assert.equal((await box.waitForSlot()),false);
  assert.deepEqual(f.storage.get(key).items.map(t=>t.done),['credited','rejected','credited']);
  for(const item of f.storage.get(key).items)
    assert.equal(item.completedAt,f.reports.get(item.id).completedAt);
  const replay=await f.open();
  await replay.enqueue(f.votes[1]);
  assert.deepEqual(await replay.flush(),{...result,counts:replayCounts(closed)});
  assert.equal(f.imports().length,3);
  assert.equal(f.finishes.length,3);
});

test('real scheduler and CAS store refill beyond eight assignments while a merge is waiting, then replay',async()=>{
  const f=fixture('abcdefghi'), db=durableFixture(), maxClaims=f.claims.length;
  const release=Promise.withResolvers(), lastVote=Promise.withResolvers();
  f.hooks.reject='d';
  f.hooks.finish=()=>release.promise;
  f.hooks.after=tx=>{if(tx.method==='judge'&&tx.args[0]==='i')lastVote.resolve();};
  async function run() {
    const store=await db.open({pool:null,maxClaims,continuous:true});
    const write=juryWriter({...f.options,...store,pool:null,compatible:true});
    const getClaims=async()=> (await store.load(ledger+':continuous:v1'))?.claims??[];
    const box=await f.open({...store,write,getClaims});
    const result=await runContinuousJury({...f.options,...store,maxClaims,write,onVote:box.enqueue,
      waitForSlot:box.waitForSlot,take:({ahead,limit})=>f.claims.slice(ahead.length,ahead.length+limit),
      async beforeRegistration(ids,group){
        for(const entry of group)f.reports.set(entry.id,{id:entry.id,juryCanary:pinFor(entry),
          evidenceJSON:entry.evidenceJSON,transactions:{}});
      }});
    assert.ok(result.rows.every(t=>t.status==='voted'),JSON.stringify(result.rows));
    return box.flush();
  }
  const first=run();
  await Promise.race([lastVote.promise,first]);
  assert.ok(f.imports().length>0);
  assert.ok(f.finishes.length<=1);
  release.resolve();
  const summary=await first;
  assert.equal(summary.pending,0);
  assert.equal(summary.completed.length,maxClaims);
  assert.equal(summary.counts.newDecisions,maxClaims);
  assert.deepEqual(await run(),{...summary,counts:replayCounts(summary.counts.closed)});
  assert.equal(f.imports().length,maxClaims);
  assert.equal(f.finishes.length,maxClaims);
  assert.equal(f.calls.filter(t=>t.method==='judge').length,maxClaims);
  assert.ok(db.writes.some(({doc})=>doc.key===key&&doc.value.items.every(t=>t.done)));
});

test('restart after import choice, lost broadcast, lost import save or terminal report delivers once',async()=>{
  for (const cut of ['choice','broadcast','import','terminal','ack']) {
    const f=fixture('a');
    await f.register(0,1);
    let interrupted=false;
    const stop=()=>{interrupted=true;throw Error('interrupted '+cut);};
    const box=await f.open({
      write:req=>cut==='choice'?stop():f.options.write(req),
      save:(k,value)=>{
        const t=value.items[0];
        if(cut==='import'&&t.importTx || cut==='terminal'&&t.done)stop();
        f.options.save(k,value);
        if(cut==='ack'&&t.done)stop();
      },
    });
    f.hooks.lost=tx=>cut==='broadcast'&&tx.method==='accept_batch'&&(interrupted=true);
    await box.enqueue(f.votes[0]);
    await assert.rejects(box.flush(),undefined,cut);
    assert.ok(interrupted,cut);
    f.hooks.lost=undefined;
    const resumed=await f.open();
    await resumed.enqueue(f.votes[0]);
    const result=await resumed.flush();
    assert.deepEqual(result.completed,['a'],cut);
    assert.equal(result.counts.newDecisions,['terminal','ack'].includes(cut)?0:1,cut);
    assert.equal(result.counts.recoveredThisRun.credited,cut==='terminal'?1:0,cut);
    assert.deepEqual(f.imports(),['a'],cut);
    assert.deepEqual(f.finishes,['a'],cut);
  }
});

test('a missing history row cannot authorize a second import after an uncertain broadcast',async()=>{
  const f=fixture('a');
  await f.register(0,1);
  f.hooks.lost=tx=>tx.method==='accept_batch';
  const first=await f.open();
  await first.enqueue(f.votes[0]);
  await assert.rejects(first.flush(),/acknowledgment lost/);
  f.hooks.lost=undefined;
  f.hooks.lag=true;
  await assert.rejects((await f.open()).flush(),/Ambiguous broadcast/);
  assert.deepEqual(f.imports(),['a']);
  assert.deepEqual(f.finishes,[]);
  f.hooks.lag=false;
  assert.deepEqual((await (await f.open()).flush()).completed,['a']);
  assert.deepEqual(f.imports(),['a']);
});

test('a changed ledger blocks both the first import and unsigned recovery',async()=>{
  const f=fixture('a');
  await f.register(0,1);
  const view=(address,method,...args)=>method==='get_upgrade_state'?
    {current_code_hash:digest('replacement')}:f.options.view(address,method,...args);
  const first=await f.open({view});
  await first.enqueue(f.votes[0]);
  await assert.rejects(first.flush(),/continuous jury code/);
  await assert.rejects((await f.open({view})).flush(),/continuous jury code/);
  assert.deepEqual(f.imports(),[]);
  assert.deepEqual((await (await f.open()).flush()).completed,['a']);
  assert.deepEqual(f.imports(),['a']);
});

test('only a finalized import receipt with the exact ordered calldata can enter settlement',async()=>{
  for(const failure of ['accepted','wrong-call','missing-journal']){
    const f=fixture('a');
    await f.register(0,1);
    const box=await f.open({write:async request=>{
      const tx=await f.options.write(request);
      if(failure==='accepted')tx.receipt.statusName='ACCEPTED';
      if(failure==='wrong-call')tx.receipt.data.calldata.raw=[...f.calls[0].bytes];
      if(failure==='missing-journal')f.storage.delete(ledger+':cycle:advance:0');
      return tx;
    }});
    await box.enqueue(f.votes[0]);
    await assert.rejects(box.flush(),undefined,failure);
    assert.deepEqual(f.finishes,[]);
    assert.equal(f.storage.get(key).items[0].importTx,null);
    const resumed=await f.open();
    assert.deepEqual((await resumed.flush()).completed,['a']);
    assert.deepEqual(f.imports(),['a']);
  }
});

test('a tampered or unfinalized vote never imports and a healthy sibling still settles',async()=>{
  for (const failure of ['hash','registration','missing','unfinalized','validator','route']) {
    const f=fixture();
    await f.register(0,1);
    await f.register(1,1);
    const box=await f.open();
    const op=f.storage.get(ledger+':cycle:judge:a').transactions.operation;
    if(failure==='missing')delete op.receipt;
    if(failure==='hash')op.hash='0x'+digest('other');
    if(failure==='registration')delete f.storage.get(ledger+':cycle:register:0').transactions.operation.receipt;
    if(failure==='route')f.rows.get('a').result.context=digest('other');
    f.hooks.receipt=(r,tx)=>{
      if(tx?.hash!==f.votes[0].judgeTx)return;
      if(failure==='unfinalized'){r.statusName='ACCEPTED';op.receipt=shortReceipt(r);}
      if(failure==='validator')r.consensus_data.validators=[];
    };
    await Promise.all(f.votes.map(box.enqueue));
    await assert.rejects(box.flush(),undefined,failure);
    assert.deepEqual(f.imports(),['b'],failure);
    assert.deepEqual(f.finishes,['b'],failure);
  }
});

test('duplicate delivery, changed registration and reordered or mutated snapshots fail closed',async()=>{
  const f=fixture();
  await f.register(0,2);
  const box=await f.open();
  await Promise.all([box.enqueue(f.votes[0]),box.enqueue(f.votes[0])]);
  await assert.rejects(box.enqueue({...f.votes[0],judgeTx:'0x'+digest('other')}),/Conflicting/);
  const changed=copy(f.votes[1]);
  changed.registration.args[0].reverse();
  await assert.rejects(box.enqueue(changed),/registration/);
  await box.flush();
  assert.deepEqual(f.imports(),['a']);
  await assert.rejects(f.open({getClaims:()=>[...f.claims].reverse()}));
  f.storage.get(key).items[0].route.context=digest('changed');
  await assert.rejects(f.open(),/handoff/);
  assert.deepEqual(f.imports(),['a']);
});

test('deferred windows are not counted and replay reconciles an appeal using the same import',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1_900_000_000_000});
  const f=fixture('a');
  await f.register(0,1);
  const box=await f.open(), due=Date.now()+30_000;
  f.hooks.finish=async ({id},event)=>{
    if(Date.now()<due)return {id,status:'provisional',due};
    assert.equal(event.record.status,'challenged');
    assert.equal(event.record.round,1);
  };
  await box.enqueue(f.votes[0]);
  assert.deepEqual(await box.flush(),{completed:[],counts:replayCounts(none),pending:1,imported:1,due,
    deferred:[{id:'a',status:'provisional',due}]});
  Object.assign(f.rows.get('a').record,{status:'challenged',round:1});
  t.mock.timers.tick(30_001);
  const resumed=await f.open();
  assert.deepEqual((await resumed.flush()).completed,['a']);
  assert.deepEqual(f.imports(),['a']);
  assert.deepEqual(f.finishes,['a','a']);
});

test('an elapsed window wakes settlement during another import without waiting for flush',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1_900_000_000_000});
  const f=fixture(), release=Promise.withResolvers(), due=Date.now()+30_000;
  await f.register(0,2);
  f.hooks.wait=async tx=>{
    if(tx.method==='accept_batch'&&tx.args[0][0]==='b')await release.promise;
  };
  f.hooks.finish=({id})=>id==='a'&&Date.now()<due?{id,status:'provisional',due}:undefined;
  const box=await f.open();
  await Promise.all(f.votes.map(box.enqueue));
  await setImmediate();
  assert.deepEqual(f.finishes,['a']);
  t.mock.timers.tick(30_001);
  await setImmediate();
  assert.deepEqual(f.finishes,['a','a']);
  assert.equal(f.storage.get(key).items[0].done,'credited');
  assert.equal(f.rows.get('b').assignment.status,'assigned');
  release.resolve();
  assert.equal((await box.flush()).pending,0);
});

test('a saved terminal report without its index row is reconciled before acknowledgement',async()=>{
  const f=fixture('a');
  await f.register(0,1);
  let checks=0;
  f.hooks.verifyIndex=report=>{
    assert.deepEqual(report,f.reports.get('a'));
    return ++checks===2;
  };
  const box=await f.open();
  await box.enqueue(f.votes[0]);
  await assert.rejects(box.flush(),/terminal jury index/);
  assert.equal(f.storage.get(key).items[0].done,null);
  const resumed=await f.open();
  assert.deepEqual((await resumed.flush()).completed,['a']);
  assert.equal(checks,2);
  assert.deepEqual(f.finishes,['a']);
  assert.deepEqual(f.imports(),['a']);
});

test('expiry recovery binds the original reason, exact round and independent appeal receipt',async()=>{
  for(const round of [0,1,2]){
    const f=fixture('a');
    await f.register(0,1);
    f.hooks.expire='a';
    f.hooks.after=tx=>{
      if(tx.method==='accept_batch'&&round)Object.assign(f.rows.get('a').record,{status:'challenged',round});
    };
    f.hooks.verifyIndex=()=>false;
    const box=await f.open();
    await box.enqueue(f.votes[0]);
    await assert.rejects(box.flush(),/terminal jury index/);
    const report=f.reports.get('a');
    const {expire}=report.transactions;
    f.hooks.verifyIndex=()=>true;
    f.hooks.receipt=r=>{
      if(r.hash===expire.hash)r.data.calldata.raw=f.calls[0].bytes;
    };
    await assert.rejects((await f.open()).flush(),/Wrong contract method/);
    if(round){
      f.hooks.receipt=r=>{
        if(r.hash===report.transactions['adjudicate-r'+round].hash)r.consensus_data.validators=[];
      };
      await assert.rejects((await f.open()).flush(),/Independent adjudication/);
    }
    f.hooks.receipt=undefined;
    const resumed=await f.open(), {completed,counts}=await resumed.flush();
    assert.deepEqual(completed,['a']);
    assert.equal(counts.newDecisions,0);
    assert.equal(counts.recoveredThisRun.expired,1);
    assert.deepEqual(f.finishes,['a']);
    assert.deepEqual(f.imports(),['a']);
  }
});

test('new decisions include only fully settled credits and rejections, excluding expired claims',async()=>{
  const f=fixture('abc');
  f.hooks.reject='b';
  f.hooks.expire='c';
  await f.register(0,3);
  const box=await f.open();
  await Promise.all(f.votes.map(box.enqueue));
  const closed={credited:1,rejected:1,expired:1};
  const {counts}=await box.flush();
  assert.deepEqual(counts,{closed,finishedThisRun:closed,recoveredThisRun:none,newDecisions:2});
  assert.deepEqual((await box.flush()).counts,counts);
});

test('withholds acknowledgement for missing final receipts, unsettled reserves or inconsistent awards',async()=>{
  for (const mutate of [
    (r)=>{delete r.transactions.merge.receipt;},
    (r)=>{r.jurySettlement.review.judgeTx='0x'+digest('other');},
    (r)=>{r.prCreditedPoints='250';},
    (r,n)=>{r.record.reserve_settled=n.reserve_settled=false;},
    (r,n)=>{r.record.award_budget=r.prAwardBudget=n.award_budget='326';},
    (r,n)=>{r.record.milestone_bonus=n.milestone_bonus='99';},
    (r,n)=>{r.record.prior_art_paid=n.prior_art_paid='24';},
    (r,n,i)=>{i.paid_points=r.impact.paid_points='31';},
    (r,n,i)=>{
      i.paid_points=r.impact.paid_points='30';
      i.returned_points=r.impact.returned_points=n.reserve_returned=r.record.reserve_returned='15';
      n.credited_points=r.record.credited_points=r.prCreditedPoints='270';
    },
  ]) {
    const f=fixture('a');
    f.hooks.completed=mutate;
    await f.register(0,1);
    const box=await f.open();
    await box.enqueue(f.votes[0]);
    await assert.rejects(box.flush(),undefined,String(mutate));
    assert.equal(f.storage.get(key).items[0].done,null);
    assert.deepEqual(f.imports(),['a']);
    const resumed=await f.open();
    await assert.rejects(resumed.flush(),undefined,String(mutate));
    assert.deepEqual(f.finishes,['a']);
    assert.deepEqual(f.imports(),['a']);
  }
});

test('dependency credits require the independent review, exact payment receipt and balanced shares on replay',async()=>{
 const f=fixture('a',{dependencies:true});
 await f.register(0,1);
 const first=await f.open();
 f.hooks.verifyIndex=()=>false;
 await first.enqueue(f.votes[0]);
 await assert.rejects(first.flush(),/terminal jury index/);
 f.hooks.verifyIndex=()=>true;
 const r=f.reports.get('a'), tx=r.transactions;
 for(const name of ['impact-r0','settle-impact-r0']){
  const saved=tx[name];
  delete tx[name];
  await assert.rejects((await f.open()).flush(),/terminal jury receipt/);
  tx[name]=saved;
 }
 f.hooks.receipt=receipt=>{
  if(receipt.hash===tx['impact-r0'].hash)receipt.consensus_data.validators=[];
 };
 await assert.rejects((await f.open()).flush(),/Independent adjudication/);
 f.hooks.receipt=undefined;
 const real=f.options.view;
 const view=async(...args)=>{
  const value=await real(...args);
  if(args[1]==='get_impact')value.recipient_allocations[0].points='29';
  return value;
 };
 r.impact.recipient_allocations[0].points='29';
 await assert.rejects((await f.open({view})).flush(),/Unbalanced/);
 r.impact.recipient_allocations[0].points='30';
 const resumed=await (await f.open()).flush();
 assert.equal(resumed.counts.newDecisions,0);
 assert.equal(resumed.counts.recoveredThisRun.credited,1);
 assert.deepEqual(f.finishes,['a']);
});
