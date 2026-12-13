// Compare complete local runs. Do not mix the intentional rollback probe
// into the critical path of an otherwise successful throughput comparison.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function sample(dir, mode) {
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  const setup = events[0], end = events.at(-1), pipeline = mode === 'pipeline';
  assert.equal(setup.event, 'local-only');
  assert.equal(setup.six, true);
  assert.equal(setup.pipeline, pipeline);
  assert.equal(setup.serial, !pipeline);
  assert.equal(setup.accepted, mode === 'accepted');
  assert.ok(!setup.rollback && !events.some(e => e.event === 'expected-rejection'));
  assert.ok(events.every((e, i) => Number.isSafeInteger(e.at) && (!i || e.at >= events[i-1].at)));
  assert.equal(end.event, 'passed', 'Only use completed integration runs');
  assert.deepEqual(end.points, Array(6).fill('225'));
  assert.equal(end.replayChangedBalances, false);
  const receipts = new Map(), hashes = new Set();
  for (const e of events.filter(e => e.event === 'finalized')) {
    const r = e.receipt;
    assert.ok(!receipts.has(r.hash));
    assert.equal(r.statusName ?? r.status_name, 'FINALIZED');
    assert.equal(r.result_name ?? r.resultName, 'MAJORITY_AGREE');
    assert.equal(r.txExecutionResultName, 'FINISHED_WITH_RETURN');
    receipts.set(r.hash, e);
  }
  const ops = events.filter(e => e.event === 'sent').map(e => {
    const final = receipts.get(e.hash);
    assert.ok(!hashes.has(e.hash) && final && final.label === e.label && final.at >= e.at);
    hashes.add(e.hash);
    return {...e, end: final.at, stage: final.stage};
  });
  assert.equal(hashes.size, receipts.size);
  const select = (name, count) => {
    const calls = ops.filter(e => e.label === name);
    assert.equal(calls.length, count, name);
    return calls;
  };
  const entry = pipeline ? select('register_pair', 3) : select('register', 6);
  const votes = select(pipeline ? 'judge' : 'adjudicate', 6);
  const settlements = pipeline ? select('confirm_pair', 2) : select('confirm_merge', 7);
  const replay = settlements.pop();
  const credits = pipeline ? [...select('advance_juries', 3).slice(1), ...settlements] : settlements;
  const last = Math.max(...credits.map(c => c.end));
  const timed = ops.filter(c => c.at >= entry[0].at && c.at < replay.at);
  assert.equal(timed.length, pipeline ? 17 : 18);
  assert.ok(last <= replay.at && timed.every(c => c.end <= last));
  const accepted = events.filter(e => e.event === 'accepted');
  assert.equal(new Set(accepted.map(e => e.hash)).size, accepted.length);
  for (const e of accepted) assert.ok(timed.some(c => c.hash === e.hash && c.at <= e.at && c.end >= e.at));
  if (mode === 'accepted') assert.ok(accepted.length > 0, 'No verified early acceptance');
  else assert.equal(accepted.length, 0);
  const report = {writes: timed.length, earlyAcceptances: accepted.length,
    registrationThroughCreditSeconds: (last - entry[0].at) / 1000};
  if (pipeline) {
    select('reserve_pair', 3);
    select('assign_pair', 1);
    const recovery = events.find(e => e.event === 'recovered');
    assert.ok(recovery && recovery.hash === credits[0].hash);
    assert.deepEqual(votes.map(v => v.id).sort(), ['s1', 's2', 's3', 's4', 's5', 's6']);
    report.juryOverlapSeconds = [];
    for (let i = 0; i < 3; i++) {
      const pair = votes.filter(v => v.stage.startsWith('judge:' + i + ':'));
      assert.equal(pair.length, 2);
      assert.notEqual(pair[0].address, pair[1].address);
      const overlap = Math.min(...pair.map(c => c.end)) - Math.max(...pair.map(c => c.at));
      assert.ok(overlap > 0, 'Both jury calls must be outstanding at once');
      report.juryOverlapSeconds.push(overlap / 1000);
    }
    assert.ok(votes.slice(0, 2).some(c => c.at < entry[2].end && c.end > entry[2].at),
      'No overlap between registration and voting');
  }
  return report;
}

assert.equal(process.argv.length, 5, 'Pass the six-claim serial, accepted, and pipeline result directories');
const [serial, accepted, pipeline] = process.argv.slice(2);
console.log(JSON.stringify({serial: sample(serial, 'serial'), accepted: sample(accepted, 'accepted'),
  pipeline: sample(pipeline, 'pipeline')}, null, 2));
