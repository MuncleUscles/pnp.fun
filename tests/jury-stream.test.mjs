import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {digest} from '../src/security.mjs';
import {candidate,claims,harness,juries} from './jury-stream-fixture.mjs';

test('provisional notifications preserve ordered registration and review transactions across restarts',async () => {
  const h = harness(claims('abcde'));
  h.hooks.enrolled = () => true;
  const events = [];
  async function onProvisional({claim,registration,review}) {
    events.push(structuredClone({id:claim.id,registration,review}));
    registration.args.length = 0;
    registration.hash = 'changed';
    review.importCall.args.length = 0;
    review.route.key = 'changed';
  }
  await h.run({onProvisional,compatible:true});
  assert.equal(events.length,5);
  for (const {id,registration,review} of events) {
    const registered = h.calls.find(c => c.hash===registration.hash);
    assert.deepEqual(registration,{hash:registered.hash,method:registered.method,args:registered.args});
    assert.equal(registration.method,id==='e'?'register_jury':'register_jury_pair');
    const witnesses = id==='e'?registration.args:registration.args[0];
    assert.ok(witnesses.includes(h.rows.get(id).witness));
    const {route,judgeTx,importTx,importCall} = review;
    const judge = h.calls.find(c => c.hash===judgeTx), accepted = h.calls.find(c => c.hash===importTx);
    assert.equal(route.key,id);
    assert.equal(judge.address,route.jury);
    assert.equal(judge.method,'judge');
    assert.equal(judge.args[0],id);
    assert.equal(accepted.address,route.ledger);
    assert.deepEqual(importCall,{method:accepted.method,args:accepted.args});
    const finished = accepted.method==='accept_jury'?[accepted.args[0]]:accepted.args[0];
    assert.ok(finished.includes(id));
  }
  const sent = h.calls.length;
  await h.run({onProvisional,compatible:true});
  assert.equal(h.calls.length,sent);
  assert.deepEqual(events.slice(5),events.slice(0,5));
});

test('a missed handoff follows the current round or terminal state without another draw',async () => {
  const h = harness(claims('abcdef'));
  h.hooks.enrolled = () => true;
  h.hooks.reject = 'e';
  const original = new Map(), changed = [
    ['challenged',1],['provisional','2'],['approved',0],['credited','0'],['rejected',0],['expired',0],
  ];
  const first = await h.run({compatible:true,onProvisional:event => {
    original.set(event.claim.id,event);
    throw Error('settlement unavailable');
  }});
  assert.ok(first.rows.every(r => r.status==='pending'));
  const sent = h.calls.length;
  for (const [index,{id}] of first.rows.entries()) {
    const [status,round] = changed[index];
    Object.assign(h.rows.get(id).record,{status,round});
  }
  const provisional = [], seen = [];
  const replay = onReconcile => h.run({compatible:true,onProvisional:event => provisional.push(event),onReconcile});
  const missing = await replay();
  assert.ok(missing.rows.every(r => r.status==='pending' && /reconciliation/.test(r.reason)));
  const partial = await replay(event => {
    seen.push(structuredClone(event));
    event.registration.args.length = 0;
    event.review.importCall.args.length = 0;
    if (event.claim.id==='a') throw Error('reconciliation unavailable');
  });
  assert.equal(partial.rows[0].status,'pending');
  assert.match(partial.rows[0].reason,/reconciliation unavailable/);
  assert.ok(partial.rows.slice(1).every(r => r.status==='closed'));
  const restored = await replay(event => seen.push(event));
  assert.ok(restored.rows.every(r => r.status==='closed'));
  assert.equal(seen.length,12);
  for (const event of seen) {
    const id = event.claim.id;
    assert.deepEqual(event,{...original.get(id),record:h.rows.get(id).record});
  }
  assert.deepEqual(provisional,[]);
  assert.equal(h.calls.length,sent);
});

