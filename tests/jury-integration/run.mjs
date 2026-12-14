// Disposable Studio only. --check is offline. --run uses this pilot's local mocks.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {isDeepStrictEqual, parseArgs} from 'node:util';

const {values} = parseArgs({options: {check: {type: 'boolean'}, run: {type: 'boolean'}, serial: {type: 'boolean'},
  six: {type: 'boolean'}, pipeline: {type: 'boolean'}, accepted: {type: 'boolean'}, rollback: {type: 'boolean'},
  stream: {type: 'boolean'}, cutover: {type: 'boolean'}, paired: {type: 'boolean'}, port: {type: 'string', default: '14108'}}});
assert.ok(Boolean(values.check) !== Boolean(values.run), 'Specify --check or --run');
assert.ok(!(values.serial && values.paired), '--serial and --paired cannot be combined');
assert.ok(!values.pipeline || !(values.serial || values.paired || values.six), '--pipeline must run alone');
assert.ok(!values.stream || !(values.serial || values.paired || values.six || values.pipeline), '--stream must run alone');
assert.ok(!values.cutover || values.stream, '--cutover requires --stream');
assert.ok(!values.six || values.serial, '--six requires --serial');
assert.ok(!values.accepted || (values.serial && values.six), '--accepted requires --serial --six');
assert.ok(!values.rollback || values.pipeline, '--rollback requires --pipeline');
const mode = {serial: Boolean(values.serial), paired: Boolean(values.paired),
  pipeline: Boolean(values.pipeline), stream: Boolean(values.stream), cutover: Boolean(values.cutover),
  six: Boolean(values.six || values.pipeline || values.stream), accepted: Boolean(values.accepted),
  rollback: Boolean(values.rollback)};
assert.ok(/^[1-9][0-9]{3,4}$/.test(values.port) && Number(values.port) <= 65535, 'Invalid loopback port');
const endpoint = 'http://127.0.0.1:' + values.port + '/api';
const transport = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const target = input instanceof Request ? input.url : String(input);
  assert.ok(values.run && target === endpoint, 'Only the explicitly selected loopback Studio is allowed');
  assert.ok(!process.env.NODE_USE_ENV_PROXY && !process.execArgv.includes('--use-env-proxy')
    && !process.env.NODE_OPTIONS?.includes('--use-env-proxy'), 'Disable the Node environment proxy');
  return transport(input, {...init, redirect: 'error', signal: AbortSignal.timeout(60000)});
};

