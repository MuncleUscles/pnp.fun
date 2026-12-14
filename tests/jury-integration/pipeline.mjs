// End-to-end consistency and timing probe on fresh local deployments only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {juryWriter, jurySchedule, planJuryGroups} from '../../github/jury-pipeline.mjs';
import {shortReceipt} from '../../github/receipt-form.mjs';

const ids = items => items.map(c => c.id);
const evidence = items => items.map(c => c.evidenceJSON);

export async function runPipeline({ledger, pool, juries, claims, write, view, target,
  log, deadlineSeconds, requireOpenRecord, digest, dir, clients, rollback, stream, compatible = false, previousCount = 0}) {
  const {groups, held} = planJuryGroups({ledger, pool, claims});
  assert.deepEqual(held, []);
  assert.deepEqual(groups.map(ids), [['s1', 's2'], ['s3', 's4'], ['s5', 's6']]);
  const schedule = jurySchedule(groups.length);
  const routes = new Map(), deadlines = new Map(), seen = new Set();
  const results = new Map();
  const file = key => path.join(dir, digest(key) + '.json');
  // Ephemeral identities, all transaction submissions local to this run.
  // Never query an external explorer. Without a persisted hash an ambiguous
  // broadcast stays blocked here. Offline tests exercise history recovery.
  const wrapped = {};
  for (const role of ['executor', 'verifier']) {
    const source = clients[role];
    wrapped[role] = {
      account: source.account,
      getChainId: () => source.getChainId(),
      readOperatorHistory: async () => [],
      getTransaction: query => source.getTransaction(query),
      async writeContractWithIntent(call, beforeSign) {
        const hash = await source.writeContractWithIntent({...call, address: target(call.address)}, beforeSign);
        const label = call.functionName;
        log('sent', {role, label, address: call.address, hash, ...(label === 'judge' ? {id: call.args[0]} : {})});
        assert.ok(!seen.has(hash));
        seen.add(hash);
        return hash;
      },
    };
  }
  const journal = {
    load: key => fs.existsSync(file(key)) ? JSON.parse(fs.readFileSync(file(key), 'utf8')) : null,
    save(key, journal) {
      const dest = file(key);
      fs.writeFileSync(dest + '.tmp', JSON.stringify(journal), {flush: true});
      fs.renameSync(dest + '.tmp', dest);
    },
  };
  const action = juryWriter({ledger, pool, juries, clients: wrapped, compatible, ...journal});
  async function send(stage, items, address, method, args) {
    const operation = {stage, ids: ids(items), address, method, args};
    const tx = await action(operation);
    assert.ok(seen.has(tx.hash));
    log('finalized', {stage, ids: operation.ids, label: method, receipt: shortReceipt(tx.receipt)});
    results.set(stage, {operation, hash: tx.hash});
  }
  const binding = c => ({ledger, pool, key: c.id, digest: digest(c.evidenceJSON)});
  const commits = items => items.map(c => digest('merge:' + c.id).slice(0, 40));
  const mergeArgs = items => [ids(items), items.map(c => c.claim.head), commits(items)];
  const record = async c => requireOpenRecord(await view(ledger, 'get', c.id), c.evidenceJSON, {protocolVersion: 6});

  async function assignment(c, index) {
    const {status, context, round, ...route} = await view(ledger, 'jury_assignment', c.id);
    assert.equal(status, 'assigned');
    assert.match(context, /^[a-f0-9]{64}$/);
    assert.ok(round === 0 || round === '0');
    assert.deepEqual(route, {...binding(c), jury: juries[index]});
    routes.set(c.id, {...route, context, round});
  }
  async function provisional(c) {
    const r = await record(c);
    assert.equal(r.status, 'provisional');
    assert.equal(r.verdict.accept, true);
    assert.equal(r.verdict.award, '225');
    assert.equal(r.credited_points, '0');
    assert.deepEqual(await view(ledger, 'jury_assignment', c.id), {...routes.get(c.id), status: 'consumed'});
    assert.equal((await view(ledger, 'get_points', c.claim.wallet)).points, '0');
    deadlines.set(c.id, deadlineSeconds(r.deadline));
  }
  async function credited(c) {
    const r = await record(c);
    assert.equal(r.status, 'credited');
    assert.equal(r.credited_points, '225');
    assert.equal(r.merge_commit, commits([c])[0]);
    assert.equal(r.initial_paid, '180');
    assert.equal(r.reserve_returned, '45');
    assert.equal((await view(ledger, 'get_points', c.claim.wallet)).points, '225');
  }
  async function afterWindow(items) {
    if (!items.length) return;
    const remaining = Math.max(...items.map(c => deadlines.get(c.id))) * 1000 - Date.now() + 2000;
    assert.ok(remaining < 120000, 'Missing or unexpected deadline');
    if (remaining > 0) await sleep(remaining);
  }

  async function step({op, group}) {
    const items = groups[group], stage = op + ':' + group;
    const keys = ids(items), witnesses = evidence(items);
    if (op === 'register') {
      await send(stage, items, ledger, 'register_pair', [witnesses]);
      for (const c of items) assert.equal((await record(c)).status, 'submitted');
    } else if (op === 'reserve') {
      await send(stage, items, pool, 'reserve_pair', [ledger, keys]);
      for (const c of items) {
        const {statement_hash, bundle_hash, artifact_hash} = JSON.parse(c.evidenceJSON);
        assert.deepEqual(await view(pool, 'reservation', ledger, c.id),
          {...binding(c), statement_hash, bundle_hash, artifact_hash});
      }
    } else if (op === 'assign') {
      await send(stage, items, ledger, 'assign_pair', [keys, witnesses]);
      await Promise.all(items.map(assignment));
    } else if (op === 'judge') {
      await together(items.map(async c => {
        const expected = routes.get(c.id);
        await send(stage + ':' + c.id, [c], expected.jury, 'judge', [c.id, c.evidenceJSON]);
        const {verdict, ...route} = await view(expected.jury, 'result', c.id);
        assert.deepEqual(route, expected);
        assert.equal(verdict.accept, true);
        assert.deepEqual(verdict.evidence_refs, [c.id]);
      }));
    } else if (op === 'advance') {
      const prior = groups[group - 1] ?? [], next = groups[group + 1] ?? [];
      await afterWindow(prior);
      const inputs = [keys, witnesses, ids(next), evidence(next), ...mergeArgs(prior)];
      if (rollback && group === 1) {
        // Fail on the very last witness, after two credits, two imports and one
        // assignment would have been written. No other write targets this ledger.
        const snapshot = () => Promise.all(claims.map(async c => ({
          record: await record(c),
          route: await view(ledger, 'jury_assignment', c.id),
          balance: await view(ledger, 'get_points', c.claim.wallet),
        })));
        const before = await snapshot();
        const stale = structuredClone(inputs);
        stale[3][1] += ' ';
        await write('executor', ledger, 'advance_juries', stale,
          'evidence witness does not match the registered digest');
        assert.deepEqual(await snapshot(), before);
        log('cycle-rollback', {stage, ids: ids(claims)});
      }
      await send(stage, [...items, ...next, ...prior], ledger, 'advance_juries', inputs);
      await Promise.all([...prior.map(credited), ...items.map(provisional), ...next.map(assignment)]);
    } else {
      assert.equal(op, 'confirm');
      await afterWindow(items);
      await send(stage, items, ledger, 'confirm_pair', mergeArgs(items));
      await Promise.all(items.map(credited));
    }
  }

  if (stream) {
    const {runJuryStream} = await import('../../github/jury-stream.mjs');
    const {verifyFinalizedJuryDecision} = await import('../../github/jury-authority.mjs');
    const ready = new Set();
    const votes = new Map(), imports = new Map(), events = new Map();
    const run = () => runJuryStream({
      ledger, pool, juries, claims, view, compatible, ...journal,
      async write(operation) {
        const tx = await action(operation);
        assert.ok(seen.has(tx.hash));
        if (operation.method === 'judge') votes.set(operation.ids[0], tx.hash);
        if (operation.stage.startsWith('advance:')) {
          const {method, args} = operation;
          const imported = method === 'accept_jury' ? [args[0]] : args[0];
          for (const id of imported) imports.set(id, {importTx:tx.hash, importCall:{method, args}});
        }
        log('finalized', {stage: operation.stage, ids: operation.ids, label: operation.method,
          receipt: shortReceipt(tx.receipt), recovery: operation.recoverOnly === true});
        return tx;
      },
      async onProvisional(event) {
        const {claim, record, jury, index, review, registration} = event;
        assert.deepEqual(claim, claims[index]);
        assert.ok(juries.includes(jury));
        assert.equal(record.credited_points, '0');
        assert.equal(record.verdict.award, '225');
        assert.equal(record.verdict.accept, true);
        const {status, ...route} = await view(ledger, 'jury_assignment', claim.id);
        assert.equal(status, 'consumed');
        assert.equal(route.jury, jury);
        assert.deepEqual(review, {route: {...route, round: 0}, judgeTx: votes.get(claim.id), ...imports.get(claim.id)});
        assert.ok(seen.has(registration.hash));
        if (events.has(claim.id)) assert.deepEqual(event, events.get(claim.id));
        events.set(claim.id, structuredClone(event));
        routes.set(claim.id, route);
        await provisional(claim);
        ready.add(claim.id);
      },
    });
    const {rows} = await run();
    assert.deepEqual(rows.map(row => row.status), claims.map(() => 'provisional'));
    assert.equal(ready.size, claims.length);
    log('stream-drained', {rows});
    const sent = seen.size;
    assert.deepEqual((await run()).rows, rows);
    assert.equal(seen.size, sent);
    log('stream-replayed', {newBroadcasts: seen.size - sent});
    if (compatible) {
      const client = {
        getChainId: () => clients.executor.getChainId(),
        getTransaction: query => clients.executor.getTransaction(query),
        readContract: ({address, functionName, args, transactionHashVariant}) => {
          assert.equal(transactionHashVariant, 'latest-final');
          return view(address, functionName, ...args);
        },
      };
      for (const c of claims) {
        const proof = await verifyFinalizedJuryDecision({
          client, ...c, ledger, pool, juries, chainId: 61999, policy: c.claim.policy,
          sender: clients.executor.account.address, route: {...routes.get(c.id), round: 0},
          judgeTx: votes.get(c.id), ...imports.get(c.id),
        });
        assert.equal(proof.status, 'provisional');
        assert.equal(proof.accept, true);
        assert.equal(proof.deadlineSeconds, deadlines.get(c.id));
      }
      log('verified-dual-receipts', {ids: ids(claims)});
      // Exercise V6's actual worker settlement for two claims. Keep the
      // other pairs for the batched confirmation recovery check below.
      const {settleLocal} = await import('./settlement.mjs');
      await afterWindow(groups[0]);
      for (const c of groups[0]) {
        await settleLocal({event:events.get(c.id), ledger, pool, juries, client, executor:wrapped.executor,
          journal, merge:commits([c])[0], log});
        await credited(c);
      }
    }
    // Fixture-only synthetic merges. The controller never signs a credit.
    for (const [i, group] of groups.entries()) {
      if (compatible && i === 0) continue;
      await afterWindow(group);
      await send('confirm:' + i, group, ledger, 'confirm_pair', mergeArgs(group));
      for (const c of group) await credited(c);
    }
  } else {
    for (const [index, row] of schedule.entries()) {
      log('wave', {index, row});
      await together(row.map(step));
    }
  }
  const balances = () => Promise.all(claims.map(c => view(ledger, 'get_points', c.claim.wallet)));
  const paid = await balances();
  for (const p of paid) {
    assert.equal(p.points, '225');
    assert.equal(p.total_awarded, String((claims.length + previousCount) * 225));
    assert.equal(p.total_reserved_points, '0');
  }
  // Recover the combined transaction from disk after later on-chain changes.
  const middle = results.get(stream ? 'confirm:1' : 'advance:1'), sent = seen.size;
  const recovered = await action({...middle.operation, recoverOnly: true});
  assert.equal(recovered.hash, middle.hash);
  assert.equal(seen.size, sent);
  log('recovered', {stage: middle.operation.stage, hash: recovered.hash});
  const args = mergeArgs(groups.at(-1));
  await write('executor', ledger, 'confirm_pair', args);
  assert.deepEqual(await balances(), paid);
  log('passed', {ledger, pool, juries, points: paid.map(p => p.points), replayChangedBalances: false});
}

async function together(tasks) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find(item => item.status === 'rejected');
  if (failure) throw failure.reason;
}
