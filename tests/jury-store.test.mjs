import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {config,entries,fixture} from './jury-store-fixture.mjs';

const {ledger,pool,juries,verifier} = config;

test('restart resumes an uncertain vote from its existing journal and settles each handoff once',async () => {
  const f = fixture(), claims = entries('abcd');
  let store = await f.open();
  assert.equal(await store.rotation(),null);
  await store.prepare({claims});
  assert.deepEqual(await (await f.open()).rotation(),{claims,previous:null,snapshot:null,complete:false,report:null});
  f.h.hooks.lost = t => t.method==='judge' && t.args[0]==='a';
  const first = await f.run(store);
  assert.equal(first.drained,false);
  assert.equal((await store.pending()).length,3);
  const item = (await store.pending())[0];
  await store.ack(item.key);
  await store.ack(item.key);
  f.h.hooks.lost = null;
  store = await f.open();
  const second = await f.run(store);
  assert.ok(second.drained);
  assert.deepEqual(f.h.calls.filter(t => t.method==='judge').map(t => t.args[0]).sort(),[...'abcd']);
  assert.deepEqual((await store.pending()).map(x=>x.event.claim.id).sort(),[...'abcd'].filter(k=>k!==item.event.claim.id));
  const sent = f.h.calls.length;
  assert.deepEqual(await f.run(await f.open()),second);
  assert.equal(f.h.calls.length,sent);
  const copy = await store.rotation();
  copy.claims.length = 0;
  assert.deepEqual(await store.rotation(),{previous:null,claims,snapshot:first.snapshot,complete:true,report:second});
  const pending = await store.pending();
  const event = pending[0].event;
  assert.equal(event.registration.method,'register_jury_pair');
  assert.equal(event.review.route.key,event.claim.id);
  event.claim.id = 'spoofed';
  assert.notEqual((await store.pending())[0].event.claim.id,event.claim.id);
  await Promise.all(pending.map(x=>store.ack(x.key)));
  assert.deepEqual(await (await f.open()).pending(),[]);
});

test('restart after sealing a rotation recovers the exact next request and retains pending older events',async () => {
  const f = fixture(), store = await f.open();
  await store.prepare({claims:entries('ab')});
  const previous = (await f.run(store)).snapshot;
  const claims = entries('cd');
  await store.prepare({previous,claims});
  f.hooks.before = doc => { if (doc.key.endsWith(':plan')) throw Error('outage'); };
  await assert.rejects(f.run(store),/outage/);
  assert.ok(f.writes.some(w=>w.doc.key.endsWith(':closed')));
  f.hooks.before = null;
  const restored = await f.open();
  assert.deepEqual(await restored.rotation(),{claims,previous,snapshot:null,complete:false,report:null});
  await assert.rejects((await f.open()).prepare({previous,claims:entries('d')}),/changed/);
  assert.ok((await f.run(restored)).drained);
  assert.deepEqual((await restored.pending()).map(t=>t.event.claim.id).sort(),[...'abcd']);
  const old = (await restored.pending()).find(t=>t.event.claim.id==='a');
  await restored.ack(old.key);
  assert.equal((await (await f.open()).pending()).length,3);
});

test('a late challenge supersedes the pending handoff and a stale acknowledgement fails closed',async () => {
  const f = fixture(), store = await f.open();
  await store.prepare({claims:entries('ab')});
  const result = await f.run(store,{onProvisional: async event => {
    await store.onProvisional(event);
    if (event.claim.id==='b') throw Error('interrupted after enqueue');
  }});
  assert.equal(result.drained,false);
  const old = (await store.pending()).find(t=>t.event.claim.id==='b');
  f.h.rows.get('b').record.status = 'challenged';
  const reopened = await f.open();
  assert.ok((await f.run(reopened)).drained);
  const items = await reopened.pending();
  assert.equal(items.length,2);
  const changed = items.find(t=>t.event.claim.id==='b');
  assert.equal(changed.kind,'reconcile');
  assert.notEqual(changed.key,old.key);
  await assert.rejects((await f.open()).ack(old.key),/superseded/);
  await reopened.onProvisional(old.event);
  assert.deepEqual(await reopened.pending(),items);
  const wrong = structuredClone(changed.event);
  wrong.review.importTx = '0x'+digest('other');
  await assert.rejects(reopened.onReconcile(wrong),/Conflicting/);
});

