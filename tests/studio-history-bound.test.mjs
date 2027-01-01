// Bounded operator-history scan: receipt recovery may stop at the first row older
// than the time before which its exact call cannot exist.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { abi } from 'genlayer-js';
import { readOperatorHistory, MAX_HISTORY_SCAN_ROWS } from '../github/studio-history.mjs';
import { recoverReceipt } from '../github/receipt-recovery.mjs';
import { isRepeatSafe, journaledTransaction } from '../github/journaled-transaction.mjs';
import { settleOpenImpact } from '../github/open-worker.mjs';
import { FinalizedExecutionError } from '../github/runtime.mjs';

const address = '0x' + '1'.repeat(40);
const sender = '0x' + 'a'.repeat(40);
const T0 = Date.parse('2026-12-11T12:00:00Z');
const calldata = Buffer.from(abi.calldata.encode({ method: 'adjudicate', args: ['id', 0] })).toString('base64');
const hashOf = index => '0x' + index.toString(16).padStart(64, '0');

// Row 0 is the newest. Rows are one minute apart unless `at` overrides the time.
function explorer(count, { at = index => T0 - index * 60_000, totals } = {}) {
  const pages = [];
  const rows = Array.from({ length: count }, (_, index) => {
    const time = at(index);
    return { hash: hashOf(index + 1), type: 2, from_address: sender, to_address: address, data: { calldata },
      ...(time === null ? {} : { created_at: new Date(time).toISOString().replace('Z', '123+00:00') }) };
  });
  const readPage = async ({ page, limit }) => {
    pages.push(page);
    const total = totals ? totals(pages.length) : count;
    return { pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      transactions: rows.slice((page - 1) * limit, page * limit) };
  };
  return { readPage, pages };
}

test('an unbounded scan reads every page and still refuses more than the row limit', async () => {
  const small = explorer(10);
  assert.equal((await readOperatorHistory({ address, sender }, small.readPage)).length, 10);
  assert.deepEqual(small.pages, [1, 2, 3]);
  const large = explorer(MAX_HISTORY_SCAN_ROWS + 1);
  await assert.rejects(readOperatorHistory({ address, sender }, large.readPage), /Incomplete or changing Studio history/);
  assert.deepEqual(large.pages, [1]);
});

test('a fresh scan uses one wide page through the first row strictly older than its bound', async () => {
  const history = explorer(5000);
  const rows = await readOperatorHistory({ address, sender, since: T0 - 5.5 * 60_000 }, history.readPage);
  assert.deepEqual(history.pages, [1]);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].hash, hashOf(1));
  const exact = explorer(5000);
  // The final row of page one equals the bound. A match can still be on page two.
  assert.equal((await readOperatorHistory({ address, sender, since: T0 - 19 * 60_000 }, exact.readPage)).length, 40);
  assert.deepEqual(exact.pages, [1, 2]);
});

test('a bound older than every row reads the whole history when it fits', async () => {
  const history = explorer(9);
  assert.equal((await readOperatorHistory({ address, sender, since: T0 - 3_600_000 }, history.readPage)).length, 9);
  assert.deepEqual(history.pages, [1]);
});

test('a bounded scan refuses a history with more rows inside the bound than the limit', async () => {
  const history = explorer(MAX_HISTORY_SCAN_ROWS + 40, { at: index => T0 - index });
  await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 3_600_000 }, history.readPage),
    /Incomplete or changing Studio history/);
  assert.equal(history.pages.length, MAX_HISTORY_SCAN_ROWS / 20);
});

