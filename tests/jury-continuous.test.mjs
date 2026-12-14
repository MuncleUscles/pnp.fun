import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {digest} from '../src/security.mjs';
import {runContinuousJury} from '../github/jury-continuous.mjs';
import {juryWriter} from '../github/jury-pipeline.mjs';
import {entries} from './jury-store-fixture.mjs';
import {harness,juries,ledger} from './jury-stream-fixture.mjs';

const key=ledger+':continuous:v1';
function offered(ids) {
  return entries(ids).map(({id,claim,evidenceJSON})=>{
    const wallet='0x'+digest(id).slice(0,40);
    claim={...claim,wallet};
    return {id,claim,evidenceJSON:JSON.stringify({...JSON.parse(evidenceJSON),wallet,claim_digest:digest(claim),
      research_direction:'Test direction '+id})};
  });
}

// Keep the real writer, intent persistence, operator history and receipt
// checks. Model an independent import consumer with controllable delays.
function fixture(ids,slots=juries) {
  const claims=offered(ids), h=harness(claims,slots);
  Object.assign(h.hooks,{atomic:true,continuous:true,enrolled:()=>true});
  const opts={...h.options,pool:null,compatible:true};
  const votes=new Map(), imports=new Set(), checks=[];
  const write=juryWriter(opts);
  const mark=()=>h.storage.get(key);
  async function onVote(event) {
    const {index,claim,route,judgeTx,registration}=event, {id,evidenceJSON}=claim;
    assert.deepEqual(claim,mark().claims[index]);
    assert.deepEqual(h.calls.find(c=>c.hash===judgeTx).args,[id,evidenceJSON]);
    assert.equal(h.calls.find(c=>c.hash===judgeTx).final,true);
    assert.equal(h.rows.get(id).assignment.jury,route.jury);
    assert.ok(registration.args[0].includes(evidenceJSON));
    if (votes.has(id)) return assert.deepEqual(votes.get(id),event);
    votes.set(id,structuredClone(event));
    const request={stage:'advance:'+index,ids:[id],address:ledger,method:'accept_batch',args:[[id],[evidenceJSON]]};
    const wait=write(request).then(()=>true).finally(()=>imports.delete(wait));
    imports.add(wait);
  }
  async function beforeRegistration(ids,group) {
    assert.deepEqual(mark().steps.at(-1),{op:'register',ids});
    assert.deepEqual(mark().claims.slice(-ids.length),group);
    checks.push(ids);
  }
  async function take({limit,ahead}) {
    assert.deepEqual(ahead,claims.slice(0,ahead.length));
    return claims.slice(ahead.length,ahead.length+limit);
  }
  const run=async(extra={})=>{
    try {
      return await runContinuousJury({...opts,take,beforeRegistration,write,onVote,
        waitForSlot:()=>imports.size?Promise.race(imports):false,...extra});
    } finally { await Promise.all(imports); }
  };
  return {...h,claims,mark,write,beforeRegistration,onVote,votes,run,checks};
}

test('refill observations split readiness, checks and observed receipt without changing replay',async t=>{
  let now=100;
  t.mock.method(performance,'now',()=>now);
  const f=fixture('ab'), observations=[];
  const observeRefill=event=>{observations.push(event);return new Promise(()=>{});};
  const first=await f.run({maxClaims:2,observeRefill,refillState:()=>({ready:2}),
    take:({sample})=>{
      sample.oldestReadyAt=60;
      sample.recheckAt=110;
      now=130;
      return f.claims;
    },
    beforeRegistration:async(...args)=>{await f.beforeRegistration(...args);now=150;},
    write:async request=>{
      if(request.method==='register_and_assign')now=210;
      return f.write(request);
    }});
  await setImmediate();
  assert.deepEqual(observations,[{freeSlots:8,limit:2,depth:{ready:2},taken:2,takeMs:30,
    waitForPrefixMs:10,pinAndArmMs:20,oldestReadyToWriteCallMs:90,readyAndFreeToWriteCallMs:50,
    writeCallToObservedFinalityMs:60}]);
  assert.deepEqual(f.mark().claims,f.claims);
  assert.deepEqual(await f.run({maxClaims:2,observeRefill}),first);
  await setImmediate();
  assert.equal(observations.length,1);
});

test('failed observers cannot stop refill, empty probes are bounded, missing finality stays unknown',async()=>{
  const f=fixture('ab'),events=[];
  let probes=0;
  const observeRefill=event=>{
    events.push(event);
    if(events.length%2)throw Error('log sink');
    return Promise.reject(Error('async sink'));
  };
  await assert.rejects(f.run({observeRefill,refillState:()=>{
      if(probes%2)throw Error('sample');
      return Promise.reject(Error('async sample'));
    },
    take:()=>++probes<=70?[]:f.claims,whenIdle:()=>true,
    write:()=>{throw Error('no receipt');}}),/no receipt/);
  await setImmediate();
  assert.equal(probes,71);
  assert.equal(events.length,65);
  assert.ok(events.slice(0,64).every(e=>e.hold==='empty'&&e.taken===0));
  assert.equal(events.at(-1).writeCallToObservedFinalityMs,null);
  assert.equal(events.at(-1).taken,2);
  assert.equal(f.calls.length,0);
});

