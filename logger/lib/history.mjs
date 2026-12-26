// Group finished days into weeks (Monday to Sunday), months and quarters. Pure ESM, used when the site is built.
import { empty, add } from './tally.mjs';

const DAY = 86400000;
const utc = date => new Date(`${date}T12:00:00Z`);
const iso = d => d.toISOString().slice(0, 10);
const ENOUGH = 0.8;   // compare two periods only if we have at least 80% of the days in each

/** First and last date of the week, month or quarter a date falls in. */
export function periodOf(date, by) {
  const d = utc(date), y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (by === 'week') {
    const monday = new Date(d - ((d.getUTCDay() + 6) % 7) * DAY);
    return { start: iso(monday), end: iso(new Date(+monday + 6 * DAY)) };
  }
  const first = by === 'quarter' ? m - (m % 3) : m, months = by === 'quarter' ? 3 : 1;
  return { start: iso(new Date(Date.UTC(y, first, 1, 12))), end: iso(new Date(Date.UTC(y, first + months, 0, 12))) };
}

/**
 * days: [{ date, lines: { "PAO|Inbound": counts }, min, n }] in date order (min, n: minutes late with each train counted once).
 * Returns periods, oldest first. `open`: the period isn't over yet. `compare`: fair to compare with the period before it.
 */
export function periods(days, by) {
  const out = [];
  const newest = days.at(-1)?.date;
  for (const day of days) {
    const { start, end } = periodOf(day.date, by);
    let p = out.at(-1);
    if (p?.start !== start) out.push(p = { start, end, from: day.date, to: day.date, days: 0, of: Math.round((utc(end) - utc(start)) / DAY) + 1, min: 0, n: 0, lines: {} });
    p.to = day.date;
    p.days++;
    p.min += day.min;
    p.n += day.n;
    for (const [k, t] of Object.entries(day.lines)) add(p.lines[k] ||= empty(), t);
  }
  out.forEach((p, i) => {
    const prev = out[i - 1];
    p.open = newest < p.end;
    const full = x => !x.open && x.days / x.of >= ENOUGH;
    p.compare = !!prev && +utc(p.start) - +utc(prev.end) === DAY && full(p) && full(prev);
  });
  return out;
}
