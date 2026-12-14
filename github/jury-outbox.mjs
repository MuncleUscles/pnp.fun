// One bounded, append-only fast-jury run. The caller holds the executor lock
// and supplies the same CAS store and journaled writer as the admission loop.
// An item is a durable import *choice*, never evidence that a call succeeded.
import {isDeepStrictEqual as same} from 'node:util';
import {digest} from '../src/security.mjs';
import {normalize} from '../src/studio.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {shortReceipt} from './receipt-form.mjs';
import {fastWitnessKeys,verifyJuryTransaction} from './jury-authority.mjs';
import {checkedJuryResult,readSingleJury} from './jury-stream.mjs';
import {juryCandidate} from './parallel-jury.mjs';
import {requireOpenRecord} from './open-worker.mjs';
import {routedImpactCall} from './federation-worker.mjs';

const hash = h => typeof h==='string' && /^0x[0-9a-f]{64}$/i.test(h) && !/^0x0+$/.test(h);
const address = a => typeof a==='string' && /^0x[0-9a-f]{40}$/.test(a) && !/^0x0+$/.test(a);
const zero = n => n===0 || n==='0';
const terminal = ['credited','expired','rejected'];
const counters = () => ({credited:0,rejected:0,expired:0});
function check(ok,message) { if (!ok) throw Error(message); }

// Do not count a merge, an imported verdict, or a deferred impact as completed.
// The amounts are per claim. A wallet total can also include unrelated awards.
function checkAccounting(report,record,impact) {
  function points(n) {
    check(typeof n==='string' && /^(0|[1-9][0-9]{0,77})$/.test(n),'Invalid settled jury amount');
    return BigInt(n);
  }
  if (record.status!=='credited') {
    check(record.credited_points==='0' && !report.mergeCommit && (record.status==='expired' ||
      record.verdict?.accept===false && record.verdict.award==='0'),'Credit on unmerged jury claim');
    return;
  }
  const reserve = points(record.impact_reserve), initial = points(record.initial_paid);
  const returned = points(record.reserve_returned), budget = points(record.award_budget);
  check(impact && same(impact,report.impact) && record.merge_commit===report.mergeCommit &&
    record.credited_points===report.prCreditedPoints && record.award_budget===report.prAwardBudget &&
    record.verdict?.accept===true && points(record.verdict.award)+points(record.milestone_bonus??'0')===budget &&
    initial+reserve+points(record.prior_art_paid??'0')===budget &&
    initial+returned===points(record.credited_points) && points(impact.paid_points)+returned===reserve,
    'Inconsistent jury credit or reserve settlement');
  const dependencies=[...record.evidence.verified_dependencies,...record.evidence.verified_trunk_dependencies];
  const ids=dependencies.map(d=>d.id);
  check(Array.isArray(impact.eligible) && same(impact.eligible.map(d=>d.id),ids) &&
    Array.isArray(impact.allocations) && Array.isArray(impact.recipient_allocations) &&
    String(impact.band_points)===String(reserve/3n),'Inconsistent jury impact eligibility');
  const shares=new Map();
  let total=0n,bands=0;
  for(const a of impact.allocations){
    const band=Number(a.band);
    check(ids.includes(a.id) && !shares.has(a.id) && [0,1,2,3].includes(band) &&
      points(a.points)===BigInt(band)*(reserve/3n),'Invalid jury impact allocation');
    bands+=band;
    total+=points(a.points);
    shares.set(a.id,points(a.points));
  }
  for(const a of impact.recipient_allocations){
    check(shares.has(a.id),'Unknown jury impact recipient');
    shares.set(a.id,shares.get(a.id)-points(a.points));
  }
  check(bands<=3 && total===points(impact.paid_points) && [...shares.values()].every(n=>n===0n),
    'Unbalanced jury impact payments');
}

/**
 * resume() restores pending work without waiting for any receipt. enqueue()
 * returns after persisting a vote, waitForSlot() observes import progress only.
 * flush() joins current work and returns future wakeups to the caller. During
 * admission the same deadlines wake settlement independently of scheduler I/O.
 */
