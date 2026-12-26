import test from 'node:test';
import assert from 'node:assert/strict';
import { problems } from '../scripts/ci/check_health.mjs';

const now = Date.UTC(2026, 11, 26, 22, 0) / 1000;   // Dec 26, 5 pm in Philadelphia
const good = () => ({ health: { last_poll: { t: now - 30 }, last_ok_poll: now - 30, stuck_days: {} }, latest: { updated_at: now - 60 }, index: { days: [{ date: '2026-12-25' }] }, siteOk: true });
const bad = change => { const s = good(); change(s); return problems(s, now); };

test('no alarm when everything works', () => assert.deepEqual(problems(good(), now), []));
test('each failure raises exactly one alarm', () => {
  const cases = [
    [s => { s.health = null; }, /not answering/],
    [s => { s.health.last_poll.t = now - 1200; }, /stopped checking/],
    [s => { s.health.last_ok_poll = now - 3600; }, /SEPTA/],
    [s => { s.health.last_ok_poll = null; }, /SEPTA/],
    [s => { s.health.stuck_days = { '2026-12-25': { error: 'boom' } }; }, /2026-12-25 could not be closed out: boom/],
    [s => { s.latest = null; }, /live data file/],
    [s => { s.latest.updated_at = now - 1800; }, /30 min old/],
    [s => { s.index = null; }, /archive index/],
    [s => { s.index.days = [{ date: '2026-12-23' }]; }, /archive is behind/],
    [s => { s.siteOk = false; }, /website/],
  ];
  for (const [change, expected] of cases) { const p = bad(change); assert.equal(p.length, 1, String(expected)); assert.match(p[0], expected); }
});
test('a day still waiting for its morning archive run is not late', () => assert.deepEqual(bad(s => { s.index.days = [{ date: '2026-12-24' }]; }), []));
