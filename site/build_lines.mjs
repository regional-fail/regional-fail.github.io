// Build the small files the Lines and History pages read: how many trips landed in each bucket, per line and direction.
// Usage: node site/build_lines.mjs   -> site/static/lines.json (by day), site/static/history.json (by week, month, quarter)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { tallyDay, minutesByTrain, longDelays } from '../logger/lib/tally.mjs';
import { periods } from '../logger/lib/history.mjs';
import { confirmed, fromStations } from '../logger/lib/verify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { days } = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'archive', 'index.json'), 'utf8'));
const readDay = (kind, date) => JSON.parse(zlib.gunzipSync(fs.readFileSync(dayFile(kind, date))));
const dayFile = (kind, date) => path.join(ROOT, 'data', kind, ...date.split('-').slice(0, 2), `${date.slice(8)}.json.gz`);
// Same bar for every day: we must have been watching for at least 80% of its trains, and have station times to check delays against.
const out = days.filter(d => d.due && d.unknown / d.due <= 0.2 && fs.existsSync(dayFile('stops', d.date))).map(({ date }) => {
  const trains = confirmed(readDay('archive', date).trains, fromStations(readDay('stops', date)));
  return { date, lines: tallyDay(trains), long: longDelays(trains), ...minutesByTrain(trains) };
});
const file = path.join(ROOT, 'site', 'static', 'lines.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({ days: out.map(({ date, lines, long }) => ({ date, lines, long })) }));
const history = path.join(path.dirname(file), 'history.json');
fs.writeFileSync(history, JSON.stringify({ first: out[0]?.date, last: out.at(-1)?.date, ...Object.fromEntries(['week', 'month', 'quarter'].map(by => [by, periods(out, by)])) }));
console.log(`lines: ${out.length} days, ${(fs.statSync(file).size / 1024).toFixed(0)} KB; history: ${(fs.statSync(history).size / 1024).toFixed(0)} KB`);