export function createJuryOutbox({ledger,juries,verifier,executor,client,getClaims,load,save,write,view,
  readReport,pinFor,finish,verifyIndex}) {
  check(Array.isArray(juries) && juries.length>=2 && juries.length<=4 &&
    [ledger,verifier,executor,...juries].every(address) && new Set([ledger,verifier,executor,...juries]).size===3+juries.length &&
    [getClaims,load,save,write,view,readReport,pinFor,finish,verifyIndex,client?.getChainId,client?.getTransaction]
      .every(f=>typeof f==='function'),
    'Expected pinned jury deployment, finalized reader, writer and durable outbox callbacks');
  juries = [...juries];
  const key = ledger+':outbox:v1', pin = {ledger,juries,verifier,executor};
  const imports = new Map(), deferred = new Map(), timers = new Map();
  const finishedThisRun = counters(), recoveredThisRun = counters();
  let items, claims = [], tail = Promise.resolve(), settlement = Promise.resolve(), fence, failure;
  const row = index => items.find(t=>t.index===index);
  // Serialize only outbox changes. A lost write response fences this run,
  // since its next replacement would otherwise be based on stale state.
  function exclusive(fn) {
    const next = tail.then(() => {
      if (fence) throw fence;
      return fn();
    });
    tail = next.catch(()=>{});
    return next;
  }
  async function persist(next) {
    try { await save(key,structuredClone({pin,items:next})); }
    catch (error) { fence=error; throw error; }
    items = next;
  }
  const update = (index,fields) => exclusive(() => persist(items.map(t=>t.index===index ? {...t,...fields} : t)));
  async function refresh() {
    const list = structuredClone(await getClaims());
    check(Array.isArray(list) && list.length<=32 && same(list.slice(0,claims.length),claims) &&
      new Set(list.map(c=>c.id)).size===list.length,'Changed jury admission prefix');
    claims = list;
  }
  // Store ordered indices rather than repeating up to four 64 KiB witnesses
  // on every outbox update. The seal binds the full original bytes.
  function describe(input) {
    const {index,claim,registration,route,judgeTx} = input;
    check(Number.isSafeInteger(index) && index>=0 && same(claim,claims[index]) &&
      same(input,{index,claim,registration,route,judgeTx}),'Unexpected jury vote or claim index');
    const {binding} = juryCandidate(claim,ledger,null);
    const values = registration.args[0];
    const ids = fastWitnessKeys(values,claim,ledger,juries);
    const indices = ids.map(id=>claims.findIndex(c=>c.id===id));
    check(hash(registration.hash) && hash(judgeTx) && judgeTx!==registration.hash &&
      same(registration,{hash:registration.hash,method:'register_and_assign',args:[values]}) &&
      indices.every((n,i)=>claims[n]?.evidenceJSON===values[i] && (!i || n>indices[i-1])) &&
      juries.includes(route.jury) && /^[a-f0-9]{64}$/.test(route.context) &&
      same(route,{...binding,jury:route.jury,context:route.context,round:0}),'Wrong jury vote registration or route');
    return {index,id:claim.id,indices,registrationTx:registration.hash,route,judgeTx,seal:digest(input)};
  }
  function restore(t) {
    const {index,indices,registrationTx,route,judgeTx} = t;
    const registration = {method:'register_and_assign',args:[indices.map(i=>claims[i].evidenceJSON)],hash:registrationTx};
    return {index,claim:claims[index],registration,route,judgeTx};
  }

  // Check both the local operation journal and the full independent receipt.
  // A short receipt alone cannot establish calldata or validator agreement.
  async function recorded({stage,address,sender,method,args,ids,hash:tx,receipt}) {
    const vote = method==='judge';
    const journal = await load(ledger+':cycle:'+(vote?'judge:'+ids[0]:stage));
    const op = journal?.transactions?.operation;
    check(hash(tx) && same(journal?.identity,{ledger,pool:null,juries,stage,ids,sender,address,method,
      argsDigest:digest(args),compatible:true}) && op?.hash===tx && op.receipt && !op.failedReceipt,
      'Missing or changed finalized jury operation');
    const reader = Array.isArray(receipt?.data?.calldata?.raw) ? {getTransaction:async()=>receipt} : client;
    const full = await verifyJuryTransaction(reader,sender,tx,address,method,args);
    check(same(shortReceipt(normalize(full)),op.receipt),'Changed finalized jury receipt');
  }
  async function snapshot({claim,route}) {
    const job = {claim,...juryCandidate(claim,ledger,null)};
    const {current,r} = await readSingleJury({ledger,juries,view},job);
    check(same(current.route,route),'Changed jury assignment before settlement');
    return {status:current.status,record:r};
  }
  async function verifyVote(t,input) {
    const {index,claim,registration,route,judgeTx} = input;
    check(await client.getChainId()===61999,'Wrong jury chain');
    await Promise.all([
      recorded({...registration,stage:'register:'+t.indices[0],address:ledger,sender:verifier,ids:t.indices.map(i=>claims[i].id)}),
      recorded({stage:'judge:'+index+':'+t.id,address:route.jury,sender:executor,hash:judgeTx,
        method:'judge',args:[t.id,claim.evidenceJSON],ids:[t.id]}),
    ]);
    return checkedJuryResult(t,await view(route.jury,'result',t.id));
  }

  // A singleton import has one immutable stage and never waits for a peer.
  // A restart may recover that exact stage. Only juryWriter can prove that
  // a durable choice was interrupted before the first signing intent.
  async function deliver(t,replay) {
    const input = restore(t), {claim,registration,route,judgeTx,index} = input;
    const importCall = {method:'accept_batch',args:[[t.id],[claim.evidenceJSON]]};
    const request = {stage:'advance:'+index,address:ledger,ids:[t.id],...importCall};
    const verdict = await verifyVote(t,input);
    let {importTx} = t, receipt;
    if (!importTx) {
      const current = await snapshot(input);
      const unsent = s => s.status==='assigned' && s.record.status==='submitted' && zero(s.record.round) &&
        zero(s.record.adjudication_started_round) && [-1,'-1'].includes(s.record.adjudication_finished_round);
      check(unsent(current) || replay && current.status==='consumed','Claim advanced before jury import');
      async function reviewed() {
        check((await view(ledger,'get_upgrade_state'))?.current_code_hash===CONTINUOUS_JURY_LEDGER_HASH,
          'Unexpected continuous jury code before import');
      }
      if (!replay) await reviewed();
      if (fence) throw fence;
      const result = await write({...structuredClone(request),recoverOnly:replay,
        ...(replay && {verifyUnsent:async()=>{
          check(same(verdict,await verifyVote(t,input)) && unsent(await snapshot(input)),
            'Changed finalized jury vote before unsigned import recovery');
          await reviewed();
          if (fence) throw fence;
        }})});
      importTx = result.hash;
      receipt = result.receipt;
    }
    await recorded({...request,hash:importTx,receipt,sender:executor});
    const {status,record} = await snapshot(input);
    check(status==='consumed' && ['provisional','challenged','approved',...terminal].includes(record.status) &&
      (zero(record.round) ? zero(record.adjudication_finished_round) && record.verdict?.accept===verdict.accept &&
        ['novelty','significance','reusability'].every(k=>String(record.verdict[k])===String(verdict[k])) :
        [1,'1',2,'2'].includes(record.round)),'Missing or changed finalized jury import');
    if (!t.importTx) await update(index,{importTx});
    const event = {claim,registration,record,jury:route.jury,index:t.indices.indexOf(index),
      review:{route,judgeTx,importTx,importCall}};
    schedule(index,event);
  }

  async function settle(index,event) {
    if (fence) throw fence;
    const entry = event.claim, pin = pinFor(entry);
    let report = await readReport(entry);
    const bound = r => r?.id===entry.id && r.juryCanary===pin && r.evidenceJSON===entry.evidenceJSON && !r.recordAcceptedOnly;
    check(bound(report),'Missing original jury evidence');
    const recovered = Boolean(report.completedAt);
    if (!recovered) {
      const started = Date.now();
      const result = await finish(structuredClone(entry),pin,structuredClone(event));
      check(result?.id===entry.id,'Wrong jury settlement result');
      if (result.complete!==true) {
        check(Number.isSafeInteger(result.due) && result.due>started,'Missing deferred jury deadline');
        deferred.set(index,{event,result:structuredClone(result)});
        const timer = setTimeout(()=>wake(index),Math.min(2**31-1,Math.max(1,result.due-Date.now())));
        timer.unref?.();
        timers.set(index,timer);
        return;
      }
      report = await readReport(entry);
    }
    const {status,record} = await snapshot({claim:entry,route:event.review.route});
    const round = Number(record.round), id = entry.id;
    const credited = record.status==='credited', expired = record.status==='expired';
    check(status==='consumed' && bound(report) && report.completedAt && terminal.includes(record.status) &&
      [0,1,2].includes(round) && Number(record.adjudication_finished_round)===round &&
      Number(record.adjudication_started_round)===round && report.status===record.status && same(report.record,record) &&
      same(report.juryRegistration,event.registration) && (!round || same(report.juryOrigin,event.review)) &&
      (expired ? same(report.juryExpiry?.pin?.review,event.review) && report.juryExpiry.reason===record.expiration_reason :
        round || same(report.jurySettlement?.review,event.review)),
      'Missing durable terminal jury report');
    async function verifyStage(stage,method,args) {
      const op = report.transactions?.[stage];
      check(hash(op?.hash) && op.receipt?.hash===op.hash && !op.failedReceipt,'Missing terminal jury receipt');
      const receipt = await verifyJuryTransaction(client,executor,op.hash,ledger,method,args);
      check(same(shortReceipt(normalize(receipt)),shortReceipt(op.receipt)),'Changed terminal jury receipt');
    }
    // On replay a completed report can skip finish(). The original vote
    // still cannot stand in for the independent review of a later round.
    if (round) await verifyStage('adjudicate-r'+round,'adjudicate',[id,round,entry.evidenceJSON]);
    if (credited) await verifyStage('merge','confirm_merge',[id,entry.claim.head,report.mergeCommit]);
    else if (!expired) await verifyStage('finalize-r'+round,'finalize',[id,round]);
    else if (round) await verifyStage('expire','release_jury_unmerged',[id,round,record.expiration_reason]);
    else await verifyStage('expire','release_unmerged',[id,record.expiration_reason]);
    const impact = credited ? await view(ledger,'get_impact',entry.id) : undefined;
    requireOpenRecord(record,entry.evidenceJSON,{protocolVersion:6,settledImpact:impact});
    checkAccounting(report,record,impact);
    if (credited && impact.eligible.length) {
      // Replaying a completed report skips finish(). Verify the original
      // independent judgment and the exact payment, including route changes.
      const call=routedImpactCall(id,impact), round=Number(impact.round);
      await verifyStage('impact-r'+round,'review_impact',[id,round,entry.evidenceJSON]);
      if(call.method==='settle_impact' && report.transactions[call.stage]?.failedReceipt){
        const route=impact.route_commitments_hash;
        check(typeof route==='string' && /^[a-f0-9]{64}$/.test(route),'Missing settlement route');
        await verifyStage(call.stage+'-route0-'+route,'settle_impact_routed',[id,round,0,route]);
      }else await verifyStage(call.stage,call.method,call.args);
    }
    // The report PUT may have succeeded just before the index PUT failed.
    // Reconcile that gap even on a restart that skips an already durable merge.
    check(await verifyIndex(structuredClone(report))===true,'Unconfirmed terminal jury index');
    // Keep the terminal time in the durable acknowledgment. A sibling may
    // still fail and prevent the coordinator from returning its summary.
    check(typeof report.completedAt==='string' && Number.isFinite(Date.parse(report.completedAt)),
      'Invalid terminal jury time');
    await update(index,{done:record.status,completedAt:report.completedAt});
    const counts = recovered ? recoveredThisRun : finishedThisRun;
    counts[record.status]++;
  }
  // Only settlement is serialized. A slow canonical merge, appeal or reserve
  // cannot block another finalized import or the next admission.
  function schedule(index,event) {
    settlement = settlement.then(()=>settle(index,event)).catch(error=>{failure??=error;});
  }
  function wake(index) {
    const pending = deferred.get(index);
    if (!pending) return;
    clearTimeout(timers.get(index));
    timers.delete(index);
    deferred.delete(index);
    schedule(index,pending.event);
  }
  function start(t,replay) {
    const task = deliver(t,replay).then(()=>true,error=>{ failure??=error; return false; })
      .finally(()=>imports.delete(t.index));
    imports.set(t.index,task);
  }
  async function resume() {
    await exclusive(async()=>{
      check(!items,'Jury outbox already started');
      await refresh();
      const saved = structuredClone(await load(key) ?? {pin,items:[]});
      check(same(saved,{pin,items:saved.items}) && Array.isArray(saved.items) && saved.items.length<=claims.length &&
        new Set(saved.items.map(t=>t.index)).size===saved.items.length,'Damaged jury outbox');
      for (const t of saved.items) {
        check((t.importTx===null || hash(t.importTx)) && (t.done===null || t.importTx && terminal.includes(t.done)) &&
          (!t.done || typeof t.completedAt==='string' && Number.isFinite(Date.parse(t.completedAt))) &&
          same(t,{...describe(restore(t)),importTx:t.importTx,done:t.done,...(t.done?{completedAt:t.completedAt}:{})}),
          'Changed jury outbox handoff');
      }
      items = saved.items;
      for (const t of items) if (!t.done) start(t,true);
    });
  }
  function enqueue(value) {
    const input = structuredClone(value);
    return exclusive(async()=>{
      check(items,'Resume the jury outbox before admission');
      await refresh();
      const vote = describe(input), prior = row(vote.index);
      if (prior) {
        check(prior.seal===vote.seal,'Conflicting jury outbox vote');
        return;
      }
      const item = {...vote,importTx:null,done:null};
      await persist([...items,item]);
      start(item,false);
    });
  }
  async function waitForSlot() {
    while (imports.size) if (await Promise.race(imports.values())) return true;
    return false;
  }
  async function flush() {
    check(items,'Resume the jury outbox before flushing');
    for (;;) {
      await tail;
      await Promise.all([...imports.values()]);
      for (const [index,{result}] of deferred) if (result.due<=Date.now()) wake(index);
      const busy = settlement;
      await busy;
      if (!imports.size && busy===settlement && ![...deferred.values()].some(t=>t.result.due<=Date.now())) break;
    }
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    if (fence || failure) throw fence ?? failure;
    const completed = items.filter(t=>t.done).map(t=>t.id);
    // All flushes in a single invocation report totals since resume(). A
    // replayed acknowledgement or a stale-PR release is not a new decision.
    const closed = counters();
    for (const item of items) if (item.done) closed[item.done]++;
    const counts = {closed,finishedThisRun:{...finishedThisRun},recoveredThisRun:{...recoveredThisRun},
      newDecisions:finishedThisRun.credited+finishedThisRun.rejected};
    const future = [...deferred.values()].map(t=>structuredClone(t.result));
    return {completed,counts,deferred:future,pending:items.length-completed.length,
      due:future.length ? Math.min(...future.map(t=>t.due)) : null,imported:items.filter(t=>t.importTx).length};
  }
  return {resume,enqueue,waitForSlot,flush};
}
