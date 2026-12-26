// The one way the site counts trips, for every line and every day. Pure ESM, shared by the website and tests.
// Each trip on a line lands in exactly one bucket. Trips we couldn't judge are left out.
import { kindOf } from './commute.mjs';

export const BUCKETS = ['on', 'late', 'very', 'none'];   // 0-5 min, 6-15, 16+, canceled or cut short
export const LONG = 30;   // minutes: a delay that wrecks a commute, counted on its own so averages can't hide it
export const empty = () => ({ on: 0, late: 0, very: 0, none: 0, min: 0, long: 0 });   // min = minutes late, added up; long = trips 30+ min late

export function bucketOf(leg) {
  // A live trip (it has a check count) judged "cut short" before we tracked GPS evidence: we can't tell. Archived days are re-scored instead.
  if (leg.status === 'partial' && leg.polls != null && leg.located == null) return null;
  if (leg.status === 'ghost' || leg.status === 'partial') return 'none';
  return leg.status === 'done' && leg.late_final != null ? kindOf(leg.late_final) : null;
}

export function add(a, b) { for (const k in a) a[k] += b[k] || 0; return a; }
export const trips = t => t.on + t.late + t.very + t.none;
export const ran = t => t.on + t.late + t.very;
export const share = t => (trips(t) ? t.on / trips(t) : null);

/** { "PAO|Inbound": counts, ... } for one day's trains. */
export function tallyDay(trains) {
  const out = {};
  for (const rec of trains) for (const leg of rec.legs || []) {
    const k = bucketOf(leg);
    if (!k) continue;
    const t = out[`${leg.route}|${leg.dir}`] ||= empty();
    t[k]++;
    if (k !== 'none') t.min += Math.max(0, leg.late_final);
    if (k === 'very' && leg.late_final >= LONG) t.long++;
  }
  return out;
}

/** Every trip 30+ minutes late, longest first: [{ line, dir, no, dep, late }]. dep in epoch seconds. */
export const longDelays = trains => trains.flatMap(rec => (rec.legs || []).filter(l => bucketOf(l) === 'very' && l.late_final >= LONG)
  .map(l => ({ line: l.route, dir: l.dir, no: rec.train, dep: l.dep, late: l.late_final }))).sort((a, b) => b.late - a.late);

/** Minutes late with each train counted once, at its last stop. (A train that crosses onto a second line would otherwise add its delay twice.) */
export function minutesByTrain(trains) {
  let min = 0, n = 0;
  for (const rec of trains) {
    const leg = rec.legs?.at(-1);
    if (!leg || !['on', 'late', 'very'].includes(bucketOf(leg))) continue;
    min += Math.max(0, leg.late_final);
    n++;
  }
  return { min, n };
}

/** Whole numbers out of 10 that always add up to 10 (largest remainders). */
export function outOfTen(t) {
  const n = trips(t);
  if (!n) return null;
  const exact = BUCKETS.map(k => 10 * t[k] / n), out = exact.map(Math.floor);
  const order = exact.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let i = 0, left = 10 - out.reduce((a, b) => a + b, 0); i < left; i++) out[order[i][1]]++;
  return Object.fromEntries(BUCKETS.map((k, i) => [k, out[i]]));
}

/** Is the gap in on-time share bigger than luck would explain? (95%, two-proportion test.) Same test for every line. */
export function clearlyApart(a, b) {
  const n = trips(a), m = trips(b);
  if (!n || !m) return false;
  const p = (a.on + b.on) / (n + m), se = Math.sqrt(p * (1 - p) * (1 / n + 1 / m));
  return se > 0 && Math.abs(share(a) - share(b)) / se > 1.96;
}
