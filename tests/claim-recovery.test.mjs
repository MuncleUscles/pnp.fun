import assert from 'node:assert/strict';
import test from 'node:test';
import { abi } from 'genlayer-js';
import { digest } from '../src/security.mjs';
import { expireStaleUnmergedClaim, retireUnexecutedRelease, releaseReason, MAX_RELEASE_SENDS } from '../github/claim-recovery.mjs';

const claim = { branch: 'research', head: 'a'.repeat(40), base: 'b'.repeat(40) };

function setup({ target = claim.branch, registered = true, merged = false, expirationStarted = false, status = 'approved' } = {}) {
  const calls = [];
  const options = {
    claim,
    pr: { state: merged ? 'closed' : 'open', merged, head: { sha: claim.head }, base: { ref: target } },
    branchHead: async () => { calls.push('read canonical branch'); return claim.base; },
    registered,
    expirationStarted,
    confirmRegistration: async () => { calls.push('check registration'); },
    readRecord: async () => { calls.push('read record'); return { status }; },
    release: async reason => { calls.push(['release', reason]); status = 'expired'; },
  };
  return { options, calls };
}

test('an unmerged approval retargeted on the same head releases its reservation', async () => {
  const { options, calls } = setup({ target: 'other' });
  assert.equal(await expireStaleUnmergedClaim(options), true);
  assert.deepEqual(calls.map(call => Array.isArray(call) ? call[0] : call), [
    'check registration', 'read record', 'release', 'read record',
  ]);
  assert.match(calls[2][1], /statement reservation expire/);
});

test('a fresh retargeted PR does not register or release anything', async () => {
  const { options, calls } = setup({ target: 'other', registered: false });
  assert.equal(await expireStaleUnmergedClaim(options), true);
  assert.deepEqual(calls, []);
});

test('an unchanged or already merged PR is left available for the normal execution path', async () => {
  const current = setup();
  assert.equal(await expireStaleUnmergedClaim(current.options), false);
  assert.deepEqual(current.calls, ['read canonical branch']);

  const merged = setup({ merged: true });
  assert.equal(await expireStaleUnmergedClaim(merged.options), false);
  assert.deepEqual(merged.calls, []);
});

test('a journaled expiration is resumed with identical calldata after a retarget is undone', async () => {
  const initial = setup({ target: 'other' });
  await expireStaleUnmergedClaim(initial.options);

  const resumed = setup({ expirationStarted: true, status: 'expired' });
  assert.equal(await expireStaleUnmergedClaim(resumed.options), true);
  assert.deepEqual(resumed.calls.find(Array.isArray), initial.calls.find(Array.isArray));
});

test('retarget recovery never releases earned points or a rejection', async () => {
  for (const status of ['credited', 'rejected', 'expired']) {
    const { options, calls } = setup({ target: 'other', status });
    assert.equal(await expireStaleUnmergedClaim(options), true);
    assert.deepEqual(calls, ['check registration', 'read record']);
  }
});

test('an incomplete PR read does not authorize a fresh release', async () => {
  const { options, calls } = setup({ target: 'other' });
  delete options.pr.merged;
  await assert.rejects(expireStaleUnmergedClaim(options), /merge status is missing/);
  assert.deepEqual(calls, []);
});

