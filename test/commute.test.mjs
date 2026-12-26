// My Train: station times from GPS trails, and time lost against the timetable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stationTimes, finalArrival } from '../logger/lib/stops.mjs';
import { trip, history, segment, inFrame } from '../logger/lib/commute.mjs';

const T = 1_800_000_000;
const st = (km, min) => ({ lat: 40 + km / 111.32, lon: -75, sched: T + min * 60 });
const pt = (min, km) => [T + min * 60, 40 + km / 111.32, -75, 0];
const near = (a, b, tol = 60) => assert.ok(Math.abs(a - b) <= tol, `${(a - T) / 60} vs ${(b - T) / 60} min`);

test('station times are read off the trail, between points', () => {
  const times = stationTimes([pt(3, 0), pt(5, 2), pt(7, 4), pt(9, 6), pt(11, 8), pt(13, 10)], [st(0, 0), st(5, 5), st(10, 10)]);
  near(times[0].arr, T + 3 * 60); near(times[1].arr, T + 8 * 60); near(times[2].arr, T + 13 * 60);
});
test('a train held at a station leaves when it starts moving, not when it pulled in', () => {
  const times = stationTimes([pt(0, 0), pt(2, 5), pt(12, 5.3), pt(14, 8), pt(16, 10)], [st(0, 0), st(5, 2), st(10, 6)]);
  near(times[1].arr, T + 2 * 60); near(times[1].dep, T + 11 * 60);
});
test('no trail near a station, or a long gap across it: unknown, never guessed', () => {
  assert.equal(stationTimes([pt(0, 0), pt(2, 2)], [st(0, 0), st(10, 8)])[1], null);
  assert.equal(stationTimes([pt(0, 0), pt(2, 2), pt(20, 10)], [st(5, 5)])[0], null);
});

const train = (no, dep, arr, a, b, ran = true) => ({ no, dir: 'Inbound', ran, stops: [['A', dep, a, a], ['M', dep + 5, null, null], ['B', arr, b, b]] });
const day = (...trains) => ({ date: '2027-01-04', weekday: true, trains });

test('time lost = waiting + slower ride, against the timetable', () => {
  const t = trip(day(train('1', 480, 520, 487, 531)), 'A', 'B', 480);
  assert.deepEqual([t.lost, t.waited, t.slower, t.kind], [11, 7, 4, 'late']);
});
test('5 minutes is on time, 6 is late, 16 is very late', () => {
  const k = l => trip(day(train('1', 480, 520, 480, 520 + l)), 'A', 'B', 480).kind;
  assert.deepEqual([k(5), k(6), k(15), k(16)], ['on', 'late', 'late', 'very']);
});
test('canceled: time lost runs to the first train that got the rider there', () => {
  const t = trip(day(train('1', 480, 520, null, null, false), train('2', 500, 545, 502, 550), train('3', 505, 530, 505, 535)), 'A', 'B', 480);
  assert.deepEqual([t.kind, t.ride.no, t.lost], ['none', '3', 15]);
});
test('canceled, and we could not track the next train: unknown, not a guess', () => {
  assert.equal(trip(day(train('1', 480, 520, null, null, false), train('2', 500, 545, null, null), train('3', 520, 560, 520, 560)), 'A', 'B', 480).kind, 'unknown');
});
test('only direct trains in the right direction count, and early days offset late ones', () => {
  assert.equal(segment(train('1', 480, 520, 480, 520), 'B', 'A'), null);
  const h = history([day(train('1', 480, 520, 480, 517)), day(train('1', 482, 522, 482, 532))], 'A', 'B', 480);
  assert.deepEqual([h.n, h.lost, h.count.on, h.count.late], [2, 7, 1, 1]);
});
test('a train that leaves the feed just short of its last stop gets an estimated arrival', () => {
  const at = (min, km, late) => [T + min * 60, 40 + km / 111.32, -75, late];
  near(finalArrival([at(0, 0, 0), at(18, 9, 7)], st(10, 12)).arr, T + 19.5 * 60, 1);
  near(finalArrival([at(0, 0, 0), at(25, 9, 7)], st(10, 12)).arr, T + 26 * 60, 1);
  assert.equal(finalArrival([at(0, 0, 0), at(5, 2, 7)], st(10, 12)), null, 'tracking ended too far away');
});
test('an impossibly fast ride is a bad reading, not a result', () => {
  assert.equal(trip(day(train('1', 480, 520, 500, 507)), 'A', 'B', 480).kind, 'unknown');
});
test('time frame and days of the week', () => {
  const days = Array.from({ length: 40 }, (_, i) => ({ date: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), weekday: true }));   // Jan 1 (Fri) to Feb 9 (Tue)
  const n = f => inFrame(days, f).length;
  assert.equal(n({ range: 'week', dows: [0, 1, 2, 3, 4, 5, 6] }), 7);
  assert.equal(n({ range: 'week' }), 5);
  assert.equal(n({ range: 'month', dows: [0, 1, 2, 3, 4, 5, 6] }), 30);
  assert.equal(n({ range: 'custom', start: '2027-01-04', end: '2027-01-10', dows: [0, 6] }), 2);
  assert.equal(n({ range: 'all', dows: [] }), 0);
});
test('on a day without the usual train, the closest one within 30 minutes is the plan', () => {
  const weekend = day(train('1', 500, 540, 500, 550), train('2', 560, 600, 560, 600));
  assert.equal(trip(weekend, 'A', 'B', 480).plan.no, '1');
  assert.equal(trip(weekend, 'A', 'B', 440), null);
});
