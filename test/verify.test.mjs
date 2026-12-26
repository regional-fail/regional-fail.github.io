import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmed, fromStations, fromTrail } from '../logger/lib/verify.mjs';
import { finalArrival } from '../logger/lib/stops.mjs';
import { tallyDay, longDelays } from '../logger/lib/tally.mjs';

const leg = (late_final, extra) => ({ route: 'WTR', dir: 'Inbound', status: 'done', late_final, dep: 0, arr: 6000, from: 'A', to: 'B', ...extra });
const check = (reported, gps) => confirmed([{ train: '1', legs: [leg(reported)] }], () => gps)[0].legs[0].late_final;

test('the same 10-minute rule in both directions', () => {
  assert.equal(check(91, 92), 91);
  assert.equal(check(40, 30), 40);
  assert.equal(check(119, 36), null, 'SEPTA far too high');
  assert.equal(check(0, 62), null, 'SEPTA far too low');
  assert.equal(check(45, null), null, 'GPS cannot say');
  assert.equal(check(0, -14), 0, 'early is not a contradiction');
});
test('canceled trips are untouched and the original record is not changed', () => {
  const rec = { train: '1', legs: [leg(119), leg(null, { status: 'ghost' })] };
  assert.equal(confirmed([rec], () => 0)[0].legs[1].status, 'ghost');
  assert.equal(rec.legs[0].late_final, 119);
});
test('archived days use the last station with a time', () => {
  const at = fromStations({ lines: { WTR: [{ no: '1', dir: 'Inbound', stops: [['A', 0, 2, 2], ['M', 50, 85, 85], ['B', 100, null, null]] }] } });
  assert.equal(at({ train: '1' }, leg(30)), 35);
  assert.equal(at({ train: '9' }, leg(30)), null);
});
test('live trains use their trail', () => {
  const stops = { A: ['A', 40.2, -75.1], B: ['B', 39.96, -75.17] };
  const trail = Array.from({ length: 11 }, (_, i) => [6000 + 1800 + i * 60, 40.06 - i * 0.01, -75.17, 40]);
  assert.equal(Math.round(fromTrail(stops)({ train: '1', trail, legs: [leg(40)] }, leg(40))), 40);
  assert.equal(fromTrail(stops)({ train: '1', trail: [], legs: [leg(40)] }, leg(40)), null);
});
test('a final arrival is not averaged from two readings that contradict each other', () => {
  const call = { lat: 40, lon: -75, sched: 10000 };
  assert.equal(finalArrival([[10000, 40.01, -75, 60]], call), null);
  assert.ok(finalArrival([[10000, 40.01, -75, 4]], call));
});
test('long delays: counted at 30 minutes and listed longest first', () => {
  const trains = [29, 30, 91].map((m, i) => ({ train: String(i), legs: [leg(m)] }));
  assert.equal(tallyDay(trains)['WTR|Inbound'].long, 2);
  assert.deepEqual(longDelays(trains).map(x => x.late), [91, 30]);
});