test('a saved release is retired only when Studio never ran it, and never past the send limit', async () => {
  const hash = '0x' + 'e'.repeat(64), intent = { method: 'release_unmerged' };
  const retire = async (expire, { status = 'LEADER_TIMEOUT', record = 'submitted', releaseAttempts } = {}) => {
    const report = { transactions: { register: { hash: '0x' + '4'.repeat(64) }, ...(expire !== undefined ? { expire } : {}) }, ...(releaseAttempts ? { releaseAttempts } : {}) };
    let saves = 0, reads = 0;
    const cause = await retireUnexecutedRelease({
      report, now: () => 0, save: async () => { saves++; },
      transactionStatus: async asked => { reads++; assert.equal(asked, hash); return status; },
      recordStatus: async () => { reads++; return record; },
    });
    return { cause, report, saves, reads };
  };
  // Left with the journal: no release, a successful one, one still in flight, one that ran and
  // failed while the record is still active, and a plain uncertain broadcast.
  for (const [expire, options] of [
    [undefined], [{ intent, hash, receipt: { hash } }], [{ intent }], [null], [[]],
    ...['PENDING', 'PROPOSING', 'COMMITTING', 'REVEALING', 'ACCEPTED', 'FINALIZED', 'APPEAL_COMMITTING'].map(status => [{ intent, hash }, { status }]),
    [{ intent, hash, failedReceipt: { hash } }, { record: 'submitted' }],
  ]) {
    const kept = await retire(expire, options);
    assert.equal(kept.cause, null);
    assert.equal(kept.saves, 0);
    assert.deepEqual(kept.report.transactions.expire, expire);
    assert.equal(kept.report.releaseAttempts, undefined);
  }
  for (const status of ['UNDETERMINED', 'CANCELED', 'LEADER_TIMEOUT', 'VALIDATORS_TIMEOUT']) {
    const retired = await retire({ intent, hash }, { status });
    assert.equal(retired.cause, status);
    assert.equal(retired.saves, 1);
    assert.equal(Object.hasOwn(retired.report.transactions, 'expire'), false);
    assert.deepEqual(retired.report.releaseAttempts, [{ cause: status, retiredAt: '1970-01-01T00:00:00.000Z', stage: { intent, hash } }]);
  }
  // A reverted broadcast needs no Studio read: there is no transaction to ask about.
  const reverted = await retire({ intent, transportFailure: { kind: 'studio-envelope-reverted' } });
  assert.equal(reverted.cause, 'studio-envelope-reverted');
  assert.equal(reverted.reads, 0);
  // A call that ran and failed is settled only by a native record that already expired.
  const lost = await retire({ intent, hash, failedReceipt: { hash } }, { record: 'expired' });
  assert.equal(lost.cause, 'record-already-expired');
  // The limit counts sends. A lost race is not a send to come, so it is always retired.
  const earlier = Array.from({ length: MAX_RELEASE_SENDS - 1 }, () => ({ cause: 'LEADER_TIMEOUT' }));
  assert.equal((await retire({ intent, hash }, { releaseAttempts: earlier })).cause, null);
  assert.equal((await retire({ intent, hash }, { releaseAttempts: earlier.slice(1) })).cause, 'LEADER_TIMEOUT');
  assert.equal((await retire({ intent, hash, failedReceipt: { hash } }, { record: 'expired', releaseAttempts: earlier })).cause, 'record-already-expired');
  await assert.rejects(retire({ intent, hash }, { releaseAttempts: {} }), /Malformed release attempt journal/);
  // Each send carries its own reason, so it is a distinct exact call.
  assert.equal(releaseReason('Stale.', undefined), 'Stale.');
  assert.equal(releaseReason('Stale.', []), 'Stale.');
  assert.equal(releaseReason('Stale.', earlier), `Stale. Release attempt ${MAX_RELEASE_SENDS}.`);
});