const {createAccount, generatePrivateKey} = await import('genlayer-js');
const {getAddress} = await import('viem');
const {createStudioClient} = await import('../../src/studio-client.mjs');
const {digest, validateClaim} = await import('../../src/security.mjs');
const {acceptedOutcome, verifyFinalizedOutcome, verifyReceipt, verifyReceiptCall} = await import('../../src/studio.mjs');
const {dispatchParallelJuries} = await import('../../github/parallel-jury.mjs');
const {requireOpenRecord} = await import('../../github/open-worker.mjs');
const {retry, studioTransactionStatus} = await import('../../github/runtime.mjs');
const {shortReceipt} = await import('../../github/receipt-form.mjs');
const root = path.resolve(import.meta.dirname, '../..');
const pilot = path.join(root, mode.cutover ? '.data/jury-compatible' : '.data/jury-pilot');
const code = {
  ledger: fs.readFileSync(values.serial || mode.cutover ? path.join(root, 'contracts/research_v6.py') : path.join(pilot, 'ledger.py'), 'utf8'),
  ...(mode.cutover ? {upgrade: fs.readFileSync(path.join(pilot, 'ledger.py'), 'utf8')} : {}),
  pool: fs.readFileSync(path.join(root, 'contracts/jury_pool.py'), 'utf8'),
  jury: fs.readFileSync(path.join(pilot, 'jury.py'), 'utf8'),
};
for (const source of Object.values(code)) assert.match(source, /^# \{ "Depends": "py-genlayer:[0-9a-z]{52}" \}/);
const roles = ['verifier', 'executor', 'upgrader', 'first', 'second'];
if (mode.six) roles.push('third', 'fourth', 'fifth', 'sixth');
if (mode.cutover) roles.push('historical', 'submitted');
const accounts = Object.fromEntries(roles.map(role => [role, createAccount(generatePrivateKey())]));
const addressOf = role => accounts[role].address.toLowerCase();
const sender = addressOf('executor');
function fixtures(ledger) {
  const result = JSON.parse(execFileSync(process.env.PYTHON || 'python3', [
    '-B', path.join(import.meta.dirname, 'fixtures.py'), ledger, ...roles.map(addressOf),
  ], {cwd: root, env: {PATH: process.env.PATH}, encoding: 'utf8'}));
  for (const {id, claim, evidenceJSON} of result.claims) {
    validateClaim(claim, {domain: 'jury.localhost', chainId: 61999, contract: ledger, policy: result.config.policy, branch: 'research'});
    const evidence = JSON.parse(evidenceJSON);
    assert.equal(evidence.id, id);
    assert.equal(evidence.claim_digest, digest(claim));
    assert.equal(evidence.bundle_hash, digest(evidence.proof));
    assert.equal(evidence.verification, 'verified');
    assert.equal(evidence.evidence_kind, 'formal');
  }
  return result;
}

const {config, claims: sample} = fixtures('0x' + '1'.repeat(40));
if (mode.cutover) {
  assert.equal(sample.length, 8);
  assert.match(code.upgrade, /def index_jury_history\(/);
  assert.ok(Buffer.byteLength(code.upgrade) <= 524288);
  config.freeze_on_deploy = false;
  config.initial_code_hash = digest(code.ledger);
}
const responses = {};
for (const {id} of sample) {
  const verdict = {accept: true, novelty: 1, significance: 1, reusability: 2, evidence_refs: [id],
    reason: 'Useful known infrastructure contributes incremental value under the fixed research objective.'};
  const audit = {supported: true, evidence_refs: [id],
    reason: 'The cited contribution supports the proposed decision and its credit under the stated research rubric.'};
  responses[`Return JSON only with fields accept.-"required_submission_reference": "${id}"`] = JSON.stringify(verdict);
  responses[`"required_audit_refs": %["${id}"%]`] = JSON.stringify(audit);
}
const plugin = {api_key_env_var: 'OPENAIKEY', api_url: 'http://127.0.0.1:1',
  mock_response: {response: responses, eq_principle_prompt_comparative: {}, eq_principle_prompt_non_comparative: {}},
  mock_web_response: {nondet_web_request: {}}};
const mockValidator = [8, 'openai', 'gpt-4o', {}, 'openai-compatible', plugin];
function checkValidators(validators) {
  assert.ok(Array.isArray(validators) && validators.length === 5, 'Expected exactly five pilot validators');
  const addresses = new Set();
  for (const {stake, provider, model, config, plugin, plugin_config, address} of validators) {
    assert.ok(isDeepStrictEqual([stake, provider, model, config, plugin, plugin_config], mockValidator),
      'Unexpected validator configuration. Use a disposable Studio with zero validators or the exact pilot mocks');
    addresses.add(getAddress(address));
  }
  assert.equal(addresses.size, 5);
}
function deadlineSeconds(value) {
  // Studio may represent the contract's native timestamp as a decimal string.
  const seconds = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  assert.ok(Number.isSafeInteger(seconds) && seconds > 0, 'Invalid finalized deadline');
  return seconds;
}
const hashes = Object.fromEntries(Object.entries(code).map(([name, source]) => [name, digest(source)]));
if (values.check) {
  if (mode.pipeline || mode.stream) {
    const {planJuryGroups, jurySchedule} = await import('../../github/jury-pipeline.mjs');
    const {runPipeline} = await import('./pipeline.mjs');
    assert.equal(typeof runPipeline, 'function');
    const plan = planJuryGroups({ledger: sample[0].claim.contract, pool: '0x' + '2'.repeat(40), claims: sample});
    assert.deepEqual(plan.held, []);
    assert.deepEqual(plan.groups.flat(), sample);
    if (mode.pipeline) assert.equal(jurySchedule(plan.groups.length).length, 10);
    if (mode.stream) {
      const {runJuryStream} = await import('../../github/jury-stream.mjs');
      const pool = '0x' + '2'.repeat(40);
      const juries = ['3','4','5','6'].map(n => '0x' + n.repeat(40));
      const halted = await runJuryStream({
        compatible: mode.cutover,
        ledger: sample[0].claim.contract, pool, juries, claims: sample,
        signal: AbortSignal.abort(), load: () => null, save: () => assert.fail('Unexpected write'),
        write: () => assert.fail('Unexpected broadcast'),
        view: (address, method) => {
          assert.equal(address, sample[0].claim.contract);
          assert.equal(method, 'jury_config');
          return {pool, juries};
        },
      });
      assert.equal(halted.stopped, true);
      assert.deepEqual(halted.rows, sample.map(({id}) => ({id, status: 'queued'})));
    }
  }
  const mocks = roles.slice(0, 5).map(role => ({
    address: addressOf(role), stake: 8, provider: 'openai', model: 'gpt-4o', config: {},
    plugin: 'openai-compatible', plugin_config: structuredClone(plugin),
  }));
  checkValidators(mocks);
  assert.throws(() => checkValidators(mocks.slice(0, 4)), /exactly five/);
  mocks[2].plugin_config.mock_response.response = {};
  assert.throws(() => checkValidators(mocks), /Unexpected validator configuration/);
  assert.equal(deadlineSeconds('1800000000'), deadlineSeconds(1800000000));
  assert.throws(() => deadlineSeconds('1800000000.1'), /Invalid finalized deadline/);
  console.log(JSON.stringify({offline: true, ...mode, hashes, claims: sample.map(c => c.id), rpcRequests: 0}));
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(pilot, 'run-'));
function log(event, details) {
  const line = JSON.stringify({event, at: Date.now(), ...details});
  fs.appendFileSync(path.join(dir, 'events.jsonl'), line + '\n', {flush: true});
  console.log(line);
}
let rpcId = 0;
async function rpc(method, params = []) {
  const id = ++rpcId;
  const response = await fetch(endpoint, {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id, method, params})});
  assert.ok(response.ok, method + ' HTTP ' + response.status);
  const body = await response.json();
  assert.ok(body.id === id && !body.error && Object.hasOwn(body, 'result'), method + ' RPC failed');
  return body.result;
}
const clients = Object.fromEntries(['verifier', 'executor', 'upgrader'].map(role =>
  [role, createStudioClient({account: accounts[role], endpoint})]));
