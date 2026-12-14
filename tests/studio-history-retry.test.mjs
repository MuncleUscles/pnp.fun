import test from 'node:test';
import assert from 'node:assert/strict';
import { abi } from 'genlayer-js';
import { operatorHistory } from '../github/studio-history.mjs';
import { journaledTransaction } from '../github/journaled-transaction.mjs';
import { recoverExecutorOperation } from '../github/research-recovery.mjs';

const address = '0x' + '1'.repeat(40), sender = '0x' + '2'.repeat(40);
const since = Date.parse('2026-12-11T12:00:00Z');
const fresh = { address, sender, since, complete: false };
const method = 'register', args = ['{"id":"c1"}'];
const calldata = Buffer.from(abi.calldata.encode({ method, args }));
const row = i => ({ hash: '0x' + i.toString(16).padStart(64, '0'), type: 2,
  from_address: sender, to_address: address, created_at: new Date(since + 1000 - i).toISOString(),
  data: { calldata: calldata.toString('base64') } });
const page = (transactions, number = 1, total = transactions.length) => Response.json({
  transactions, pagination: { page: number, limit: 20, total, totalPages: Math.ceil(total / 20) },
});
const gateway = (status = 503, headers) => new Response('unavailable', { status, headers });

function mock(t, responses) {
  const calls = [], pauses = [];
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.origin, 'https://explorer-studio.genlayer.com');
    calls.push(Object.fromEntries(url.searchParams));
    assert.ok(responses.length, 'unexpected extra request');
    return responses.shift();
  });
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    pauses.push(ms);
    callback();
  });
  return { calls, pauses };
}

function transaction(client, transactions = {}) {
  return journaledTransaction({ client: { account: { address: sender }, ...client }, transactions,
    address, sender, method, args, stage: method, save: async () => {}, notBefore: since });
}

test('a brief explorer 503 on a fresh registration recovers the exact receipt without any signature', async t => {
  const { calls, pauses } = mock(t, [gateway(), page([row(1)])]);
  const receipt = { hash: row(1).hash, from_address: sender, to_address: address,
    statusName: 'FINALIZED', result: 6, result_name: 'MAJORITY_AGREE', leader_only: false,
    data: { calldata: { raw: [...calldata] } },
    consensus_data: { leader_receipt: [{ execution_result: 'SUCCESS' }] } };
  const entry = await transaction({ writeContract: assert.fail,
    getTransaction: async ({ hash }) => { assert.equal(hash, receipt.hash); return receipt; } });
  assert.equal(entry.hash, receipt.hash);
  assert.deepEqual(calls, Array(2).fill({ address, search: sender, page: '1', limit: '20' }));
  assert.equal(pauses.length, 1);
  assert.ok(pauses[0] >= 2000 && pauses[0] <= 2500);
});

test('one page retry per scan including a valid prepend restart, with no partial result', async t => {
  const first = Array.from({ length: 20 }, (_, i) => row(i + 1));
  const { calls, pauses } = mock(t, [
    page(first, 1, 21), gateway(502), page([row(20), row(21)], 2, 22), gateway(504),
  ]);
  await assert.rejects(operatorHistory({}, fresh), { code: 'STUDIO_READ_BUSY', message: 'Studio history HTTP 504' });
  assert.deepEqual(calls.map(c => c.page), ['1', '2', '2', '1']);
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(pauses.length, 1);
});

test('a prolonged outage falls back to bounded executor recovery without creating an intent', async t => {
  const { calls, pauses } = mock(t, Array.from({ length: 6 }, () => gateway()));
  const transactions = {}, restarts = [];
  await assert.rejects(recoverExecutorOperation(() => transaction({ writeContract: assert.fail }, transactions),
    { env: {}, batch: true, wait: ms => restarts.push(ms), warn() {} }), { code: 'STUDIO_READ_BUSY' });
  assert.deepEqual(transactions, {});
  assert.equal(calls.length, 6);
  assert.equal(pauses.length, 3);
  assert.equal(restarts.length, 2);
});

test('a retry cannot make ambiguous history or a lost broadcast safe to sign again', async t => {
  const { calls, pauses } = mock(t, [gateway(), page([row(1), row(2)]), gateway(), page([]), gateway()]);
  const ambiguous = {}, uncertain = {};
  await assert.rejects(transaction({ writeContract: assert.fail }, ambiguous), { code: 'AMBIGUOUS_STUDIO_HISTORY' });
  assert.equal(ambiguous.register.ambiguousHistory, true);
  let sends = 0;
  const client = { writeContract: async () => { sends++; throw new TypeError('fetch failed'); } };
  await assert.rejects(transaction(client, uncertain), /fetch failed/);
  const saved = structuredClone(uncertain);
  await assert.rejects(transaction(client, uncertain), { code: 'STUDIO_READ_BUSY' });
  assert.deepEqual(uncertain, saved);
  assert.equal(sends, 1);
  assert.deepEqual(calls.map(c => c.limit), ['20', '20', '20', '20', '4']);
  assert.equal(pauses.length, 2);
});

test('no local retry for a cooldown, quota, malformed response, unbounded scan or custom reader', async t => {
  const { calls, pauses } = mock(t, [
    gateway(503, { 'Retry-After': '60' }), gateway(429), gateway(500), new Response('{bad'), page([{}]), gateway(),
  ]);
  for (const pattern of [/503/, /429/, /500/, SyntaxError, /Invalid or overlapping/])
    await assert.rejects(operatorHistory({}, fresh), pattern);
  await assert.rejects(operatorHistory({}, { address, sender }), /503/);
  let attempts = 0;
  const reader = { readOperatorHistory: async () => { attempts++; throw Error('Studio history HTTP 503'); } };
  await assert.rejects(operatorHistory(reader, fresh), /503/);
  assert.equal(attempts, 1);
  assert.equal(calls.length, 6);
  assert.deepEqual(pauses, []);
});
