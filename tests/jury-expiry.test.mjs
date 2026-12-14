import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {FAST_JURY_LEDGER_HASH,JURY_LEDGER_HASH} from '../src/open-research.mjs';
import {expireJuryIfStale,verifyJuryRegistration} from '../github/jury-expiry.mjs';

const [ledger,pool,sender,jury,peer,wallet] = [...'a23456'].map(n => '0x'+n.repeat(40));
const juries = [jury,peer], chainId = 61999, id = 'proof-a', policy = digest('fixture');
const head = 'a'.repeat(40), base = 'b'.repeat(40), tree = 'd'.repeat(40);
const judgeTx = '0x'+digest('judge'), importTx = '0x'+digest('import'), releaseHash = '0x'+digest('release');
const pr = 23, branch = 'research';
const verifier = '0x'+'7'.repeat(40), registrationHash = '0x'+digest('registration');
const deadline = 1_777_000_000;
function receipt(hash,address,{method,args}) {
  return {hash,to_address:address,from_address:hash===registrationHash?verifier:sender,status:7,statusName:'FINALIZED',result:6,
    resultName:'MAJORITY_AGREE',leader_only:false,consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
      validators:hash===judgeTx||method==='adjudicate'?[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]:[]},
    data:{calldata:{raw:abi.calldata.encode({method,args})}}};
}

function fixture(pair=false,repository='fixture/formal') {
  const accept = true;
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
    get_config:{...identity,version:6,executor:sender,verifier},jury_config:{pool,juries},jury_enrolled:true,
    members:[ledger],get_executor:sender,binding:{ledger,executor:sender},
    reservation:{...binding,statement_hash:header.statement_hash,bundle_hash:header.bundle_hash,artifact_hash:header.artifact_hash},
    jury_assignment:{...route,status:'consumed'},result:{...route,verdict:{...verdict,reason}},
    get:{digest:binding.digest,evidence_digest:binding.digest,round:'0',adjudication_started_round:0,
      adjudication_finished_round:0,challenges:[],challenge_reviews:[],status:'provisional',deadline,credited_points:'0',
      evidence:{...header,verified_trunk_dependencies:[],provenance:{mode:'extension',references:[]}},
      verdict:{...verdict,award:accept?'225':'0',reason_hash:digest(reason),reason_excerpt:reason}},
  };
  const importCall = {method:'accept_pair',args:[[id,'peer'],[evidenceJSON,'{"id":"peer"}']]};
  const registration = {hash:registrationHash,method:pair?'register_jury_pair':'register_jury',
    args:pair?[['{"id":"other"}',evidenceJSON]]:[evidenceJSON]};
  const event = {registration,claim:{id,claim,evidenceJSON},review:{route,judgeTx,importTx,importCall},
    record:{status:'approved',verdict:{accept:true}}}; // Deliberately non-authoritative.
  const receipts = new Map([
    [judgeTx,receipt(judgeTx,jury,{method:'judge',args:[id,evidenceJSON]})],
    [importTx,receipt(importTx,ledger,importCall)],
    [registrationHash,receipt(registrationHash,ledger,registration)],
  ]);
  const calls = {reads:[],tx:[],saved:[]};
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
  const report = {id,repository,chainId,contract:ledger.replaceAll('a','A'),head,base,pr,evidenceJSON,claim:{claim},transactions:{}};
  const item = {number:pr,user:{id:header.github_author_id},state:'closed',merged:false,head:{sha:head},
    base:{ref:branch,sha:base,repo:{full_name:repository}}};
  const github = {repository,pr:async () => structuredClone(item),branchHead:async () => base};
  const options = {rehearsal:true,event,ledger,pool,sender,verifier,policy,juries,chainId,report,github,client,
    save:async () => { calls.saved.push(structuredClone(report)); },
    async tx(stage,method,args,recoverOnly) {
      assert.equal(stage,'expire');
      assert.equal(method,options.appealRound?'release_jury_unmerged':'release_unmerged');
      if(options.appealRound)assert.equal(args[1],options.appealRound);
      assert.equal(args[0],id);
      assert.equal(calls.saved.at(-1).juryExpiry.reason,args.at(-1));
      calls.tx.push({method,args,recoverOnly});
      if (!recoverOnly) {
        receipts.set(releaseHash,receipt(releaseHash,ledger,{method,args}));
        Object.assign(views.get,{status:'expired',expiration_reason:args.at(-1)});
      }
      report.transactions.expire = {hash:releaseHash,receipt:receipts.get(releaseHash)};
      return releaseHash;
    },
  };
  return {options,item,views,github,report,event,receipts,calls,run:(extra={}) => expireJuryIfStale({...options,...extra})};
}

