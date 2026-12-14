import test from 'node:test';
import assert from 'node:assert/strict';
import {runCanary} from '../github/jury-canary.mjs';
import {runJuryRotation} from '../github/jury-rotation.mjs';
import {config,entries,fixture} from './jury-store-fixture.mjs';

// Each dispatch gets a new store and the original remote branches and native
// history. Exercise the real rotation, journal, signer ordering and outbox.
// The terminal report writer simulates GitHub and ledger settlement only.
function canary(ids='abcd') {
  const f = fixture(), claims = entries(ids), reports = new Map(), hooks = {};
  const stats = {selected:0,armed:[],checked:[],settled:[]};
  const {h} = f;
  const settled = row => ['credited','rejected','expired'].includes(row.record.status);
  const state = () => ({enabled:hooks.enabled!==false,records:10,indexed_records:10,credits:5,indexed_credits:5,
    pending:[...h.rows.values()].filter(r=>!settled(r)).length});
  async function arm(entry,pin) {
    await hooks.arm?.(entry);
    assert.ok(!reports.has(entry.id));
    stats.armed.push(entry.id);
    reports.set(entry.id,{juryCanary:pin,evidenceJSON:entry.evidenceJSON});
  }
  async function checkEntry(entry,report,pin) {
    assert.equal(report.juryCanary,pin);
    assert.equal(report.evidenceJSON,entry.evidenceJSON);
    assert.ok(!h.rows.has(entry.id));
    await hooks.before?.(entry);
    stats.checked.push(entry.id);
  }
  async function finish(entry,pin,event) {
    const {id} = entry;
    const row=h.rows.get(id),report=reports.get(id);
    assert.equal(report.juryCanary,pin);
    assert.deepEqual(event.claim,entry);
    assert.equal(event.review.route.key,id);
    assert.equal(event.review.route.jury,row.assignment.jury);
    assert.ok(!settled(row),'an already settled claim must never be paid again');
    if (await hooks.defer?.(id,row)) return {id,status:row.record.status,due:1000};
    const status = row.result.verdict.accept ? 'credited' : 'rejected';
    row.record.status = status;
    Object.assign(report,{completedAt:'2026-12-14T10:00:00Z',status,record:{status},
      juryRegistration:event.registration,
      ...(row.record.round ? {juryOrigin:event.review} : {jurySettlement:{review:event.review}})});
    stats.settled.push(id);
    await hooks.afterFinish?.(entry,report);
    return {complete:true,id,status};
  }
  async function dispatch() {
    const store = await f.open();
    const view = (address,method,...args) => method==='jury_cutover'?state():
      method==='jury_enrolled'&&!h.rows.has(args[0])?false:h.options.view(address,method,...args);
    const rotate = options => runJuryRotation({...h.options,...options,...store,view,compatible:true,
      onProvisional: async event => {
        await hooks.beforeDelivery?.(event);
        await store.onProvisional(event);
      },
      onReconcile: async event => {
        await hooks.reconcile?.(event);
        await store.onReconcile(event);
      }});
    return runCanary({config,store,view,rotate,arm,checkEntry,finish,
      disarm:async(entry,pin)=>{
        assert.ok((await store.rotation()).retired);
        const report=reports.get(entry.id);
        if(!report?.juryCanary)return;
        assert.equal(report.juryCanary,pin);
        await hooks.disarm?.(entry);
        delete report.juryCanary;
      },
      select:async()=>{stats.selected++;return structuredClone(claims);},
      readReport:async entry=>structuredClone(reports.get(entry.id))});
  }
  return {...f,dispatch,stats,control:hooks,reports,state};
}

test('a completed four-jury canary reopens read-only without selection, signatures or repeat awards',async () => {
  const f = canary();
  f.h.hooks.reject='b';
  const first = await f.dispatch();
  assert.deepEqual(first.completed.sort(),[...'abcd']);
  assert.equal(f.reports.get('b').status,'rejected');
  assert.equal(f.h.calls.filter(t=>t.method==='judge').length,4);
  assert.deepEqual(f.stats.checked,[...'abcd']);
  assert.equal(f.state().pending,0);
  const sent=f.h.calls.length, writes=f.writes.length;
  f.control.enabled=false;
  assert.deepEqual(await f.dispatch(),{completed:[],deferred:[],count:4});
  assert.equal(f.h.calls.length,sent);
  assert.equal(f.writes.length,writes);
  assert.equal(f.stats.selected,1);
  assert.deepEqual(f.stats.armed,[...'abcd']);
  assert.deepEqual(f.stats.settled.sort(),[...'abcd']);
});

