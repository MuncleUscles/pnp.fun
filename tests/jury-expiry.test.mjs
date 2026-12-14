import test from 'node:test';
import assert from 'node:assert/strict';
import {abi} from 'genlayer-js';
import {digest} from '../src/security.mjs';
import {expireJuryIfStale} from '../github/jury-expiry.mjs';

const [ledger,pool,sender,jury,peer,wallet] = [...'a23456'].map(n => '0x'+n.repeat(40));
const juries = [jury,peer], chainId = 61999, id = 'proof-a', policy = digest('fixture');
const head = 'a'.repeat(40), base = 'b'.repeat(40), tree = 'd'.repeat(40);
const judgeTx = '0x'+digest('judge'), importTx = '0x'+digest('import'), releaseHash = '0x'+digest('release');
const pr = 23, repository = 'fixture/formal', branch = 'research';
const verifier = '0x'+'7'.repeat(40), registrationHash = '0x'+digest('registration');
const deadline = 1_777_000_000;
function receipt(hash,address,{method,args}) {
  return {hash,to_address:address,from_address:hash===registrationHash?verifier:sender,status:7,statusName:'FINALIZED',result:6,
    resultName:'MAJORITY_AGREE',leader_only:false,consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
      validators:hash===judgeTx?[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]:[]},
    data:{calldata:{raw:abi.calldata.encode({method,args})}}};
}

function fixture(pair=false) {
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
      assert.equal(method,'release_unmerged');
      assert.equal(args[0],id);
      assert.equal(calls.saved.at(-1).juryExpiry.reason,args[1]);
      calls.tx.push({method,args,recoverOnly});
      if (!recoverOnly) {
        receipts.set(releaseHash,receipt(releaseHash,ledger,{method,args}));
        Object.assign(views.get,{status:'expired',expiration_reason:args[1]});
      }
      report.transactions.expire = {hash:releaseHash,receipt:receipts.get(releaseHash)};
      return releaseHash;
    },
  };
  return {options,item,views,github,report,event,receipts,calls,run:(extra={}) => expireJuryIfStale({...options,...extra})};
}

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
