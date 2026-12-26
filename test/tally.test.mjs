import test from 'node:test';
import assert from 'node:assert/strict';
import { tallyDay, minutesByTrain, outOfTen, clearlyApart, empty } from '../logger/lib/tally.mjs';

const leg = (status, late_final = null) => ({ route: 'PAO', dir: 'Inbound', status, late_final });
test('every judged trip lands in one bucket; the rest are left out', () => {
  const t = tallyDay([{ legs: [leg('done', 5), leg('done', 6), leg('done', 15), leg('done', 16), leg('ghost'), leg('partial', 2)] }, { legs: [leg('running', 9), leg('unknown'), leg('done', null), leg('upcoming')] }]);
  assert.deepEqual(t['PAO|Inbound'], { on: 1, late: 2, very: 1, none: 2, min: 42, long: 0 });
});
test('a train that crosses onto a second line adds its delay once', () => {
  const through = { legs: [leg('done', 9), { ...leg('done', 12), route: 'TRE', dir: 'Outbound' }] };
  assert.deepEqual(minutesByTrain([through, { legs: [leg('done', -2)] }, { legs: [leg('done', 9), leg('running', 9)] }, { legs: [leg('ghost')] }]), { min: 12, n: 2 });
});
test('a live trip called cut short without GPS evidence is left out', () => {
  const t = tallyDay([{ legs: [{ ...leg('partial'), polls: 9 }, { ...leg('partial'), polls: 9, located: 4 }, leg('partial')] }]);
  assert.equal(t['PAO|Inbound'].none, 2);
});
test('out of ten always adds up to ten', () => {
  for (const [on, late, very, none] of [[686, 228, 62, 24], [1, 1, 1, 0], [1, 0, 0, 0], [33, 33, 33, 1]]) assert.equal(Object.values(outOfTen({ on, late, very, none })).reduce((a, b) => a + b), 10);
  assert.equal(outOfTen(empty()), null);
});
test('the same test decides a tie for big and small lines', () => {
  const line = (on, n) => ({ ...empty(), on, late: n - on });
  assert.equal(clearlyApart(line(620, 1000), line(640, 1000)), false);
  assert.equal(clearlyApart(line(620, 1000), line(760, 1000)), true);
  assert.equal(clearlyApart(line(9, 12), line(700, 1000)), false, 'a dozen trips prove little');
});
