import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {settleJuryDecision} from '../github/jury-settlement.mjs';
import {finishJuryClaim} from '../github/jury-finish.mjs';
import {CONTINUOUS_JURY_LEDGER_HASH,FAST_JURY_LEDGER_HASH,JURY_LEDGER_HASH} from '../src/open-research.mjs';

const [ledger,pool,sender,jury,peer,wallet] = [...'a23456'].map(n => '0x'+n.repeat(40));
const juries = [jury,peer], chainId = 61999, id = 'proof-a', policy = digest('fixture');
const head = 'a'.repeat(40), base = 'b'.repeat(40), merge = 'c'.repeat(40), tree = 'd'.repeat(40);
const judgeTx = '0x'+digest('judge'), importTx = '0x'+digest('import'), mergeTx = '0x'+digest('merge');
const appId = 321, verifierAppId = 654, pr = 23, repository = 'fixture/formal', branch = 'research';
const evidenceName = 'open-mathematics/evidence', finalName = 'open-mathematics/finalized';
const deadline = 1_777_000_000;
function receipt(hash,address,{method,args}) {
  return {hash,to_address:address,from_address:sender,status:7,statusName:'FINALIZED',result:6,
    resultName:'MAJORITY_AGREE',leader_only:false,consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
      validators:hash===judgeTx?[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]:[]},
    data:{calldata:{raw:abi.calldata.encode({method,args})}}};
}