const reader = clients.executor;
const deployed = new Set();
const history = [];
function target(address) {
  assert.ok(deployed.has(address), 'Target was not deployed by this run');
  return getAddress(address);
}
// Bound concurrent snapshot reads on the loopback relay. Retrying a failed
// read is safe. Never retry a broadcast on a transport error.
let reads = Promise.resolve();
const starts = new Map();
async function localView(request) {
  // The disposable v0.123.9 node caps gen_call per destination. During
  // recovery there are no intervening broadcasts to spread these reads out.
  if (mode.stream) {
    const times = starts.get(request.address) ?? [];
    while (times.length >= 18) {
      const delay = times[0] + 10100 - Date.now();
      if (delay > 0) await sleep(delay);
      else times.shift();
    }
    times.push(Date.now());
    starts.set(request.address, times);
  }
  return reader.readContract(request);
}
const view = (address, functionName, ...args) => {
  const request = {address: target(address), functionName, args, transactionHashVariant: 'latest-final'};
  const answer = reads.then(() => retry(() => localView(request)));
  reads = answer.catch(() => {});
  return answer;
};

async function wait(hash, role, label, details = {}, early) {
  assert.match(hash, /^0x[0-9a-f]{64}$/i);
  log('sent', {hash, role, label, ...details});
  const stop = Date.now() + 600000;
  do {
    const tx = await retry(() => reader.getTransaction({hash}));
    const status = studioTransactionStatus(tx);
    if (early && status === 'ACCEPTED' && acceptedOutcome(tx, early.expected)) {
      verifyReceiptCall(tx, early.expected);
      assert.equal(tx.from_address.toLowerCase(), addressOf(role));
      log('accepted', {label, hash});
      early.release();
      early = null;
    }
    if (status === 'FINALIZED') {
      assert.equal(tx.hash.toLowerCase(), hash.toLowerCase());
      assert.equal(tx.from_address.toLowerCase(), addressOf(role));
      log('finalized', {label, receipt: shortReceipt(tx), ...details});
      return tx;
    }
    assert.ok(!['CANCELED', 'UNDETERMINED', 'LEADER_TIMEOUT', 'VALIDATORS_TIMEOUT'].includes(status), label + ' ' + status);
    await sleep(1200);
  } while (Date.now() < stop);
  throw Error('Finality timeout ' + label + ' ' + hash);
}
// An accepted call can release the sender while its receipt is still pending.
// Always join all finality checks before reading state, even on an earlier failure.
async function acceptedSeries(ledger, calls) {
  const pending = [];
  let failure;
  try {
    for (const [role, method, args] of calls) {
      if (failure) break;
      const hash = await clients[role].writeContract({address: target(ledger), functionName: method, args, leaderOnly: false});
      const expected = {hash, address: ledger, method, args, independent: method === 'adjudicate'};
      const ready = Promise.withResolvers();
      pending.push(wait(hash, role, method, {}, {expected, release: ready.resolve})
        .then(tx => verifyReceipt(tx, expected))
        .catch(error => { failure ??= error; })
        .finally(ready.resolve));
      await ready.promise;
    }
  } finally {
    await Promise.all(pending);
  }
  if (failure) throw failure;
}

