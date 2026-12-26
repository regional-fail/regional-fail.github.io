// Turn archived days + map trails into station times: data/stops/YYYY/MM/DD.json.gz
// The nightly job does this for each new day. By hand (backfill): TRACES_DIR=/path/to/traces node logger/build_stops.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { paths, ROOT } from './lib/paths.mjs';
import { stopsForDay } from './lib/stops.mjs';
import { readGz, writeGz } from './archive.mjs';

const cache = new Map();
/** The timetable a day was measured against: the current one, or an older one from git history. Null if we don't have it. */
export function railFor(version) {
  if (cache.has(version)) return cache.get(version);
  const current = JSON.parse(fs.readFileSync(paths.gtfsCache, 'utf8'));
  cache.set(current.version, current);
  if (!cache.has(version)) {
    const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      for (const c of git('log', '--format=%h', '--', 'data/gtfs/rail.json').trim().split('\n').filter(Boolean)) {
        const old = JSON.parse(git('show', `${c}:data/gtfs/rail.json`));
        if (!cache.has(old.version)) cache.set(old.version, old);
      }
    } catch { /* no history here (shallow clone) */ }
    if (!cache.has(version)) cache.set(version, null);
  }
  return cache.get(version);
}

export function buildStops(date, log = console.log) {
  const record = readGz(paths.archiveDay(date));
  const rail = railFor(record.gtfs_baseline);
  if (!rail || !fs.existsSync(paths.traceDay(date))) { log(`stops ${date}: skipped (no ${rail ? 'trail' : `timetable ${record.gtfs_baseline}`})`); return false; }
  writeGz(paths.stopsDay(date), stopsForDay(record, readGz(paths.traceDay(date)), rail));
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Days before Nov 29, 2026 were watched too thinly to say when trains reached stations.
  const dates = JSON.parse(fs.readFileSync(paths.archiveIndex, 'utf8')).days.map(d => d.date).filter(d => d >= '2026-11-29');
  console.log(`station times: ${dates.filter(d => buildStops(d)).length} of ${dates.length} days in ${path.relative(ROOT, path.dirname(paths.stopsDay(dates[0])))}`);
}
