import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {runJuryRotation} from '../github/jury-rotation.mjs';
import {ledger,harness,claims,candidate} from './jury-stream-fixture.mjs';

const headKey = ledger+':stream:v1';
const base = snapshot => ledger+':rotation:'+snapshot+':';
const statuses = result => result.rows.map(row => row.status);
function pilot(input, options={}) {
  const h = harness(input);
  const rotate = (previous=null,claims=input,extra={}) =>
    runJuryRotation({...h.options,...options,previous,claims,...extra});
  return {...h,rotate};
}

test('rotations reuse group zero under linked snapshots and retain ledger-wide vote journals',async () => {
  const h = pilot(claims('ab'),{compatible:true});
  h.hooks.enrolled = () => true;
  const first = await h.rotate(), second = await h.rotate(first.snapshot,claims('cd'));
  assert.ok(first.drained && second.drained);
  assert.notEqual(first.snapshot,second.snapshot);
  assert.deepEqual([...h.rows.keys()],[...'abcd']);
  for (const {snapshot} of [first,second]) {
    const saved = h.options.load(base(snapshot)+'cycle:register:0');
    assert.equal(saved.identity.method,'register_jury_pair');
  }
  for (const id of 'abcd') assert.equal(h.options.load(ledger+':cycle:judge:'+id).identity.method,'judge');
  const sent = h.calls.length;
  assert.deepEqual(await h.rotate(first.snapshot,claims('cd')),second);
  await assert.rejects(h.rotate(first.snapshot,claims('dc')),/inputs changed/);
  await assert.rejects(h.rotate(first.snapshot,claims('cd'),{compatible:false}),/changed jury rotation/);
  await assert.rejects(h.rotate(),/Stale/);
  h.rows.get('a').record.status = 'credited';
  await assert.rejects(h.rotate(second.snapshot,claims('a')),/Previously assigned/);
  assert.equal(h.calls.length,sent);
});

test('held FIFO prefix and unsettled records remain barriers across multiple snapshots',async () => {
  const a = candidate('a'), b = candidate('b',{github_author_id:'a'.charCodeAt(0)});
  const c = candidate('c',{proposition_hash:digest('prop b')});
  const events = [];
  const h = pilot([a,b],{onProvisional:({claim,index}) => events.push([claim.id,index])});
  const first = await h.rotate();
  assert.deepEqual(statuses(first),['provisional','held']);
  const sent = h.calls.length;
  for (const wrong of [[c],[c,b],[{...b,evidenceJSON:b.evidenceJSON+' '},c]]) {
    await assert.rejects(h.rotate(first.snapshot,wrong),/held claims/);
  }
  assert.equal(h.calls.length,sent);
  h.rows.get('a').record.status = 'challenged';
  const second = await h.rotate(first.snapshot,[b,c,candidate('d')]);
  assert.deepEqual(statuses(second),['held','held','provisional']);
  assert.deepEqual(events,[['a',0],['d',2]]);
  h.rows.get('a').record.status = 'approved';
  const third = await h.rotate(second.snapshot,[b,c]);
  assert.deepEqual(statuses(third),['held','held']);
  assert.ok(third.drained);
  h.rows.get('a').record.status = 'credited';
  const fourth = await h.rotate(third.snapshot,[b,c]);
  assert.deepEqual(statuses(fourth),['provisional','held']);
  h.rows.get('b').record.status = 'rejected';
  const fifth = await h.rotate(fourth.snapshot,[c]);
  assert.deepEqual(statuses(fifth),['provisional']);
  assert.deepEqual([...h.rows.keys()],[...'adbc']);
});

test('an uncertain vote fences the next snapshot and can only recover its existing transaction',async () => {
  const h = pilot(claims('ab'));
  h.hooks.lost = tx => tx.method==='judge' && tx.args[0]==='a';
  const partial = await h.rotate();
  assert.deepEqual(statuses(partial),['pending','provisional']);
  assert.equal(partial.drained,false);
  const sent = h.calls.length;
  await assert.rejects(h.rotate(partial.snapshot,claims('c')),/not drained/);
  h.hooks.lag = true;
  assert.equal((await h.rotate()).drained,false);
  assert.equal(h.calls.length,sent);
  h.hooks.lag = false;
  h.hooks.lost = undefined;
  const restored = await h.rotate();
  assert.equal(restored.snapshot,partial.snapshot);
  assert.ok(restored.drained);
  assert.ok((await h.rotate(restored.snapshot,claims('c'))).drained);
  assert.deepEqual(h.calls.filter(t => t.method==='judge').map(t => t.args[0]).sort(),[...'abc']);
});

test('a stopped tail or failed settlement handoff prevents rotation until drained',async () => {
  let failing = true;
  const h = pilot(claims('abc'),{onProvisional:() => { if (failing) throw Error('queue down'); }});
  const stopped = await h.rotate(null,claims('abc'),{signal:AbortSignal.abort()});
  assert.equal(stopped.drained,false);
  assert.ok(stopped.stopped);
  await assert.rejects(h.rotate(stopped.snapshot,claims('d')),/not drained/);
  assert.equal(h.calls.length,0);
  const pending = await h.rotate();
  assert.ok(pending.rows.every(r => r.status==='pending'));
  await assert.rejects(h.rotate(pending.snapshot,claims('d')),/not drained/);
  const sent = h.calls.length;
  failing = false;
  assert.ok((await h.rotate()).drained);
  assert.equal(h.calls.length,sent);
});