function fastFixture() {
  const repository='MuncleUscles/verified-ethereum';
  const f=fixture(false,repository),{options,views,event,receipts,report}=f;
  const slots=[peer,'0x'+'8'.repeat(40),jury,'0x'+'9'.repeat(40)];
  Object.assign(options,{pool:null,juries:slots,rehearsal:false,deployment:{
    protocolVersion:6,chainId,repository,contract:ledger,verifier,executor:sender,codeHash:FAST_JURY_LEDGER_HASH,
  }});
  report.juryCanary=digest('canary');
  for(const r of [event.review.route,views.jury_assignment,views.result])delete r.pool;
  views.jury_config={juries:[...slots]};
  views.get_upgrade_state={current_code_hash:FAST_JURY_LEDGER_HASH};
  const keys=['proof-b','proof-c',id,'proof-d'];
  const witnesses=keys.map((key,i)=>{
    if(key===id)return event.claim.evidenceJSON;
    const fields={pr:24+i,wallet:'0x'+digest(key).slice(0,40),head:digest(key+'head').slice(0,40),
      submission_hash:digest(key+'submission')};
    const claim={...event.claim.claim,...fields,submission_path:'research/submissions/'+key+'.json'};
    return JSON.stringify({...JSON.parse(event.claim.evidenceJSON),...fields,id:key,github_author_id:23+i,
      claim_digest:digest(claim),artifact_path:'research/artifacts/'+key+'.json',statement_hash:digest(key+'statement'),
      artifact_hash:digest(key+'artifact'),bundle_hash:digest(key+'artifact'),proposition_hash:digest(key+'proposition')});
  });
  Object.assign(event,{index:2,jury,registration:{hash:registrationHash,method:'register_and_assign',args:[witnesses]}});
  event.review.importCall={method:'accept_batch',args:[keys.slice(2),witnesses.slice(2)]};
  receipts.set(registrationHash,receipt(registrationHash,ledger,event.registration));
  receipts.set(importTx,receipt(importTx,ledger,event.review.importCall));
  return f;
}

function reviewedAppeal(round=1){
  const f=fastFixture(),{report,event,receipts,options,views}=f;
  options.appealRound=round;
  report.juryOrigin=structuredClone(event.review);
  const hash='0x'+digest('appeal '+round);
  report.transactions['adjudicate-r'+round]={hash};
  receipts.set(hash,receipt(hash,ledger,{method:'adjudicate',args:[id,round,report.evidenceJSON]}));
  Object.assign(views.get,{round,adjudication_started_round:round,adjudication_finished_round:round,
    challenges:Array(round).fill({}),challenge_reviews:Array(round).fill({})});
  return {...f,appeal:receipts.get(hash)};
}

test('a stale appeal expires once against its own finalized independent review and exact round',async()=>{
  for(const round of [1,2]){
    const f=reviewedAppeal(round);
    assert.equal(await f.run(),true);
    assert.equal(f.report.juryExpiry.pin.appealRound,round);
    assert.equal(f.views.get.status,'expired');
    assert.equal(await f.run(),true);
    assert.equal(f.calls.tx.length,1);
    f.appeal.from_address=verifier;
    await assert.rejects(f.run());
  }
});