test('a saved release is retired on FINALIZED non-execution receipts bound to its hash and intent', async () => {
  const hash = '0x' + 'e'.repeat(64);
  const otherHash = '0x' + 'f'.repeat(64);
  const contract = '0x' + '1'.repeat(40);
  const sender = '0x' + '2'.repeat(40);
  const other = '0x' + '3'.repeat(40);
  const args = ['pr-1', 'Stale release.'];
  const intent = {
    address: contract.toLowerCase(),
    sender: sender.toLowerCase(),
    method: 'release_unmerged',
    argsSha256: digest(abi.calldata.encode(args)),
    independent: false,
  };
  const receipt = (changes = {}) => ({
    hash,
    from_address: sender,
    to_address: contract,
    status: 7,
    statusName: 'FINALIZED',
    result: 3,
    result_name: 'TIMEOUT',
    txExecutionResult: 1,
    txExecutionResultName: 'FINISHED_WITH_RETURN',
    lifecycle: { state: 'finalized', outcome: 'validators-timeout' },
    leader_only: false,
    data: { calldata: { raw: [...abi.calldata.encode({ method: 'release_unmerged', args })] } },
    consensus_data: { leader_receipt: [{ mode: 'leader', execution_result: 'SUCCESS' }] },
    ...changes,
  });
  const retire = async (expire, raw, releaseAttempts, { useReadTransaction = true, reportId = 'pr-1' } = {}) => {
    const report = {
      ...(reportId !== undefined ? { id: reportId } : {}),
      transactions: { register: { hash: '0x' + '4'.repeat(64) }, expire },
      ...(releaseAttempts ? { releaseAttempts } : {}),
    };
    let saves = 0;
    const cause = await retireUnexecutedRelease({
      report, now: () => 0, save: async () => { saves++; },
      ...(useReadTransaction ? { readTransaction: async () => raw } : { transactionStatus: async () => raw }),
      recordStatus: async () => 'submitted',
    });
    return { cause, report, saves };
  };

  for (const [extra, expected] of [
    [{}, 'VALIDATORS-TIMEOUT'],
    [{ result_name: undefined, resultName: 'MAJORITY_TIMEOUT' }, 'VALIDATORS-TIMEOUT'],
    [{ result: 2, result_name: 'MAJORITY_DISAGREE', lifecycle: { state: 'finalized', outcome: 'undetermined' } }, 'UNDETERMINED'],
    [{ result: 4, result_name: 'DETERMINISTIC_VIOLATION', txExecutionResult: 0, txExecutionResultName: 'NOT_VOTED', lifecycle: { state: 'finalized', outcome: 'undetermined' } }, 'UNDETERMINED'],
    [{ result: 5, result_name: 'NO_MAJORITY', txExecutionResult: 2, txExecutionResultName: 'FINISHED_WITH_ERROR', lifecycle: { state: 'finalized', outcome: 'undetermined' } }, 'UNDETERMINED'],
    [{ status: 8, statusName: 'CANCELED', result: 5, result_name: 'NO_MAJORITY', txExecutionResult: 2, txExecutionResultName: 'FINISHED_WITH_ERROR', lifecycle: { state: 'canceled' } }, 'CANCELED'],
  ]) {
    const res = await retire({ intent, hash }, receipt(extra));
    assert.equal(res.cause, expected, JSON.stringify(extra));
    assert.equal(res.saves, 1);
    assert.equal(Object.hasOwn(res.report.transactions, 'expire'), false);
    assert.equal(res.report.releaseAttempts[0].cause, expected);
  }

  // readTransaction refuses bare status strings (never authorizes a retry without a receipt object).
  const bareString = await retire({ intent, hash }, 'CANCELED');
  assert.equal(bareString.cause, null);
  assert.equal(bareString.saves, 0);

  // Legacy hash-only stage (without intent) still retires when the hash matches.
  const legacy = await retire({ hash }, receipt());
  assert.equal(legacy.cause, 'VALIDATORS-TIMEOUT');
  assert.equal(legacy.saves, 1);
  assert.equal((await retire({ hash }, receipt({ hash: otherHash }))).cause, null);

  // Accepted, malformed, contradictory CANCELED, or mismatched receipts never retire the saved release.
  const wrappedCalldata = [...abi.calldata.encode({ method: 'release_unmerged', args })];
  wrappedCalldata[0] += 256;
  const zeroArgs = ['pr-1', 'Stale.\0'];
  const zeroIntent = { ...intent, argsSha256: digest(abi.calldata.encode(zeroArgs)) };
  const sparseCalldata = [...abi.calldata.encode({ method: 'release_unmerged', args: zeroArgs })];
  const zeroIndex = sparseCalldata.indexOf(0);
  assert.notEqual(zeroIndex, -1);
  delete sparseCalldata[zeroIndex];
  const conflictingMethodCalldata = [...abi.calldata.encode({ method: 'release_unmerged', args, '': 'release_unadjudicated' })];
  const kwargsCalldata = [...abi.calldata.encode({ method: 'release_unmerged', args, kwargs: { extra: 1 } })];
  for (const bad of [
    { result: 1, result_name: 'MAJORITY_AGREE', lifecycle: { state: 'finalized', outcome: 'accepted' } },
    { result: 6, result_name: 'MAJORITY_AGREE', lifecycle: undefined },
    { leader_only: true },
    { txExecutionResult: 4, txExecutionResultName: 'NONDET_DISAGREE' },
    { lifecycle: undefined },
    { result_name: 'MAJORITY_DISAGREE' },
    { status: 8, statusName: 'CANCELED', result: 1, result_name: 'MAJORITY_AGREE', lifecycle: { state: 'canceled' } },
    { status: 8, statusName: 'CANCELED', result: 5, result_name: 'NO_MAJORITY', lifecycle: { state: 'finalized', outcome: 'accepted' } },
    { status: 8, statusName: 'CANCELED', result: 5, result_name: 'TIMEOUT', lifecycle: { state: 'canceled' } },
    { status: 8, statusName: 'CANCELED', result: 5, result_name: 'NO_MAJORITY', txExecutionResult: 4, txExecutionResultName: 'NONDET_DISAGREE', lifecycle: { state: 'canceled' } },
    { hash: otherHash },
    { from_address: other },
    { to_address: other },
    { data: { calldata: { raw: wrappedCalldata } } },
    { data: { calldata: { raw: conflictingMethodCalldata } } },
    { data: { calldata: { raw: kwargsCalldata } } },
    { data: { calldata: { raw: [...abi.calldata.encode({ method: 'release_unadjudicated', args })] } } },
    { data: { calldata: { raw: [...abi.calldata.encode({ method: 'release_unmerged', args: ['pr-1', 'Other.'] })] } } },
  ]) {
    const kept = await retire({ intent, hash }, receipt(bad));
    assert.equal(kept.cause, null, JSON.stringify(bad));
    assert.equal(kept.saves, 0);
    assert.equal(kept.report.transactions.expire.hash, hash);
  }
  // Sparse array holes that Uint8Array.from would turn into 0 bytes are rejected.
  const sparseKept = await retire({ intent: zeroIntent, hash }, receipt({ data: { calldata: { raw: sparseCalldata } } }));
  assert.equal(sparseKept.cause, null);
  assert.equal(sparseKept.saves, 0);

  // Malformed journal bindings (wrong method, independent=true, wrong report.id, invalid hash) never retire.
  assert.equal((await retire({ intent: { ...intent, method: 'adjudicate' }, hash }, receipt({ data: { calldata: { raw: [...abi.calldata.encode({ method: 'adjudicate', args })] } } }))).cause, null);
  assert.equal((await retire({ intent: { ...intent, independent: true }, hash }, receipt())).cause, null);
  assert.equal((await retire({ intent, hash }, receipt(), undefined, { reportId: 'pr-other' })).cause, null);
  assert.equal((await retire({ intent, hash: 'not-a-hash' }, receipt({ hash: 'not-a-hash' }))).cause, null);

  // The send limit still applies to FINALIZED non-execution receipts.
  const earlier = Array.from({ length: MAX_RELEASE_SENDS - 1 }, () => ({ cause: 'VALIDATORS-TIMEOUT' }));
  assert.equal((await retire({ intent, hash }, receipt(), earlier)).cause, null);
});
