import test from 'node:test';
import assert from 'node:assert/strict';
import {ratchetHistory} from '../scripts/refresh-ratchet-history.mjs';

const report = (pr, status, ratchet) => ({pr, status, record:{evidence:{ratchet}}});
const pull = (number, login, mergedAt) => ({number, mergedAt, author:{login}});

test('the record history keeps credited ratchet reports only, with the measured value and the merge time', () => {
  const history = ratchetHistory([
    report(3, 'credited', {id:'a', metric_value:90}),
    report(1, 'credited', {id:'a', metric_value:120}),
    report(4, 'rejected', {id:'a', metric_value:10}),
    report(5, 'credited', {id:'b'}),
    report(6, 'credited', {id:'b', metric_value:70}),
    report(7, 'credited', null),
    report(3, 'credited', {id:'a', metric_value:1}),
  ], [pull(1, 'x', '2026-12-07T10:00:00Z'), pull(3, 'y', '2026-12-07T09:00:00Z'), pull(5, 'z', '2026-12-07T11:00:00Z'), pull(4, 'w', '2026-12-07T12:00:00Z')], {generated:'2026-12-09'});
  assert.equal(history.generated, '2026-12-09');
  assert.deepEqual(history.records, [
    {target:'a', pr:3, by:'y', at:'2026-12-07T09:00:00Z', value:90},
    {target:'a', pr:1, by:'x', at:'2026-12-07T10:00:00Z', value:120},
  ]);
  assert.deepEqual(history.omitted.map(row => [row.target, row.pr]), [['b', 5], ['b', 6]]);
  assert.ok(history.omitted.every(row => typeof row.why === 'string' && row.why.length));
  // A link added to a record by hand survives a refresh; anything else in the old row does not.
  const kept = ratchetHistory([report(1, 'credited', {id:'a', metric_value:120})], [pull(1, 'x', '2026-12-07T10:00:00Z')], {generated:'x', kept:[{pr:1, value:5, upstream:'https://example.org/pull/1', changed:7}]});
  assert.deepEqual(kept.records, [{target:'a', pr:1, by:'x', at:'2026-12-07T10:00:00Z', value:120, upstream:'https://example.org/pull/1'}]);
  assert.deepEqual(ratchetHistory([], [], {generated:'x'}).records, []);
});
