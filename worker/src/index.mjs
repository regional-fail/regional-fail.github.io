// Regional Fail poller on Cloudflare Workers.
//  - Every minute (cron): poll SEPTA, update today's state in a Durable Object (SQLite), finalize finished days.
//  - HTTP (read-only, public): /live/latest.json, /live/days/<date>.json for the site;
//    /archive/index.json and /archive/<date>.json for the GitHub nightly archiver; /health.
// The tracking rules are the exact same modules the local logger uses (logger/lib).
import { DurableObject } from 'cloudflare:workers';
import { createDayState, reconcileSchedule, applyPoll } from '../../logger/lib/state.mjs';
import { fetchAll } from '../../logger/lib/septa.mjs';
import { summarizeDay } from '../../logger/lib/summary.mjs';
import { finalizeDay, lastArrival, FINALIZE_AFTER } from '../../logger/lib/finalize.mjs';
import { RULES } from '../../logger/lib/rules.mjs';
import { addDays, currentServiceDate } from '../../logger/lib/time.mjs';

const KEEP_ARCHIVES_DAYS = 14;
const SCHEDULE_CHECK_SECONDS = 3600;
const RETRY_SECONDS = 900;   // a day that couldn't be closed out is tried again after this
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
const sec = () => Math.floor(Date.now() / 1000);

// Finished days are stored gzip-compressed: a day's map trails can approach SQLite's 2 MB per-value limit uncompressed.
const gzip = async text => new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const gunzip = async bytes => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();

/** One train's change signature: if it differs after a poll, the row is saved. */
const signature = t => [t.status, t.ghost, t.last_seen, t.listed_last, t.late_now, (t.alert_canceled || []).length,
  t.removed_from_timetable, (t.legs || []).map(l => `${l.status}${l.ghost}${l.polls}`).join(',')].join('|');