test('wide pages fall back at the same offset without skipping or double-reading witnesses', async () => {
  const history = explorer(27), calls = [];
  const rows = await readOperatorHistory({ address, sender, since: T0 - 3_600_000 }, async request => {
    const { page, limit } = request;
    calls.push([page, limit]);
    if ((page === 2 && limit === 20) || (page === 7 && limit === 4))
      throw Object.assign(Error('Page too large'), { code: 'RESPONSE_BYTE_LIMIT' });
    return history.readPage(request);
  });
  assert.deepEqual(calls, [[1, 20], [2, 20], [6, 4], [7, 4], [25, 1], [26, 1], [27, 1]]);
  assert.deepEqual(rows.map(row => row.hash), Array.from({ length: 27 }, (_, i) => hashOf(i + 1)));
});

test('switching page sizes never reads past the row limit', async () => {
  const history = explorer(MAX_HISTORY_SCAN_ROWS + 1), sizes = [];
  await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 86_400_000 }, async request => {
    const { page, limit } = request;
    const offset = (page - 1) * limit;
    assert.ok(offset + limit <= MAX_HISTORY_SCAN_ROWS);
    if (offset >= MAX_HISTORY_SCAN_ROWS - 20) sizes.push(limit);
    if (offset === MAX_HISTORY_SCAN_ROWS - limit && limit !== 1)
      throw Object.assign(Error('Page too large'), { code: 'RESPONSE_BYTE_LIMIT' });
    return history.readPage(request);
  }), /Incomplete or changing Studio history/);
  assert.deepEqual(sizes, [20, 4, 4, 4, 4, 4, 1, 1, 1, 1]);
});

test('a failed first page retries only byte overflow and refuses an oversized single receipt', async () => {
  const query = { address, sender, since: T0 }, sizes = [];
  await assert.rejects(readOperatorHistory(query, async ({ page, limit }) => {
    assert.equal(page, 1);
    sizes.push(limit);
    throw Object.assign(Error('Too big'), { code: 'RESPONSE_BYTE_LIMIT' });
  }), { code: 'RESPONSE_BYTE_LIMIT' });
  assert.deepEqual(sizes, [20, 4, 1]);
  await assert.rejects(readOperatorHistory(query, async ({ limit }) => {
    sizes.push(limit);
    throw Error('Studio history HTTP 503');
  }), /503/);
  assert.deepEqual(sizes, [20, 4, 1, 20]);
});

test('a smaller page still has to match the original snapshot, exact offset and row count', async () => {
  for (const corrupt of [
    r => r.pagination.total++, r => r.pagination.limit = 20, r => r.pagination.page = 2,
    r => r.pagination.totalPages++, r => r.transactions.pop(), r => r.transactions[0].hash = hashOf(20),
  ]) {
    const history = explorer(30);
    await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 3_600_000 }, async request => {
      if (request.limit === 20 && request.page === 2)
        throw Object.assign(Error('Too big'), { code: 'RESPONSE_BYTE_LIMIT' });
      const result = await history.readPage(request);
      if (request.limit === 4) corrupt(result);
      return result;
    }), /Incomplete or changing|overlapping/);
  }
});

function prepended({ count = 43, added = 1, change, shrink = false } = {}) {
  const calls = [];
  const readPage = async request => {
    const { page, limit } = request;
    calls.push([page, limit]);
    if (shrink && page === 2 && limit === 20) throw Object.assign(Error('Too big'), { code: 'RESPONSE_BYTE_LIMIT' });
    const extra = calls.length === 1 ? 0 : added;
    const history = explorer(count + extra, { at: i => T0 - (i - extra) * 60_000 });
    const response = await history.readPage(request);
    for (const row of response.transactions) {
      const index = Number(row.hash) - extra;
      row.hash = hashOf(index + 100);
      if (index !== 0) row.type = 1;
    }
    change?.(response, calls.length);
    return response;
  };
  return { calls, readPage };
}

