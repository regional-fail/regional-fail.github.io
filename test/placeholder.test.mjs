// SEPTA lists trains it has no GPS for at one fixed point with a delay that just counts up. Neither may be scored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDayState, applyPoll, currentLeg } from '../logger/lib/state.mjs';
import { finalizeDay } from '../logger/lib/finalize.mjs';
import { isPlaceholder, PLACEHOLDER } from '../logger/lib/geo.mjs';
import { normalizeTrain } from '../logger/lib/septa.mjs';
import { rescoreDay } from '../logger/rescore.mjs';

const T0 = 1_800_000_000, MIN = 60;
const STOPS = { CC: ['Suburban Station', 39.95389, -75.16778], WEST: ['Paoli', 40.04306, -75.48389], NORTH: ['Warminster', 40.195, -75.08889] };
const leg = (route, from, to, a, b) => ({ route, dir: to === 'CC' ? 'Inbound' : 'Outbound', headsign: to, trip: `${route}1_x`, from, to, dep: T0 + a * MIN, arr: T0 + b * MIN, rush: null });
const IN = () => [leg('PAO', 'WEST', 'CC', 0, 40)];
const THROUGH = () => [leg('PAO', 'WEST', 'CC', 0, 40), leg('WAR', 'CC', 'NORTH', 40, 80)];
const ok = data => ({ ok: true, data });
const at = (a, b, f) => [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
const clock = m => [...PLACEHOLDER, m];                                            // no GPS: "delay" = minutes since departure
const inbound = (m, late) => [...at(STOPS.WEST, STOPS.CC, Math.min(1, m / 40)), late];

/** Poll every minute; `see(m)` gives [lat, lon, late] or null. Returns the finished state. */
function watch(legs, see, { cancel = [], alert = null, to = 130 } = {}) {
  const s = createDayState({ date: '2027-01-04', gtfs_version: 'v1', weekday_service: true, trains: { 1: { train: '1', legs, dep: legs[0].dep, arr: legs.at(-1).arr } } }, T0 - 30 * MIN);
  for (let m = -20; m <= to; m++) {
    const p = see(m);
    applyPoll([s], s, {
      trainView: ok(p ? [normalizeTrain({ trainno: '1', lat: p[0], lon: p[1], late: p[2], consist: '101', nextstop: '' })] : []),
      alerts: ok(alert ? [{ text: alert, source: 't', route: null }] : []), rtAlerts: ok([]),
      rtTrips: ok(cancel.map(trip => ({ trip, rel: 'CANCELED', skipped: 0 }))),
    }, T0 + m * MIN, STOPS);
  }
  return s;
}

test('only the exact placeholder point matches, not a train really at Suburban', () => {
  assert.equal(isPlaceholder([39.9538889, -75.1677778]), true);
  assert.equal(isPlaceholder([39.95389, -75.16778]), false);
  assert.equal(isPlaceholder([39.953594465, -75.165515185]), false);
});

test('GPS that shows up after departure: not a late start, scored on its real delay', () => {
  const r = watch(IN(), m => (m < 0 || m > 42 ? null : m < 6 ? clock(m) : inbound(m, 2))).trains['1'];
  assert.equal(r.status, 'done');
  assert.equal(r.partial, null);
  assert.equal(r.legs[0].late_final, 2);
  assert.equal(r.late_max, 2, 'the placeholder clock is not a delay');
  assert.ok(r.trail.every(p => !isPlaceholder([p[1], p[2]])), 'nothing drawn at the placeholder');
});

test('a train really first seen far from its origin is still a late start', () => {
  const r = watch(IN(), m => (m < 25 || m > 42 ? null : inbound(m, 2))).trains['1'];
  assert.deepEqual(r.partial, ['started_late']);
});

test('GPS lost far from the end: it ran, but its final delay is unknown', () => {
  const r = watch(IN(), m => (m < 0 || m > 42 ? null : m < 10 ? inbound(m, 1) : clock(m))).trains['1'];
  assert.equal(r.status, 'done');
  assert.equal(r.legs[0].late_final, null);
});

test('only ever at the placeholder: canceled by SEPTA -> ghost, otherwise unknown', () => {
  const see = m => (m < 0 || m > 50 ? null : clock(m));
  const canceled = watch(IN(), see, { cancel: ['PAO1_x'] }).trains['1'];
  assert.deepEqual([canceled.status, canceled.ghost], ['ghost', 'confirmed']);
  assert.equal(watch(IN(), see, { alert: 'Inbound train #1234 is canceled.' }).trains['1'].status, 'unknown', 'alert about another train');
  const silent = watch(IN(), see).trains['1'];
  assert.deepEqual([silent.status, silent.ghost, silent.legs[0].late_final], ['unknown', null, null]);
});

test('a through train located on one leg only: the other leg is settled on its own evidence', () => {
  const see = m => (m < 0 || m > 82 ? null : m <= 40 ? inbound(m, 0) : clock(m - 41));
  const quiet = watch(THROUGH(), see).trains['1'];
  assert.deepEqual(quiet.legs.map(l => l.status), ['done', 'unknown']);
  const canceled = watch(THROUGH(), see, { cancel: ['WAR1_x'] }).trains['1'];
  assert.deepEqual(canceled.legs.map(l => l.status), ['done', 'ghost']);
  assert.equal(canceled.status, 'partial');
});

test('a day opened before this rule existed uses it for trains that had not run yet', () => {
  const old = IN();
  const s = createDayState({ date: '2027-01-04', gtfs_version: 'v1', weekday_service: true, trains: { 1: { train: '1', legs: old, dep: T0, arr: T0 + 40 * MIN } } }, T0 - 30 * MIN);
  for (const l of s.trains['1'].legs) delete l.located;
  for (let m = -20; m <= 130; m++) {
    const p = m < 0 || m > 42 ? null : m < 20 ? clock(m) : inbound(m, 2);   // first located more than 10 km out
    applyPoll([s], s, { trainView: ok(p ? [normalizeTrain({ trainno: '1', lat: p[0], lon: p[1], late: p[2] })] : []), alerts: ok([]), rtAlerts: ok([]), rtTrips: ok([]) }, T0 + m * MIN, STOPS);
  }
  assert.equal(s.trains['1'].status, 'done');
  assert.equal(s.trains['1'].legs[0].late_final, 2);
});

test('rescoring an old archive gives the same verdicts as judging the day live', () => {
  const cases = {
    'late GPS': [IN, m => (m < 0 || m > 42 ? null : m < 6 ? clock(m) : inbound(m, 2))],
    'lost GPS': [IN, m => (m < 0 || m > 42 ? null : m < 10 ? inbound(m, 1) : clock(m))],
    'never located': [IN, m => (m < 0 || m > 50 ? null : clock(m))],
    'never located, canceled': [IN, m => (m < 0 || m > 50 ? null : clock(m)), { cancel: ['PAO1_x'] }],
    'second leg lost': [THROUGH, m => (m < 0 || m > 82 ? null : m <= 40 ? inbound(m, 0) : clock(m - 41))],
    'second leg lost, canceled': [THROUGH, m => (m < 0 || m > 82 ? null : m <= 40 ? inbound(m, 0) : clock(m - 41)), { cancel: ['WAR1_x'] }],
  };
  for (const [name, [legs, see, opts]] of Object.entries(cases)) {
    const now = T0 + 130 * MIN;
    const live = finalizeDay(watch(legs(), see, opts), now, {}, STOPS).record;
    // What the old code archived: every sighting, placeholder included, taken at face value.
    const old = structuredClone(live), t = old.trains[0], trail = [];
    for (let m = -20; m <= 130; m++) { const p = see(m); if (p) trail.push([T0 + m * MIN, ...p]); }
    Object.assign(t, { status: 'partial', ghost: null, late_max: 99, partial: [...(isPlaceholder(trail[0].slice(1)) ? ['started_late'] : []), ...(isPlaceholder(trail.at(-1).slice(1)) ? ['ended_early'] : [])] });
    const polled = new Set(trail.map(p => currentLeg(t, p[0], p[3])));
    t.legs.forEach((l, i) => Object.assign(l, polled.has(i) ? { status: 'partial', ghost: null, late_final: 99, late_max: 99 } : { status: 'ghost', ghost: 'skipped', late_final: null, late_max: null }));
    rescoreDay(old, { trails: { 1: trail } }, { routes: {}, stops: STOPS }, now);
    const verdict = r => ({ status: r.status, ghost: r.ghost, partial: r.partial ?? null, late_max: r.late_max ?? null, legs: r.legs.map(l => [l.status, l.ghost, l.late_final, l.late_max]) });
    assert.deepEqual(verdict(old.trains[0]), verdict(live.trains[0]), name);
    assert.deepEqual(old.summary.system, live.summary.system, name);
    const again = structuredClone(old);
    rescoreDay(again, { trails: { 1: trail } }, { routes: {}, stops: STOPS }, now);
    assert.deepEqual(again, old, `${name}: running twice changes nothing`);
  }
});
