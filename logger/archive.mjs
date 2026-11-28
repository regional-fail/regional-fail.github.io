// Finalize finished service days: write the permanent daily record + map traces, then close the live file.
// Runs automatically at the end of each poll; can also be run by hand: node logger/archive.mjs [--force DATE]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { paths } from './lib/paths.mjs';
import { nowSec } from './lib/time.mjs';
import { finalizeDay, lastArrival, indexEntry, FINALIZE_AFTER } from './lib/finalize.mjs';

const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
export function writeGz(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, zlib.gzipSync(JSON.stringify(obj), { level: 9 }));
}
export const readGz = p => JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString('utf8'));

export function updateIndex(record) {
  const index = readJson(paths.archiveIndex, { days: [] });
  index.days = [...index.days.filter(d => d.date !== record.date), indexEntry(record)].sort((a, b) => a.date.localeCompare(b.date));
  fs.mkdirSync(path.dirname(paths.archiveIndex), { recursive: true });
  fs.writeFileSync(paths.archiveIndex, JSON.stringify(index, null, 1));
}

/** Archive every open day that is over. Returns the dates archived. */
export function archiveFinishedDays({ now = nowSec(), force = null, log = console.log } = {}) {
  const rail = readJson(paths.gtfsCache);
  if (!fs.existsSync(paths.daysDir)) return [];
  const done = [];
  for (const file of fs.readdirSync(paths.daysDir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()) {
    const state = readJson(path.join(paths.daysDir, file));
    if (!state) continue;
    const ready = force === state.date || now > lastArrival(state) + FINALIZE_AFTER;
    if (!ready || !state.polls.length) continue;
    const { record, traces } = finalizeDay(state, now, rail?.routes, rail?.stops || {});
    writeGz(paths.archiveDay(state.date), record);
    writeGz(paths.traceDay(state.date), traces);
    updateIndex(record);
    fs.rmSync(path.join(paths.daysDir, file));
    const s = record.summary.system;
    log(`archived ${state.date}: ${s.all.due} legs due, ${s.all.ghosts} ghost, ${s.all.unknown} unknown, score ${s.score?.score ?? '-'}`);
    done.push(state.date);
  }
  return done;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--force');
  archiveFinishedDays({ force: i > 0 ? process.argv[i + 1] : null });
}
