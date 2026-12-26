// When did each train actually reach and leave each station? Worked out from its saved GPS trail and the timetable.
// Times are whole minutes after midnight of the service day, so 25:10 (1510) is 1:10am the next morning.
import { inCorridor, isPlaceholder } from './geo.mjs';
import { gtfsTimeToEpoch } from './time.mjs';

const NEAR_KM = 0.6;          // the trail must pass this close to a station to count as calling there
const AT_KM = 0.25;           // standing at the station
const MAX_GAP = 10 * 60;      // no trail for this long: we don't know what happened in between
const FINAL_KM = 5;           // tracking that ends this close to the last stop is good enough to time the arrival
const EARLIEST = 45 * 60;     // ignore sightings long before the scheduled time (stale listings)
const LATEST = 4 * 3600;

const toMin = hms => { const [h, m, s] = hms.split(':').map(Number); return h * 60 + m + Math.round(s / 60); };

/** Closest point to a station on the line between two trail points: { km, f } with f from 0 (at a) to 1 (at b). */
function closest(a, b, lat, lon) {
  const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 111.32;
  const ax = (a[2] - lon) * kx, ay = (a[1] - lat) * ky, dx = (b[2] - a[2]) * kx, dy = (b[1] - a[1]) * ky;
  const len2 = dx * dx + dy * dy;
  const f = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return { km: Math.hypot(ax + dx * f, ay + dy * f), f };
}

/**
 * Arrival and departure times (epoch seconds) at each scheduled stop, or null where the trail can't tell.
 * @param {Array<[number, number, number, number]>} trail [time, lat, lon, late], real positions only
 * @param {Array<{lat: number, lon: number, sched: number}>} calls scheduled stops in order
 */
export function stationTimes(trail, calls) {
  let from = 0, floor = -Infinity;
  return calls.map(({ lat, lon, sched }) => {
    let best = null;
    for (let i = from; i < trail.length; i++) {
      const a = trail[i], b = trail[i + 1] || a;
      if (b[0] < sched - EARLIEST) continue;
      if (a[0] > sched + LATEST) break;
      const c = closest(a, b, lat, lon);
      if (c.km < NEAR_KM && (!best || c.km < best.km - 0.05)) best = { ...c, i, a, b };
      else if (best && c.km > 3) break;   // it has come and gone
    }
    if (!best || (best.b[0] - best.a[0] > MAX_GAP && closest(best.a, best.a, lat, lon).km > AT_KM)) return null;
    const gap = best.b[0] - best.a[0];
    // The trail only gets a new point when the train moves, so a long gap that starts at the station is time standing there.
    const standing = gap > 150 && closest(best.a, best.a, lat, lon).km < AT_KM;
    const arr = Math.max(floor, standing ? best.a[0] : best.a[0] + gap * best.f);
    let dep = standing ? best.b[0] - 60 : arr, last = best.i;
    for (let j = best.i + 1; j < trail.length && closest(trail[j], trail[j], lat, lon).km < AT_KM; j++) {
      last = j;
      const next = trail[j + 1];
      dep = Math.max(dep, next && next[0] - trail[j][0] > 150 ? next[0] - 60 : trail[j][0]);
    }
    from = last;
    floor = dep;
    return { arr, dep };
  });
}

/**
 * SEPTA drops trains from its feed about a mile before their last stop. If tracking ended that close, estimate the final
 * arrival as the average of two readings: SEPTA's last reported delay (runs ~2 min late, because the timetable is padded
 * before the last stop) and last seen + 2 min per km to go (runs ~1.5 min early). Checked against trains whose arrival
 * GPS does show, the average is unbiased. If the two are more than 10 minutes apart, one of them is wrong: null.
 */
export function finalArrival(trail, call) {
  const p = trail.filter(x => x[0] <= call.sched + LATEST).at(-1);
  if (!p || p[0] < call.sched - EARLIEST) return null;
  const { km } = closest(p, p, call.lat, call.lon);
  if (km > FINAL_KM) return null;
  const bySepta = Math.max(p[0], call.sched + Math.max(0, p[3]) * 60), bySpeed = p[0] + km * 120;
  if (Math.abs(bySepta - bySpeed) > 10 * 60) return null;   // SEPTA's delay and the train's position contradict each other
  const arr = (bySepta + bySpeed) / 2;
  return { arr, dep: arr };
}

/**
 * One archived day as station times per line.
 * @returns {{date, weekday, lines: Object<string, Array<{no, dir, ran, stops: Array<[stop, schedMin, arrMin|null, depMin|null]>}>>}}
 *   ran: true (it ran), false (canceled or cut short: stops without times were not served), null (we can't tell)
 */
export function stopsForDay(record, traces, rail) {
  const midnight = gtfsTimeToEpoch(record.date, '00:00:00');
  const byBlock = new Map();
  for (const t of rail.trips) { const k = `${t.r}|${t.b}`; if (!byBlock.has(k)) byBlock.set(k, []); byBlock.get(k).push(t); }
  const lines = {};
  for (const rec of record.trains) {
    const trail = (traces.trails[rec.train] || []).filter(p => !isPlaceholder([p[1], p[2]]) && inCorridor([p[1], p[2]], rec.legs, rail.stops));
    for (const leg of rec.legs) {
      const trip = (byBlock.get(`${leg.route}|${rec.train}`) || []).find(t =>
        gtfsTimeToEpoch(record.date, t.st[0][1]) === leg.dep && gtfsTimeToEpoch(record.date, t.st.at(-1)[1]) === leg.arr);
      if (!trip) continue;
      const calls = trip.st.map(([id, hms]) => ({ lat: rail.stops[id][1], lon: rail.stops[id][2], sched: midnight + toMin(hms) * 60 }));
      const times = leg.status === 'ghost' ? calls.map(() => null) : stationTimes(trail, calls);
      if (leg.status === 'done' && !times.at(-1)) times[times.length - 1] = finalArrival(trail, calls.at(-1));
      const min = t => Math.round((t - midnight) / 60);
      (lines[leg.route] ||= []).push({
        no: rec.train, dir: leg.dir,
        ran: leg.status === 'done' ? true : leg.status === 'ghost' || leg.status === 'partial' ? false : null,
        // A train can't leave before its scheduled time in any way that matters to a rider: small early readings are GPS noise.
        stops: trip.st.map(([id, hms], i) => [id, toMin(hms), times[i] && min(times[i].arr), times[i] && Math.max(toMin(hms), min(times[i].dep))]),
      });
    }
  }
  return { date: record.date, weekday: record.weekday_service, lines };
}