async function deploy(name, args) {
  const hash = await clients.upgrader.deployContract({code: code[name], args, leaderOnly: false});
  const tx = await wait(hash, 'upgrader', 'deploy-' + name);
  verifyFinalizedOutcome(tx);
  const address = getAddress(tx.data?.contract_address || tx.to_address).toLowerCase();
  assert.ok(address !== '0x' + '0'.repeat(40) && !deployed.has(address) && !roles.map(addressOf).includes(address));
  deployed.add(address);
  log('deployed', {name, hash, address});
  return address;
}
async function write(role, address, method, args, expectedError) {
  const hash = await clients[role].writeContract({address: target(address), functionName: method, args, leaderOnly: false});
  const tx = await wait(hash, role, method);
  const expected = {hash, address, method, args};
  if (expectedError) {
    verifyFinalizedOutcome(tx, {execution: 'ERROR'});
    verifyReceiptCall(tx, expected);
    const result = [tx.consensus_data.leader_receipt].flat()[0].result;
    assert.ok(['rollback', 'contract_error'].includes(result.status));
    assert.equal(result.payload.replace(/^UserError: /, ''), expectedError);
    log('expected-rejection', {hash, method, expectedError});
  } else verifyReceipt(tx, {...expected, independent: method === 'adjudicate'});
  if (role === 'executor') history.push({hash, type: 2, from_address: sender, to_address: address,
    data: {calldata: Buffer.from(tx.data.calldata.raw).toString('base64')}});
}

// Only this process knows the new executor. Recover its two prepared assignments
// from real local receipts, without contacting the public transaction explorer.
async function review(ledger, pool, juries, claims) {
  const pending = new Map();
  let overlap = false;
  const client = {
    account: reader.account, getChainId: () => reader.getChainId(),
    readContract: call => reader.readContract({...call, address: target(call.address)}),
    readOperatorHistory: async query => {
      assert.equal(query.sender, sender);
      return history.filter(row => row.to_address === query.address);
    },
    async writeContractWithIntent(call, beforeSign) {
      assert.ok(['judge', 'accept_jury'].includes(call.functionName), 'Prepared calls must be recovered');
      const hash = await reader.writeContractWithIntent({...call, address: target(call.address)}, beforeSign);
      const event = {label: call.functionName, id: call.args[0], address: call.address, hash};
      log('sent', event);
      pending.set(hash, event);
      if ([...pending.values()].filter(e => e.label === 'judge').length === 2) overlap = true;
      return hash;
    },
    async getTransaction({hash}) {
      const tx = await reader.getTransaction({hash});
      if (pending.has(hash) && studioTransactionStatus(tx) === 'FINALIZED') {
        log('finalized', {...pending.get(hash), receipt: shortReceipt(tx)});
        pending.delete(hash);
      }
      return tx;
    },
  };
  const file = key => path.join(dir, digest(key) + '.json');
  const io = {client,
    load: key => fs.existsSync(file(key)) ? JSON.parse(fs.readFileSync(file(key), 'utf8')) : null,
    save(key, journal) {
      const dest = file(key);
      fs.writeFileSync(dest + '.tmp', JSON.stringify(journal), {flush: true});
      fs.renameSync(dest + '.tmp', dest);
    },
  };
  const rows = await dispatchParallelJuries({ledger, pool, sender, juries, claims, io});
  log('reviews', {rows, overlappingWaits: overlap});
  assert.deepEqual(rows.map(row => row.status), ['provisional', 'provisional']);
  assert.deepEqual(rows.map(row => row.jury), juries);
  assert.ok(overlap && pending.size === 0, 'Did not observe two outstanding jury transactions');
}