test('missing handoff and a subsequent challenge do not strand three other decisions',async () => {
  const f = canary();
  f.control.beforeDelivery = event => { if (event.claim.id==='a') throw Error('runner interrupted'); };
  await assert.rejects(f.dispatch(),/Unresolved jury/);
  assert.deepEqual(f.stats.settled.sort(),[...'bcd']);
  assert.equal(f.state().pending,1);
  const sent = f.h.calls.length;
  Object.assign(f.h.rows.get('a').record,{status:'challenged',round:1});
  const caught=[];
  f.control.reconcile=event=>caught.push(event.claim.id);
  f.control.defer=id=>id==='a';
  f.control.beforeDelivery=null;
  const second=await f.dispatch();
  assert.ok(caught.includes('a'));
  assert.deepEqual(second.deferred,[{id:'a',status:'challenged',due:1000}]);
  const pending=await (await f.open()).pending();
  assert.deepEqual(pending.map(t=>[t.event.claim.id,t.kind]),[['a','reconcile']]);
  assert.equal(f.h.calls.length,sent);
  f.control.defer=null;
  assert.deepEqual((await f.dispatch()).completed,['a']);
  assert.equal(f.h.calls.length,sent);
  assert.deepEqual(f.stats.settled,[...'bcda']);
  assert.equal(f.stats.selected,1);
});

test('a crash after the terminal report but before ack verifies that report instead of settling twice',async () => {
  const f = canary('ab');
  f.control.afterFinish = ({id}) => { if (id==='b') throw Error('ack lost'); };
  await assert.rejects(f.dispatch(),/ack lost/);
  assert.equal(f.state().pending,0);
  assert.equal((await (await f.open()).pending()).length,1);
  const sent=f.h.calls.length;
  const terminal = f.reports.get('b'), review=terminal.jurySettlement.review;
  terminal.jurySettlement.review={...review,judgeTx:'0x'+'b'.repeat(64)};
  await assert.rejects(f.dispatch(),/terminal jury report/);
  terminal.jurySettlement.review=review;
  assert.deepEqual((await f.dispatch()).completed,['b']);
  assert.deepEqual(f.stats.settled.sort(),['a','b']);
  assert.equal(f.h.calls.length,sent);
  assert.equal((await (await f.open()).pending()).length,0);
});

test('a lost jury broadcast response can recover from operator history while other slots settle',async () => {
  const f = canary();
  f.h.hooks.lost = t=>t.method==='judge' && t.args[0]==='b';
  await assert.rejects(f.dispatch(),/Unresolved jury/);
  assert.deepEqual(f.stats.settled.sort(),[...'acd']);
  assert.equal(f.state().pending,1);
  const count=()=>f.h.calls.filter(t=>t.method==='judge').length;
  assert.equal(count(),4);
  f.h.hooks.lost=null;
  assert.deepEqual((await f.dispatch()).completed,['b']);
  assert.equal(count(),4);
  assert.equal(f.stats.selected,1);
  assert.equal(f.state().pending,0);
});

test('a preparation restart uses the original batch and only arms missing reports',async () => {
  const f = canary('abc');
  f.control.arm=({id})=>{ if (id==='b') throw Error('interrupted during setup'); };
  await assert.rejects(f.dispatch(),/setup/);
  assert.equal(f.h.calls.length,0);
  assert.deepEqual(f.stats.armed,['a']);
  assert.equal((await (await f.open()).rotation()).snapshot,null);
  f.control.arm=null;
  assert.deepEqual((await f.dispatch()).completed.sort(),[...'abc']);
  assert.deepEqual(f.stats.armed,[...'abc']);
  assert.equal(f.stats.selected,1);
});

test('a failed live check before registration leaves a recoverable plan without any signing intent',async () => {
  const f = canary('ab');
  f.control.before=()=>{throw Error('temporary GitHub read failure');};
  await assert.rejects(f.dispatch(),/temporary GitHub/);
  assert.equal(f.h.calls.length,0);
  assert.equal(f.writes.filter(w=>w.doc.key.includes(':cycle:')).length,0);
  f.control.before=null;
  assert.deepEqual((await f.dispatch()).completed.sort(),['a','b']);
  assert.deepEqual(f.stats.checked,['a','b']);
  assert.equal(f.stats.selected,1);
});

test('a cold pause retires a never-sent snapshot before releasing claims, including after an interruption',async()=>{
  const f=canary('ab');
  f.control.before=()=>{throw Error('claim changed');};
  await assert.rejects(f.dispatch(),/claim changed/);
  f.control.enabled=false;
  f.control.disarm=entry=>{if(entry.id==='b')throw Error('lost connection');};
  await assert.rejects(f.dispatch(),/lost connection/);
  assert.ok(!f.reports.get('a').juryCanary&&f.reports.get('b').juryCanary);
  f.control.disarm=null;
  assert.equal((await f.dispatch()).retired,true);
  assert.equal(f.reports.get('b').juryCanary,undefined);
  f.control.enabled=true;
  await assert.rejects(f.dispatch(),/Pause jury intake/);
  assert.equal(f.h.calls.length,0);
  assert.equal(f.stats.selected,1);
});

test('a failure publishing the outbox index before acknowledgement resumes against the same votes',async () => {
  const f = canary('ab');
  f.hooks.before=doc=>{
    if (doc.key==='root' && doc.value.outbox.length) throw Error('outbox unavailable');
  };
  await assert.rejects(f.dispatch(),/outbox unavailable/);
  assert.equal(f.stats.settled.length,0);
  assert.deepEqual(await (await f.open()).pending(),[]);
  const votes = ()=>f.h.calls.filter(t=>t.method==='judge').length;
  assert.equal(votes(),2);
  f.hooks.before=null;
  assert.deepEqual((await f.dispatch()).completed.sort(),['a','b']);
  assert.equal(votes(),2);
});
