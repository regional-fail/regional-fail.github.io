// Lines: every line counted the same way, least on time first.
import { getJson, LIVE_BASE, el, setText, renderFreshness, everyMinute, DIR_ORDER, DIRS } from './common.js';
import { inFrame } from '../lib/commute.mjs';
import { tallyDay, empty, add, share, trips, ran, clearlyApart } from '../lib/tally.mjs';
import { tenTrains, key } from './show.js';

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
let names = {}, past = [], today = null, range = 'month', open = null;
const pct = t => `${Math.round(100 * share(t))}%`;
const list = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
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
  return { days, lines: Object.values(lines).filter(l => trips(l.all)).sort((a, b) => share(a.all) - share(b.all)) };
}

/** Name a line as last or first only if it is clearly apart from the others; otherwise say it's a tie. */
function verdict(lines) {
  const end = (order, one, tie) => {
    const tied = order.filter(l => l === order[0] || !clearlyApart(l.all, order[0].all));
    if (tied.length > 4) return [`Too close to say which line is ${tie}. `];
    return tied.length === 1 ? [el('strong', {}, order[0].name), ` ${one} (${pct(order[0].all)}). `]
      : [el('strong', {}, list(tied.map(l => l.name))), ` are too close to call for ${tie}. `];
  };
  if (lines.length < 2) return [];
  return [...end(lines, 'was on time least often', 'least on time'), ...end([...lines].reverse(), 'was on time most often', 'most on time')];
}

function row(l) {
  const late = t => (ran(t) ? (t.min / ran(t)).toFixed(1) : '–');
  const b = el('button', { type: 'button', class: 'row', 'aria-expanded': String(open === l.id) },
    el('span', {}, el('strong', {}, l.name), el('small', {}, `${trips(l.all).toLocaleString('en-US')} trips`)), tenTrains(l.all),
    el('span', {}, el('span', { class: 'num' }, pct(l.all)), el('small', {}, 'on time')), el('span', {}, el('span', { class: 'num' }, `${late(l.all)} min`), el('small', {}, 'average delay')));
  b.addEventListener('click', () => { open = open === l.id ? null : l.id; render(); });
  const li = el('li', { id: `line-${l.id}` }, b);
  if (open === l.id) li.append(el('div', { class: 'split' }, ...DIR_ORDER.filter(d => l.dirs[d]).map(d => el('div', {}, el('b', {}, `${DIRS[d].icon} ${DIRS[d].long}`), tenTrains(l.dirs[d]),
    `${pct(l.dirs[d])} on time · ${late(l.dirs[d])} min average delay · ${trips(l.dirs[d])} trips. `, el('a', { href: `index.html#line=${l.id}&dir=${DIRS[d].key}` }, 'See on map')))));
  return li;
}

function render() {
  const { days, lines } = collect();
  document.getElementById('verdict').replaceChildren(...verdict(lines));
  document.getElementById('rows').replaceChildren(...lines.map(row));
  setText('dates', !days.length ? 'No finished trips yet.' : range === 'today' ? 'Today so far' : `${day(days[0].date)} to ${day(days.at(-1).date)}`);
  for (const b of document.querySelectorAll('[data-range]')) b.setAttribute('aria-pressed', String(b.dataset.range === range));
}

async function refreshToday() {
  const latest = await getJson(`${LIVE_BASE}/latest.json`);
  const live = await getJson(`${LIVE_BASE}/days/${latest.current}.json`);
  today = { date: latest.current, lines: tallyDay(Object.values(live.trains)) };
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
  past = saved.days;
  const want = new URLSearchParams(location.hash.slice(1)).get('line');
  if (names[want]) open = want;
  render();
  if (open) document.getElementById(`line-${open}`)?.scrollIntoView({ block: 'center' });
})().catch(e => { console.error(e); setText('dates', 'Couldn’t load the numbers. Try again in a minute.'); });
