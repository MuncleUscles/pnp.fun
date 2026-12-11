import assert from 'node:assert/strict';
import test from 'node:test';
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