test('a challenge between import and first record read goes directly to reconciliation',async () => {
  const h = harness(claims('a'));
  h.hooks.enrolled = () => true;
  h.hooks.after = tx => {
    if (tx.method==='accept_jury') Object.assign(h.rows.get('a').record,{status:'challenged',round:'1'});
  };
  const reconciled = [], provisional = [];
  const result = await h.run({compatible:true,onProvisional:event => provisional.push(event),
    onReconcile:event => reconciled.push(event)});
  assert.equal(result.rows[0].status,'closed');
  assert.deepEqual(provisional,[]);
  assert.equal(reconciled.length,1);
  const [event] = reconciled;
  assert.equal(event.record.status,'challenged');
  assert.equal(event.review.importTx,h.calls.at(-1).hash);
  assert.deepEqual(event.registration,{hash:h.calls[0].hash,method:'register_jury',args:[event.claim.evidenceJSON]});
});

test('missing registration hash blocks the first reservation',async () => {
  const h = harness(claims('a'));
  await assert.rejects(h.run({compatible:true,write:async ({method}) => {
    assert.equal(method,'register_jury');
    return {};
  }}),/registration hash/);
});

test('four independent slots refill in completion order while one jury and a settlement stay slow',
  {timeout:5000}, async () => {
    const input = claims('abcdefgh'), h = harness(input);
    const gate = new Map(input.map(c => [c.id,Promise.withResolvers()]));
    const started = new Map(input.map(c => [c.id,Promise.withResolvers()]));
    const peers = Promise.withResolvers(), notified = [];
    h.hooks.wait = async ({method,args:[id]}) => {
      if (method!=='judge') return;
      started.get(id).resolve();
      await gate.get(id).promise;
    };
    const pending = h.run({onProvisional:async ({claim,record,jury,index}) => {
      assert.equal(record.evidence.id,claim.id);
      assert.equal(jury,h.rows.get(claim.id).assignment.jury);
      assert.equal(input[index].id,claim.id);
      notified.push(claim.id);
      if (notified.length===7) peers.resolve();
      if (claim.id==='d') await peers.promise;
    }});
    await started.get('d').promise;
    await setImmediate();
    assert.deepEqual([...h.rows.keys()], [...'abcdef'],'at most one pair prepared ahead');
    assert.deepEqual([...'abcd'].map(id => h.rows.get(id).assignment.jury),juries);
    for (const [finished,next] of [['d','e'],['c','f'],['b','g'],['e','h']]) {
      gate.get(finished).resolve();
      await started.get(next).promise;
      assert.equal(h.rows.get(next).assignment.jury,h.rows.get(finished).assignment.jury);
    }
    for (const id of 'fgh') gate.get(id).resolve();
    await peers.promise;
    assert.equal(h.rows.get('a').assignment.status,'assigned');
    assert.deepEqual(notified.slice(0,4),[...'dcbe']);
    gate.get('a').resolve();
    const result = await pending;
    assert.ok(result.rows.every(r => r.status==='provisional'));
    assert.equal(notified.at(-1),'a');
    assert.ok(h.calls.some(c => c.method==='advance_juries'));
    assert.equal(h.calls.filter(c => c.method==='judge').length,8);
    const sent = h.calls.length;
    assert.deepEqual(await h.run(),result,'replay must preserve the original dynamic refill order');
    assert.equal(h.calls.length,sent);
  });

test('an uncertain vote ties up just its slot, then recovers through history without another draw',async () => {
  const h = harness(claims('abcdefg'));
  h.hooks.lost = tx => tx.method==='judge' && tx.args[0]==='a';
  const first = await h.run();
  assert.equal(first.rows[0].status,'pending');
  assert.match(first.rows[0].reason,/acknowledgment lost/);
  assert.ok(first.rows.slice(1).every(r => r.status==='provisional'));
  const sent = h.calls.length;
  h.hooks.lost = undefined;
  h.hooks.lag = true;
  assert.equal((await h.run()).rows[0].status,'pending');
  assert.equal(h.calls.length,sent);
  h.hooks.lag = false;
  assert.ok((await h.run()).rows.every(r => r.status==='provisional'));
  assert.equal(h.calls.filter(c => c.method==='judge').length,7);
});

