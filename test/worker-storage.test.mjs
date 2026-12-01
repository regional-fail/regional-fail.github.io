import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('Durable Object cold starts preserve history with fewer reads; health and cleanup avoid repeated scans', async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { Tracker } from './worker/src/index.mjs';
      export class Bench extends Tracker {
        async run() {
          const now = this.now(), date = '2026-12-01';
          const history = [];
          for (let i = 0; i < 4320; i++) {
            const t = now - (4319 - i) * 60;
            const ok = i % 10 ? 1 : 0;
            this.sql.exec('INSERT INTO polls VALUES (?, ?, ?)', t, ok, 20);
            history.push([t, ok, 20]);
          }
          const meta = { date, created_at: history[0][0], updated_at: now };
          this.sql.exec('INSERT INTO meta VALUES (?, ?)', date, JSON.stringify(meta));
          for (let i = 0; i < 600; i++) this.saveTrain(date, 's', { train: String(i), arr: now, legs: [] });
          const before = this.sqlUsage.rows_read;
          const legacy = this.loadState(date);
          const legacyReads = this.sqlUsage.rows_read - before;
          if (JSON.stringify(legacy.polls) !== JSON.stringify(history)) throw Error('legacy history mismatch');
          this.saveMeta(legacy);
          const persisted = this.sql.exec('SELECT data FROM meta WHERE date = ?', date).toArray()[0].data;
          if (persisted.includes('_metaSaved')) throw Error('recursive metadata');
          this.states.clear(); // Emulate loss of in-memory state on a cold start.
          const start = this.sqlUsage.rows_read;
          const restored = this.loadState(date);
          const optimizedReads = this.sqlUsage.rows_read - start;
          if (JSON.stringify(restored.polls) !== JSON.stringify(history)) throw Error('restored history mismatch');
          if (JSON.stringify(restored.trains) !== JSON.stringify(legacy.trains)) throw Error('train mismatch');
          this.kvSet('last_poll', { t: now });
          const health1 = await (await this.fetch(new Request('https://test/health'))).json();
          const healthStart = this.sqlUsage.rows_read;
          const health2 = await (await this.fetch(new Request('https://test/health'))).json();
          const healthRepeatReads = this.sqlUsage.rows_read - healthStart;
          const expected = history.filter(p => p[0] > now - 86400 && p[1]).length;
          if (health1.polls_last_24h !== expected || health2.polls_last_24h !== expected) throw Error('health count mismatch');
          this.offset += 120;
          const rolled = await (await this.fetch(new Request('https://test/health'))).json();
          if (rolled.polls_last_24h !== history.filter(p => p[0] > now + 120 - 86400 && p[1]).length) throw Error('rolling expiry mismatch');
          for (let i = 0; i < 14; i++) this.sql.exec('INSERT INTO archive_gz VALUES (?, ?, ?, ?)', String(i), new Uint8Array([1]), new Uint8Array([1]), now - i * 86400);
          this.sql.exec('DROP INDEX archive_gz_created');
          const scanStart = this.sqlUsage.rows_read;
          this.sql.exec('DELETE FROM archive_gz WHERE created < ?', now - 14 * 86400);
          const cleanupBefore = this.sqlUsage.rows_read - scanStart;
          this.sql.exec('CREATE INDEX archive_gz_created ON archive_gz (created)');
          const indexStart = this.sqlUsage.rows_read;
          this.sql.exec('DELETE FROM archive_gz WHERE created < ?', now - 14 * 86400);
          const cleanupAfter = this.sqlUsage.rows_read - indexStart;
          const metrics = { legacyReads, optimizedReads, healthRepeatReads, cleanupBefore, cleanupAfter, metadataBytes: persisted.length };
          return Response.json(metrics);
        }
      }
      export default { fetch(request, env) { return env.BENCH.get(env.BENCH.idFromName('test')).run(); } };
    ` }, bundle: true, write: false, format: 'esm', platform: 'browser', external: ['cloudflare:workers'],
  });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-11-01', durableObjects: { BENCH: { className: 'Bench', useSQLite: true } } }));
  try {
    const response = await mf.dispatchFetch('https://test/');
    assert.equal(response.status, 200, await response.clone().text());
    const metrics = await response.json();
    console.log('Workerd SQLite rowsRead benchmark:', metrics);
    assert.ok(metrics.optimizedReads < metrics.legacyReads / 4);
    assert.ok(metrics.healthRepeatReads < 10);
    assert.ok(metrics.cleanupAfter < metrics.cleanupBefore);
  } finally { await mf.dispose(); }
});
