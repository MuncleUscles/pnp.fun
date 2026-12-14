import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {abi} from 'genlayer-js';
import {jurySchedule, juryWriter, planJuryGroups} from '../github/jury-pipeline.mjs';
import {digest} from '../src/security.mjs';

const [ledger,pool,verifier,executor,...juries] = ['1','2','3','4','5','6'].map(c => '0x'+c.repeat(40));
const head = id => digest('head '+id).slice(0,40);
const merge = id => digest('merge '+id).slice(0,40);
function candidate(id, overrides = {}, slug = id) {
  const claim = {contract: ledger, chainId: 61999, head: head(id), submission_path: 'research/submissions/'+slug+'.json',
    submission_hash: digest('submission '+id)};
  const e = {id, contract: ledger, head: claim.head, submission_hash: claim.submission_hash, claim_digest: digest(claim),
    verification: 'verified', evidence_kind: 'formal', github_author_id: 1+parseInt(digest(id).slice(0,8),16),
    statement_hash: digest('statement '+id), bundle_hash: digest('bundle '+id), artifact_hash: digest('artifact '+id),
    proposition_hash: digest('proposition '+id), artifact_path: 'research/artifacts/'+slug+'.json',
    dependencies: [], related_contributions: [], research_direction: 'Same research topic', ...overrides};
  return {id, claim, evidenceJSON: JSON.stringify(e,null,1)+'\n'};
}
const plan = claims => planJuryGroups({ledger, pool, claims});

test('grouping keeps conflict order through held claims, copies the snapshot and allows an odd tail', () => {
  const a = candidate('a'), e = JSON.parse(a.evidenceJSON);
  const claims = [a, candidate('b',{github_author_id:e.github_author_id}), candidate('c',{dependencies:['b']}),
    candidate('d',{related_contributions:['c']}), candidate('e',{statement_hash:e.statement_hash}),
    candidate('f',{bundle_hash:e.bundle_hash}), candidate('g',{artifact_hash:e.artifact_hash}),
    candidate('h',{proposition_hash:e.proposition_hash}), candidate('i',{},'a'), candidate('j',{dependencies:['k']}),
    candidate('k'), candidate('l')];
  const {groups,held} = plan(claims);
  assert.deepEqual(groups.map(group => group.map(c => c.id)), [['a','k'],['l']]);
  assert.deepEqual(held.map(h => h.id), ['b','c','d','e','f','g','h','i','j']);
  assert.match(held[1].reason,/depends on b/);
  assert.match(held[2].reason,/depends on c/);
  a.claim.head = head('other');
  assert.equal(groups[0][0].claim.head,head('a'));
});

test('a later prerequisite is eligible first and dependency cycles cannot enter registration', () => {
  for (const field of ['dependencies', 'related_contributions']) {
    const later = plan([candidate('a',{[field]:['z']}),candidate('b'),candidate('z')]);
    assert.deepEqual(later.groups.flat().map(c => c.id), ['b','z']);
    assert.deepEqual(later.held,[{id:'a', reason:'depends on z'}]);
    const parent = candidate('z');
    const sameAuthor = {github_author_id: JSON.parse(parent.evidenceJSON).github_author_id};
    const sibling = plan([candidate('a',{[field]:['z'], ...sameAuthor}), parent, candidate('b',sameAuthor)]);
    assert.deepEqual(sibling.groups.flat().map(c => c.id), ['z']);
    const heldContent = JSON.parse(candidate('a').evidenceJSON).statement_hash;
    const other = plan([candidate('a',{[field]:['z']}),candidate('b',{statement_hash:heldContent}),parent]);
    assert.deepEqual(other.groups.flat().map(c => c.id), ['z']);
    const cycle = plan([candidate('a',{[field]:['z']}),candidate('z',{[field]:['a']})]);
    assert.deepEqual(cycle.groups,[]);
    for (const invalid of [['a'], ['z','z'], Array.from({length:17},(_, i)=>'p'+i)]) {
      assert.deepEqual(plan([candidate('a',{[field]:invalid})]).groups,[]);
    }
  }
});