test('a stop drains admitted work, then the pinned snapshot can resume its queued tail',async () => {
  const input = claims('abcdef'), h = harness(input);
  const controller = new AbortController();
  h.hooks.after = tx => { if (tx.method==='register_pair') controller.abort(); };
  const stopped = await h.run({signal:controller.signal});
  assert.equal(stopped.stopped,true);
  assert.deepEqual(stopped.rows.map(r => r.status),['provisional','provisional',...Array(4).fill('queued')]);
  assert.equal(h.calls.filter(c => c.method==='register_pair').length,1);
  const sent = h.calls.length;
  await assert.rejects(h.run({claims:[...input].reverse()}),/snapshot changed/);
  assert.equal(h.calls.length,sent);
  assert.ok((await h.run()).rows.every(r => r.status==='provisional'));
  assert.equal(h.calls.filter(c => c.method==='judge').length,6);
});

test('held predecessors constrain later claims while an unrelated claim fills the other slot',async () => {
  const first = candidate('a'), e = JSON.parse(first.evidenceJSON);
  const h = harness([first,candidate('b',{github_author_id:e.github_author_id}),
    candidate('c',{proposition_hash:digest('prop b')}),candidate('d',{related_contributions:['c']}),
    candidate('e'),candidate('f',{related_contributions:undefined}),candidate('g')],juries.slice(0,2));
  h.hooks.reject = 'e';
  const {rows} = await h.run();
  assert.deepEqual(rows.map(r => r.status),['provisional','held','held','held','provisional','held','held']);
  assert.deepEqual([...h.rows.keys()],['a','e']);
  assert.equal(h.rows.get('e').record.verdict.accept,false);
});

test('an ambiguous import stops the ledger and resumes only its original call',async () => {
  const h = harness(claims('abcd'));
  h.hooks.lost = tx => /^(advance_juries|accept_)/.test(tx.method);
  await assert.rejects(h.run(),/acknowledgment lost/);
  const sent = h.calls.length;
  h.hooks.lost = undefined;
  h.hooks.lag = true;
  await assert.rejects(h.run(),/Ambiguous broadcast/);
  assert.equal(h.calls.length,sent);
  h.hooks.lag = false;
  assert.ok((await h.run()).rows.every(r => r.status==='provisional'));
  assert.equal(h.calls.filter(c => c.method==='judge').length,4);
});

test('configuration and work bounds are checked before any write',async () => {
  const h = harness(claims('abc'));
  await assert.rejects(h.run({juries:juries.slice(0,3)}),/configuration/);
  await assert.rejects(h.run({claims:Array(33).fill(candidate('a'))}),/32/);
  const signal = AbortSignal.abort();
  const stopped = await h.run({signal});
  assert.ok(stopped.rows.every(r => r.status==='queued'));
  assert.equal(h.calls.length,0);
});

test('compatible mode verifies each single and paired enrollment and stays pinned across restarts',async () => {
  for (const compatible of [false,true]) {
    const h = harness(claims('abc'),juries.slice(0,3)), checked = [];
    h.hooks.enrolled = id => { checked.push(id); return true; };
    assert.ok((await h.run({compatible})).rows.every(r => r.status==='provisional'));
    assert.deepEqual(h.calls.filter(c => c.method.startsWith('register')).map(c => c.method),
      compatible?['register_jury_pair','register_jury']:['register_pair','register']);
    assert.deepEqual(checked,compatible?['a','b','c']:[]);
    const sent = h.calls.length;
    await assert.rejects(h.run({compatible:!compatible}),/snapshot changed/);
    await h.run({compatible});
    assert.deepEqual(checked,compatible?[...'abcabc']:[]);
    assert.equal(h.calls.length,sent);
  }
});

test('a missing or nonboolean enrollment stops before the first reservation',async () => {
  const h = harness(claims('ab'));
  for (const value of [false,'true',null]) {
    h.hooks.enrolled = id => id==='a' || value;
    await assert.rejects(h.run({compatible:true}),/enrollment/);
    assert.deepEqual(h.calls.map(c => c.method),['register_jury_pair']);
  }
  h.hooks.enrolled = () => true;
  assert.ok((await h.run({compatible:true})).rows.every(r => r.status==='provisional'));
});