export class Tracker extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sqlUsage = { rows_read: 0, rows_written: 0, queries: 0 };
    const rawSql = this.sql;
    this.sql = { exec: (...args) => {
      const cursor = rawSql.exec(...args);
      const rows = cursor.toArray();
      this.sqlUsage.rows_read += cursor.rowsRead;
      this.sqlUsage.rows_written += cursor.rowsWritten;
      this.sqlUsage.queries++;
      return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() };
    } };
    this.startedAt = sec();
    this.healthPolls = null;
    this.offset = Number(env.NOW_OFFSET || 0);   // local rehearsal only; unset in production
    this.states = new Map();       // date -> day state (in memory while the object is warm)
    this.out = { latest: null, days: new Map() };
    const schema = `
      CREATE TABLE IF NOT EXISTS meta (date TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trains (date TEXT NOT NULL, kind TEXT NOT NULL, train TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (date, kind, train));
      CREATE TABLE IF NOT EXISTS polls (t INTEGER PRIMARY KEY, ok INTEGER NOT NULL, n INTEGER NOT NULL);
      DROP TABLE IF EXISTS archives;
      CREATE TABLE IF NOT EXISTS archive_gz (date TEXT PRIMARY KEY, record BLOB NOT NULL, traces BLOB NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS archive_gz_created ON archive_gz (created);
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `;
    // A multi-statement cursor only reports the final statement's counters.
    for (const statement of schema.split(';')) if (statement.trim()) this.sql.exec(statement);
  }

  now() { return sec() + this.offset; }

  // ---------- small storage helpers ----------
  kvGet(k, fallback = null) { const r = this.sql.exec('SELECT v FROM kv WHERE k = ?', k).toArray()[0]; return r ? JSON.parse(r.v) : fallback; }
  kvSet(k, v) { this.sql.exec('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v)); }

  metaOf(state) {
    // Never include our own bookkeeping (_metaSaved holds the previous copy; nesting it made rows grow without bound).
    // Keep poll history in the existing metadata row: cold starts must not reread
    // thousands of individual poll rows for each open day every minute.
    const { trains, extras, _metaSaved, ...meta } = state;
    return JSON.stringify(meta);
  }
  saveTrain(date, kind, rec) {
    this.sql.exec('INSERT INTO trains (date, kind, train, data) VALUES (?, ?, ?, ?) ON CONFLICT(date, kind, train) DO UPDATE SET data = excluded.data', date, kind, rec.train, JSON.stringify(rec));
  }
  saveMeta(state) {
    const data = this.metaOf(state);
    if (state._metaSaved === data) return;   // unchanged: no write
    this.sql.exec('INSERT INTO meta (date, data) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET data = excluded.data', state.date, data);
    state._metaSaved = data;
  }

  /** Load a day state from storage (cold start), or null if we don't have it. */
  loadState(date) {
    if (this.states.has(date)) return this.states.get(date);
    const m = this.sql.exec('SELECT data FROM meta WHERE date = ?', date).toArray()[0];
    if (!m) return null;
    const state = JSON.parse(m.data);
    delete state._metaSaved;   // clean up rows written before the fix
    state._metaSaved = m.data;
    state.trains = {}; state.extras = {};
    for (const r of this.sql.exec('SELECT kind, train, data FROM trains WHERE date = ?', date)) (r.kind === 'x' ? state.extras : state.trains)[r.train] = JSON.parse(r.data);
    // Our polls during this day's window (shared table: one row per poll).
    const from = state.created_at, to = lastArrival(state) + FINALIZE_AFTER;
    // Existing deployments migrate lazily on the first successful save.
    if (!Array.isArray(state.polls)) state.polls = this.sql.exec('SELECT t, ok, n FROM polls WHERE t >= ? AND t <= ? ORDER BY t', from, to).toArray().map(p => [p.t, p.ok, p.n]);
    this.states.set(date, state);
    return state;
  }

  async fetchSchedule(date) {
    const res = await fetch(`${this.env.SCHEDULE_BASE}/${date}.json.gz`, { cf: { cacheTtl: 300 } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`schedule ${date}: HTTP ${res.status}`);
    return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
  }

  logError(now, where, message) {
    const errs = this.kvGet('errors', []);
    errs.push([now, where, String(message).slice(0, 300)]);
    this.kvSet('errors', errs.slice(-50));
  }

  // ---------- the minute poll ----------
  /** Any failure is recorded where /health shows it, so a broken poller can't fail silently. */
  async safePoll() {
    try {
      return await this.poll();
    } catch (e) {
      this.logError(this.now(), 'poll', e.stack || e.message);
      this.kvSet('last_failure', { t: this.now(), error: String(e.message).slice(0, 300) });
      throw e;
    }
  }

  async poll() {
    const started = Date.now();
    const usageBefore = { ...this.sqlUsage };
    const now = this.now();
    const current = currentServiceDate(now);
    const checkSchedules = now - this.kvGet('schedule_checked', 0) > SCHEDULE_CHECK_SECONDS;
    const states = [];
    for (const date of [addDays(current, -1), current, addDays(current, 1)]) {
      let state = this.loadState(date);
      let schedule = null;
      if (!state && date !== addDays(current, -1)) {
        try { schedule = await this.fetchSchedule(date); } catch (e) { this.logError(now, 'schedule', e.message); }
        if (schedule) {
          state = createDayState(schedule, now);
          this.states.set(date, state);
          for (const rec of Object.values(state.trains)) this.saveTrain(date, 's', rec);
          this.kvSet('net', { routes: schedule.routes, stops: schedule.stops });
        } else if (date === current) {
          this.logError(now, 'schedule', `no timetable for ${date}`);
        }
      } else if (state && checkSchedules) {
        try {
          schedule = await this.fetchSchedule(date);
          if (schedule) {
            const diff = reconcileSchedule(state, schedule, now);
            for (const no of [...diff.removed, ...diff.added]) this.saveTrain(date, 's', state.trains[no]);
          }
        } catch (e) { this.logError(now, 'schedule', e.message); }
      }
      if (state) states.push(state);
    }
    if (checkSchedules) this.kvSet('schedule_checked', now);
    const currentState = states.find(s => s.date === current);
    if (!currentState) return { ok: false, error: `no state for ${current}` };

    const net = this.kvGet('net', { routes: {}, stops: {} });
    const before = new Map(states.map(s => [s.date, new Map([...Object.entries(s.trains).map(([k, t]) => [`s${k}`, signature(t)]), ...Object.entries(s.extras || {}).map(([k, t]) => [`x${k}`, signature(t)])])]));
    const feeds = await fetchAll();
    applyPoll(states, currentState, feeds, now, net.stops);

    // Persist only what changed.
    const tv = feeds.trainView;
    this.sql.exec('INSERT OR REPLACE INTO polls (t, ok, n) VALUES (?, ?, ?)', now, tv.ok ? 1 : 0, tv.ok ? tv.data.length : 0);
    if (this.healthPolls) {
      this.healthPolls = this.healthPolls.filter(t => t > now - 86400 && t !== now);
      if (tv.ok) this.healthPolls.push(now);
    }
    let written = 0;
    for (const s of states) {
      const prev = before.get(s.date);
      for (const [kind, map] of [['s', s.trains], ['x', s.extras || {}]]) {
        for (const [k, t] of Object.entries(map)) if (prev.get(`${kind}${k}`) !== signature(t)) { this.saveTrain(s.date, kind, t); written++; }
      }
      this.saveMeta(s);
    }

    // The live site comes first. From here on, each step fails on its own: a problem is logged and never stops the rest.
    try {
      this.buildOutputs(current, now, feeds, net);
    } catch (e) { this.logError(now, 'outputs', e.stack || e.message); }
    await this.closeDays(states, current, now, net, checkSchedules);
    this.sql.exec('DELETE FROM archive_gz WHERE created < ?', now - KEEP_ARCHIVES_DAYS * 86400);
    this.sql.exec('DELETE FROM polls WHERE t < ?', now - 3 * 86400);

    this.kvSet('last_poll', { t: now, trains: tv.ok ? tv.data.length : null, ok: Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, v.ok])),
      feed_ms: Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, v.ms])), poll_ms: Date.now() - started, rows_written: written,
      sql_usage: Object.fromEntries(Object.entries(this.sqlUsage).map(([k, v]) => [k, v - usageBefore[k]])) });
    return { ok: true, t: now, written };
  }

  /**
   * Archive days that are over. A day's data is deleted only after its archive is saved. If that fails, the day is kept,
   * reported by /health as stuck, and tried again (also once it is older than yesterday: `old` looks for those, hourly).
   */
  async closeDays(states, current, now, net, old) {
    const stuck = this.kvGet('stuck_days', {}), was = JSON.stringify(stuck);
    const dates = states.map(s => s.date).filter(d => d < current);
    if (old) for (const r of this.sql.exec('SELECT date FROM meta WHERE date < ? ORDER BY date', addDays(current, -1)).toArray()) dates.push(r.date);
    for (const date of dates) {
      if (stuck[date] && now - stuck[date].t < RETRY_SECONDS) continue;
      try {
        const s = this.loadState(date);
        if (now <= lastArrival(s) + FINALIZE_AFTER) continue;
        const { record, traces } = finalizeDay(s, now, net.routes, net.stops);
        const [r, t] = [await gzip(JSON.stringify(record)), await gzip(JSON.stringify(traces))];
        this.sql.exec('INSERT OR REPLACE INTO archive_gz (date, record, traces, created) VALUES (?, ?, ?, ?)', date, r, t, now);
        this.sql.exec('DELETE FROM trains WHERE date = ?', date);
        this.sql.exec('DELETE FROM meta WHERE date = ?', date);
        this.states.delete(date);
        this.out.days.delete(date);
        delete stuck[date];
      } catch (e) {
        stuck[date] = { t: now, error: String(e.message).slice(0, 300) };
        this.logError(now, 'close day', `${date}: ${e.stack || e.message}`);
        if (date < addDays(current, -1)) this.states.delete(date);   // don't hold old days in memory between tries
      }
    }
    if (JSON.stringify(stuck) !== was) this.kvSet('stuck_days', stuck);
  }

  buildOutputs(current, now, feeds, net) {
    const state = this.states.get(current) || this.loadState(current);
    if (!state) return;
    const summary = summarizeDay(state, now, net.routes);
    const open = [...this.states.keys()].sort();
    this.out.latest = JSON.stringify({
      updated_at: now, current, open_days: open, gtfs_version: state.gtfs_versions?.at(-1)?.version ?? state.gtfs_baseline,
      poll_seconds: 60, feeds_ok: feeds ? Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, v.ok])) : null,
      rules: RULES, summary,
    });
    const { _metaSaved, ...pub } = state;
    this.out.days.set(current, JSON.stringify(pub));
  }

  // ---------- HTTP ----------
  async fetch(request) {
    const url = new URL(request.url);
    const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    const now = this.now();
    if (url.pathname === '/live/latest.json') {
      if (!this.out.latest) this.buildOutputs(currentServiceDate(now), this.kvGet('last_poll', { t: now }).t, null, this.kvGet('net', { routes: {}, stops: {} }));
      return this.out.latest ? json(this.out.latest) : json({ error: 'no data yet' }, 503);
    }
    let m = url.pathname.match(/^\/live\/days\/(\d{4}-\d{2}-\d{2})\.json$/);
    if (m) {
      if (this.out.days.has(m[1])) return json(this.out.days.get(m[1]));
      const s = this.loadState(m[1]);
      if (!s) return json({ error: 'not an open day' }, 404);
      const { _metaSaved, ...pub } = s;
      return json(pub);
    }
    if (url.pathname === '/archive/index.json') {
      return json({ days: this.sql.exec('SELECT date, created, length(record) AS record_bytes, length(traces) AS traces_bytes FROM archive_gz ORDER BY date').toArray() });
    }
    m = url.pathname.match(/^\/archive\/(\d{4}-\d{2}-\d{2})\.json$/);
    if (m) {
      const r = this.sql.exec('SELECT record, traces FROM archive_gz WHERE date = ?', m[1]).toArray()[0];
      return r ? json(`{"record":${await gunzip(r.record)},"traces":${await gunzip(r.traces)}}`) : json({ error: 'not archived here' }, 404);
    }
    // Local rehearsals only: move the clock inside one running instance. Disabled unless ALLOW_DEBUG=1 (never set in production).
    if (this.env.ALLOW_DEBUG === '1' && url.pathname === '/__debug/offset') {
      this.offset = Number(url.searchParams.get('s') || 0);
      return json({ offset: this.offset, now: this.now() });
    }
    if (this.env.ALLOW_DEBUG === '1' && url.pathname === '/__debug/poll') return json(await this.safePoll());
    if (url.pathname === '/health') {
      const last = this.kvGet('last_poll');
      if (!this.healthPolls) this.healthPolls = this.sql.exec('SELECT t FROM polls WHERE t > ? AND ok = 1 ORDER BY t', now - 86400).toArray().map(p => p.t);
      this.healthPolls = this.healthPolls.filter(t => t > now - 86400);
      const polls24h = this.healthPolls.length;
      const healthy = !!last && now - last.t < 180;
      return json({ healthy, now, last_poll: last, minutes_since_last_poll: last ? Math.floor((now - last.t) / 60) : null, last_failure: this.kvGet('last_failure'),
        last_ok_poll: this.healthPolls.at(-1) ?? null, stuck_days: this.kvGet('stuck_days', {}),
        polls_last_24h: polls24h, expected_last_24h: 1440, open_days: [...this.states.keys()], recent_errors: this.kvGet('errors', []).slice(-10),
        sql_usage: { since: this.startedAt, ...this.sqlUsage } }, healthy ? 200 : 503);
    }
    return json({ error: 'not found' }, 404);
  }
}

const tracker = env => env.TRACKER.get(env.TRACKER.idFromName('main'));

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tracker(env).safePoll());
  },

  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (request.method !== 'GET') return new Response('read-only', { status: 405, headers: CORS });
    const url = new URL(request.url);
    // Short edge caching keeps Durable Object traffic low no matter how many people are watching.
    const ttl = url.pathname.startsWith('/live/') ? 30 : url.pathname.startsWith('/archive/') ? 300 : 0;
    const cache = caches.default;
    const key = new Request(url.toString(), { method: 'GET' });
    if (ttl) { const hit = await cache.match(key); if (hit) return hit; }
    const res = await tracker(env).fetch(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    out.headers.set('Cache-Control', ttl ? `public, max-age=${ttl}` : 'no-store');
    if (ttl && res.ok) ctx.waitUntil(cache.put(key, out.clone()));
    return out;
  },
};
