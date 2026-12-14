import test from 'node:test';
import assert from 'node:assert/strict';
import {runContinuousCanary} from '../github/jury-coordinator.mjs';
import {juryResources} from '../github/jury-resources.mjs';
import {config,fixture as journal} from './jury-store-fixture.mjs';
import {fixture} from './jury-outbox-fixture.mjs';

// V6 decisions ordered by report updatedAt, C = credited, R = rejected.
// Only the outcome mix is historical. Claims, RPCs, PRs, deadlines and
// accounting are fixtures. The barriers below test ordering, never real TPS.
const workloads = [
  ['Verified Ethereum','CCRCRRRRCRRRCRCRRC'],
  ['Blueprints','CRRRCRRCCCRRCCRRR'],
];
const empty = {credited:0,rejected:0,expired:0};

async function replay(t,sequence,delayed) {
  const maxClaims=sequence.length, ids=[...'abcdefghijklmnopqrstuvwxyz'].slice(0,maxClaims);
  const f=fixture(ids), db=journal(), {options,claims,reports,hooks}=f;
  const cfg={...config,continuous:true,pool:null,maxClaims};
  const outcomes=new Map(ids.map((id,i)=>[id,sequence[i]==='C'?'credited':'rejected']));
  const credited=sequence.split('C').length-1, closed={credited,rejected:maxClaims-credited,expired:0};
  const slowVote=Promise.withResolvers(), slowImport=Promise.withResolvers(), slowSettlement=Promise.withResolvers();
  const imported=[], indexed=[], ready=ids.map(()=>Promise.withResolvers());
  const due=Date.now()+30_000;
  function cutover() {
    const records=[...f.rows.values()].map(item=>item.record);
    return {enabled:true,records:records.length,indexed_records:0,indexed_credits:0,
      credits:records.filter(r=>r.status==='credited').length,
      pending:records.filter(r=>!['credited','rejected'].includes(r.status)).length};
  }
  async function run() {
    const store=await db.open({pool:null,maxClaims,continuous:true});
    const clients=juryResources(options.clients,cfg.ledger);
    return runContinuousCanary({config:cfg,clients,store,current:async()=>assert.ok(db.hooks.locked),
      queue:{take:({ahead,limit})=>claims.slice(ahead.length,ahead.length+limit),stop(){}},
      view:(a,m,...args)=>m==='jury_cutover'?cutover():options.view(a,m,...args),
      arm:async({id,evidenceJSON},pin)=>{
        assert.ok(!reports.has(id));
        reports.set(id,{id,juryCanary:pin,evidenceJSON,transactions:{}});
      },
      checkEntry:async(entry,report,pin)=>{
        assert.equal(report.juryCanary,pin);
        assert.equal(report.evidenceJSON,entry.evidenceJSON);
      },
      readReport:options.readReport,finish:options.finish,verifyIndex:options.verifyIndex});
  }
  hooks.wait=tx=>{
    if (!delayed) return;
    if (tx.method==='judge' && tx.args[0]==='a') return slowVote.promise;
    if (tx.method==='accept_batch' && tx.args[0][0]==='b') return slowImport.promise;
  };
  hooks.after=tx=>{
    if (tx.method==='judge') {
      // Assign the observed verdict to the input ID before the final view.
      // Completion order is intentionally free to diverge from input order.
      const id=tx.args[0];
      f.rows.get(id).result.verdict.accept=outcomes.get(id)==='credited';
    }
    if (tx.method==='accept_batch') {
      const id=tx.args[0][0];
      assert.ok(!imported.includes(id));
      imported.push(id);
      ready[imported.length-1].resolve();
    }
  };
  hooks.finish=async({id})=>{
    if (!delayed) return;
    await slowSettlement.promise;
    if (id==='a' && Date.now()<due) return {id,status:'provisional',complete:false,due};
  };
  hooks.verifyIndex=report=>{
    assert.equal(report.status,outcomes.get(report.id));
    assert.ok(report.completedAt);
    assert.ok(!indexed.includes(report.id));
    indexed.push(report.id);
    return true;
  };

  const work=run();
  if (delayed) {
    // All but two claims must import even though the first vote, the second
    // import and the first settlement are independently stalled. Four shards
    // with two slots each must refill several times to reach this point.
    const until=n=>Promise.race([ready[n-1].promise,work.then(()=>assert.fail('premature drain'))]);
    await until(maxClaims-2);
    assert.deepEqual([...imported].sort(),ids.slice(2));
    assert.equal(f.rows.get('a').assignment.status,'assigned');
    assert.equal(f.rows.get('b').assignment.status,'assigned');
    assert.equal(f.finishes.length,1);
    slowVote.resolve();
    await until(maxClaims-1);
    assert.equal(imported.at(-1),'a');
    slowImport.resolve();
    await until(maxClaims);
    assert.equal(imported.at(-1),'b');
    assert.equal(indexed.length,0);
    slowSettlement.resolve();
  }
  const first=await work;
  assert.equal(first.unresolved,0);
  assert.equal(first.imported,maxClaims);
  assert.equal(first.pending,Number(delayed));
  assert.equal(first.counts.newDecisions,maxClaims-Number(delayed));
  assert.equal(indexed.length,first.counts.newDecisions);
  const broadcasts=f.calls.length;
  let decisions=first.counts.newDecisions;
  if (delayed) {
    assert.equal(first.due,due);
    assert.equal(first.completed.includes('a'),false);
    t.mock.timers.tick(30_001);
    const resumed=await run();
    assert.equal(resumed.counts.newDecisions,1);
    decisions+=resumed.counts.newDecisions;
    assert.deepEqual(resumed.counts.finishedThisRun,{...empty,credited:1});
    assert.equal(resumed.pending,0);
  }
  assert.deepEqual([...indexed].sort(),ids);
  assert.deepEqual(f.calls.filter(tx=>tx.method==='judge').map(tx=>tx.args[0]).sort(),ids);
  assert.deepEqual(f.imports().sort(),ids);
  assert.equal(f.calls.length,broadcasts);
  assert.equal(f.receipts.size,maxClaims);
  const writes=db.writes.length, attempts=f.finishes.length;
  const again=await run();
  assert.equal(again.unresolved,0);
  assert.equal(again.pending,0);
  assert.deepEqual(again.counts,{closed,finishedThisRun:empty,recoveredThisRun:empty,newDecisions:0});
  assert.equal(db.writes.length,writes);
  assert.equal(f.calls.length,broadcasts);
  assert.equal(f.finishes.length,attempts);
  assert.equal(indexed.length,maxClaims);

  let issued=0n;
  for (const [id,status] of outcomes) {
    const {record,impact}=reports.get(id);
    assert.equal(record.status,status);
    if (status==='credited') {
      assert.equal(impact.status,'settled');
      issued+=BigInt(record.credited_points)+BigInt(record.prior_art_paid)+BigInt(impact.paid_points);
    } else assert.equal(record.credited_points,'0');
  }
  assert.equal(issued,BigInt(credited)*325n);
  return {closed:again.counts.closed,issued,decisions};
}

for (const [track,sequence] of workloads) {
  test(track+' mixed decisions settle once with and without delayed peers on repeated runs',async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:1_900_000_000_000});
    const control=await replay(t,sequence,false);
    assert.deepEqual(await replay(t,sequence,true),control);
    assert.deepEqual(await replay(t,sequence,false),control);
    assert.deepEqual(await replay(t,sequence,true),control);
  });
}