// Real V6 driver, independent jury proof, branch/check verifier and impact
// reconciler. Only the operator's durable callbacks and service I/O are fake.
function fixture(accept=true,repository='fixture/formal') {
  const identity = {policy,problem:'verified-ethereum',repository,branch};
  const fields = {...identity,pr,contract:ledger,wallet,head,base,submission_hash:digest('submission'),protocol_commit:tree};
  const claim = {...fields,chainId,version:4,submission_path:'research/submissions/proof-a.json'};
  const header = {...fields,id,worker_commit:tree,claim_digest:digest(claim),github_author_id:22,
    statement_hash:digest('statement'),bundle_hash:digest('bundle'),artifact_hash:digest('artifact'),
    proposition_hash:digest('prop'),kind:'lemma',evidence_kind:'formal',artifact_path:'research/artifacts/proof-a.json',
    dependencies:[],verified_dependencies:[],verification:'verified'};
  const evidenceJSON = JSON.stringify({...header,proof:'fixture',provenance:{mode:'extension',sources:[]}});
  const binding = {ledger,pool,key:id,digest:digest(evidenceJSON)};
  const route = {...binding,jury,context:digest('original context'),round:0};
  const verdict = {accept,novelty:accept?1:0,significance:1,reusability:2,evidence_refs:[id]};
  const reason = 'A simulated, independently verified contribution.';
  const views = {
    get_config:{...identity,version:6,executor:sender},jury_config:{pool,juries},jury_enrolled:true,
    members:[ledger],get_executor:sender,binding:{ledger,executor:sender},
    reservation:{...binding,statement_hash:header.statement_hash,bundle_hash:header.bundle_hash,artifact_hash:header.artifact_hash},
    jury_assignment:{...route,status:'consumed'},result:{...route,verdict:{...verdict,reason}},
    get:{digest:binding.digest,evidence_digest:binding.digest,round:'0',adjudication_started_round:0,
      adjudication_finished_round:0,challenges:[],challenge_reviews:[],status:'provisional',deadline,credited_points:'0',
      evidence:{...header,verified_trunk_dependencies:[],provenance:{mode:'extension',references:[]}},
      verdict:{...verdict,award:accept?'225':'0',reason_hash:digest(reason),reason_excerpt:reason}},
    get_impact:{downstream:id,source_digest:binding.digest,status:'settled',budget:45,returned_points:'45',eligible:[],round:0},
  };
  const importCall = {method:'accept_pair',args:[[id,'peer'],[evidenceJSON,'{"id":"peer"}']]};
  const event = {claim:{id,claim,evidenceJSON},review:{route,judgeTx,importTx,importCall},
    record:{status:'approved',verdict:{accept:true}}}; // Deliberately non-authoritative.
  const receipts = new Map([
    [judgeTx,receipt(judgeTx,jury,{method:'judge',args:[id,evidenceJSON]})],
    [importTx,receipt(importTx,ledger,importCall)],
    [mergeTx,receipt(mergeTx,ledger,{method:'confirm_merge',args:[id,head,merge]})],
  ]);
  const calls = {reads:[],merged:0,published:0,tx:[],saved:[],waited:0};
  const client = {
    getChainId:async () => chainId,
    getTransaction:async ({hash}) => { calls.reads.push(hash); return structuredClone(receipts.get(hash)); },
    async readContract({functionName,transactionHashVariant,address}) {
      assert.equal(transactionHashVariant,'latest-final');
      assert.equal(address,['members','get_executor','reservation'].includes(functionName)?pool:
        ['binding','result'].includes(functionName)?jury:ledger);
      if (functionName==='jury_settlement') return structuredClone(Object.fromEntries(
        ['get','get_config','jury_assignment','jury_config','jury_enrolled'].map(k => [k,views[k]])));
      assert.ok(Object.hasOwn(views,functionName));
      return structuredClone(views[functionName]);
    },
  };
  const evidence = {id:10,name:evidenceName,head_sha:head,app:{id:verifierAppId},external_id:digest('attestation'),
    status:'completed',conclusion:'success'};
  const finalized = {...evidence,id:11,name:finalName,app:{id:appId},external_id:judgeTx};
  const report = {id,repository,chainId,contract:'0xAa'+ledger.slice(4),head,base,pr,evidenceJSON,claim:{claim},transactions:{},
    evidenceCheck:{id:evidence.id,head,conclusion:'success',externalId:evidence.external_id}};
  const protection = {enforce_admins:{enabled:true},required_status_checks:{strict:true,checks:[
    {context:evidenceName,app_id:verifierAppId},{context:finalName,app_id:appId}]}};
  const github = {
    repository,async pr() { return {state:'open',head:{sha:head},base:{ref:branch,sha:base},mergeable:true,
      mergeable_state:'clean',merged:calls.merged>0,merge_commit_sha:calls.merged?merge:null}; },
    branchHead:async () => base,protection:async () => structuredClone(protection),
    checks:async (_,name) => [structuredClone(name===evidenceName?evidence:finalized)],
    async merge(number,sha) {
      assert.equal(number,pr);
      assert.equal(sha,head);
      assert.equal(calls.saved.at(-1).mergeIntent.head,head);
      calls.merged++;
      return {sha:merge,merged:true};
    },
    commit:async sha => ({sha,tree:{sha:tree},parents:sha===head?[{sha:base}]:[{sha:base},{sha:head}]}),
    canonicalMerge:async () => true,
  };
  function credit() {
    Object.assign(views.get,{status:'credited',merge_commit:merge,credited_points:'225',award_budget:'225',
      initial_paid:'180',impact_reserve:'45',reserve_returned:'45',reserve_settled:true});
  }
  const options = {event,ledger,pool,sender,policy,juries,chainId,appId,verifierAppId,report,github,client,
    save:async () => { calls.saved.push(structuredClone(report)); },
    expireIfStale:async () => false,waitWindow:async () => { calls.waited++; },wait:async () => {},
    async publishFinalCheck(decision) {
      assert.equal(decision.receiptHash,judgeTx);
      assert.equal(decision.importTx,importTx);
      assert.equal(decision.status,'approved');
      assert.equal(decision.reason,reason);
      calls.published++;
      return structuredClone(finalized);
    },
    async tx(stage,method,args,recoverOnly) {
      calls.tx.push({stage,method,args,recoverOnly});
      if (method==='finalize') {
        assert.equal(accept,false);
        assert.deepEqual(args,[id,0]);
        views.get.status = 'rejected';
        return;
      }
      assert.equal(stage,'merge');
      assert.equal(method,'confirm_merge');
      assert.deepEqual(args,[id,head,merge]);
      assert.equal(calls.saved.at(-1).mergeCommit,merge);
      assert.deepEqual(calls.saved.at(-1).juryConfirmation,args);
      report.transactions.merge = {hash:mergeTx,receipt:receipts.get(mergeTx)};
      credit();
      return mergeTx;
    },
  };
  const run = (extra={}) => settleJuryDecision({...options,...extra});
  return {options,run,calls,event,client,views,receipts,report,github,evidence,finalized,protection,credit};
}

