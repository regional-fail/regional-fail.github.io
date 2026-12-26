import test from 'node:test';
import assert from 'node:assert/strict';
import { regularTimetable } from '../logger/lib/timetable.mjs';
import { departures } from '../logger/lib/commute.mjs';

const cal = (service_id, days) => ({ service_id, start_date: '20261220', end_date: '20270220', ...Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(d => [d, days.includes(d) ? '1' : '0'])) });
const trip = (s, b, dep, arr) => ({ r: 'WIL', s, b, d: '0', st: [['A', dep], ['B', arr]] });
const rail = {
  feed_start: '20261220', directions: { 'WIL|0': 'Inbound' },
  calendar: [cal('WK', ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']), cal('SA', ['saturday']), cal('SU', ['sunday'])],
  calendar_dates: [{ service_id: 'WK', date: '20261225', exception_type: '2' }, { service_id: 'XMAS', date: '20261225', exception_type: '1' }],
  trips: [trip('WK', '1', '05:40:00', '06:10:00'), trip('WK', '2', '24:10:00', '24:40:00'), trip('SA', '3', '07:00:00', '07:30:00'), trip('SU', '4', '08:00:00', '08:30:00'), trip('XMAS', '5', '09:00:00', '09:30:00')],
};
const line = Object.fromEntries(Object.entries(regularTimetable(rail, '2026-12-25')).map(([k, v]) => [k, v.WIL]));
const times = dows => departures(line, dows, 'A', 'B').map(o => o.dep);

test('Christmas never stands in for a normal weekday', () => assert.deepEqual(times([1, 2, 3, 4, 5]), [340, 1450]));
test('weekend choices use the weekend timetable', () => {
  assert.deepEqual(times([6]), [420]);
  assert.deepEqual(times([0]), [480]);
  assert.deepEqual(times([0, 6]), [420, 480]);
  assert.deepEqual(times([1, 6]), [340, 1450], 'any weekday picked: weekday times');
});