test('a shifted page restarts once and recovers the new first-page call without broadcasting', async () => {
  const history = prepended({ added: 2 });
  const receipt = { hash: hashOf(100), from_address: sender, to_address: address, statusName: 'FINALIZED', result: 6,
    result_name: 'MAJORITY_AGREE', leader_only: false, data: { calldata: { raw: [...Buffer.from(calldata, 'base64')] } },
    consensus_data: { leader_receipt: [{ execution_result: 'SUCCESS' }],
      validators: [{ mode: 'validator', vote: 'agree', execution_result: 'SUCCESS' }] } };
  const transactions = {}, fetched = [];
  await journaledTransaction({
    client: { account: { address: sender },
      readOperatorHistory: query => readOperatorHistory(query, history.readPage),
      getTransaction: async ({ hash }) => { fetched.push(hash); return receipt; },
      writeContract: async () => assert.fail('must never send a duplicate call') },
    address, sender, method: 'adjudicate', args: ['id', 0], transactions, stage: 'adjudicate-r0',
    save: async () => {}, notBefore: T0 - 30 * 60_000,
  });
  assert.deepEqual(history.calls, [[1, 20], [2, 20], [1, 20], [2, 20]]);
  assert.deepEqual(fetched, [receipt.hash]);
  assert.equal(transactions['adjudicate-r0'].hash, receipt.hash);
});

test('restart retains narrowed page size, complete history and exact ordered rows', async () => {
  const history = prepended({ count: 25, shrink: true });
  const rows = await readOperatorHistory({ address, sender, since: T0 - 3_600_000 }, history.readPage);
  assert.deepEqual(history.calls, [[1, 20], [2, 20], [6, 4], ...Array.from({ length: 7 }, (_, i) => [i + 1, 4])]);
  assert.deepEqual(rows.map(row => row.hash), Array.from({ length: 26 }, (_, i) => hashOf(100 + i)));
  const full = prepended({ count: 10 });
  const all = await readOperatorHistory({ address, sender, since: T0, complete: true }, full.readPage);
  assert.deepEqual(full.calls, [[1, 4], [2, 4], [1, 4], [2, 4], [3, 4]]);
  assert.equal(all.length, 11);
});

test('a second change, loss of a prior call or disorder aborts the restarted scan', async () => {
  for (const [step, mutate] of [
    [3, r => r.pagination.total++], [4, r => r.pagination.total++],
    [3, r => r.transactions[1].hash = hashOf(999)], [4, r => r.transactions[1].hash = hashOf(999)],
    [3, r => r.transactions[1].data.calldata = 'different'], [4, r => r.transactions[1].type = 2],
    [3, r => r.transactions[0].created_at = new Date(T0 - 86_400_000).toISOString()],
  ]) {
    const history = prepended({ change: (r, n) => { if (n === step) mutate(r); } });
    await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 30 * 60_000 }, history.readPage),
      /Incomplete or changing Studio history/);
    assert.equal(history.calls.length, step);
  }
});

test('a changed total cannot hide invalid metadata, rows, order, byte limits or the row cap', async () => {
  for (const corrupt of [
    r => r.pagination.page++, r => r.pagination.limit++, r => r.pagination.totalPages++,
    r => r.transactions.pop(), r => r.transactions[0].hash = hashOf(999),
    r => r.transactions[1].hash = r.transactions[0].hash,
    r => r.transactions[1].from_address = address, r => r.transactions[1].type = 9,
    r => { r.transactions[1].type = 2; delete r.transactions[1].data; },
    r => r.transactions[1].data.calldata = 'a'.repeat(32 * 1024 * 1024),
    r => r.transactions[1].created_at = new Date(T0).toISOString(),
    r => delete r.transactions[1].created_at,
  ]) {
    const history = prepended({ change: (r, n) => { if (n === 2) corrupt(r); } });
    await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 30 * 60_000 }, history.readPage),
      /Incomplete or changing|overlapping|Unexpected|Missing Studio history calldata|byte limit/);
    assert.equal(history.calls.length, 2);
  }
  const cap = prepended({ count: MAX_HISTORY_SCAN_ROWS });
  await assert.rejects(readOperatorHistory({ address, sender }, cap.readPage), /Incomplete or changing/);
  assert.deepEqual(cap.calls, [[1, 4], [2, 4]]);
});