test('unknown evidence blocks followers, and input IDs and total work are bounded', () => {
  for (const invalid of [{related_contributions:undefined},{related_contributions:['']},
    {claim_digest:digest('wrong')},{evidence_kind:'research-note'},{proposition_hash:''}]) {
    const {held,groups} = plan([candidate('a'), candidate('b',invalid), candidate('c')]);
    assert.deepEqual(held.map(h => h.id),['b','c']);
    assert.deepEqual(groups,[[candidate('a')]]);
  }
  assert.throws(() => plan([candidate('a'),candidate('a')]),/Unique/);
  assert.throws(() => plan([{id:12}]),/Unique/);
  const claims = Array.from({length:64},(_,i) => candidate('case-'+i));
  assert.equal(plan(claims).groups.length,32);
  assert.throws(() => plan([...claims,candidate('extra')]),/64/);
});

test('every schedule uses prior finalized inputs, and writes each contract at most once per row', () => {
  for (const bad of [0,33,1.5,'2',NaN]) assert.throws(() => jurySchedule(bad));
  for (let count=1; count<=32; count++) {
    const rows = jurySchedule(count), done = new Set();
    assert.equal(rows.length,2*count+4);
    assert.equal(rows.flat().length,4*count+2);
    // Each full group has two independent judge calls, all other ops write once.
    assert.equal(rows.flat().reduce((n,{op}) => n+(op==='judge'?2:1),0),5*count+2);
    for (const row of rows) {
      const contracts = new Set();
      for (const {op,group} of row) {
        const target = op==='judge' ? 'juries' : op==='reserve' ? pool : ledger;
        assert.ok(!contracts.has(target));
        contracts.add(target);
        assert.ok(Number.isInteger(group) && group>=0 && group<count);
        assert.ok(!done.has(op+':'+group));
        const requires = (name,i) => assert.ok(done.has(name+':'+i), op+' needs finalized '+name+' for group '+i);
        if (op==='reserve') requires('register',group);
        if (op==='assign') requires('reserve',group);
        if (op==='judge') group ? requires('advance',group-1) : requires('assign',0);
        if (op==='advance') {
          requires('judge',group);
          if (group+1<count) requires('reserve',group+1);
          if (group>0) requires('advance',group-1);
        }
        if (op==='confirm') requires('advance',group);
      }
      for (const {op,group} of row) done.add(op+':'+group);
    }
    assert.ok(done.has('assign:0') && done.has('confirm:'+(count-1)));
    for (let i=0; i<count; i++) {
      for (const op of ['register','reserve','judge','advance']) assert.ok(done.has(op+':'+i));
    }
  }
});

const evidence = id => candidate(id).evidenceJSON;
const vote = (id,i) => ({stage:'judge:0:'+id, ids:[id], address:juries[i], method:'judge', args:[id,evidence(id)]});
const cycle = (finished=['c','d'], fresh=['e','f'], settled=['a','b']) => ({
  stage:'advance:1', ids:[...finished,...fresh,...settled], address:ledger, method:'advance_juries',
  args:[finished,finished.map(evidence),fresh,fresh.map(evidence),settled,settled.map(head),settled.map(merge)],
});
const journalFor = (h,call) => [...h.saved.values()].find(s => s.identity.stage===call.stage);

