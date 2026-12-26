// SEPTA's feed sometimes reports a delay the train's own GPS contradicts (frozen duplicate listings; counters that keep
// climbing while the train runs normally). One rule for every trip on every line: if the two differ by more than
// 10 minutes, either way, or GPS can't say, the trip's delay is unknown and it is left out. Pure ESM, shared with the site.
import { stationTimes, finalArrival } from './stops.mjs';
import { inCorridor, isPlaceholder } from './geo.mjs';

export const MAX_DIFF = 10;   // minutes
const agrees = (reported, gps) => gps != null && Math.abs(Math.max(0, reported) - Math.max(0, gps)) <= MAX_DIFF;

/** Copies of the trains with unconfirmed delays blanked. gpsLate(train, leg) = minutes late according to GPS, or null. */
export const confirmed = (trains, gpsLate) => trains.map(rec => ({ ...rec, legs: (rec.legs || []).map(leg =>
  (leg.status === 'done' && leg.late_final != null && !agrees(leg.late_final, gpsLate(rec, leg)) ? { ...leg, late_final: null } : leg)) }));

/** For archived days: lateness at the last station we could time (see stops.mjs). */
export function fromStations(stopsDay) {
  const trains = new Map(Object.entries(stopsDay.lines).flatMap(([line, list]) => list.map(t => [`${line}|${t.dir}|${t.no}`, t])));
  return (rec, leg) => {
    const last = trains.get(`${leg.route}|${leg.dir}|${rec.train}`)?.stops.filter(s => s[2] != null).at(-1);
    return last ? last[2] - last[1] : null;
  };
}

/** For today's live trains: arrival at the end of the leg, from the map trail. stops: { id: [name, lat, lon] or {lat, lon} }. */
export const fromTrail = stops => (rec, leg) => {
  const s = stops[leg.to];
  if (!s || !rec.trail?.length) return null;
  const trail = rec.trail.filter(p => !isPlaceholder([p[1], p[2]]) && inCorridor([p[1], p[2]], rec.legs, stops));
  const call = { lat: s[1], lon: s[2], sched: leg.arr };
  const at = stationTimes(trail, [call])[0] || (leg === rec.legs.at(-1) ? finalArrival(trail, call) : null);
  return at ? (at.arr - leg.arr) / 60 : null;
};