test('two outstanding per shard, continuous refill after one import, no cohort wait or early reuse',
  {timeout:5000}, async()=>{
    const f=fixture('abcdefghij');
    const locks=new Map(), started=new Map();
    for (const id of 'abcdefghij') {
      locks.set(id,Promise.withResolvers());
      started.set(id,Promise.withResolvers());
    }
    const blocked=Promise.withResolvers(), release=Promise.withResolvers();
    f.hooks.wait=async({method,args:[id]})=>{
      if (method==='judge') {
        started.get(id).resolve();
        await locks.get(id).promise;
      }
      if (method==='accept_batch' && id[0]==='e') {
        blocked.resolve();
        await release.promise;
      }
    };
    const result=f.run();
    await started.get('h').promise;
    assert.deepEqual([...f.rows.values()].map(r=>r.assignment.jury),[...juries,...juries]);
    assert.deepEqual(f.checks,[[...'abcd'],[...'efgh']]);
    await assert.rejects(f.run(),/already active/);
    locks.get('e').resolve();
    await blocked.promise;
    await setImmediate();
    assert.equal(f.rows.size,8,'a finalized vote alone never releases capacity');
    locks.get('f').resolve();
    await started.get('i').promise;
    assert.equal(f.rows.get('i').assignment.jury,juries[1]);
    assert.equal(f.rows.get('e').assignment.status,'assigned');
    release.resolve();
    await started.get('j').promise;
    assert.equal(f.rows.get('j').assignment.jury,juries[0]);
    for (const id of 'abcd') assert.equal(f.rows.get(id).assignment.status,'assigned');
    for (const gate of locks.values()) gate.resolve();
    const first=await result;
    assert.equal(first.rows.length,10);
    assert.ok(first.rows.every(r=>r.status==='voted'));
    assert.equal(f.votes.size,10);
    const count=f.calls.length;
    Object.assign(f.rows.get('a').record,{status:'challenged',round:'1'});
    assert.deepEqual(await f.run(),first);
    assert.equal(f.calls.length,count,'replay never requests a second draw after an appeal');
    assert.deepEqual(f.checks,[[...'abcd'],[...'efgh'],['i'],['j']]);
  });

test('replays exact registration, unsigned vote, lost response and handoff without another signature',async()=>{
  for (const cut of ['armed','register','plan','vote','handoff']) {
    const f=fixture('abc');
    let interrupted=false;
    const stop=()=>{interrupted=true;throw Error('interrupted '+cut);};
    f.hooks.lost=tx=>(cut==='register' && tx.method==='register_and_assign' ||
      cut==='vote' && tx.method==='judge' && tx.args[0]==='a') && (interrupted=true);
    const first=f.run({
      beforeRegistration:async(...args)=>{await f.beforeRegistration(...args);if (cut==='armed') stop();},
      save:(k,value)=>{
        f.options.save(k,value);
        if (cut==='plan' && value.steps.at(-1).op==='judge') stop();
      },
      onVote:event=>cut==='handoff' && event.index===0 ? stop() : f.onVote(event),
    });
    if (['vote','handoff'].includes(cut)) {
      const result=await first;
      assert.deepEqual(result.rows.map(r=>r.status),['pending','voted','voted']);
    } else await assert.rejects(first,/interrupted|acknowledgment lost/);
    assert.ok(interrupted,cut);
    f.hooks.lost=undefined;
    if (cut==='armed') {
      const held=await f.run({enabled:false});
      assert.ok(held.stopped && held.rows.every(r=>r.reason==='Paused before registration'));
      assert.equal(f.calls.length,0);
    }
    if (cut==='vote' || cut==='register') {
      f.hooks.lag=true;
      const count=f.calls.length;
      if (cut==='register') await assert.rejects(f.run(),/Ambiguous broadcast/);
      else assert.equal((await f.run()).rows[0].status,'pending');
      assert.equal(f.calls.length,count);
      f.hooks.lag=false;
    }
    assert.ok((await f.run()).rows.every(r=>r.status==='voted'),cut);
    assert.equal(f.checks.length,cut==='armed'?2:1,cut);
    assert.equal(f.calls.filter(t=>t.method==='register_and_assign').length,1,cut);
    assert.equal(f.calls.filter(t=>t.method==='judge').length,3,cut);
    assert.equal(f.calls.filter(t=>t.method==='accept_batch').length,3,cut);
    assert.equal(f.votes.size,3,cut);
  }
});

test('one indeterminate draw holds just its slot while siblings continue to refill',async()=>{
  const f=fixture('abcdefghijk',juries.slice(0,2));
  f.hooks.lost=tx=>tx.method==='judge'&&tx.args[0]==='a';
  const first=await f.run();
  assert.equal(first.rows[0].status,'pending');
  assert.equal(f.rows.get('a').assignment.status,'assigned');
  assert.equal(first.rows.length,11);
  assert.ok(first.rows.slice(1).every(r=>r.status==='voted'));
  f.hooks.lost=undefined;
  assert.ok((await f.run()).rows.every(r=>r.status==='voted'));
  assert.equal(f.calls.filter(t=>t.method==='judge').length,11);
});

