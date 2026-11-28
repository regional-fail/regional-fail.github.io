// Turn a finished day's live state into its permanent record. Pure ESM (no Node imports):
// used by the local logger, the Cloudflare Worker, and the GitHub archiver alike.
import { classifyTrain } from './classify.mjs';
import { summarizeDay } from './summary.mjs';
import { RULES } from './rules.mjs';

export const FINALIZE_AFTER = 2 * 3600;   // a day is final 2 h after its last scheduled arrival

export function lastArrival(state) {
  return Math.max(0, ...Object.values(state.trains).map(t => t.arr), ...Object.values(state.extras || {}).map(t => t.last_seen || 0));
}

/** Gaps in our own polling longer than 10 minutes (published so nobody mistakes our outage for SEPTA's). */
export function pollGaps(polls) {
  const gaps = [];
  const ok = polls.filter(p => p[1]).map(p => p[0]);
  for (let i = 1; i < ok.length; i++) if (ok[i] - ok[i - 1] > 600) gaps.push([ok[i - 1], ok[i]]);
  return gaps;
}

const compactLeg = l => ({ route: l.route, dir: l.dir, headsign: l.headsign, from: l.from, to: l.to, dep: l.dep, arr: l.arr, rush: l.rush, status: l.status, ghost: l.ghost, late_final: l.late_final, late_max: l.late_max });

function compactTrain(t) {
  const out = { train: t.train, status: t.status, ghost: t.ghost ?? null, dep: t.dep, arr: t.arr, legs: (t.legs || []).map(compactLeg) };
  for (const k of ['first_seen', 'last_seen', 'late_max', 'cars', 'service', 'partial', 'alert_canceled', 'removed_from_timetable', 'added_in', 'trainno']) {
    if (t[k] != null) out[k] = t[k];
  }
  return out;
}

export function finalizeDay(state, now, routes, stops) {
  for (const rec of Object.values(state.trains)) classifyTrain(rec, now, state.polls, stops);
  const summary = summarizeDay(state, now, routes);
  const record = {
    v: 1,
    date: state.date,
    finalized_at: now,
    rules: RULES,
    gtfs_baseline: state.gtfs_baseline,
    gtfs_versions: state.gtfs_versions,
    weekday_service: state.weekday_service,
    polling: { polls: state.polls.length, ok: state.polls.filter(p => p[1]).length, first: state.polls[0]?.[0] ?? null, last: state.polls.at(-1)?.[0] ?? null, gaps: pollGaps(state.polls) },
    errors: state.errors.length,
    alerts: state.alerts,
    rt_flags: state.rt_flags,
    summary,
    trains: Object.values(state.trains).map(compactTrain),
    extras: Object.values(state.extras || {}).map(compactTrain),
  };
  const traces = { date: state.date, trails: {} };
  for (const t of [...Object.values(state.trains), ...Object.values(state.extras || {})]) if (t.trail?.length) traces.trails[t.train] = t.trail;
  return { record, traces };
}

/** The archive index entry for a finished day: full per-line totals, so any range of days can be re-scored exactly. */
export function indexEntry(record) {
  const s = record.summary.system;
  return {
    date: record.date,
    due: s.all.due, ran: s.all.ran, ghosts: s.all.ghosts, unknown: s.all.unknown,
    on_time_rate: s.rates.on_time_rate, avg_late: s.rates.avg_late,
    score: s.score?.score ?? null, grade: s.score?.grade ?? null,
    polls: record.polling.ok,
    lines: Object.fromEntries(record.summary.lines.map(l => [`${l.route}|${l.dir}`, {
      route: l.route, name: l.name, dir: l.dir, all: l.all, rush: l.rush, score: l.score?.score ?? null, grade: l.score?.grade ?? null,
    }])),
  };
}
