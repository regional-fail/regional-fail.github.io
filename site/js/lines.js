// Lines: every line counted the same way, least on time first.
import { getJson, LIVE_BASE, el, setText, renderFreshness, everyMinute, fmtTime, DIR_ORDER, DIRS } from './common.js';
import { inFrame } from '../lib/commute.mjs';
import { tallyDay, longDelays, empty, add, share, trips, ran } from '../lib/tally.mjs';
import { confirmed, fromTrail } from '../lib/verify.mjs';
import { tenTrains, key, verdict } from './show.js';

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
let names = {}, stops = {}, past = [], today = null, range = 'month', open = null;
const pct = t => `${Math.round(100 * share(t))}%`;
const day = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function collect() {
  const days = range === 'today' ? (today ? [today] : []) : inFrame(past, { range, dows: EVERY_DAY });
  const lines = {};
  for (const d of days) for (const [k, t] of Object.entries(d.lines)) {
    const [id, dir] = k.split('|');
    const l = lines[id] ||= { id, name: names[id] || id, all: empty(), dirs: {} };
    add(l.all, t);
    add(l.dirs[dir] ||= empty(), t);
  }
  const long = days.flatMap(d => d.long.map(x => ({ ...x, date: d.date }))).sort((a, b) => b.late - a.late);
  return { days, long, lines: Object.values(lines).filter(l => trips(l.all)).sort((a, b) => share(a.all) - share(b.all)) };
}

/** "1 in 31", or "None": rates, so busy and quiet lines compare fairly. */
const oneIn = t => (t.long ? `1 in ${Math.round(trips(t) / t.long).toLocaleString('en-US')}` : 'None');
const num = (value, text) => el('span', {}, el('span', { class: 'num' }, value), el('small', {}, text));

/** The long delays up front, so averages can't hide them. */
function longLine(long) {
  if (!long.length) return ['No trips ran 30 or more minutes late.'];
  const n = long.length, top = long.filter(x => x.late === long[0].late);
  const where = top.map(x => `${names[x.line] || x.line}${range === 'today' ? '' : ` (${day(x.date)})`}`).join(' and ');
  return [el('strong', {}, `${n.toLocaleString('en-US')} trip${n === 1 ? '' : 's'}`), ` ran 30 or more minutes late. The longest delay was `, el('strong', {}, `${long[0].late} minutes`), `, on ${where}.`];
}

function row(l, long) {
  const late = t => (ran(t) ? (t.min / ran(t)).toFixed(1) : '–');
  const b = el('button', { type: 'button', class: 'row five', 'aria-expanded': String(open === l.id) },
    el('span', {}, el('strong', {}, l.name), el('small', {}, `${trips(l.all).toLocaleString('en-US')} trips`)), tenTrains(l.all),
    num(pct(l.all), 'on time'), num(oneIn(l.all), '30+ min late'), num(long.length ? `${long[0].late} min` : 'Under 30', 'longest delay'));
  b.addEventListener('click', () => { open = open === l.id ? null : l.id; render(); });
  const li = el('li', { id: `line-${l.id}` }, b);
  if (open === l.id) li.append(el('div', { class: 'split' }, ...DIR_ORDER.filter(d => l.dirs[d]).map(d => el('div', {}, el('b', {}, `${DIRS[d].icon} ${DIRS[d].long}`), tenTrains(l.dirs[d]),
    `${pct(l.dirs[d])} on time · ${late(l.dirs[d])} min average delay · ${trips(l.dirs[d])} trips. `, el('a', { href: `index.html#line=${l.id}&dir=${DIRS[d].key}` }, 'See on map')))));
  if (open === l.id && long.length) li.append(el('div', { class: 'longest' }, el('b', {}, 'Longest delays'), long.length > 5 ? ` · 5 of the ${long.length} trips that ran 30+ min late` : '', el('ul', {}, ...long.slice(0, 5).map(x =>
    el('li', {}, el('strong', {}, `${x.late} min`), `${range === 'today' ? '' : `${day(x.date)}, `}${fmtTime(x.dep)} train #${x.no}, ${DIRS[x.dir].long.toLowerCase().replace('center city', 'Center City')}`)))));
  return li;
}

function render() {
  const { days, lines, long } = collect();
  document.getElementById('verdict').replaceChildren(...verdict(lines));
  document.getElementById('rows').replaceChildren(...lines.map(l => row(l, long.filter(x => x.line === l.id))));
  document.getElementById('long').replaceChildren(...(days.length ? longLine(long) : []));
  setText('dates', !days.length ? 'No finished trips yet.' : range === 'today' ? 'Today so far' : `${day(days[0].date)} to ${day(days.at(-1).date)}`);
  for (const b of document.querySelectorAll('[data-range]')) b.setAttribute('aria-pressed', String(b.dataset.range === range));
}

async function refreshToday() {
  const latest = await getJson(`${LIVE_BASE}/latest.json`);
  const live = await getJson(`${LIVE_BASE}/days/${latest.current}.json`);
  const checked = confirmed(Object.values(live.trains), fromTrail(stops));
  today = { date: latest.current, lines: tallyDay(checked), long: longDelays(checked) };
  if (range === 'today') { render(); renderFreshness(latest.updated_at); }
}

document.getElementById('key').replaceWith(key());
for (const b of document.querySelectorAll('[data-range]')) b.addEventListener('click', () => {
  range = b.dataset.range;
  document.getElementById('stale').hidden = true;
  render();
  if (range === 'today') refreshToday().catch(e => { console.error(e); setText('dates', 'Couldn’t load today’s trains. Try again in a minute.'); });
});
everyMinute(() => { if (range === 'today') refreshToday().catch(console.error); });

(async () => {
  const [network, saved] = await Promise.all([getJson('static/network.json'), getJson('static/lines.json')]);
  names = Object.fromEntries(network.lines.map(l => [l.id, l.name]));
  stops = network.stops;
  past = saved.days;
  const want = new URLSearchParams(location.hash.slice(1)).get('line');
  if (names[want]) open = want;
  render();
  if (open) document.getElementById(`line-${open}`)?.scrollIntoView({ block: 'center' });
})().catch(e => { console.error(e); setText('dates', 'Couldn’t load the numbers. Try again in a minute.'); });
