// Build the files "My Train" reads: one per line, with station times for the last 90 days.
// Usage: node site/build_commute.mjs   -> site/static/commute/<line>.json
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { regularTimetable } from '../logger/lib/timetable.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data', 'stops'), OUT = path.join(ROOT, 'site', 'static', 'commute');
const rail = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'gtfs', 'rail.json'), 'utf8'));
const files = fs.existsSync(SRC) ? fs.readdirSync(SRC, { recursive: true }).map(String).filter(f => f.endsWith('.json.gz')).sort().slice(-90) : [];
const days = files.map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(SRC, f)))));
fs.mkdirSync(OUT, { recursive: true });
const regular = regularTimetable(rail, days.at(-1)?.date || '');
let bytes = 0;
for (const [id, route] of Object.entries(rail.routes)) {
  const mine = days.map(d => ({ date: d.date, weekday: d.weekday, trains: d.lines[id] || [] }));
  const timetable = Object.fromEntries(Object.entries(regular).map(([kind, lines]) => [kind, lines[id] || []]));
  const used = new Set([...mine, ...Object.values(timetable).map(trains => ({ trains }))].flatMap(d => d.trains.flatMap(t => t.stops.map(s => s[0]))));
  const body = JSON.stringify({ line: id, name: route.name, stops: Object.fromEntries([...used].map(s => [s, rail.stops[s]?.[0] || s])), timetable, days: mine });
  fs.writeFileSync(path.join(OUT, `${id}.json`), body);
  bytes += body.length;
}
console.log(`commute: ${Object.keys(rail.routes).length} lines, ${days.length} days, ${(bytes / 1024).toFixed(0)} KB`);