// Cost comparison only. Batch deterministic transitions, keep independent votes.
async function pairedReview(ledger, pool, juries, claims) {
  const keys = claims.map(c => c.id), evidence = claims.map(c => c.evidenceJSON);
  assert.deepEqual(keys, ['s1', 's2']);
  await write('verifier', ledger, 'register_pair', [evidence]);
  await write('executor', pool, 'reserve_pair', [ledger, keys]);
  await write('executor', ledger, 'assign_pair', [keys, evidence]);
  const assignments = await Promise.all(claims.map(async ({id, evidenceJSON}, index) => {
    const binding = {ledger, pool, key: id, digest: digest(evidenceJSON)};
    const {statement_hash, bundle_hash, artifact_hash} = JSON.parse(evidenceJSON);
    assert.deepEqual(await view(pool, 'reservation', ledger, id), {...binding, statement_hash, bundle_hash, artifact_hash});
    const {status, context, round, ...route} = await view(ledger, 'jury_assignment', id);
    assert.deepEqual(route, {...binding, jury: juries[index]});
    assert.equal(status, 'assigned');
    assert.match(context, /^[a-f0-9]{64}$/);
    assert.ok(round === 0 || round === '0');
    return {...route, context, round};
  }));
  // Only signing and broadcasting are serialized. Start polling each hash
  // immediately, so the second broadcast must finish before the first wait ends.
  let broadcast = Promise.resolve(), waiting = 0, overlap = false;
  const rows = await Promise.all(claims.map(async ({id, evidenceJSON}, i) => {
    const address = assignments[i].jury, args = [id, evidenceJSON];
    broadcast = broadcast.then(() => reader.writeContract({
      address: target(address), functionName: 'judge', args, leaderOnly: false,
    }));
    const hash = await broadcast;
    if (++waiting === 2) overlap = true;
    const tx = await wait(hash, 'executor', 'judge', {id, address, hash}).finally(() => waiting--);
    verifyReceipt(tx, {hash, address, method: 'judge', args, independent: true});
    const {verdict, ...route} = await view(address, 'result', id);
    assert.deepEqual(route, assignments[i]);
    assert.equal(verdict.accept, true);
    assert.deepEqual(verdict.evidence_refs, [id]);
    return {id, jury: address, hash};
  }));
  assert.ok(overlap, 'Did not observe two outstanding jury transactions');
  await write('executor', ledger, 'accept_pair', [keys, evidence]);
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(await view(ledger, 'jury_assignment', row.id), {...assignments[i], status: 'consumed'});
  }
  log('reviews', {rows, overlappingWaits: overlap});
}

// Exercise the real code replacement on an ephemeral localhost deployment.
// One serial credit and one outstanding registration both predate the change.
async function serialFixtureCredit(ledger, c) {
  await write('executor', ledger, 'adjudicate', [c.id, 0, c.evidenceJSON]);
  const record = await view(ledger, 'get', c.id);
  assert.equal(record.status, 'provisional');
  assert.equal(record.verdict.accept, true);
  const waitMs = deadlineSeconds(record.deadline) * 1000 - Date.now() + 2000;
  assert.ok(waitMs < 120000, 'Unexpected serial challenge window');
  if (waitMs > 0) await sleep(waitMs);
  await write('executor', ledger, 'confirm_merge', [c.id, c.claim.head, digest('merge:' + c.id).slice(0, 40)]);
  assert.equal((await view(ledger, 'get', c.id)).credited_points, '225');
}
async function upgradeFixture(ledger, prior) {
  const [credited, pending] = prior;
  await write('verifier', ledger, 'register', [credited.evidenceJSON]);
  await serialFixtureCredit(ledger, credited);
  await write('verifier', ledger, 'register', [pending.evidenceJSON]);
  const snapshot = () => Promise.all(prior.flatMap(c =>
    [view(ledger, 'get', c.id), view(ledger, 'get_points', c.claim.wallet)]));
  const before = await snapshot();
  assert.equal(before[2].status, 'submitted');
  const previous = await view(ledger, 'get_upgrade_state');
  assert.equal(previous.current_code_hash, hashes.ledger);
  assert.equal(previous.upgrades_frozen, false);
  await write('upgrader', ledger, 'upgrade_code', [new TextEncoder().encode(code.upgrade), hashes.upgrade]);
  assert.deepEqual(await view(ledger, 'get_upgrade_state'), {...previous, code_revision: '2', current_code_hash: hashes.upgrade});
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await view(ledger, 'jury_config'), {});
}
async function activateFixture(ledger, prior) {
  await write('executor', ledger, 'index_jury_history', [16]);
  const blocked = await view(ledger, 'jury_cutover');
  assert.equal(Number(blocked.indexed_records), 1);
  assert.equal(blocked.enabled, false);
  await write('upgrader', ledger, 'set_jury_intake', [true], 'drain and index complete native history first');
  const pending = prior[1], commitment = digest(pending.evidenceJSON);
  assert.deepEqual(await view(ledger, 'jury_serial_holds'), {blocked: pending.id, held: {}});
  await write('upgrader', ledger, 'adopt_serial_claim', [pending.id, commitment]);
  assert.deepEqual(await view(ledger, 'jury_serial_holds'), {blocked: '', held: {[pending.id]: commitment}});
  await write('executor', ledger, 'index_jury_history', [16]);
  const indexed = await view(ledger, 'jury_cutover');
  for (const field of ['records', 'indexed_records']) assert.equal(Number(indexed[field]), 2);
  for (const field of ['credits', 'indexed_credits']) assert.equal(Number(indexed[field]), 1);
  await write('upgrader', ledger, 'set_jury_intake', [true]);
  assert.equal((await view(ledger, 'jury_cutover')).enabled, true);
  assert.equal(await view(ledger, 'jury_enrolled', pending.id), false);
  await serialFixtureCredit(ledger, pending);
  assert.deepEqual(await view(ledger, 'jury_serial_holds'), {blocked: '', held: {}});
}

