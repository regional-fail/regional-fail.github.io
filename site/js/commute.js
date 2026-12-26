// My Train: what your commute was supposed to take, and what it took.
import { getJson, el, setText } from './common.js';
import { departures, history, totals, inFrame } from '../lib/commute.mjs';

const $ = id => document.getElementById(id);
const KEY = 'rf-commute';
const KINDS = {
  on: { label: 'on time', color: 'var(--good)' },
  late: { label: 'late', color: 'var(--warning)' },
  very: { label: 'very late', color: 'var(--critical)' },
  none: { label: 'didn’t run', color: 'var(--muted)' },
};
const NEARBY = 45;   // minutes either side when suggesting other trains

let data = null;
const FRAMES = [['week', 'Past week'], ['month', 'Past month'], ['all', 'All'], ['custom', 'Pick dates']];
const WEEK = [[1, 'M', 'Mondays'], [2, 'T', 'Tuesdays'], [3, 'W', 'Wednesdays'], [4, 'T', 'Thursdays'], [5, 'F', 'Fridays'], [6, 'S', 'Saturdays'], [0, 'S', 'Sundays']];
let pick = { line: '', home: '', work: '', am: null, pm: null, chosen: {}, range: 'month', start: null, end: null, dows: [1, 2, 3, 4, 5] };
try { pick = { ...pick, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { /* private mode */ }
const remember = () => { try { localStorage.setItem(KEY, JSON.stringify(pick)); } catch { /* private mode */ } };

const clock = m => { const h = Math.floor(m / 60) % 24; return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const mins = n => `${n} min`;
const span = n => { const a = Math.abs(Math.round(n)), h = Math.floor(a / 60); return h ? `${h} hr ${a % 60} min` : mins(a); };
const day = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const days = n => `${n} day${n === 1 ? '' : 's'}`;
const signed = n => (n > 0 ? `+${n} min` : n < 0 ? `${-n} min early` : 'on the dot');

const frame = () => inFrame(data.days, pick);
/** Trains to choose from: the timetable for the kind of days picked, even if the time frame itself is empty. */
const offered = (from, to) => departures(inFrame(data.days, { dows: pick.dows }), from, to);

function options(select, list, value, prompt) {
  select.replaceChildren(el('option', { value: '' }, prompt), ...list.map(([v, label]) => el('option', { value: v }, label)));
  select.value = list.some(([v]) => String(v) === String(value)) ? String(value) : '';
  select.disabled = !list.length;
  return select.value;
}

/** Stations in the order trains call at them, so the list reads like the line map. */
function stationList() {
  const runs = data.days.flatMap(d => d.trains.filter(t => t.dir === 'Inbound').map(t => t.stops.map(s => s[0])));
  const order = [...runs.reduce((a, b) => (b.length > a.length ? b : a), [])];
  for (const id of Object.keys(data.stops)) if (!order.includes(id)) order.push(id);
  return order.map(id => [id, data.stops[id]]);
}

/** Keep the chosen time if it is still offered; otherwise the closest train to it (or to a typical commute). */
function timeSelect(id, from, to, typical) {
  const list = from && to && from !== to ? offered(from, to) : [];
  const want = pick.chosen[id] ?? typical;   // what they asked for, so switching days and back doesn't lose it
  if (list.length) pick[id] = list.reduce((a, b) => (Math.abs(b.dep - want) < Math.abs(a.dep - want) ? b : a)).dep;
  options($(id), list.map(o => [o.dep, `${clock(o.dep)} (arrives ${clock(o.arr)})`]), pick[id], list.length ? 'Pick a time' : '–');
}

/** Time frame and days of the week, in one row above the total. */
function frameControls() {
  const change = patch => { Object.assign(pick, patch); refreshTimes(); };
  const ranges = el('div', { class: 'segs', role: 'group', 'aria-label': 'Time frame' }, ...FRAMES.map(([id, label]) => {
    const b = el('button', { type: 'button', class: 'seg', 'aria-pressed': String(pick.range === id) }, label);
    b.addEventListener('click', () => change({ range: id, start: pick.start || data.days[0].date, end: pick.end || data.days.at(-1).date }));
    return b;
  }));
  const toggles = el('div', { class: 'c-dows', role: 'group', 'aria-label': 'Days of the week' }, ...WEEK.map(([d, short, long]) => {
    const on = pick.dows.includes(d);
    const b = el('button', { type: 'button', 'aria-pressed': String(on), 'aria-label': long, title: long }, short);
    b.addEventListener('click', () => { const next = on ? pick.dows.filter(x => x !== d) : [...pick.dows, d]; if (next.length) change({ dows: next }); });
    return b;
  }));
  const row = el('div', { class: 'c-frame' }, ranges, toggles);
  if (pick.range === 'custom') {
    const date = (key, label) => {
      const i = el('input', { type: 'date', 'aria-label': label, min: data.days[0].date, max: data.days.at(-1).date, value: pick[key] });
      i.addEventListener('change', () => { if (i.value) change({ [key]: i.value, ...(key === 'start' && i.value > pick.end ? { end: i.value } : key === 'end' && i.value < pick.start ? { start: i.value } : {}) }); });
      return i;
    };
    row.append(el('div', { class: 'c-dates' }, date('start', 'From'), 'to', date('end', 'To')));
  }
  return row;
}

function bars(h) {
  const max = Math.max(h.promised, h.actual), plan = Math.min(h.promised, h.actual), extra = Math.max(0, h.actual - h.promised);
  const w = n => `width:${(100 * n / max).toFixed(1)}%`;
  return el('div', { class: 'c-bars' },
    el('span', {}, 'Promised'), el('span', { class: 'c-bar' }, el('i', { class: 'plan', style: w(h.promised) })), el('b', {}, mins(Math.round(h.promised))),
    el('span', {}, 'Actual'), el('span', { class: 'c-bar' }, el('i', { class: 'plan', style: w(plan) }), el('i', { class: 'extra', style: w(extra) })), el('b', {}, mins(Math.round(h.actual))));
}

function dayRow(t) {
  if (t.kind === 'unknown') return el('tr', {}, el('td', {}, day(t.date)), el('td', { colspan: 2 }, 'Not enough data that day'), el('td', {}, '–'));
  const time = (plan, actual) => (actual === plan ? el('td', {}, clock(actual)) : el('td', {}, el('s', {}, clock(plan)), ' ', clock(actual)));
  const date = el('td', {}, el('span', { class: 'c-dot', style: `--c:${KINDS[t.kind].color}` }), day(t.date));
  if (t.kind === 'none') date.append(el('small', {}, 'Didn’t run. Took the next train.'));
  return el('tr', {}, date, time(t.plan.dep, t.ride.actualDep), time(t.plan.arr, t.ride.actualArr), el('td', {}, signed(t.lost)));
}

const dayTable = trips => el('table', { class: 'c-days' },
  el('thead', {}, el('tr', {}, ...['', 'Left', 'Arrived', 'Lost'].map(x => el('th', {}, x)))), el('tbody', {}, ...trips.map(dayRow)));

function otherTrains(id, from, to) {
  const near = offered(from, to).filter(o => Math.abs(o.dep - pick[id]) <= NEARBY);
  if (near.length < 2) return [];
  return [el('h4', {}, 'Compare nearby trains'), el('div', { class: 'c-other' }, ...near.map(o => {
    const h = history(frame(), from, to, o.dep);
    const b = el('button', { type: 'button', 'aria-pressed': String(o.dep === pick[id]) }, el('b', {}, clock(o.dep)),
      el('span', {}, h.n ? `on time ${h.count.on} of ${days(h.n)} · ${h.lost > 0 ? `${mins(Math.round(h.lost / h.n))} lost a trip` : 'no time lost'}` : 'no data yet'));
    b.addEventListener('click', () => { pick[id] = pick.chosen[id] = o.dep; $(id).value = String(o.dep); remember(); render(); });
    return b;
  }))];
}

function splitText(h) {
  const wait = Math.round(h.waited / h.n), ride = Math.round(h.slower / h.n);
  if (h.lost <= 0) return 'On average, this trip costs you no extra time.';
  const parts = [];
  if (wait > 0) parts.push(`${mins(wait)} waiting on the platform`);
  if (ride > 0) parts.push(`${mins(ride)} of slower riding`);
  if (!parts.length) return 'On average, this trip costs you under a minute.';
  return `The extra time is ${parts.join(' and ')}, on average.${ride < 0 ? ` The train usually makes up about ${mins(-ride)} on the way.` : ''}`;
}

function way(id, title, from, to, h) {
  const node = el('section', { class: 'c-way' }, el('h3', {}, title), el('p', { class: 'c-route' }, `${clock(pick[id])} · ${data.stops[from]} to ${data.stops[to]}`));
  if (!h.n) { node.append(el('p', {}, 'No trips to show for this time frame.'), ...otherTrains(id, from, to)); return node; }
  const recent = [...h.trips].reverse();
  node.append(bars(h), el('p', { class: 'c-split' }, splitText(h)),
    el('ul', { class: 'c-counts' }, ...Object.entries(KINDS).map(([k, v]) => el('li', { style: `--c:${v.color}` }, el('b', {}, h.count[k]), v.label))),
    el('h4', {}, 'Day by day'), dayTable(recent.slice(0, 5)));
  if (recent.length > 5) node.append(el('details', {}, el('summary', {}, `Show ${recent.length - 5} earlier days`), dayTable(recent.slice(5))));
  node.append(...otherTrains(id, from, to));
  return node;
}

function render() {
  const box = $('result');
  const ready = data && pick.home && pick.work && pick.home !== pick.work;
  const legs = ready ? [['am', '🏙️ To work', pick.home, pick.work], ['pm', '🏡 Home', pick.work, pick.home]].filter(([, , from, to]) => offered(from, to).length) : [];
  box.hidden = !legs.length;
  setText('status', !data ? 'Pick your line and stations to see your real commute.' : pick.home && pick.home === pick.work ? 'Pick two different stations.'
    : ready && !legs.length ? 'No direct trains between those stations on this line.' : ready ? '' : 'Now pick your stations.');
  if (!legs.length) return;
  const hist = legs.map(([id, , from, to]) => history(frame(), from, to, pick[id]));
  const all = totals(hist.flatMap(h => h.trips));
  const dates = hist.flatMap(h => h.trips).filter(t => t.kind !== 'unknown').map(t => t.date).sort();
  const hero = el('section', { class: 'c-hero' }, frameControls());
  if (all.n) {
    hero.append(el('p', {}, all.lost > 0 ? 'SEPTA delays cost you' : 'You came out ahead by'), el('p', { class: 'c-big' }, span(all.lost)),
      el('p', {}, `across ${all.n} trip${all.n === 1 ? '' : 's'}, ${dates[0] === dates.at(-1) ? day(dates[0]) : `${day(dates[0])} to ${day(dates.at(-1))}`}.`));
    if (hist.length === 2 && hist.every(h => h.n)) {
      const [a, b] = hist.map(h => Math.round(h.lost / h.n));
      hero.append(el('p', {}, a === b ? `Both directions cost about the same: ${mins(a)} a trip.` : `${a > b ? 'Mornings' : 'Evenings'} are worse: ${signed(Math.max(a, b))} a trip, against ${signed(Math.min(a, b))} ${a > b ? 'going home' : 'going in'}.`));
    }
  }
  else hero.append(el('p', {}, 'No trips in this time frame. Try a longer one.'));
  box.replaceChildren(hero, el('div', { class: 'c-ways' }, ...legs.map(([id, title, from, to], i) => way(id, title, from, to, hist[i]))));
}

function refreshStations() {
  const list = stationList();
  pick.home = options($('home'), list, pick.home, 'Pick a station');
  pick.work = options($('work'), list, pick.work, 'Pick a station');
  refreshTimes();
}
function refreshTimes() {
  timeSelect('am', pick.home, pick.work, 8 * 60);
  timeSelect('pm', pick.work, pick.home, 17 * 60 + 15);
  remember();
  render();
}

async function loadLine() {
  data = null;
  for (const id of ['home', 'work', 'am', 'pm']) options($(id), [], '', '–');
  render();
  if (!pick.line) return;
  const want = pick.line;
  setText('status', 'Loading…');
  const loaded = await getJson(`static/commute/${want}.json`);
  if (want !== pick.line) return;   // they picked another line meanwhile
  data = loaded;
  refreshStations();
}
const load = () => loadLine().catch(e => { console.error(e); setText('status', 'Couldn’t load that line. Try again in a minute.'); });

$('form').addEventListener('submit', e => e.preventDefault());
$('line').addEventListener('change', e => { pick.line = e.target.value; load(); });
for (const id of ['home', 'work']) $(id).addEventListener('change', e => { pick[id] = e.target.value; if (data) refreshTimes(); });
for (const id of ['am', 'pm']) $(id).addEventListener('change', e => { if (e.target.value) pick.chosen[id] = Number(e.target.value); refreshTimes(); });

getJson('static/network.json').then(n => {
  pick.line = options($('line'), n.lines.map(l => [l.id, l.name]).sort((a, b) => a[1].localeCompare(b[1])), pick.line, 'Pick a line');
  load();
}).catch(e => { console.error(e); setText('status', 'Couldn’t load the lines. Try again in a minute.'); });