test('a changed total without the corresponding shifted rows is refused', async () => {
  const history = explorer(40, { totals: call => call === 1 ? 40 : 41 });
  await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 30 * 60_000 }, history.readPage),
    /Incomplete or changing Studio history/);
});

test('rows that are not newest first cancel the bound', async () => {
  // Row 2 is newer than row 1, so the order cannot be trusted.
  const shuffled = index => index === 2 ? T0 + 60_000 : T0 - index * 60_000;
  const fits = explorer(44, { at: shuffled });
  assert.equal((await readOperatorHistory({ address, sender, since: T0 - 60_000 }, fits.readPage)).length, 44);
  assert.deepEqual(fits.pages, [1, 2, 3]);
  const tooLarge = explorer(MAX_HISTORY_SCAN_ROWS + 1, { at: shuffled });
  await assert.rejects(readOperatorHistory({ address, sender, since: T0 - 60_000 }, tooLarge.readPage),
    /Incomplete or changing Studio history/);
});

test('a row without a readable creation time cancels the bound', async () => {
  const history = explorer(44, { at: index => index === 1 ? null : T0 - index * 60_000 });
  assert.equal((await readOperatorHistory({ address, sender, since: T0 - 60_000 }, history.readPage)).length, 44);
  assert.deepEqual(history.pages, [1, 2, 3]);
});

test('a complete scan reads everything while the history fits and uses the bound only beyond the limit', async () => {
  const fits = explorer(20);
  assert.equal((await readOperatorHistory({ address, sender, since: T0 - 60_000, complete: true }, fits.readPage)).length, 20);
  assert.equal(fits.pages.length, 5);
  const beyond = explorer(MAX_HISTORY_SCAN_ROWS + 1);
  assert.equal((await readOperatorHistory({ address, sender, since: T0 - 60_000, complete: true }, beyond.readPage)).length, 4);
  assert.deepEqual(beyond.pages, [1]);
});

test('an invalid bound is refused before any read', async () => {
  const history = explorer(4);
  for (const since of [0, -1, 1.5, NaN, '2026-12-11']) {
    await assert.rejects(readOperatorHistory({ address, sender, since }, history.readPage), /Invalid Studio history lower bound/);
    await assert.rejects(recoverReceipt({}, { address, sender, method: 'adjudicate', args: ['id', 0], since }),
      /Receipt recovery requires/);
  }
  assert.deepEqual(history.pages, []);
});

test('the journal bounds a first scan and asks for a complete one once an intent exists', async () => {
  const hash = '0x' + 'c'.repeat(64), queries = [], notBefore = T0 - 3_600_000;
  const receipt = { hash, from_address: sender, to_address: address, statusName: 'FINALIZED', result: 6,
    result_name: 'MAJORITY_AGREE', leader_only: false,
    data: { calldata: { raw: [...Buffer.from(abi.calldata.encode({ method: 'finalize', args: ['id', 0] }))] } },
    consensus_data: { leader_receipt: [{ execution_result: 'SUCCESS' }],
      validators: [{ mode: 'validator', vote: 'agree', execution_result: 'SUCCESS' }] } };
  const client = {
    account: { address: sender },
    readOperatorHistory: async query => { queries.push(query); return []; },
    getTransaction: async () => receipt,
    writeContract: async () => hash,
  };
  const options = { client, address, sender, method: 'finalize', args: ['id', 0], stage: 'finalize-r0', save: async () => {}, notBefore };
  const timing = {};
  const fresh = {};
  await journaledTransaction({ ...options, transactions: fresh, timing });
  assert.deepEqual(queries, [{ address, sender, since: notBefore, complete: false }]);
  assert.equal(fresh['finalize-r0'].hash, hash);
  for (const key of ['scanStartedAt', 'scanEndedAt', 'sentAt', 'finalizedAt']) assert.equal(typeof timing[key], 'number');

  // A saved intent without a hash is an uncertain broadcast: prefer the whole history.
  queries.length = 0;
  const uncertain = { 'finalize-r0': { intent: { ...fresh['finalize-r0'].intent } } };
  await assert.rejects(journaledTransaction({ ...options, transactions: uncertain }), /Ambiguous broadcast/);
  assert.deepEqual(queries, [{ address, sender, since: notBefore, complete: true }]);

  // Without a bound the query keeps its original shape.
  queries.length = 0;
  await journaledTransaction({ ...options, notBefore: undefined, transactions: {} });
  assert.deepEqual(queries, [{ address, sender }]);
  await assert.rejects(journaledTransaction({ ...options, notBefore: -5, transactions: {} }), /exact transaction and persistent journal stage/);
});