test('rechecks both receipts and canonical GitHub merge before settling exactly one credit and impact',async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.record.status,'credited');
  assert.equal(result.deferred,false);
  assert.equal(f.report.impact.status,'settled');
  assert.equal(f.report.jurySettlement.review.importTx,importTx);
  assert.equal(f.report.finalizedCheck.receiptHash,judgeTx);
  assert.equal(f.calls.tx[0].recoverOnly,false);
  const start = f.calls.reads.length;
  assert.equal((await f.run()).record.merge_commit,merge);
  assert.equal(f.calls.merged,1);
  assert.equal(f.calls.tx.length,1);
  for (const hash of [judgeTx,importTx,mergeTx]) assert.ok(f.calls.reads.slice(start).includes(hash));
});

test('missing, negative, disputed or stale votes never reach the publisher or merge callback',async () => {
  for (const change of [
    f => f.receipts.delete(judgeTx),f => f.receipts.delete(importTx),
    f => f.receipts.get(judgeTx).consensus_data.validators=[],
    f => f.receipts.get(importTx).statusName='ACCEPTED',
    f => f.event.review.importCall.args[1].reverse(),
    f => f.views.get.round=1,f => f.views.get.status='challenged',f => f.views.get.challenges.push({}),
    f => f.views.jury_enrolled=false,f => f.views.result={},
    f => f.report.evidenceJSON+=' ',f => f.report.transactions['adjudicate-r0']={},
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.run(),undefined,String(change));
    assert.deepEqual([f.calls.published,f.calls.merged,f.calls.tx.length],[0,0,0]);
  }
  const rejected = fixture(false);
  assert.equal((await rejected.run()).rejected,true);
  assert.deepEqual(rejected.calls.tx.map(t => t.method),['finalize']);
  assert.equal(rejected.calls.merged,0);
  assert.equal(rejected.calls.published,0);
});

test('a finalized rejection with a lost response must recover the exact transaction before closing',async () => {
  const f = fixture(false);
  await assert.rejects(f.run({tx: async (...args) => {
    await f.options.tx(...args);
    throw Error('lost rejection');
  }}),/lost rejection/);
  assert.notEqual(f.report.status,'rejected');
  await assert.rejects(f.run({tx: async (...args) => {
    assert.deepEqual(args,['finalize-r0','finalize',[id,0],true]);
    throw Error('receipt unavailable');
  }}),/receipt unavailable/);
  assert.notEqual(f.report.status,'rejected');
  assert.equal((await f.run()).rejected,true);
  assert.deepEqual(f.calls.tx.map(t => t.recoverOnly),[false,true]);
  assert.equal(f.calls.merged,0);
});

test('preserves the full window, defers without sleeping, and never starts a serial appeal',async t => {
  t.mock.timers.enable({apis:['Date'],now:deadline*1000-30000});
  const f = fixture();
  assert.equal((await f.run()).windowDeferred,true);
  assert.equal(f.calls.waited,0);
  await assert.rejects(f.run({deferWindow:false}),/window/);
  t.mock.timers.tick(31000);
  await assert.rejects(f.run(),/window/);
  t.mock.timers.tick(1000);
  await assert.rejects(f.run({waitWindow:async () => {
    Object.assign(f.views.get,{round:1,status:'challenged'});
  }}),/round-zero/);
  assert.deepEqual([f.calls.published,f.calls.merged,f.calls.tx.length],[0,0,0]);
});