async function run() {
  log('local-only', {endpoint, hashes, dir, ...mode});
  const pipeline = mode.pipeline || mode.stream ? await import('./pipeline.mjs') : null;
  assert.equal(Number(await rpc('eth_chainId')), 61999);
  assert.equal(await reader.getChainId(), 61999);
  const existing = await rpc('sim_getAllValidators');
  if (Array.isArray(existing) && existing.length === 0) {
    for (let i = 0; i < 5; i++) await rpc('sim_createValidator', mockValidator);
    checkValidators(await rpc('sim_getAllValidators'));
  } else checkValidators(existing);
  log('validators', {reused: existing.length === 5, count: 5});
  for (const role of Object.keys(clients)) await rpc('sim_fundAccount', [addressOf(role), 1e20]);

  const ledger = await deploy('ledger', [JSON.stringify(config)]);
  const {claims} = fixtures(ledger);
  const prior = mode.cutover ? claims.splice(6, 2) : [];
  if (mode.cutover) await upgradeFixture(ledger, prior);
  if (mode.accepted) {
    await acceptedSeries(ledger, [
      ...claims.map(({evidenceJSON}) => ['verifier', 'register', [evidenceJSON]]),
      ...claims.map(({id, evidenceJSON}) => ['executor', 'adjudicate', [id, 0, evidenceJSON]]),
    ]);
    return settle(ledger, claims, null, []);
  }
  if (values.serial) {
    for (const {evidenceJSON} of claims) await write('verifier', ledger, 'register', [evidenceJSON]);
    for (const {id, evidenceJSON} of claims) await write('executor', ledger, 'adjudicate', [id, 0, evidenceJSON]);
    return settle(ledger, claims, null, []);
  }
  const pool = await deploy('pool', [sender, [ledger]]);
  const juries = [];
  for (let i = 0; i < (mode.stream ? 4 : 2); i++) juries.push(await deploy('jury', [ledger, sender]));
  await write('upgrader', ledger, 'configure_juries', [pool, juries]);
  assert.deepEqual(await view(ledger, 'jury_config'), {pool, juries});
  if (mode.cutover) await activateFixture(ledger, prior);
  if (pipeline) {
    await pipeline.runPipeline({ledger, pool, juries, claims, write, view, target,
      log, deadlineSeconds, requireOpenRecord, digest, dir, clients, rollback: mode.rollback,
      stream: mode.stream, compatible: mode.cutover, previousCount: prior.length});
    if (mode.cutover) {
      await write('upgrader', ledger, 'set_jury_intake', [false]);
      const state = await view(ledger, 'jury_cutover');
      assert.equal(state.enabled, false);
      assert.equal(Number(state.pending), 0);
      for (const c of prior) {
        assert.equal((await view(ledger, 'get', c.id)).status, 'credited');
        assert.equal((await view(ledger, 'get_points', c.claim.wallet)).points, '225');
        assert.equal(await view(ledger, 'jury_enrolled', c.id), false);
      }
      log('cutover-verified', {preserved: prior.map(c => c.id), state});
    }
    return;
  }
  if (values.paired) {
    await pairedReview(ledger, pool, juries, claims);
    return settle(ledger, claims, pool, juries);
  }
  for (const {evidenceJSON} of claims) await write('verifier', ledger, 'register', [evidenceJSON]);
  for (const {id, evidenceJSON} of claims) {
    await write('executor', pool, 'reserve', [ledger, id]);
    await write('executor', ledger, 'assign_jury', [id, evidenceJSON]);
  }
  const first = await view(ledger, 'jury_assignment', 's1');
  assert.equal(first.jury, juries[0]);
  assert.equal((await view(ledger, 'jury_assignment', 's2')).jury, juries[1]);
  await write('executor', juries[1], 'judge', ['s1', claims[0].evidenceJSON], 'wrong jury or assigned evidence');
  assert.deepEqual(await view(juries[1], 'result', 's1'), {});
  assert.deepEqual(await view(ledger, 'jury_assignment', 's1'), first);

  await review(ledger, pool, juries, claims);
  await settle(ledger, claims, pool, juries);
}