test('no stale release on a pending, mismatched, unverified or newer appeal',async()=>{
  for(const change of [f=>f.views.get.status='challenged',f=>f.views.get.adjudication_finished_round=0,
    f=>f.report.juryOrigin=null,f=>f.views.get.round=2,f=>f.appeal.consensus_data.validators=[],
    f=>f.appeal.from_address=verifier,f=>f.report.transactions['adjudicate-r1'].hash=judgeTx,
    f=>f.views.get.challenge_reviews=[],f=>f.report.transactions['adjudicate-r2']={hash:judgeTx}]){
    const f=reviewedAppeal();
    change(f);
    await assert.rejects(f.run());
    assert.equal(f.calls.tx.length,0);
  }
});

test('one atomic registration can finish in subsets and expiry recovers only the original receipts',async()=>{
  const f=fastFixture();
  assert.deepEqual(await verifyJuryRegistration(f.options),f.views.get);
  assert.equal(await f.run(),true);
  assert.equal(f.views.get.status,'expired');
  assert.equal(f.report.juryExpiry.pin.pool,null);
  assert.deepEqual(f.report.juryExpiry.pin.registration,f.event.registration);
  assert.equal(await f.run(),true);
  assert.equal(f.calls.tx.length,1);
  f.views.get_upgrade_state.current_code_hash=JURY_LEDGER_HASH;
  await assert.rejects(f.run(),/code or configuration/);
  f.views.get_upgrade_state.current_code_hash=FAST_JURY_LEDGER_HASH;
  f.receipts.delete(registrationHash);
  await assert.rejects(f.run());
  assert.equal(f.calls.tx.length,1);
});

