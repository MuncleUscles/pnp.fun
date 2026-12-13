// Compare the local serial fixture with its two-jury counterpart.
// Plain transaction observation times, never a production capacity estimate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function sample(dir, serial, paired = false) {
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const setup = events[0], end = events.at(-1);
  assert.equal(setup.event, 'local-only');
  assert.equal(Boolean(setup.serial), serial);
  assert.equal(Boolean(setup.paired), paired);
  assert.equal(end.event, 'passed', 'Only use completed integration runs');
  assert.deepEqual(end.points, ['225', '225']);
  assert.equal(end.replayChangedBalances, false);
  assert.ok(events.every((e, i) => Number.isSafeInteger(e.at) && (!i || e.at >= events[i-1].at)));
  const excluded = events.filter(e => e.event === 'expected-rejection');
  assert.equal(excluded.length, serial ? 0 : 1);
  const receipts = new Map(events.filter(e => e.event === 'finalized').map(e => [e.receipt.hash, e]));
  const calls = events.filter(e => e.event === 'sent' && !excluded.some(x => e.hash === x.hash)).map(e => {
    const final = receipts.get(e.hash);
    assert.ok(final && final.label === e.label && final.at >= e.at, 'Missing or inconsistent receipt');
    return {method:e.label, start:e.at, end:final.at};
  });
  const select = (name, count) => {
    const group = calls.filter(c => c.method === name);
    assert.equal(group.length, count, name);
    return group;
  };
  const entry = paired ? select('register_pair', 1) : select('register', 2);
  const juries = select(serial ? 'adjudicate' : 'judge', 2);
  const imports = serial ? juries : paired ? select('accept_pair', 1) : select('accept_jury', 2);
  const confirmations = paired ? select('confirm_pair', 2) : select('confirm_merge', 3);
  const start = serial ? juries[0].start : select(paired ? 'reserve_pair' : 'reserve', paired ? 1 : 2)[0].start;
  const reviewEnd = Math.max(...imports.map(c => c.end));
  // Never subtract a settlement probe from the earlier review interval.
  let reviewProbe = 0, settlementProbe = 0;
  if (paired) {
    select('assign_pair', 1);
    const failure = excluded[0];
    assert.equal(failure.method, 'confirm_pair');
    const sent = events.find(e => e.event === 'sent' && e.hash === failure.hash);
    const rollback = events.find(e => e.event === 'rollback-verified');
    assert.ok(sent && rollback && rollback.credited === '0' && reviewEnd <= sent.at &&
      sent.at <= failure.at && failure.at <= rollback.at && rollback.at <= confirmations[0].start);
    settlementProbe = rollback.at - sent.at;
  } else if (!serial) {
    assert.equal(excluded[0].method, 'judge');
    reviewProbe = excluded[0].at - select('assign_jury', 2)[1].end;
    assert.ok(reviewProbe >= 0 && excluded[0].at <= juries[0].start);
  }
  const probe = reviewProbe + settlementProbe;
  const review = reviewEnd - start - reviewProbe;
  const span = Math.max(...juries.map(c => c.end)) - juries[0].start;
  const overlap = Math.max(0, Math.min(...juries.map(c => c.end)) - juries[1].start);
  const credited = confirmations.at(-2).end - entry[0].start - probe;
  assert.ok(review >= span && credited >= review);
  return {juryWaitSeconds:span/1000, overlapSeconds:overlap/1000, reviewWithCoordinationSeconds:review/1000,
    registrationThroughCreditSeconds:credited/1000, excludedProbeSeconds:probe/1000};
}

assert.ok([4, 5].includes(process.argv.length), 'Pass the serial, parallel and optional paired directories in order');
const report = {serial:sample(process.argv[2], true), parallel:sample(process.argv[3], false)};
if (process.argv[4]) report.paired = sample(process.argv[4], false, true);
console.log(JSON.stringify(report, null, 2));