test('multi-page scans exceeding 32 MB cumulative calldata succeed while single-row or single-page 32 MB limits still throw', async () => {
  const oneMb = 'a'.repeat(1024 * 1024);
  const count = 40; // 10 pages x 4 rows x 1 MB = 40 MB cumulative (> 32 MB), 4 MB/page (< 32 MB)
  const pages = [];
  const rows = await readOperatorHistory({ address, sender }, async ({ page, limit }) => {
    pages.push([page, limit]);
    const start = (page - 1) * limit;
    const batch = Array.from({ length: Math.min(limit, count - start) }, (_, i) => ({
      hash: hashOf(start + i + 1),
      type: 2,
      from_address: sender,
      to_address: address,
      created_at: new Date(T0 - (start + i) * 60_000).toISOString(),
      data: { calldata: oneMb },
    }));
    return { pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) }, transactions: batch };
  });
  assert.equal(rows.length, count);
  assert.equal(pages.length, 10);

  // A single 32 MB row still throws even as the only row on page 1.
  await assert.rejects(readOperatorHistory({ address, sender }, async ({ page, limit }) => ({
    pagination: { page, limit, total: 1, totalPages: 1 },
    transactions: [{
      hash: hashOf(1), type: 2, from_address: sender, to_address: address,
      created_at: new Date(T0).toISOString(), data: { calldata: 'a'.repeat(32 * 1024 * 1024) },
    }],
  })), /Studio history calldata exceeds the byte limit/);

  // A single page whose combined rows exceed 32 MB still throws.
  const seventeenMb = 'a'.repeat(17 * 1024 * 1024);
  await assert.rejects(readOperatorHistory({ address, sender }, async ({ page, limit }) => ({
    pagination: { page, limit, total: 2, totalPages: 1 },
    transactions: [1, 2].map(i => ({
      hash: hashOf(i), type: 2, from_address: sender, to_address: address,
      created_at: new Date(T0 - i * 60_000).toISOString(), data: { calldata: seventeenMb },
    })),
  })), /Studio history calldata exceeds the byte limit/);
});

// A settlement on a busy track: more newer rows than a scan may read.
function settlement(rows = 3000, method = 'settle_impact', args = ['id', 0], stage = 'settle-impact-r0') {
  const history = explorer(rows), sent = [], hash = '0x' + 'd'.repeat(64);
  const receipt = { hash, from_address: sender, to_address: address, statusName: 'FINALIZED', result: 6,
    result_name: 'MAJORITY_AGREE', leader_only: false,
    data: { calldata: { raw: [...Buffer.from(abi.calldata.encode({ method, args }))] } },
    consensus_data: { leader_receipt: [{ execution_result: 'SUCCESS' }],
      validators: [{ mode: 'validator', vote: 'agree', execution_result: 'SUCCESS' }] } };
  const client = { account: { address: sender },
    readOperatorHistory: query => readOperatorHistory(query, history.readPage),
    getTransaction: async () => receipt,
    writeContract: async call => { sent.push(call.functionName); return hash; } };
  const options = { client, address, sender, method, args, stage,
    save: async () => {}, notBefore: T0 - 86_400_000 * 30 };
  return { history, sent, hash, options };
}

