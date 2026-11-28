// Publish small per-day timetables for the Cloudflare Worker: data/schedule/YYYY-MM-DD.json.gz
// (today through 4 days ahead), built from SEPTA's GTFS. The Worker fetches these instead of the full timetable.
// Usage: node logger/build_schedules.mjs [days-ahead]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { paths, ROOT } from './lib/paths.mjs';
import { scheduleForDate } from './lib/gtfs.mjs';
import { etParts, addDays, nowSec } from './lib/time.mjs';

export const SCHEDULE_DIR = path.join(process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data'), 'schedule');

export function buildSchedules({ daysAhead = 4, now = nowSec(), log = console.log } = {}) {
  const rail = JSON.parse(fs.readFileSync(paths.gtfsCache, 'utf8'));
  fs.mkdirSync(SCHEDULE_DIR, { recursive: true });
  const today = etParts(now * 1000).date;
  const keepFrom = addDays(today, -2);
  const written = [];
  for (let i = -1; i <= daysAhead; i++) {
    const date = addDays(today, i);
    const ymd = date.replaceAll('-', '');
    if ((rail.feed_start && ymd < rail.feed_start) || (rail.feed_end && ymd > rail.feed_end)) continue;
    const sched = scheduleForDate(rail, date);
    const body = { ...sched, routes: rail.routes, stops: rail.stops };
    const file = path.join(SCHEDULE_DIR, `${date}.json.gz`);
    const gz = zlib.gzipSync(JSON.stringify(body), { level: 9 });
    // Only rewrite when the content changed, so unchanged days don't create git churn.
    const old = fs.existsSync(file) ? zlib.gunzipSync(fs.readFileSync(file)).toString() : null;
    if (old !== JSON.stringify(body)) { fs.writeFileSync(file, gz); written.push(date); }
  }
  for (const f of fs.readdirSync(SCHEDULE_DIR)) {
    if (/^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f) && f.slice(0, 10) < keepFrom) fs.rmSync(path.join(SCHEDULE_DIR, f));
  }
  log(`schedules (${rail.version}): ${written.length ? `wrote ${written.join(', ')}` : 'unchanged'}`);
  return written;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildSchedules({ daysAhead: Number(process.argv[2] || 4) });
}
