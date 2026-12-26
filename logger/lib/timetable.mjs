// SEPTA's regular timetable for a weekday, a Saturday and a Sunday, from the cached GTFS. No dependencies: used when the site is built.
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const KIND = ['sunday', 'weekday', 'weekday', 'weekday', 'weekday', 'weekday', 'saturday'];
const toMin = hms => { const [h, m, s] = hms.split(':').map(Number); return h * 60 + m + Math.round(s / 60); };

function servicesOn(rail, date) {
  const ymd = date.toISOString().slice(0, 10).replaceAll('-', ''), wd = DAYS[date.getUTCDay()];
  const on = new Set(rail.calendar.filter(c => c[wd] === '1' && c.start_date <= ymd && ymd <= c.end_date).map(c => c.service_id));
  for (const e of rail.calendar_dates) if (e.date === ymd) { if (e.exception_type === '1') on.add(e.service_id); else on.delete(e.service_id); }
  return [...on].sort();
}

/**
 * { weekday, saturday, sunday } => { LINE: [{ no, dir, stops: [[stop, minute], ...] }] }.
 * Each is the schedule that runs most often in the six weeks from `from` (YYYY-MM-DD), so a holiday never stands in for a normal day.
 */
export function regularTimetable(rail, from) {
  const feed = rail.feed_start.replace(/(....)(..)(..)/, '$1-$2-$3');
  const start = Date.parse(`${from > feed ? from : feed}T12:00:00Z`);
  const seen = { weekday: new Map(), saturday: new Map(), sunday: new Map() };
  for (let i = 0; i < 42; i++) {
    const date = new Date(start + i * 86400000), ids = servicesOn(rail, date).join();
    const m = seen[KIND[date.getUTCDay()]];
    if (ids) m.set(ids, (m.get(ids) || 0) + 1);
  }
  return Object.fromEntries(Object.entries(seen).map(([kind, m]) => {
    const ids = new Set(([...m].sort((a, b) => b[1] - a[1])[0]?.[0] || '').split(','));
    const lines = {};
    for (const t of rail.trips) if (ids.has(t.s)) (lines[t.r] ||= []).push({ no: t.b, dir: rail.directions[`${t.r}|${t.d}`], stops: t.st.map(([id, hms]) => [id, toMin(hms)]) });
    return [kind, lines];
  }));
}