test('fast registration binds the verifier, exact batch, index, slot and finalized code',async()=>{
  for(const change of [
    f=>delete f.options.pool,f=>f.options.pool=pool,f=>f.options.client.getChainId=async()=>1,
    f=>f.views.get_config.verifier=sender,f=>f.views.get_config.executor=verifier,
    f=>f.views.get_upgrade_state.current_code_hash=JURY_LEDGER_HASH,
    f=>f.views.jury_config.pool=null,f=>f.views.jury_config.juries.reverse(),
    f=>f.views.jury_enrolled=false,f=>f.views.jury_assignment.status='assigned',
    f=>f.views.get.digest=digest('other evidence'),
    f=>f.event.index=0,f=>delete f.event.index,f=>f.event.index='2',f=>f.event.jury=peer,
    f=>f.event.review.route.jury=peer,f=>f.event.review.route.pool=null,
    f=>f.event.registration.args[0].reverse(),f=>f.event.registration.args[0][0]+=' ',
    f=>f.receipts.get(registrationHash).from_address=sender,
    f=>f.receipts.get(registrationHash).statusName='ACCEPTED',
    f=>f.receipts.get(registrationHash).chainId=1,
  ]){
    const f=fastFixture();
    change(f);
    await assert.rejects(verifyJuryRegistration(f.options),undefined,String(change));
    await assert.rejects(f.run(),undefined,String(change));
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('a finalized registration cannot supply duplicate claims or an import from a different batch',async()=>{
  for(const change of [
    f=>f.event.registration.method='register_jury_pair',
    f=>f.event.registration.args.push([]),
    f=>f.event.registration.args[0].splice(0,1,f.event.registration.args[0][1]),
    f=>f.event.registration.args[0].push(f.event.claim.evidenceJSON),
    f=>f.event.registration.args[0][2]+=' ',
    f=>f.event.review.importCall.args[0].reverse(),
    f=>f.event.review.importCall.args.forEach(c=>c.reverse()),
    f=>f.event.review.importCall.args[1][1]+=' ',
    f=>f.event.review.importCall.method='accept_pair',
    f=>f.event.registration.args[0][3]=JSON.stringify({...JSON.parse(f.event.registration.args[0][3]),wallet}),
  ]){
    const f=fastFixture();
    change(f);
    f.receipts.set(registrationHash,receipt(registrationHash,ledger,f.event.registration));
    f.receipts.set(importTx,receipt(importTx,ledger,f.event.review.importCall));
    await assert.rejects(verifyJuryRegistration(f.options),undefined,String(change));
    await assert.rejects(f.run(),undefined,String(change));
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('the deployment mode and current fast configuration remain pinned across durable saves',async()=>{
  const f=fastFixture();
  f.options.deployment.codeHash=JURY_LEDGER_HASH;
  await assert.rejects(f.run(),/Compatible jury deployment/);
  for(const change of [
    h=>h.views.get_upgrade_state.current_code_hash=JURY_LEDGER_HASH,h=>h.views.jury_config.juries.reverse(),
    h=>h.event.index=0,h=>h.report.juryRegistration={...h.event.registration,hash:judgeTx},
  ]){
    const h=fastFixture();
    await assert.rejects(h.run({save:async()=>{await h.options.save();change(h);}}));
    assert.deepEqual(h.calls.tx,[]);
  }
});

for (const pair of [false,true]) test('expires only the verified original jury registration, pair='+pair,async () => {
  const f = fixture(pair);
  assert.equal(await f.run(),true);
  assert.equal(f.views.get.status,'expired');
  assert.equal(f.calls.saved.at(-1).status,'expired');
  assert.equal(f.calls.tx.length,1);
  assert.equal(f.calls.tx[0].recoverOnly,false);
  for (const hash of [registrationHash,judgeTx,importTx,releaseHash]) assert.ok(f.calls.reads.includes(hash));
  assert.equal(await f.run(),true);
  assert.equal(f.calls.tx.length,1);
  f.receipts.delete(importTx);
  await assert.rejects(f.run());
  assert.equal(f.calls.tx.length,1);
});

test('refuses any serial, unbound, unfinalized or unauthenticated route',async () => {
  for (const change of [
    f => f.options.rehearsal=false,f => f.event.registration.method='register',
    f => f.event.registration.args[0].reverse(),f => f.event.registration.args[0].pop(),
    f => f.receipts.get(registrationHash).from_address=sender,
    f => f.receipts.get(registrationHash).to_address=pool,
    f => f.receipts.get(registrationHash).statusName='ACCEPTED',
    f => f.views.get_config.verifier=wallet,f => f.views.jury_enrolled=false,
    f => f.receipts.delete(importTx),f => f.receipts.get(judgeTx).consensus_data.validators=[],
    f => f.views.get.round=1,f => f.views.get.status='challenged',f => f.views.get.status='credited',
    f => f.views.get.challenges.push({}),f => f.views.get.verdict.award='0',
    f => f.report.mergeIntent={head,base},f => f.report.transactions.expire={hash:releaseHash},
  ]) {
    const f = fixture(true);
    change(f);
    await assert.rejects(f.run(),undefined,String(change));
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('checks current canonical PR, author, base target and transport errors',async () => {
  for (const change of [
    f => f.item.state='open',f => f.item.merged=true,f => f.item.user.id++,f => f.item.number++,
    f => f.item.base.repo.full_name='other/repository',
  ]) {
    const f = fixture();
    change(f);
    assert.equal(await f.run(),false);
    assert.deepEqual(f.calls.tx,[]);
  }
  for (const change of [f => f.item.head.sha=tree,f => f.item.base.ref='other']) {
    const f = fixture();
    f.item.state = 'open';
    change(f);
    assert.equal(await f.run(),true);
  }
  const f = fixture();
  f.item.state = 'open';
  f.github.branchHead = async () => { throw Error('GitHub 502'); };
  await assert.rejects(f.run(),/502/);
  assert.deepEqual(f.calls.tx,[]);
});

test('rechecks native state and stale head after the intent is saved',async () => {
  for (const change of [
    f => f.item.state='open',f => f.item.merged=true,f => f.item.user.id++,
    f => f.views.get.round=1,f => f.views.get.status='challenged',
    f => f.views.jury_assignment.status='assigned',f => f.event.review.route.context='changed',
    f => f.views.get_config.verifier=wallet,
  ]) {
    const f = fixture();
    await assert.rejects(f.run({save:async () => { await f.options.save(); change(f); }}));
    assert.deepEqual(f.calls.tx,[]);
  }
});

async function interruptReleasePlan(f) {
  await assert.rejects(f.run({save:async () => {
    await f.options.save();
    throw Error('interrupted after release plan');
  }}),/interrupted after release plan/);
  assert.ok(f.report.juryExpiry);
  assert.equal(Object.hasOwn(f.report.transactions,'expire'),false);
  assert.deepEqual(f.calls.tx,[]);
}

test('a saved release plan without a signing intent can still make its first send',async () => {
  for (const f of [fastFixture(),reviewedAppeal(1),reviewedAppeal(2)]) {
    await interruptReleasePlan(f);
    const plan = structuredClone(f.report.juryExpiry);
    assert.equal(await f.run(),true);
    assert.equal(f.calls.tx[0].recoverOnly,false);
    assert.deepEqual(f.report.juryExpiry,plan);
    assert.equal(await f.run(),true);
    assert.equal(f.calls.tx.length,1);
  }
});

test('an unsent release rechecks the stale PR, all receipts, enrollment, round and original plan',async () => {
  for (const change of [
    f => f.item.state='open',f => f.item.user.id++,f => f.item.merged=true,
    f => f.views.get.round=2,f => f.views.get.deadline++,f => f.views.jury_enrolled=false,
    f => f.views.get_upgrade_state.current_code_hash=JURY_LEDGER_HASH,
    f => f.receipts.delete(judgeTx),f => f.receipts.delete(importTx),f => f.receipts.delete(registrationHash),
    f => f.appeal.consensus_data.validators=[],f => f.report.juryExpiry.reason='different',
    f => f.report.juryExpiry.before=digest('other'),f => f.report.juryExpiry.pin.appealRound=2,
  ]) {
    const f = reviewedAppeal();
    await interruptReleasePlan(f);
    change(f);
    await assert.rejects(f.run(),undefined,String(change));
    assert.deepEqual(f.calls.tx,[]);
  }
});

test('a release intent, hash or native expiry is always recovery-only',async () => {
  for (const stage of [{intent:{nonce:8}},{hash:releaseHash},undefined]) {
    const f = reviewedAppeal(2);
    await interruptReleasePlan(f);
    if (stage) f.report.transactions.expire=structuredClone(stage);
    else Object.assign(f.views.get,{status:'expired',expiration_reason:f.report.juryExpiry.reason});
    const calls=[];
    await assert.rejects(f.run({tx:async (...args) => {
      calls.push(args);
      throw Error('recovery unavailable');
    }}),/recovery unavailable/);
    assert.deepEqual(calls,[['expire','release_jury_unmerged',[id,2,f.report.juryExpiry.reason],true]]);
    assert.deepEqual(f.report.transactions.expire,stage);
  }
});

test('lost release acknowledgement can recover only its exact receipt and confirmed native expiry',async () => {
  const f = fixture();
  const tx = async (...call) => {
    await f.options.tx(...call);
    delete f.report.transactions.expire.receipt;
    throw Error('lost acknowledgement');
  };
  await assert.rejects(f.run({tx}),/lost acknowledgement/);
  assert.equal(await f.run(),true);
  assert.deepEqual(f.calls.tx.map(c => c.recoverOnly),[false,true]);
  f.views.get.expiration_reason = 'Other stale claim';
  await assert.rejects(f.run(),/not confirmed/);
  f.receipts.get(releaseHash).from_address = verifier;
  await assert.rejects(f.run(),/sender/);
});
