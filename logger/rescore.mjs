// Re-judge archived days with the no-GPS placeholder rule (see isPlaceholder in lib/geo.mjs).
// Days archived before that rule treated SEPTA's placeholder point as a real position and its clock-like "delay" as real.
// Only trains with placeholder sightings in their saved map trail are changed. Safe to run more than once.
// Needs the trails: check out the traces-YYYY branch somewhere and point TRACES_DIR at the folder that contains YYYY/.
// Usage: TRACES_DIR=/path/to/traces node logger/rescore.mjs [--dry-run]
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { paths } from './lib/paths.mjs';
import { nowSec } from './lib/time.mjs';
import { isPlaceholder } from './lib/geo.mjs';
import { currentLeg } from './lib/state.mjs';
import { settleUnlocatedLeg, settleTrainStatus, lostBeforeEnd } from './lib/classify.mjs';
import { summarizeDay } from './lib/summary.mjs';
import { readGz, writeGz, updateIndex } from './archive.mjs';

const noGps = p => isPlaceholder([p[1], p[2]]);
const maxLate = pts => (pts.length ? Math.max(...pts.map(p => p[3])) : null);

/** Re-judge one archived train from its trail ([time, lat, lon, late] points). Returns true if it had placeholder sightings. */
export function rescoreTrain(rec, trail, stops) {
  if (!rec.first_seen || !trail?.some(noGps) || !rec.legs?.length) return false;
  const real = trail.filter(p => !noGps(p));
  const startLost = noGps(trail[0]), endLost = noGps(trail.at(-1));
  const flags = (rec.partial || []).filter(f => !(f === 'started_late' && startLost) && !(f === 'ended_early' && endLost));
  const pointsOf = rec.legs.map(() => []);
  for (const p of trail) pointsOf[currentLeg(rec, p[0], p[3])].push(p);

  rec.first_located = real[0]?.[0];
  rec.legs.forEach((leg, i) => {
    const pts = pointsOf[i], located = pts.filter(p => !noGps(p));
    if (leg.status === 'partial') {
      const still = (i === 0 && flags.includes('started_late')) || (i === rec.legs.length - 1 && flags.includes('ended_early'));
      if (!still) leg.status = 'done';
    }
    // "Skipped" is only provable if the train was still being located when it stopped short.
    if ((leg.ghost === 'skipped' || leg.status === 'unknown') && endLost) { settleUnlocatedLeg(rec, leg); return; }
    if (!pts.some(noGps)) return;
    if (!located.length) { settleUnlocatedLeg(rec, leg); return; }
    const last = located.at(-1);
    const lost = lostBeforeEnd({ to: leg.to, lost: noGps(pts.at(-1)), last_pos: [last[1], last[2]] }, stops);
    leg.late_final = lost ? null : last[3];
    leg.late_max = maxLate(located);
  });
  if (flags.length) rec.partial = flags; else delete rec.partial;
  rec.ghost = null;
  rec.status = flags.length ? 'partial' : 'done';
  settleTrainStatus(rec);
  if (real.length) rec.late_max = maxLate(real); else delete rec.late_max;
  delete rec.first_located;
  return true;
}

/** Re-judge one archived day in place. Returns how many trains had placeholder sightings. */
export function rescoreDay(record, traces, { routes, stops }, now = nowSec()) {
  let touched = 0;
  for (const rec of record.trains) if (rescoreTrain(rec, traces.trails[rec.train], stops)) touched++;
  if (!touched) return 0;
  const extras = Object.fromEntries((record.extras || []).map(t => [t.train, t]));
  const trains = Object.fromEntries(record.trains.map(t => [t.train, t]));
  record.summary = summarizeDay({ date: record.date, trains, extras }, record.finalized_at, routes);
  record.rescored = { at: now, rule: 'no-gps-placeholder', trains: touched };
  return touched;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes('--dry-run');
  const rail = JSON.parse(fs.readFileSync(paths.gtfsCache, 'utf8'));
  const { days } = JSON.parse(fs.readFileSync(paths.archiveIndex, 'utf8'));
  const missing = days.filter(d => !fs.existsSync(paths.traceDay(d.date))).map(d => d.date);
  if (missing.length) throw new Error(`no map trails for ${missing.join(', ')}: set TRACES_DIR`);
  for (const { date } of days) {
    const record = readGz(paths.archiveDay(date));
    const before = record.summary.system;
    const n = rescoreDay(record, readGz(paths.traceDay(date)), rail);
    const after = record.summary.system;
    const show = s => `${s.score?.score ?? '-'} (${((s.rates.on_time_rate ?? 0) * 100).toFixed(0)}% on time, ${s.all.ghosts} ghosts, ${s.all.partial} partial, ${s.all.unknown} unknown)`;
    console.log(`${date}: ${n} trains re-judged, ${show(before)} -> ${show(after)}`);
    if (n && !dry) { writeGz(paths.archiveDay(date), record); updateIndex(record); }
  }
}
