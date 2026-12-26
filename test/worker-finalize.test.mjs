import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('a day that cannot be closed out is kept and retried, and never stops the live site', async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { Tracker } from './worker/src/index.mjs';
      import { createDayState } from './logger/lib/state.mjs';
      import { addDays, currentServiceDate } from './logger/lib/time.mjs';
      const check = (ok, what) => { if (!ok) throw Error(what); };
      export class Bench extends Tracker {
        rows(sql, ...a) { return this.sql.exec(sql, ...a).toArray(); }
        async live() { return (await this.fetch(new Request('https://test/live/latest.json'))).json(); }
        async health() { return (await this.fetch(new Request('https://test/health'))).json(); }
        async run() {
          // SEPTA answers with an empty list of trains; no new timetables.
          globalThis.fetch = async url => String(url).endsWith('.json.gz') ? new Response('', { status: 404 }) : String(url).endsWith('.pb') ? new Response(new Uint8Array()) : Response.json([]);
          const t0 = this.now(), current = currentServiceDate(t0), yesterday = addDays(current, -1), older = addDays(current, -3);
          const open = (date, arr) => {
            const s = createDayState({ date, trains: [{ train: '1', dep: arr - 3600, arr, legs: [] }], routes: {}, stops: {} }, arr - 7200);
            for (const rec of Object.values(s.trains)) this.saveTrain(date, 's', rec);
            this.saveMeta(s);
          };
          open(yesterday, t0 - 5 * 3600); open(older, t0 - 60 * 3600); open(current, t0 + 3600);
          this.sql.exec("CREATE TRIGGER broken BEFORE INSERT ON archive_gz BEGIN SELECT RAISE(ABORT, 'disk trouble'); END");

          const first = await this.poll();
          check(first.ok, 'poll must succeed');
          check((await this.live()).updated_at === first.t, 'live data must be fresh');
          check(this.rows('SELECT * FROM archive_gz').length === 0, 'nothing archived while broken');
          for (const d of [yesterday, older]) check(this.rows('SELECT * FROM trains WHERE date = ?', d).length === 1 && this.rows('SELECT * FROM meta WHERE date = ?', d).length === 1, d + ' must be kept');
          let h = await this.health();
          check(Object.keys(h.stuck_days).sort().join() === [older, yesterday].join(), 'stuck days reported: ' + JSON.stringify(h.stuck_days));
          check(h.healthy && h.last_ok_poll === first.t, 'still polling');
          const logged = h.recent_errors.length;

          this.offset += 60;   // next minute: too soon to retry, so no flood of repeated errors
          check((await this.poll()).ok, 'second poll');
          check((await this.health()).recent_errors.length === logged, 'errors must not repeat every minute: ' + JSON.stringify((await this.health()).recent_errors));

          this.sql.exec('DROP TRIGGER broken');
          this.states.clear();   // restart in between
          this.offset += 3700;
          const last = await this.poll();
          check(last.ok, 'poll after repair');
          check(this.rows('SELECT date FROM archive_gz ORDER BY date').map(r => r.date).join() === [older, yesterday].join(), 'both days archived after repair');
          for (const d of [yesterday, older]) check(this.rows('SELECT * FROM meta WHERE date = ?', d).length === 0, d + ' cleaned up');
          h = await this.health();
          check(Object.keys(h.stuck_days).length === 0, 'nothing stuck any more');
          return new Response('ok');
        }
      }
      export default { fetch(request, env) { return env.BENCH.get(env.BENCH.idFromName('test')).run().then(r => r, e => new Response(e.stack, { status: 500 })); } };
    ` }, bundle: true, write: false, format: 'esm', platform: 'browser', external: ['cloudflare:workers'],
  });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-11-01', durableObjects: { BENCH: { className: 'Bench', useSQLite: true } } }));
  try {
    const res = await mf.dispatchFetch('https://test/');
    assert.equal(await res.text(), 'ok');
  } finally { await mf.dispose(); }
});