test('lost write responses recover by exact blob readback, competing writers and missing blobs stop progress',async () => {
  const f = fixture(), store = await f.open(), competitor = await f.open();
  f.hooks.after = () => { throw Error('response lost'); };
  await store.prepare({claims:entries('a')});
  f.hooks.after = null;
  await assert.rejects(competitor.prepare({claims:entries('b')}),/another writer/);
  assert.ok((await f.run(store)).drained);
  const {file} = f.writes.find(w=>w.doc.key.startsWith('event:'));
  f.files.delete(file);
  await assert.rejects((await f.open()).pending(),/Missing or changed/);
  const head = f.writes.find(w=>w.doc.key==='root').file;
  f.blobs.get(f.files.get(head)).content='AAAA';
  await assert.rejects(f.open(),/Malformed evidence/);
});

test('pins, witness, ledger namespace, write base and lock are enforced before any unsafe writes',async () => {
  const f = fixture(), store = await f.open();
  for (const patch of [{chainId:1},{executor:verifier},{juries:[pool,juries[0]]},{repository:'other/track'},
    {ledger:ledger.toUpperCase()},{policy:'x'},{protocolSha:'HEAD'},{assertLock:undefined}])
    await assert.rejects(f.open(patch));
  await assert.rejects((await f.open()).load(pool+':stream:v1'),/Wrong ledger/);
  await assert.rejects((await f.open()).save(ledger+':cycle:judge:a',{}),/write base/);
  for (const claims of [entries('a','glk_'+'x'.repeat(20)),entries('a','github_pat_'+'y'.repeat(30)),
    entries('a','Bearer fake'),[{...entries('a')[0],client:{}}],entries('aa'),[]])
    await assert.rejects((await f.open()).prepare({claims}));
  assert.equal(f.writes.length,0);
  await store.prepare({claims:entries('b')});
  await assert.rejects(f.open({protocolSha:'e'.repeat(40)}),/deployment changed/);
  await assert.rejects(f.open({juries:[...juries].reverse()}),/deployment changed/);
  f.hooks.locked=false;
  await assert.rejects(f.run(store),/executor lock/);
  assert.equal(f.h.calls.length,0);
});

test('large plan takes the bounded immutable blob path without truncating witness bytes',async () => {
  const f = fixture(), store = await f.open();
  const claims = entries('abcdefghijklmnopqrst','p'.repeat(56000));
  await store.prepare({claims});
  assert.deepEqual((await (await f.open()).rotation()).claims,claims);
  assert.equal(f.hooks.blobReads,1);
});

test('a missing durable handoff cannot seal the rotation, even when a callback reports success',async () => {
  const f = fixture(), store = await f.open();
  await store.prepare({claims:entries('ab')});
  await assert.rejects(f.run(store,{onProvisional:async()=>{}}),/lacks durable settlement/);
  const sent=f.h.calls.length;
  const reopened = await f.open();
  assert.equal((await reopened.rotation()).complete,false);
  assert.ok((await f.run(reopened)).drained);
  assert.equal(f.h.calls.length,sent);
  assert.equal((await reopened.pending()).length,2);
});

test('a modified ordered registration cannot stand in for the journaled group',async () => {
  const f = fixture(), store = await f.open();
  await store.prepare({claims:entries('ab')});
  let deliveries=0;
  const result = await f.run(store,{onProvisional:event=>{
    if (++deliveries===2) event.registration.args[0].reverse();
    return store.onProvisional(event);
  }});
  assert.equal(result.drained,false);
  await assert.rejects(store.pending(),/lacks journaled receipts/);
  const reopened = await f.open();
  assert.ok((await f.run(reopened)).drained);
  assert.equal((await reopened.pending()).length,2);
  assert.equal(f.h.calls.filter(t=>t.method==='judge').length,2);
});