test('a late prepared claim refills an idle slot without waiting for a slow vote',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture('ab'), slow=Promise.withResolvers(), waiting=Promise.withResolvers();
  f.hooks.wait=async tx=>{
    if (tx.method==='judge'&&tx.args[0]==='a') await slow.promise;
  };
  let probes=0;
  const running=f.run({maxClaims:2,take:({wait})=>{
    assert.equal(wait,'first');
    probes++;
    if (probes===1) return [f.claims[0]];
    if (probes===2) { waiting.resolve(); return []; }
    return [f.claims[1]];
  }});
  await waiting.promise;
  await setImmediate();
  t.mock.timers.tick(9999);
  await setImmediate();
  assert.equal(probes,2);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(probes,3);
  assert.deepEqual([...f.votes.keys()],['b']);
  slow.resolve();
  assert.ok((await running).rows.every(r=>r.status==='voted'));
});

test('a changed admission blocks unsigned recovery, but paused recovery still drains admitted votes',async()=>{
  const f=fixture('ab');
  await assert.rejects(f.run({beforeRegistration:()=>{throw Error('stale head');}}),/stale head/);
  await assert.rejects(f.run({beforeRegistration:()=>{throw Error('stale head');}}),/stale head/);
  assert.equal(f.calls.length,0);
  assert.deepEqual(f.mark().steps,[{op:'register',ids:['a','b']}]);
  await assert.rejects(f.run({save:(k,value)=>{
    f.options.save(k,value);
    if (value.steps.at(-1).op==='judge') throw Error('crash before signature');
  }}),/crash before signature/);
  assert.deepEqual(f.calls.map(t=>t.method),['register_and_assign']);
  const result=await f.run({enabled:false,beforeRegistration:()=>assert.fail('paused'),take:()=>assert.fail('paused')});
  assert.ok(result.stopped && result.rows.every(r=>r.status==='voted'));
  assert.deepEqual(f.calls.filter(t=>t.method==='judge').map(t=>t.args[0]).sort(),['a','b']);
});

test('rejects conflicts against earlier admissions and changed or unowned schedules',async()=>{
  for (const field of ['github_author_id','proposition_hash','artifact_hash','artifact_path','research_direction','dependencies']) {
    const f=fixture('abc',juries.slice(0,2));
    const [a,,c]=f.claims;
    const prior=JSON.parse(a.evidenceJSON);
    c.evidenceJSON=JSON.stringify({...JSON.parse(c.evidenceJSON),[field]:field==='dependencies'?[a.id]:prior[field]});
    await assert.rejects(f.run(),/Conflicting|Independent/,field);
    assert.deepEqual([...f.rows.keys()],['a','b']);
    assert.equal(f.mark().claims.length,2);
  }
  const f=fixture('abc');
  await f.run();
  const count=f.calls.length;
  await assert.rejects(f.run({maxClaims:3}),/Changed/);
  const saved=structuredClone(f.mark());
  f.mark().steps[1].route.context=digest('other');
  await assert.rejects(f.run(),/Changed finalized/);
  f.storage.set(key,structuredClone(saved));
  f.mark().steps[0].ids.reverse();
  await assert.rejects(f.run(),/registration order/);
  f.storage.set(key,saved);
  await assert.rejects(f.run({view:(address,method,...args)=>method==='jury_capacity'?
    {depth:2,pendingLimit:32,active:Object.fromEntries(juries.map(j=>[j,['unknown']]))}:
    f.options.view(address,method,...args)}),/Unknown/);
  assert.equal(f.calls.length,count);
});

test('does not hand off unbound results or a hash without a finalized receipt',async()=>{
  for (const invalid of ['receipt','context','key']) {
    const f=fixture('ab');
    f.hooks.after=tx=>{
      if (tx.method==='judge'&&tx.args[0]==='a'&&invalid!=='receipt') f.rows.get('a').result[invalid]='bad';
    };
    const first=await f.run({write:async op=>{
      const tx=await f.write(op);
      return invalid==='receipt' && op.method==='judge' && op.ids[0]==='a'?{hash:tx.hash}:tx;
    }});
    assert.equal(first.rows[0].status,'pending');
    assert.deepEqual([...f.votes.keys()],['b']);
    assert.equal(f.rows.get('a').assignment.status,'assigned');
  }
});

test('stops signing registrations on cancellation, drains admitted votes and enforces the pinned limit',async()=>{
  const f=fixture('abcdefghij'), signal=new AbortController();
  f.hooks.after=tx=>{if(tx.method==='register_and_assign')signal.abort();};
  const paused=await f.run({signal:signal.signal,maxClaims:7});
  assert.equal(paused.stopped,true);
  assert.equal(paused.rows.length,4);
  assert.equal(f.votes.size,4);
  assert.equal((await f.run({maxClaims:7})).rows.length,7);
  assert.equal(f.votes.size,7);
  assert.equal(f.mark().claims.length,7);
  await assert.rejects(f.run({maxClaims:33}),/32/);
});