async function settle(ledger, claims, pool, juries) {
  const records = await Promise.all(claims.map(({id}) => view(ledger, 'get', id)));
  for (const [i, r] of records.entries()) {
    if (values.paired || mode.six) requireOpenRecord(r, claims[i].evidenceJSON, {protocolVersion: 6});
    assert.equal(r.credited_points, '0');
    assert.equal(r.status, 'provisional');
    assert.equal(r.verdict.accept, true);
    assert.equal(r.verdict.award, '225');
  }
  assert.equal((await view(ledger, 'get_points', addressOf('first'))).total_awarded, '0');
  const waitMs = Math.max(...records.map(r => deadlineSeconds(r.deadline))) * 1000 - Date.now() + 2000;
  assert.ok(waitMs < 120000, 'Unexpected local dispute window or clock skew');
  if (waitMs > 0) await sleep(waitMs);
  const merges = claims.map(({id, claim}) => [id, claim.head, digest('merge:' + id).slice(0, 40)]);
  const confirm = values.paired ? 'confirm_pair' : 'confirm_merge';
  const batches = values.paired ? [[0, 1, 2].map(field => merges.map(row => row[field]))] : merges;
  const balances = () => Promise.all(claims.map(({claim}) => view(ledger, 'get_points', claim.wallet)));
  if (values.paired) {
    // The second item fails after the first would have paid. Verify atomic rollback.
    const [keys, heads, commits] = batches[0];
    const stale = digest('stale:' + keys[1]).slice(0, 40);
    assert.notEqual(stale, heads[1]);
    await write('executor', ledger, confirm, [keys, [heads[0], stale], commits], 'not approved or stale head');
    for (const points of await balances()) {
      assert.equal(points.points, '0');
      assert.equal(points.total_awarded, '0');
    }
    for (const key of keys) {
      const record = await view(ledger, 'get', key);
      assert.equal(record.status, 'provisional');
      assert.equal(record.credited_points, '0');
    }
    log('rollback-verified', {keys, credited: '0'});
  }
  if (mode.accepted) await acceptedSeries(ledger, batches.map(args => ['executor', confirm, args]));
  else for (const args of batches) await write('executor', ledger, confirm, args);
  const paid = await balances();
  for (const [i, points] of paid.entries()) {
    const record = await view(ledger, 'get', claims[i].id);
    assert.equal(record.status, 'credited');
    assert.equal(record.merge_commit, merges[i][2]);
    assert.equal(record.credited_points, '225');
    assert.equal(record.initial_paid, '180');
    assert.equal(record.reserve_returned, '45');
    assert.equal(points.points, '225');
    assert.equal(points.total_awarded, String(claims.length * 225));
    assert.equal(points.total_reserved_points, '0');
  }
  await write('executor', ledger, confirm, batches[0]);
  assert.deepEqual(await balances(), paid);
  log('passed', {ledger, pool, juries, points: paid.map(p => p.points), replayChangedBalances: false});
}

run().catch(error => {
  log('failed', {message: String(error.message).split('\n')[0].slice(0, 250)});
  process.exitCode = 1;
});
