// Hourly check that the whole chain works: SEPTA -> logger -> archive -> website.
// Any problem makes the GitHub job fail, and GitHub emails the repo owner about failed scheduled jobs.
// Usage: node scripts/ci/check_health.mjs
import { pathToFileURL } from 'node:url';
import { addDays, currentServiceDate } from '../../logger/lib/time.mjs';

const WORKER = process.env.WORKER_URL || 'https://regional-fail.regional-fail.workers.dev';
const SITE = process.env.SITE_URL || 'https://regional-fail.github.io';
const INDEX = process.env.INDEX_URL || 'https://raw.githubusercontent.com/regional-fail/regional-fail.github.io/main/data/archive/index.json';
const mins = s => Math.round(s / 60);

/** Everything wrong right now, in plain words. Pass null for anything that could not be loaded. */
export function problems({ health, latest, index, siteOk }, now) {
  const out = [];
  if (!health) out.push('The logger is not answering.');
  else {
    const age = health.last_poll ? now - health.last_poll.t : Infinity;
    if (age > 600) out.push(`The logger has stopped checking trains (last check: ${age === Infinity ? 'never' : `${mins(age)} min ago`}).${health.last_failure ? ` Last error: ${health.last_failure.error}` : ''}`);
    else if (!health.last_ok_poll || now - health.last_ok_poll > 1800) out.push('SEPTA’s live train feed has not worked for over 30 minutes.');
    for (const [date, s] of Object.entries(health.stuck_days || {})) out.push(`${date} could not be closed out: ${s.error}`);
  }
  if (!latest) out.push('The live data file is not loading.');
  else if (now - latest.updated_at > 900) out.push(`The live data on the site is ${mins(now - latest.updated_at)} min old.`);
  const last = index?.days?.at(-1)?.date;
  if (!last) out.push('The archive index is not loading.');
  else if (last < addDays(currentServiceDate(now), -2)) out.push(`The archive is behind: its newest day is ${last}.`);
  if (!siteOk) out.push('The website is not loading.');
  return out;
}

const load = (url, read) => fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'regional-fail-health-check' } }).then(read).catch(() => null);
async function check() {
  const json = r => (r.ok ? r.json() : null);
  const [health, latest, index, siteOk] = await Promise.all([
    load(`${WORKER}/health`, r => r.json()),   // answers 503 with details when unhealthy
    load(`${WORKER}/live/latest.json`, json), load(INDEX, json), load(`${SITE}/`, r => r.ok),
  ]);
  return problems({ health, latest, index, siteOk }, Math.floor(Date.now() / 1000));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let found = await check();
  // A brief blip is not worth an email: look again before raising the alarm.
  for (let i = 0; found.length && i < 2; i++) { await new Promise(r => setTimeout(r, Number(process.env.RETRY_MS ?? 60000))); found = await check(); }
  for (const p of found) console.log(`::error::${p}`);
  if (found.length) process.exitCode = 1; else console.log('All good: logger, live data, archive and website.');
}