test('requires current app-bound evidence, protected branch, matching head, and original publisher',async () => {
  for (const change of [
    f => f.evidence.app.id++,f => f.evidence.external_id=digest('other'),
    f => f.evidence.conclusion='failure',f => f.finalized.app.id++,
    f => f.finalized.external_id=importTx,f => f.github.branchHead=async () => tree,
    f => f.protection.enforce_admins.enabled=false,
    f => f.github.pr=async () => ({merged:false,head:{sha:tree},base:{ref:branch,sha:base}}),
    f => f.options.expireIfStale=async () => true,
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.run(),undefined,String(change));
    assert.equal(f.calls.merged,0);
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('a change during intent persistence or canonical readback blocks the next write',async () => {
  for (const before of [true,false]) {
    const f = fixture();
    const save = async () => {
      await f.options.save();
      if (before?f.report.mergeIntent:f.report.mergeCommit) f.views.get.round=1;
    };
    await assert.rejects(f.run({save}),/round-zero/);
    assert.equal(f.calls.merged,before?0:1);
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('credit recovery requires our durable intent, conserved canonical merge and both jury receipts',async () => {
  const external = fixture();
  external.calls.merged = 1;
  await assert.rejects(external.run(),/merged before/);
  assert.deepEqual(external.calls.tx,[]);
  const f = fixture();
  f.github.canonicalMerge = async () => false;
  await assert.rejects(f.run(),/canonical/);
  assert.equal(f.calls.merged,1);
  assert.deepEqual(f.calls.tx,[]);
  f.github.canonicalMerge = async () => true;
  f.receipts.get(importTx).statusName = 'ACCEPTED';
  await assert.rejects(f.run(),/consensus/);
  f.receipts.get(importTx).statusName = 'FINALIZED';
  assert.equal((await f.run()).record.status,'credited');
  assert.equal(f.calls.merged,1);
  assert.equal(f.calls.tx.length,1);
});

async function interruptConfirmationPlan() {
  const f = fixture();
  await assert.rejects(f.run({save:async () => {
    await f.options.save();
    if (f.report.juryConfirmation) throw Error('interrupted after confirmation plan');
  }}),/interrupted after confirmation plan/);
  assert.deepEqual(f.report.juryConfirmation,[id,head,merge]);
  assert.equal(Object.hasOwn(f.report.transactions,'merge'),false);
  assert.equal(f.calls.merged,1);
  assert.deepEqual(f.calls.tx,[]);
  return f;
}

test('an unsent confirmation can credit the exact canonical merge once after restart',async () => {
  const f = await interruptConfirmationPlan();
  assert.equal((await f.run()).record.status,'credited');
  assert.equal((await f.run()).record.status,'credited');
  assert.equal(f.calls.merged,1);
  assert.deepEqual(f.calls.tx,[{stage:'merge',method:'confirm_merge',args:[id,head,merge],recoverOnly:false}]);
});

test('a restarted confirmation rechecks canonical ownership, receipts and the saved plan',async () => {
  for (const change of [
    f => f.github.canonicalMerge=async () => false,f => f.evidence.conclusion='failure',
    f => f.views.jury_enrolled=false,f => f.views.get.challenges.push({}),
    f => f.receipts.delete(judgeTx),f => f.receipts.delete(importTx),
    f => f.report.juryConfirmation[2]=tree,f => f.report.mergeIntent.head=tree,
  ]) {
    const f = await interruptConfirmationPlan();
    change(f);
    await assert.rejects(f.run(),undefined,String(change));
    assert.deepEqual(f.calls.tx,[]);
    assert.equal(f.calls.merged,1);
  }
});

test('a confirmation intent, hash or native credit is always recovery-only',async () => {
  for (const stage of [{intent:{nonce:8}},{hash:mergeTx},undefined]) {
    const f = await interruptConfirmationPlan();
    if (stage) f.report.transactions.merge=structuredClone(stage);
    else f.credit();
    const calls=[];
    await assert.rejects(f.run({tx:async (...args) => {
      calls.push(args);
      throw Error('recovery unavailable');
    }}),/recovery unavailable/);
    assert.deepEqual(calls,[['merge','confirm_merge',[id,head,merge],true]]);
    assert.deepEqual(f.report.transactions.merge,stage);
    assert.equal(f.calls.merged,1);
  }
});

test('lost and pending confirmations resume recovery-only with no new signing attempt',async () => {
  for (const pending of [true,false]) {
    const f = fixture();
    const tx = async (...args) => {
      const result = await f.options.tx(...args);
      delete f.report.transactions.merge.receipt;
      if (pending) return {creditPending:true};
      assert.equal(result,mergeTx);
      throw Error('ack lost');
    };
    if (pending) assert.equal((await f.run({tx})).creditPending,true);
    else await assert.rejects(f.run({tx}),/ack lost/);
    assert.notEqual(f.report.status,'credited');
    assert.equal((await f.run()).record.status,'credited');
    assert.deepEqual(f.calls.tx.map(t => t.recoverOnly),[false,true]);
    assert.equal(f.calls.merged,1);
  }
});

test('a returned confirmation hash cannot stand in for native credit or impact settlement',async () => {
  for (const change of [
    f => f.receipts.get(mergeTx).from_address=wallet,
    f => f.receipts.get(mergeTx).statusName='ACCEPTED',
    f => f.credit=undefined,
    f => f.views.get_impact.source_digest=digest('other'),
    f => f.views.get_impact.returned_points='1',
  ]) {
    const f = fixture();
    change(f);
    if (!f.credit) f.options.tx=async () => {
      f.report.transactions.merge = {hash:mergeTx};
      return mergeTx;
    };
    await assert.rejects(f.run(),/sender|consensus|Unconfirmed|settlement/);
    assert.equal(f.report.completedAt,undefined);
  }
});

test('the per-ledger lock stays held through confirmation and impact reconciliation', async () => {
  const f = fixture();
  const gate = Promise.withResolvers(), reached = Promise.withResolvers();
  const read = f.client.readContract;
  f.client.readContract = async call => {
    if (call.functionName==='get_impact') {
      reached.resolve();
      await gate.promise;
    }
    return read(call);
  };
  const inflight = f.run();
  await reached.promise;
  try {
    await assert.rejects(f.run(),/already active/);
    await assert.rejects(fixture().run(),/already active/);
    assert.equal(f.calls.tx.length,1);
  } finally { gate.resolve(); }
  assert.equal((await inflight).record.status,'credited');
  assert.equal((await f.run()).record.status,'credited');
  assert.equal(f.calls.tx.length,1);
});

test('immutable reads last one pass only and enrollment, assignment, policy and current record stay fresh',async () => {
  const f = fixture(), counts = new Map(), read = f.client.readContract;
  f.client.readContract = async req => {
    counts.set(req.functionName,(counts.get(req.functionName)||0)+1);
    return read(req);
  };
  for (const n of [1,2]) {
    await f.run();
    for (const field of ['reservation','result','binding','get_executor','members']) assert.equal(counts.get(field),n);
    assert.ok(counts.get('jury_settlement')>n);
    for (const field of ['get','jury_assignment','jury_config','get_config','jury_enrolled']) assert.equal(counts.has(field),false);
    for (const hash of [judgeTx,importTx,mergeTx]) assert.equal(f.calls.reads.filter(h => h===hash).length,n);
  }
  f.views.result.verdict.reason = 'Replaced after the previous invocation.';
  await assert.rejects(f.run(),/verdict differs/);
  assert.equal(f.calls.tx.length,1);
});

test('mutated event, report, assignment or native policy after a durable save prevents the next write',async () => {
  for (const [phase,change] of [
    ['mergeIntent',f => f.event.claim.claim.head=tree],
    ['mergeIntent',f => f.event.review.importCall.args.reverse()],
    ['mergeIntent',f => f.report.jurySettlement.review.route.context=digest('other')],
    ['mergeIntent',f => f.report.evidenceJSON+=' '],
    ['mergeIntent',f => f.report.mergeIntent.head=tree],
    ['juryConfirmation',f => f.views.get_config.policy=digest('other')],
    ['juryConfirmation',f => f.views.jury_assignment.status='assigned'],
    ['juryConfirmation',f => f.views.jury_enrolled=false],
    ['juryConfirmation',f => f.views.get.challenges.push({})],
    ['juryConfirmation',f => f.report.juryConfirmation[2]=tree],
  ]) {
    const f = fixture();
    const save = async () => {
      await f.options.save();
      if (f.report[phase]) change(f);
    };
    await assert.rejects(f.run({save}),undefined,String(change));
    assert.equal(f.calls.merged,phase==='mergeIntent'?0:1);
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('a deferred impact window remains pending and uses the exact evidence witness for recovery',async t => {
  t.mock.timers.enable({apis:['Date'],now:deadline*1000+2000});
  const f = fixture();
  Object.assign(f.views.get_impact,{status:'provisional',deadline:deadline+60});
  const tx = async (...call) => {
    if (call[1]==='confirm_merge') return f.options.tx(...call);
    assert.deepEqual(call,['impact-r0','review_impact',[id,0,f.report.evidenceJSON],true]);
    f.calls.tx.push({stage:call[0],method:call[1]});
  };
  const result = await f.run({tx});
  assert.equal(result.deferred,true);
  assert.equal(f.report.impact.status,'provisional');
  assert.equal(f.report.completedAt,undefined);
  assert.equal(f.calls.tx.at(-1).method,'review_impact');
});

function finishedFixture(accept=true){
  const repo='MuncleUscles/verified-ethereum', verifier='0x'+'7'.repeat(40);
  const f=fixture(accept,repo),{event,report,github,views,receipts}=f;
  const entry=event.claim,pin=digest('canary'),hash='0x'+digest('paired registration');
  event.registration={method:'register_jury_pair',hash,args:[['{"id":"peer"}',entry.evidenceJSON]]};
  receipts.set(hash,{...receipt(hash,ledger,event.registration),from_address:verifier});
  Object.assign(report,{juryCanary:pin,walletIntake:{submitted:true},attestation:{evidence:'attestation'}});
  Object.assign(views,{get_upgrade_state:{current_code_hash:JURY_LEDGER_HASH}});
  const deployment={protocolVersion:6,chainId,repository:repo,contract:ledger,appId,verifierAppId,branch,
    executor:sender,verifier,codeHash:JURY_LEDGER_HASH};
  const basePr=github.pr;
  github.pr=async()=>{const p=await basePr();return {...p,number:pr,user:{id:22},base:{...p.base,repo:{full_name:repo}}};};
  github.request=async(path,{body})=>{
    assert.equal(path,'/check-runs');
    assert.equal(body.external_id,judgeTx);
    return structuredClone(f.finalized);
  };
  const ctx={jury:{event,entry,pin,pool,juries},problem:{deployment,policyHash:policy},github,report,
    candidate:{claim:entry.claim,id},reader:f.client,native:async name=>structuredClone(views[name]),save:f.options.save,
    tx:async(...args)=>{
      if(args[1]==='finalize')report.transactions['finalize-r0']={hash:'0x'+digest('final')};
      return f.options.tx(...args);
    },waitWindow:f.options.waitWindow,check:async()=>{},recordState:async()=>structuredClone(views.get),
    completeContribution:async deferred=>{assert.equal(deferred,false);report.completedAt='done';await f.options.save();}};
  return {...f,ctx,finish:()=>finishJuryClaim(ctx)};
}

for(const accept of [true,false])test('worker handoff verifies paired registration through terminal outcome, accepted='+accept,async()=>{
  const f=finishedFixture(accept);
  const result=await f.finish();
  assert.equal(result.complete,true);
  assert.equal(result.status,accept?'credited':'rejected');
  assert.equal(f.calls.merged,Number(accept));
  assert.deepEqual(f.report.juryRegistration,f.event.registration);
});
for(const continuous of [false,true])for(const accept of [true,false])
test('atomic handoff uses the registration snapshot and settles with fresh reads, continuous='+continuous+', accepted='+accept,async()=>{
  const f=finishedFixture(accept),{ctx,event,views,receipts}=f;
  const {verifier}=ctx.problem.deployment;
  ctx.problem.deployment.codeHash=continuous?CONTINUOUS_JURY_LEDGER_HASH:FAST_JURY_LEDGER_HASH;
  ctx.jury.pool=null;
  views.get_upgrade_state.current_code_hash=ctx.problem.deployment.codeHash;
  views.get_config.verifier=verifier;
  // The refilling ledger can route registration index zero to another slot.
  if(continuous)ctx.jury.juries=[peer,jury];
  views.jury_config={juries:ctx.jury.juries};
  for(const r of [event.review.route,views.jury_assignment,views.result])delete r.pool;
  const {evidenceJSON}=event.claim;
  Object.assign(event,{index:0,jury,registration:{hash:event.registration.hash,method:'register_and_assign',args:[[evidenceJSON]]}});
  event.review.importCall={method:'accept_batch',args:[[id],[evidenceJSON]]};
  receipts.set(event.registration.hash,{...receipt(event.registration.hash,ledger,event.registration),from_address:verifier});
  receipts.set(importTx,receipt(importTx,ledger,event.review.importCall));
  ctx.native=async()=>assert.fail('registration already supplied the current record');
  let snapshots=0;
  const read=f.client.readContract;
  f.client.readContract=async req=>{
    if(req.functionName==='jury_settlement')snapshots++;
    return read(req);
  };
  const result=await f.finish();
  assert.equal(result.complete,true);
  assert.equal(result.status,accept?'credited':'rejected');
  assert.equal(f.calls.merged,Number(accept));
  assert.equal(f.report.jurySettlement.pool,null);
  assert.ok(snapshots>=2);
});
test('a tampered or unfunded handoff stops before settlement',async()=>{
  for(const change of [f=>f.report.walletIntake.submitted=false,
    f=>f.receipts.get(f.event.registration.hash).from_address=sender,
    f=>f.event.registration.args[0].reverse(),f=>f.ctx.jury.pin=digest('different')]){
    const f=finishedFixture();
    change(f);
    await assert.rejects(f.finish());
    assert.equal(f.calls.merged,0);
    assert.deepEqual(f.calls.tx,[]);
  }
});
test('an open challenge cannot settle via the earlier independent vote',async()=>{
  const f=finishedFixture();
  const sent=[];
  Object.assign(f.views.get,{status:'challenged',challenges:[{at:deadline-1}],round:1});
  f.ctx.tx=async(stage,method,args)=>{
    sent.push(method);
    assert.equal(args[1],1);
    if(method==='adjudicate')throw Error('interrupted appeal');
  };
  await assert.rejects(f.finish(),/interrupted appeal/);
  assert.deepEqual(sent,['begin_adjudication','adjudicate']);
  assert.equal(f.calls.merged,0);
  assert.equal(f.report.juryOrigin.judgeTx,judgeTx);
});

test('a stale appeal with a lost response looks up only the exact existing review before expiry',async()=>{
  const f=finishedFixture(),sent=[];
  Object.assign(f.views.get,{status:'provisional',round:1,adjudication_started_round:1,
    adjudication_finished_round:1,challenges:[{}],challenge_reviews:[{}]});
  f.report.juryOrigin=structuredClone(f.event.review);
  f.report.attestation.evidence={github_author_id:22};
  f.report.evidenceCheck.externalId=digest(f.report.attestation.evidence);
  const pr=await f.github.pr();
  f.github.pr=async()=>({...pr,state:'closed',merged:false});
  f.ctx.tx=async(...args)=>{sent.push(args);throw Error('receipt unavailable');};
  await assert.rejects(f.finish(),/receipt unavailable/);
  assert.deepEqual(sent,[['adjudicate-r1','adjudicate',[id,1,f.report.evidenceJSON],true]]);
  assert.equal(f.report.juryExpiry,undefined);
  assert.equal(f.calls.merged,0);
});

test('after rejection finality a restarted appeal verifies both receipts before publishing',async()=>{
  const f=finishedFixture(false),sent=[];
  Object.assign(f.views.get,{status:'rejected',round:1,adjudication_started_round:1,
    adjudication_finished_round:1,challenges:[{}],challenge_reviews:[{}]});
  f.report.status='rejected';
  f.ctx.tx=async(stage,method,args,recoverOnly)=>{
    assert.equal(recoverOnly,true);
    sent.push([method,args]);
    f.report.transactions[stage]={hash:'0x'+digest(stage)};
  };
  f.ctx.check=async(...args)=>sent.push(args.at(-1));
  assert.equal((await f.finish()).complete,true);
  assert.deepEqual(sent,[['adjudicate',[id,1,f.report.evidenceJSON]],['finalize',[id,1]],'0x'+digest('finalize-r1')]);
  assert.equal(f.calls.merged,0);
});
