// Nightly: copy finished days from the Cloudflare Worker into the permanent archive (data/archive + traces).
// The Worker keeps finished days for 14 days, so a missed night is caught up the next time this runs.
// Usage: WORKER_URL=https://regional-fail.<sub>.workers.dev node logger/pull_archive.mjs
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { paths } from './lib/paths.mjs';
import { writeGz, updateIndex } from './archive.mjs';
import { buildStops } from './build_stops.mjs';

export async function pullArchive({ workerUrl = process.env.WORKER_URL, log = console.log } = {}) {
  if (!workerUrl) throw new Error('WORKER_URL is not set');
  const get = async path => {
    const res = await fetch(`${workerUrl}${path}`, { headers: { 'User-Agent': 'regional-fail-archiver' }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  };
  const have = new Set(JSON.parse(fs.existsSync(paths.archiveIndex) ? fs.readFileSync(paths.archiveIndex, 'utf8') : '{"days":[]}').days.map(d => d.date));
  const available = (await get('/archive/index.json')).days.map(d => d.date);
  const pulled = [];
  for (const date of available.filter(d => !have.has(d)).sort()) {
    const { record, traces } = await get(`/archive/${date}.json`);
    writeGz(paths.archiveDay(date), record);
    writeGz(paths.traceDay(date), traces);
    updateIndex(record);
    buildStops(date, log);
    const s = record.summary.system.all;
    log(`archived ${date}: ${record.polling.ok} polls, ${s.due} legs due, ${s.ghosts} ghosts, ${s.unknown} unknown`);
    pulled.push(date);
  }
  if (!pulled.length) log(`nothing new (worker has ${available.length} finished day(s), all archived)`);
  return pulled;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await pullArchive();
}
