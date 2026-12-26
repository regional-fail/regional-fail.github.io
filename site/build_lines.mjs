// Build the small files the Lines and History pages read: how many trips landed in each bucket, per line and direction.
// Usage: node site/build_lines.mjs   -> site/static/lines.json (by day), site/static/history.json (by week, month, quarter)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { tallyDay, minutesByTrain } from '../logger/lib/tally.mjs';
import { periods } from '../logger/lib/history.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { days } = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'archive', 'index.json'), 'utf8'));
// Same bar for every day: we must have been watching for at least 80% of its trains.
const out = days.filter(d => d.due && d.unknown / d.due <= 0.2).map(({ date }) => {
  const rec = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'archive', ...date.split('-').slice(0, 2), `${date.slice(8)}.json.gz`))));
  return { date, lines: tallyDay(rec.trains), ...minutesByTrain(rec.trains) };
});
const file = path.join(ROOT, 'site', 'static', 'lines.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({ days: out.map(({ date, lines }) => ({ date, lines })) }));
const history = path.join(path.dirname(file), 'history.json');
fs.writeFileSync(history, JSON.stringify({ first: out[0]?.date, last: out.at(-1)?.date, ...Object.fromEntries(['week', 'month', 'quarter'].map(by => [by, periods(out, by)])) }));
console.log(`lines: ${out.length} days, ${(fs.statSync(file).size / 1024).toFixed(0)} KB; history: ${(fs.statSync(history).size / 1024).toFixed(0)} KB`);