const RELEASE = ['release_unmerged', ['id', 'The unmerged PR closed.'], 'expire'];

test('only the two settlement calls and release_unmerged are safe to repeat', () => {
  for (const method of ['settle_impact', 'settle_impact_routed', 'release_unmerged']) assert.equal(isRepeatSafe(method), true, method);
  // Every write the contract has, so that widening the list needs a change here.
  const source = readFileSync(new URL('../contracts/research_v6.py', import.meta.url), 'utf8');
  const writes = [...source.matchAll(/@gl\.public\.write\S*\n\s+def (\w+)/g)].map(match => match[1]);
  assert.ok(writes.includes('review_impact') && writes.includes('adjudicate'));
  assert.deepEqual(writes.filter(isRepeatSafe).sort(), ['release_unmerged', 'settle_impact', 'settle_impact_routed']);
  for (const method of ['adjudicate', 'begin_adjudication', 'review_impact', 'register', 'confirm_merge',
    'finalize', 'settle_attribution', 'settle_author_claim']) assert.equal(isRepeatSafe(method), false, method);
});

test('a repeat-safe first send reads no history however many newer rows exist', async () => {
  const { history, sent, hash, options } = settlement();
  const transactions = {}, timing = {};
  await journaledTransaction({ ...options, transactions, timing, repeatSafe: true });
  assert.deepEqual(sent, ['settle_impact']);
  assert.deepEqual(history.pages, []);
  assert.equal(transactions['settle-impact-r0'].hash, hash);
  assert.ok(transactions['settle-impact-r0'].receipt);
  assert.deepEqual([timing.scanStartedAt, timing.scanEndedAt], [undefined, undefined]);
  assert.equal(typeof timing.sentAt, 'number');
  // The saved stage is verified again without a second send.
  await journaledTransaction({ ...options, transactions, repeatSafe: true });
  assert.equal(sent.length, 1);
});

test('the first release of a claim older than the scan limit is sent without a scan', async () => {
  const { history, sent, hash, options } = settlement(3000, ...RELEASE);
  const transactions = {};
  await journaledTransaction({ ...options, transactions, repeatSafe: isRepeatSafe(options.method) });
  assert.deepEqual(sent, ['release_unmerged']);
  assert.deepEqual(history.pages, []);
  assert.equal(transactions.expire.hash, hash);
  assert.ok(transactions.expire.receipt);
});

test('an impact review and every other call still scan before a first send', async () => {
  for (const method of ['review_impact', 'adjudicate', 'begin_adjudication', 'register', 'confirm_merge', 'finalize', 'release_unadjudicated']) {
    const { history, sent, options } = settlement(3000, method, ['id', 0], 'stage-r0');
    await assert.rejects(journaledTransaction({ ...options, independent: ['adjudicate', 'review_impact'].includes(method),
      transactions: {}, repeatSafe: isRepeatSafe(method) }), /^Error: Incomplete or changing Studio history$/, method);
    assert.ok(history.pages.length > 0, method);
    assert.deepEqual(sent, [], method);
  }
});

test('without repeatSafe the same settlement still refuses an incomplete history', async () => {
  const { history, sent, options } = settlement();
  await assert.rejects(journaledTransaction({ ...options, transactions: {} }), /Incomplete or changing Studio history/);
  assert.ok(history.pages.length > 0);
  assert.deepEqual(sent, []);
});

