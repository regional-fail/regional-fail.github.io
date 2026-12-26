import test from 'node:test';
import assert from 'node:assert/strict';
import { periodOf, periods } from '../logger/lib/history.mjs';

const range = (start, n, skip = []) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${start}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10)).filter(d => !skip.includes(d))
  .map(date => ({ date, min: 10, n: 4, lines: { 'PAO|Inbound': { on: 3, late: 1, very: 0, none: 0, min: 12 } } }));

test('weeks run Monday to Sunday, across a new year too', () => {
  assert.deepEqual(periodOf('2026-12-27', 'week'), { start: '2026-12-21', end: '2026-12-27' });
  assert.deepEqual(periodOf('2026-12-28', 'week'), { start: '2026-12-28', end: '2027-01-03' });
  assert.deepEqual(periodOf('2027-01-01', 'week'), { start: '2026-12-28', end: '2027-01-03' });
});
test('months and quarters end on the right day', () => {
  assert.deepEqual(periodOf('2028-02-10', 'month'), { start: '2028-02-01', end: '2028-02-29' });
  assert.deepEqual(periodOf('2026-12-31', 'month'), { start: '2026-12-01', end: '2026-12-31' });
  assert.deepEqual(periodOf('2026-11-29', 'quarter'), { start: '2026-10-01', end: '2026-12-31' });
  assert.deepEqual(periodOf('2027-01-01', 'quarter'), { start: '2027-01-01', end: '2027-03-31' });
});
test('every day is counted once in each view', () => {
  const days = range('2026-11-29', 100);
  for (const by of ['week', 'month', 'quarter']) {
    const ps = periods(days, by);
    assert.equal(ps.reduce((a, p) => a + p.days, 0), 100);
    assert.equal(ps.reduce((a, p) => a + p.min, 0), 1000);
    assert.equal(ps.reduce((a, p) => a + p.lines['PAO|Inbound'].on, 0), 300);
  }
});
test('only finished, well covered, back-to-back periods are compared', () => {
  const flags = days => periods(days, 'week').map(p => p.compare);
  assert.deepEqual(flags(range('2026-11-30', 21)), [false, true, true]);
  assert.deepEqual(flags(range('2026-11-30', 19)), [false, true, false], 'the last week is not over');
  assert.deepEqual(flags(range('2026-11-30', 21, ['2026-12-08', '2026-12-09'])), [false, false, false], '5 of 7 days is too few');
  assert.deepEqual(flags([...range('2026-11-30', 7), ...range('2026-12-14', 7)]), [false, false], 'a week is missing in between');
});