// The real journal, recovery and ABI verifiers run against an offline RPC boundary.
// Each new writer has only the persisted snapshots and the visible operator history.
function harness() {
  const saved = new Map(), calls = [], signing = new Set(), hooks = {};
  function client(sender) {
    return {
      account:{address:sender}, getChainId:async () => 61999,
      async readOperatorHistory({address,sender:expected}) {
        assert.equal(sender,expected);
        if (hooks.lag) return [];
        return calls.filter(c => c.address===address && c.sender===sender).map(c => ({
          type:2, hash:c.hash, from_address:sender, to_address:address, data:{calldata:c.data.toString('base64')},
        }));
      },
      async writeContractWithIntent({address,functionName:method,args,leaderOnly},beforeSign) {
        assert.equal(leaderOnly,false);
        assert.ok(!signing.has(sender),'overlapping nonce selection for one signer');
        signing.add(sender);
        try {
          const nonce = calls.filter(c => c.sender===sender).length;
          await beforeSign({nonce});
          const journal = [...saved.values()].find(({identity:i,transactions:t}) => i.sender===sender &&
            i.address===address && i.method===method && i.argsDigest===digest(args) && t.operation?.nonce===nonce);
          const {operation} = journal.transactions;
          assert.equal(operation.nonce,nonce);
          assert.equal(operation.hash,undefined);
          assert.equal(operation.intent.argsSha256,digest(abi.calldata.encode(args)));
          await setImmediate();
          const hash = '0x'+digest(sender+'-'+nonce);
          calls.push({hash,sender,address,method,args,data:Buffer.from(abi.calldata.encode({method,args}))});
          if (hooks.lost) throw Error('lost broadcast acknowledgment');
          return hash;
        } finally { signing.delete(sender); }
      },
      async getTransaction({hash}) {
        const tx = calls.find(c => c.hash===hash);
        await hooks.wait?.(tx);
        const receipt = {hash, from_address:tx.sender, to_address:tx.address, statusName:'FINALIZED', leader_only:false,
          result:1, resultName:'MAJORITY_AGREE', txExecutionResult:1, txExecutionResultName:'FINISHED_WITH_RETURN',
          lifecycle:{state:'finalized',outcome:'accepted'}, data:{calldata:{raw:[...tx.data]}},
          consensus_data:{leader_receipt:[{execution_result:'SUCCESS'}],
            validators:[{mode:'validator',vote:'agree',execution_result:'SUCCESS'}]}};
        hooks.receipt?.(receipt);
        return receipt;
      },
    };
  }
  const clients = {verifier:client(verifier), executor:client(executor)};
  const open = overrides => juryWriter({ledger,pool,juries,clients,
    load:key => structuredClone(saved.get(key)),
    save(key,snapshot) {
      hooks.beforeSave?.(snapshot.transactions.operation);
      saved.set(key,structuredClone(snapshot));
      hooks.afterSave?.(snapshot.transactions.operation);
    }, ...overrides});
  return {calls,saved,clients,hooks,open,write:open()};
}

test('writer supports two through four distinct jury addresses',async () => {
  const slots = [...juries,...['7','8','9'].map(c => '0x'+c.repeat(40))];
  for (const n of [1,5]) assert.throws(() => harness().open({juries:slots.slice(0,n)}),/distinct/);
  for (const n of [3,4]) {
    const write = harness().open({juries:slots.slice(0,n)});
    const result = await write({...vote('a',0),address:slots[n-1]});
    assert.equal(result.receipt.to_address,slots[n-1]);
  }
});

test('writer allows only the configured registration ABI and binds the mode even for identical votes',async () => {
  assert.throws(() => harness().open({compatible:'false'}),/boolean/);
  for (const compatible of [false,true]) {
    const h = harness(), write = h.open({compatible});
    const method = compatible?'register_jury':'register';
    const wrong = compatible?'register':'register_jury';
    const one = {stage:'register:0',ids:['a'],method,address:ledger,args:[evidence('a')]};
    const two = {stage:'register:1',ids:['b','c'],method:method+'_pair',address:ledger,args:[[evidence('b'),evidence('c')]]};
    await assert.rejects(write({...one,method:wrong}),/Invalid/);
    await assert.rejects(write({...two,method:wrong+'_pair'}),/Invalid/);
    await write(one);
    await write(two);
    await write(vote('a',0));
    await assert.rejects(h.open({compatible:!compatible})(vote('a',0)),/Saved transition/);
    assert.deepEqual(h.calls.map(c => c.sender),[verifier,verifier,executor]);
  }
});

test('the writer binds every stage to the right account and rechecks native receipts on cold replay',async () => {
  const h = harness(), ids = ['a','b'];
  const operations = [
    {stage:'register:0',ids,address:ledger,method:'register_pair',args:[ids.map(evidence)]},
    {stage:'reserve:0',ids,address:pool,method:'reserve_pair',args:[ledger,ids]},
    {stage:'assign:0',ids,address:ledger,method:'assign_pair',args:[ids,ids.map(evidence)]},
    vote('a',0),vote('b',1),cycle(),
    {stage:'confirm:2',ids:['e','f'],address:ledger,method:'confirm_pair',
      args:[['e','f'],['e','f'].map(head),['e','f'].map(merge)]},
  ];
  for (const op of operations) {
    const {hash} = await h.write(op);
    const {identity,transactions:{operation}} = journalFor(h,op);
    assert.deepEqual(identity.ids,op.ids);
    assert.equal(identity.sender,op.method==='register_pair'?verifier:executor);
    assert.equal(operation.intent.independent,op.method==='judge');
    assert.equal(operation.receipt.hash,hash);
  }
  const cold = h.open();
  for (const op of operations) assert.equal((await cold(op)).hash,journalFor(h,op).transactions.operation.hash);
  assert.equal(h.calls.length,operations.length);
  h.saved.clear();
  const recovery = h.open();
  for (const op of operations) await recovery({...op,recoverOnly:true});
  assert.equal(h.saved.size,operations.length);
  assert.equal(h.calls.length,operations.length);
});