test('repeatSafe does not skip the scan for recovery or for a saved intent without a hash', async () => {
  const recovery = settlement();
  await assert.rejects(journaledTransaction({ ...recovery.options, transactions: {}, repeatSafe: true, recoverOnly: true }),
    /Incomplete or changing Studio history/);
  assert.ok(recovery.history.pages.length > 0);
  assert.deepEqual(recovery.sent, []);

  const empty = settlement(0);
  await assert.rejects(journaledTransaction({ ...empty.options, transactions: {}, repeatSafe: true, recoverOnly: true }),
    { code: 'RECOVERY_STAGE_MISSING' });
  assert.deepEqual(empty.sent, []);

  const saved = settlement();
  const first = {};
  await journaledTransaction({ ...saved.options, transactions: first, repeatSafe: true });
  const uncertain = { 'settle-impact-r0': { intent: { ...first['settle-impact-r0'].intent } } };
  await assert.rejects(journaledTransaction({ ...saved.options, transactions: uncertain, repeatSafe: true }),
    /Incomplete or changing Studio history/);
  assert.ok(saved.history.pages.length > 0);
  assert.equal(saved.sent.length, 1);
});

test('a failed settlement known only to the history is sent once more and still reaches the routed fallback', async () => {
  const route = 'e'.repeat(64), earlier = hashOf(1), again = '0x' + 'd'.repeat(64), routed = '0x' + 'f'.repeat(64);
  const receipt = (hash, method, args, result) => ({ hash, from_address: sender, to_address: address,
    statusName: 'FINALIZED', result: 6, result_name: 'MAJORITY_AGREE', leader_only: false,
    data: { calldata: { raw: [...Buffer.from(abi.calldata.encode({ method, args }))] } },
    consensus_data: { leader_receipt: [{ execution_result: result }],
      validators: [{ mode: 'validator', vote: 'agree', execution_result: result }] } });
  const receipts = {
    [earlier]: receipt(earlier, 'settle_impact', ['id', 0], 'ERROR'),
    [again]: receipt(again, 'settle_impact', ['id', 0], 'ERROR'),
    [routed]: receipt(routed, 'settle_impact_routed', ['id', 0, 0, route], 'SUCCESS'),
  };
  // The only trace of the earlier attempt is its history row; no journal stage was saved.
  const sent = [], reads = [], row = { hash: earlier, type: 2, from_address: sender, to_address: address,
    data: { calldata: Buffer.from(abi.calldata.encode({ method: 'settle_impact', args: ['id', 0] })).toString('base64') } };
  const client = { account: { address: sender },
    readOperatorHistory: async () => { reads.push(1); return [row]; },
    getTransaction: async ({ hash }) => receipts[hash],
    writeContract: async call => { sent.push(call.functionName); return call.functionName === 'settle_impact' ? again : routed; } };
  const transactions = {};
  const tx = (stage, method, args, recoverOnly = false) => journaledTransaction({ client, address, sender, method, args,
    recoverOnly, repeatSafe: isRepeatSafe(method), transactions, stage, save: async () => {} });
  const settle = () => settleOpenImpact({ id: 'id', impact: { round: 0, routing_revision: 0, route_commitments_hash: route },
    transactions, tx });

  // First pass: the caller sees the ordinary finalized failure, now of the new send.
  await assert.rejects(settle(), error => error instanceof FinalizedExecutionError && error.hash === again);
  assert.deepEqual(sent, ['settle_impact']);
  assert.deepEqual(reads, []);
  assert.equal(transactions['settle-impact-r0'].hash, again);
  assert.equal(transactions['settle-impact-r0'].failedReceipt.hash, again);

  // Next pass: the saved failure is re-verified and the routed call goes out.
  await settle();
  assert.deepEqual(sent, ['settle_impact', 'settle_impact_routed']);
  assert.equal(transactions['settle-impact-r0-route0-' + route].hash, routed);
  assert.deepEqual(reads, []);
});

