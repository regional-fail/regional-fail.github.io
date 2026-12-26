// "My Train": what a commute was supposed to take, and what it took. Pure ESM, shared by the website and tests.
// A day looks like { date, weekday, trains: [{ no, dir, ran, stops: [[stop, sched, arr, dep], ...] }] }, minutes after midnight.

export const ON_TIME_MAX = 5, LATE_MAX = 15;
export const kindOf = lost => (lost <= ON_TIME_MAX ? 'on' : lost <= LATE_MAX ? 'late' : 'very');

/** The part of a train's run between two stations, or null if it doesn't go from one to the other. */
export function segment(train, from, to) {
  const i = train.stops.findIndex(s => s[0] === from);
  const j = train.stops.findIndex((s, k) => k > i && s[0] === to);
  if (i < 0 || j < 0) return null;
  const a = train.stops[i], b = train.stops[j];
  // A ride much faster than any train could make it means a bad GPS reading: don't use it.
  const known = a[3] != null && b[2] != null && b[2] - a[3] >= 0.6 * (b[1] - a[1]) - 2;
  const bad = a[3] != null && b[2] != null && !known;
  return { no: train.no, dep: a[1], arr: b[1], actualDep: known ? a[3] : null, actualArr: known ? b[2] : null,
    status: known ? 'ran' : train.ran === false && !bad ? 'missed' : 'unknown' };
}

const between = (day, from, to) => day.trains.map(t => segment(t, from, to)).filter(Boolean).sort((a, b) => a.dep - b.dep);

/** Day of the week for a date: 0 = Sunday. */
export const dow = date => new Date(`${date}T12:00:00Z`).getUTCDay();
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** The days inside a time frame. range: 'week' | 'month' | 'all' | 'custom' (start and end dates, inclusive); dows: days of the week to keep. */
export function inFrame(days, { range = 'all', start = null, end = null, dows = [1, 2, 3, 4, 5] } = {}) {
  const last = days.at(-1)?.date;
  if (!last) return [];
  const from = range === 'week' ? addDays(last, -6) : range === 'month' ? addDays(last, -29) : range === 'custom' ? start : null;
  const to = range === 'custom' ? end : null;
  return days.filter(d => (!from || d.date >= from) && (!to || d.date <= to) && dows.includes(dow(d.date)));
}

/** Times to choose from between two stations, from SEPTA's regular timetable (see timetable.mjs): weekday times if any weekday is picked. */
export function departures(timetable, dows, from, to) {
  const kinds = dows.some(d => d >= 1 && d <= 5) ? ['weekday'] : [dows.includes(6) && 'saturday', dows.includes(0) && 'sunday'].filter(Boolean);
  const byTime = new Map();
  for (const k of kinds) for (const s of between({ trains: timetable[k] || [] }, from, to)) if (!byTime.has(s.dep)) byTime.set(s.dep, { dep: s.dep, arr: s.arr });
  return [...byTime.values()].sort((a, b) => a.dep - b.dep);
}

/**
 * One day of planning to take the `dep` train. If it didn't run, the rider takes whichever train then got them there first.
 * lost = minutes later than the timetable promised (negative: early) = waited (late leaving) + slower (longer ride).
 */
export function trip(day, from, to, dep) {
  const all = between(day, from, to);
  // Weekends, holidays and new timetables run at other times: plan on the closest train, up to 30 minutes away.
  const plan = all.filter(s => Math.abs(s.dep - dep) <= 30).sort((a, b) => Math.abs(a.dep - dep) - Math.abs(b.dep - dep))[0];
  if (!plan) return null;
  let ride = plan;
  if (plan.status === 'unknown') return { date: day.date, plan, kind: 'unknown' };
  if (plan.status === 'missed') {
    const options = all.filter(s => s.status === 'ran' && s.actualDep >= plan.dep).sort((a, b) => a.actualArr - b.actualArr);
    ride = options[0];
    // If a train we couldn't track might have come first, we don't know how long the rider waited.
    if (!ride || all.some(s => s.status === 'unknown' && s.dep >= plan.dep && s.dep < ride.dep)) return { date: day.date, plan, kind: 'unknown' };
  }
  const lost = ride.actualArr - plan.arr;
  const waited = ride.actualDep - plan.dep;
  return { date: day.date, plan, ride, lost, waited, slower: lost - waited, kind: plan.status === 'missed' ? 'none' : kindOf(lost) };
}

/** Totals for a list of trips. Early days count in SEPTA's favor. */
export function totals(trips) {
  const known = trips.filter(t => t.kind !== 'unknown');
  const sum = f => known.reduce((a, t) => a + f(t), 0);
  const count = { on: 0, late: 0, very: 0, none: 0 };
  for (const t of known) count[t.kind]++;
  const n = known.length;
  return { n, unknown: trips.length - n, count, lost: sum(t => t.lost), waited: sum(t => t.waited), slower: sum(t => t.slower),
    promised: n ? sum(t => t.plan.arr - t.plan.dep) / n : null, actual: n ? sum(t => t.ride.actualArr - t.plan.dep) / n : null };
}

export function history(days, from, to, dep) {
  const trips = days.map(d => trip(d, from, to, dep)).filter(Boolean);
  return { trips, ...totals(trips) };
}