test('one claim can complete the single-group schedule with a standalone import',async () => {
  const h = harness(), ids = ['a'], witness = evidence('a');
  const operations = [
    {stage:'register:0',ids,address:ledger,method:'register',args:[witness]},
    {stage:'reserve:0',ids,address:pool,method:'reserve',args:[ledger,'a']},
    {stage:'assign:0',ids,address:ledger,method:'assign_jury',args:['a',witness]},
    vote('a',0),
    {stage:'advance:0',ids,address:ledger,method:'accept_jury',args:['a',witness]},
    {stage:'confirm:0',ids,address:ledger,method:'confirm_merge',args:['a',head('a'),merge('a')]},
  ];
  assert.deepEqual(jurySchedule(1).flat().map(({op}) => op), operations.map(o => o.stage.split(':')[0]));
  for (const op of operations) await h.write(op);
  assert.deepEqual(h.calls.map(tx => tx.sender), [verifier,...Array(5).fill(executor)]);
});

test('mutating caller-owned data during asynchronous checks cannot change the approved operation',async () => {
  const h = harness(), addresses = [...juries], op = cycle(), original = structuredClone(op);
  const writer = h.open({juries:addresses});
  const pending = writer(op);
  addresses.reverse();
  op.ids.reverse();
  op.args[1][0] += ' ';
  await pending;
  const {identity} = journalFor(h,original);
  assert.deepEqual(identity.juries,juries);
  assert.deepEqual(identity.ids,original.ids);
  assert.deepEqual(h.calls[0].args,original.args);
});

test('two jury waits overlap while signing and broadcasting are serialized', {timeout:3000}, async () => {
  const h = harness(), first = vote('a',0), second = vote('b',1);
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  h.hooks.wait = async tx => {
    if (tx.address===juries[0]) { waiting.resolve(); await release.promise; }
  };
  const a = h.write(first), b = h.write(second);
  await waiting.promise;
  await assert.rejects(h.write(first),/busy/);
  await assert.rejects(h.write({...first,stage:'judge:1:a'}),/busy/);
  const peer = await b;
  assert.equal(peer.receipt.to_address,juries[1]);
  release.resolve();
  assert.equal((await a).receipt.to_address,juries[0]);
  assert.equal(h.calls.length,2);
});

test('lost send acknowledgment survives a restart and an empty history snapshot without rebroadcast',async () => {
  const h = harness(), op = cycle();
  h.hooks.lost = true;
  await assert.rejects(h.write(op),/lost broadcast/);
  assert.equal(journalFor(h,op).transactions.operation.hash,undefined);
  h.hooks.lost = false;
  h.hooks.lag = true;
  await assert.rejects(h.open()(op),/Ambiguous broadcast/);
  h.hooks.lag = false;
  assert.equal((await h.open()(op)).hash,h.calls[0].hash);
  assert.equal(h.calls.length,1);
});

test('moving an uncertain vote to another group, jury or witness cannot create a fresh intent',async () => {
  const h = harness(), op = vote('a',0);
  h.hooks.lost = true;
  await assert.rejects(h.write(op),/lost broadcast/);
  h.hooks.lost = false;
  h.hooks.lag = true;
  const changedEvidence = vote('a',0);
  changedEvidence.args[1] += ' ';
  for (const changed of [changedEvidence, {...op,stage:'judge:1:a'}, {...op,address:juries[1]}]) {
    await assert.rejects(h.open()(changed),/Saved transition/);
  }
  assert.equal(h.calls.length,1);
  assert.equal(h.saved.size,1);
  h.hooks.lag = false;
  assert.equal((await h.open()(op)).hash,h.calls[0].hash);
});

test('a failed intent save leaves an empty known journal fenced until reconciliation',async () => {
  const h = harness(), op = vote('a',0);
  h.hooks.afterSave = entry => { if (entry?.intent) throw Error('partial journal failure'); };
  await assert.rejects(h.write(op),/partial journal failure/);
  assert.deepEqual(journalFor(h,op).transactions,{});
  h.hooks.afterSave = undefined;
  await assert.rejects(h.open()(op),{code:'RECOVERY_STAGE_MISSING'});
  await assert.rejects(h.open()({...vote('b',1),recoverOnly:true}),{code:'RECOVERY_STAGE_MISSING'});
  assert.equal(h.calls.length,0);
});