// An earlier settlement send left an intent without a hash on a claim older than 3,000 rows.
function uncertainSettlement({ signedAt = new Date(T0 - 5 * 60_000).toISOString(), landedRow,
  call: [method, args, stage] = ['settle_impact', ['id', 0], 'settle-impact-r0'] } = {}) {
  const base = settlement(3000, method, args, stage), signed = [];
  const { history, options, hash } = base;
  const client = { ...options.client,
    readOperatorHistory: query => readOperatorHistory(query, async request => {
      const response = await history.readPage(request);
      return { ...response, transactions: response.transactions.map(row => row.hash !== landedRow ? row : { ...row,
        data: { calldata: Buffer.from(abi.calldata.encode({ method, args })).toString('base64') } }) };
    }),
    getTransaction: async query => ({ ...await options.client.getTransaction(query), hash: query.hash }),
    getTransactionCount: async () => 7,
    writeContractWithIntent: async (call, beforeSigning) => {
      await beforeSigning({ nonce: 7, signedAt: new Date(T0).toISOString() });
      signed.push(call.functionName);
      return hash;
    } };
  const intent = { address, sender, method, independent: false,
    argsSha256: createHash('sha256').update(abi.calldata.encode(args)).digest('hex') };
  const transactions = { [stage]: { intent, nonce: 7, ...(signedAt === undefined ? {} : { signedAt }) } };
  return { history, signed, hash, transactions,
    options: { ...options, client, transactions, now: () => T0, staleIntentAt: new Date(T0 - 5 * 60_000).toISOString() } };
}

test('an uncertain repeat-safe send is looked up from its intent time and sent again with its nonce', async () => {
  const { history, signed, hash, transactions, options } = uncertainSettlement();
  await journaledTransaction({ ...options, repeatSafe: true });
  // Two short scans, before and after the nonce read: 5 minutes of intent age plus the hour.
  assert.equal(history.pages.length, 34);
  assert.equal(Math.max(...history.pages), 17);
  assert.deepEqual(signed, ['settle_impact']);
  assert.equal(transactions['settle-impact-r0'].nonce, 7);
  assert.equal(transactions['settle-impact-r0'].hash, hash);
});

test('an uncertain repeat-safe send that landed after its intent is found and not sent again', async () => {
  const { signed, transactions, options } = uncertainSettlement({ landedRow: hashOf(3) });
  await journaledTransaction({ ...options, repeatSafe: true });
  assert.deepEqual(signed, []);
  assert.equal(transactions['settle-impact-r0'].hash, hashOf(3));
});

test('an uncertain release is looked up from its own intent time, then adopted or sent again', async () => {
  const lost = uncertainSettlement({ call: RELEASE });
  await journaledTransaction({ ...lost.options, repeatSafe: isRepeatSafe('release_unmerged') });
  assert.equal(Math.max(...lost.history.pages), 17);
  assert.deepEqual(lost.signed, ['release_unmerged']);
  assert.equal(lost.transactions.expire.hash, lost.hash);

  const landed = uncertainSettlement({ call: RELEASE, landedRow: hashOf(3) });
  await journaledTransaction({ ...landed.options, repeatSafe: isRepeatSafe('release_unmerged') });
  assert.deepEqual(landed.signed, []);
  assert.equal(landed.transactions.expire.hash, hashOf(3));
});

test('the intent time does not narrow the scan without repeatSafe or without a readable signedAt', async () => {
  for (const [signedAt, repeatSafe] of [[new Date(T0 - 5 * 60_000).toISOString(), false],
    [undefined, true], ['yesterday', true]]) {
    const { history, signed, transactions, options } = uncertainSettlement();
    if (signedAt === undefined) delete transactions['settle-impact-r0'].signedAt;
    else transactions['settle-impact-r0'].signedAt = signedAt;
    await assert.rejects(journaledTransaction({ ...options, repeatSafe }), /Incomplete or changing Studio history/);
    assert.ok(history.pages.length > 17, String(signedAt));
    assert.deepEqual(signed, []);
  }
});

test('a settlement with a saved hash reads no history', async () => {
  const { history, signed, hash, transactions, options } = uncertainSettlement();
  transactions['settle-impact-r0'].hash = hash;
  await journaledTransaction({ ...options, repeatSafe: true });
  assert.deepEqual(history.pages, []);
  assert.deepEqual(signed, []);
});
