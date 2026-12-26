// History: weeks, months and quarters, newest first, counted the same way as the Lines page.
import { getJson, el, DIR_ORDER, DIRS } from './common.js';
import { empty, add, share, trips, ran, clearlyApart } from '../lib/tally.mjs';
import { tenTrains, key, spanText, verdict } from './show.js';

const $ = id => document.getElementById(id);
const PREV = { week: 'the week before', month: 'the month before', quarter: 'the quarter before' };
let data, names = {}, by = 'week', line = '', open = null;
const pct = t => (trips(t) ? `${Math.round(100 * share(t))}%` : '–');
const fmt = (d, opts) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', opts);
const day = d => fmt(d, { month: 'short', day: 'numeric' });
const label = p => (by === 'week' ? `${day(p.start)} to ${day(p.end)}` : by === 'month' ? fmt(p.start, { month: 'long', year: 'numeric' })
  : `${fmt(p.start, { month: 'long' })} to ${fmt(p.end, { month: 'long', year: 'numeric' })}`);

/** Counts for the chosen line (or all), plus minutes late. All lines together: each train counted once. */
function numbers(p) {
  const t = empty();
  for (const [k, v] of Object.entries(p.lines)) if (!line || k.startsWith(`${line}|`)) add(t, v);
  return { t, min: line ? t.min : p.min, n: line ? ran(t) : p.n };
}

function change(p, i, list) {
  if (!p.compare) return '';
  const now = numbers(p).t, was = numbers(list[i - 1]).t;
  if (!trips(now) || !trips(was)) return '';
  if (!clearlyApart(now, was)) return `About the same as ${PREV[by]}`;
  return `${share(now) > share(was) ? 'Better' : 'Worse'} than ${PREV[by]} (${pct(was)})`;
}
const coverage = p => (p.open ? `So far, ${p.days} of ${p.of} days` : p.days < p.of ? `${p.days} of ${p.of} days tracked` : '');

/** Opened row: every line in that period, or the two directions of the chosen line. */
function detail(p) {
  const small = (name, t) => el('li', {}, el('span', {}, name), tenTrains(t), el('b', {}, pct(t)));
  if (line) return el('ul', { class: 'mini' }, ...DIR_ORDER.filter(d => p.lines[`${line}|${d}`]).map(d => small(`${DIRS[d].icon} ${DIRS[d].long}`, p.lines[`${line}|${d}`])));
  const lines = {};
  for (const [k, v] of Object.entries(p.lines)) { const id = k.split('|')[0]; add((lines[id] ||= { name: names[id] || id, all: empty() }).all, v); }
  const sorted = Object.values(lines).filter(l => trips(l.all)).sort((a, b) => share(a.all) - share(b.all));
  return el('div', {}, el('p', { class: 'verdict' }, ...verdict(sorted)), el('ul', { class: 'mini' }, ...sorted.map(l => small(l.name, l.all))));
}

function row(p, i, list) {
  const { t, min, n } = numbers(p), notes = [coverage(p), change(p, i, list)].filter(Boolean);
  const b = el('button', { type: 'button', class: 'row', 'aria-expanded': String(open === p.start) },
    el('span', {}, el('strong', {}, label(p)), ...notes.map(x => el('small', {}, x))), tenTrains(t),
    el('span', {}, el('span', { class: 'num' }, pct(t)), el('small', {}, 'on time')),
    el('span', {}, el('span', { class: 'num' }, n ? (min >= 600 ? `${Math.round(min / 60).toLocaleString('en-US')} hr` : spanText(min)) : '–'), el('small', {}, n ? `late, ${(min / n).toFixed(1)} min a train` : 'late')));
  b.addEventListener('click', () => { open = open === p.start ? null : p.start; render(); });
  const li = el('li', {}, b);
  if (open === p.start) li.append(detail(p));
  return li;
}

function render() {
  const list = data[by];
  $('rows').replaceChildren(...list.map(row).reverse());
  for (const b of document.querySelectorAll('[data-by]')) b.setAttribute('aria-pressed', String(b.dataset.by === by));
  $('line').value = line;
  history.replaceState(null, '', `#by=${by}${line ? `&line=${line}` : ''}`);
}

$('key').replaceWith(key());
for (const b of document.querySelectorAll('[data-by]')) b.addEventListener('click', () => { by = b.dataset.by; open = null; if (data) render(); });
$('line').addEventListener('change', e => { line = e.target.value; if (data) render(); });

(async () => {
  const [network, saved] = await Promise.all([getJson('static/network.json'), getJson('static/history.json')]);
  names = Object.fromEntries(network.lines.map(l => [l.id, l.name]));
  data = saved;
  $('line').append(...[...network.lines].sort((a, b) => a.name.localeCompare(b.name)).map(l => el('option', { value: l.id }, l.name)));
  const want = new URLSearchParams(location.hash.slice(1));
  if (data[want.get('by')]) by = want.get('by');
  if (names[want.get('line')]) line = want.get('line');
  $('dates').textContent = data.first ? `${fmt(data.first, { month: 'short', day: 'numeric', year: 'numeric' })} to ${fmt(data.last, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'No finished days yet.';
  render();
})().catch(e => { console.error(e); $('dates').textContent = 'Couldn’t load the history. Try again in a minute.'; });