test('a crash saving the finalized receipt cannot trigger a second vote',async () => {
  const h = harness(), op = vote('a',0);
  h.hooks.beforeSave = entry => { if (entry?.receipt) throw Error('storage unavailable'); };
  await assert.rejects(h.write(op),/storage unavailable/);
  const saved = journalFor(h,op).transactions.operation;
  assert.equal(saved.hash,h.calls[0].hash);
  assert.equal(saved.receipt,undefined);
  h.hooks.beforeSave = undefined;
  h.hooks.lag = true;
  assert.equal((await h.open()(op)).receipt.hash,saved.hash);
  assert.equal(h.calls.length,1);
});

test('replay rejects changed group order, witness bytes, merge, deployment, sender or inner intent',async () => {
  const h = harness(), op = cycle();
  await h.write(op);
  const altered = cycle(), changedMerge = cycle();
  altered.args[1][0] += ' ';
  changedMerge.args[6][0] = merge('other');
  for (const changed of [cycle(['d','c']),cycle(undefined,['f','e']),cycle(undefined,undefined,['b','a']),
    cycle(undefined,['a','b'],['e','f']),altered,changedMerge]) {
    await assert.rejects(h.open()(changed),/Saved transition/);
  }
  await assert.rejects(h.open({juries:[...juries].reverse()})(op),/Saved transition/);
  h.clients.executor.account.address = '0x'+'7'.repeat(40);
  await assert.rejects(h.open()(op),/Saved transition/);
  h.clients.executor.account.address = executor;
  journalFor(h,op).transactions.operation.intent.argsSha256 = digest('other');
  await assert.rejects(h.open()(op),/exact transaction intent/);
  assert.equal(h.calls.length,1);
});

test('wrong destination, ordered IDs, pool ledger, chain and missing intent support stop before signing',async () => {
  const h = harness(), op = cycle();
  for (const bad of [{...op,address:pool},{...vote('a',0),address:ledger},{...op,method:'adjudicate'},
    {...op,ids:[...op.ids].reverse()},{...op,ids:['a','a']},
    {stage:'reserve:0',ids:['a','b'],address:pool,method:'reserve_pair',args:[juries[0],['a','b']]}]) {
    await assert.rejects(h.write(bad));
  }
  assert.throws(() => h.open({juries:[juries[0],juries[0]]}),/distinct/);
  h.clients.executor.getChainId = async () => 1;
  await assert.rejects(h.write(op),/Studio/);
  h.clients.executor.getChainId = async () => 61999;
  delete h.clients.executor.writeContractWithIntent;
  await assert.rejects(h.write(op),/signer/);
  assert.equal(h.calls.length,0);
});

test('only canonical operation names, group indices and exact judge suffixes are eligible',async () => {
  const h = harness();
  for (const stage of ['advance:01','advance:-1','advance:32','advance:1:a','confirm:1','invalid:1']) {
    await assert.rejects(h.write({...cycle(),stage}),/Invalid jury stage/);
  }
  for (const stage of ['judge:0','judge:0:b','judge:0:a:extra','judge:00:a','judge:32:a','advance:0']) {
    await assert.rejects(h.write({...vote('a',0),stage}),/Invalid jury stage/);
  }
  assert.equal(h.calls.length,0);
  assert.equal(h.saved.size,0);
  await h.write({...vote('a',0),stage:'judge:31:a'});
  assert.equal(h.calls.length,1);
});

test('a cached success cannot mask changed finality, sender, calldata or independent validator evidence',async () => {
  const h = harness(), op = vote('a',0);
  const original = await h.write(op);
  for (const change of [r => r.statusName='UNDETERMINED', r => r.from_address=verifier, r => r.to_address=pool,
    r => r.data.calldata.raw=[], r => r.consensus_data.validators=[]]) {
    h.hooks.receipt = change;
    await assert.rejects(h.open()(op));
  }
  h.hooks.receipt = undefined;
  assert.equal((await h.open()(op)).hash,original.hash);
  assert.equal(h.calls.length,1);
});