test('lost acknowledgement of head and completion writes permits exact replay without resends',async () => {
  for (const afterFinal of [false,true]) {
    const h = pilot(claims('ab'));
    const first = await h.rotate();
    const save = (key,value) => {
      h.options.save(key,value);
      if (key===headKey && Boolean(value.state.complete)===afterFinal) throw Error('save acknowledgement lost');
    };
    await assert.rejects(h.rotate(first.snapshot,claims('cd'),{save}),/acknowledgement lost/);
    const sent = h.calls.length;
    await assert.rejects(h.rotate(first.snapshot,claims('e')),/inputs changed/);
    assert.equal(h.calls.length,sent);
    assert.ok((await h.rotate(first.snapshot,claims('cd'))).drained);
    assert.equal(h.calls.filter(tx => tx.method==='register_pair').length,2);
    assert.equal(h.calls.filter(tx => tx.method==='judge').length,4);
  }
});

test('damaged prior history, stale assignments and substituted ledger evidence fail before registration',async () => {
  for (const damage of ['head','plan','receipt','link','assignment','record','status']) {
    const h = pilot(claims('a'));
    const first = await h.rotate(), second = await h.rotate(first.snapshot,claims('b'));
    const sent = h.calls.length;
    if (damage==='head') h.storage.get(headKey).state.stream.steps.pop();
    if (damage==='plan') h.storage.delete(base(second.snapshot)+'plan');
    if (damage==='receipt') h.storage.delete(base(second.snapshot)+'cycle:advance:0');
    if (damage==='link') h.storage.delete(base(first.snapshot)+'closed');
    if (damage==='assignment') h.rows.get('a').assignment.status = 'assigned';
    if (damage==='record') h.rows.get('a').record.digest = digest('other');
    if (damage==='status') h.rows.get('a').record.status = 'submitted';
    await assert.rejects(h.rotate(second.snapshot,claims('c')),
      /damaged|changed|Broken|Unconsumed|differs|Unresolved/,damage);
    assert.equal(h.calls.length,sent);
  }
});

test('the legacy stream cannot share a rotating head and concurrent rotations fail closed',async () => {
  const legacy = pilot(claims('a'));
  await legacy.run();
  await assert.rejects(legacy.rotate(),/Legacy/);
  const h = pilot(claims('b'));
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  h.hooks.wait = async tx => {
    if (tx.method==='judge') { waiting.resolve(); await release.promise; }
  };
  const underway = h.rotate();
  await waiting.promise;
  await assert.rejects(h.rotate(),/already active/);
  release.resolve();
  await underway;
  await assert.rejects(h.run(),/snapshot changed/);
  assert.equal(h.calls.filter(tx => tx.method==='judge').length,1);
});

test('a crash between linking and installing the next head cannot fork the next request',async () => {
  const h = pilot(claims('a'));
  const first = await h.rotate();
  const sent = h.calls.length;
  const save = (key,value) => {
    if (key===headKey) throw Error('head unavailable');
    h.options.save(key,value);
  };
  await assert.rejects(h.rotate(first.snapshot,claims('b'),{save}),/head unavailable/);
  assert.equal(h.options.load(headKey).state.snapshot,first.snapshot);
  await assert.rejects(h.rotate(first.snapshot,claims('c')),/Conflicting archived/);
  assert.equal(h.calls.length,sent);
  assert.ok((await h.rotate(first.snapshot,claims('b'))).drained);
  assert.deepEqual([...h.rows.keys()],['a','b']);
});

test('a late challenge uses the original snapshot index and both handoffs must finish before rollover',async () => {
  const input = [candidate('a'), candidate('b',{github_author_id:'a'.charCodeAt(0)}), candidate('c')];
  const h = pilot(input,{compatible:true,onProvisional:({claim}) => {
    if (claim.id==='c') throw Error('missed handoff');
  }});
  h.hooks.enrolled = () => true;
  assert.deepEqual(statuses(await h.rotate()),['provisional','held','pending']);
  const sent = h.calls.length;
  h.rows.get('c').record.status = 'challenged';
  assert.equal((await h.rotate()).drained,false);
  const events = [];
  const recovered = await h.rotate(null,input,{onReconcile:event => events.push(event)});
  assert.equal(recovered.drained,true);
  assert.deepEqual(events.map(e => [e.claim.id,e.index,e.record.status,e.registration.method]),
    [['c',2,'challenged','register_jury_pair']]);
  assert.equal(h.calls.length,sent);
});

test('a missing operation after a stream journal write is fenced even before the first signature',async () => {
  const h = pilot(claims('a'));
  const save = (key,value) => {
    if (key.endsWith(':cycle:register:0')) throw Error('intent unavailable');
    h.options.save(key,value);
  };
  await assert.rejects(h.rotate(null,claims('a'),{save}),/intent unavailable/);
  const {snapshot} = h.options.load(headKey).state;
  await assert.rejects(h.rotate(),/No existing call/);
  await assert.rejects(h.rotate(snapshot,claims('b')),/not drained/);
  assert.equal(h.calls.length,0);
});

test('input bounds and missing evidence never allow bypassing an earlier hold',async () => {
  const unknown = {id:'a'};
  const h = pilot([unknown,candidate('b')]);
  await assert.rejects(h.rotate(null,[]),/32/);
  await assert.rejects(h.rotate(null,Array(33).fill(unknown)),/32/);
  await assert.rejects(h.rotate(null,[unknown,unknown]),/Unique/);
  assert.equal(h.storage.size,0);
  const first = await h.rotate();
  assert.deepEqual(statuses(first),['held','held']);
  await assert.rejects(h.rotate(first.snapshot,claims('bc')),/held claims/);
  const second = await h.rotate(first.snapshot,[unknown,...claims('bc')]);
  assert.deepEqual(statuses(second),['held','held','held']);
  assert.equal(h.calls.length,0);
});
