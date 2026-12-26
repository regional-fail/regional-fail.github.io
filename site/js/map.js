// Live whole-day map: every train today, where it is (or was), how late, and which were canceled.
// Pick a line (chips) and a direction (toggle) to focus; the URL hash keeps the choice (#line=PAO&dir=in).
import {
  loadLive, getJson, fmtTime, band, GHOST_COLOR, statusText, lineNames, stopName,
  setText, el, renderFreshness, everyMinute, DIRS, DIR_ORDER, dirFromKey,
} from './common.js';
import { tallyDay, bucketOf, minutesByTrain, empty, add, share, trips, ran } from '../lib/tally.mjs';
import { tenTrains, key, spanText } from './show.js';
import { inCorridor, isPlaceholder } from '../lib/geo.mjs';
import { measure, cleanTrail, along, tracksFor } from './trails.js';

const LEVEL_COLOR = { Light: 'var(--good)', Moderate: 'var(--warning)', Heavy: 'var(--serious)', Gridlock: 'var(--critical)' };
const LEVEL_QUIP = {
  Light: 'Suspiciously smooth.',
  Moderate: 'Pretty standard, unfortunately.',
  Heavy: 'Maybe the billboard had a point about driving.',
  Gridlock: 'Traffic? LOL.',
};

let network, latest, day, trains = [];
let liveMode = true, playTimer = null;
const ghostMarkers = new Map();
const sel = { line: null, dir: null };   // dir: 'Inbound' | 'Outbound' | null

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/dark',
  center: [-75.2, 40.03],
  zoom: 9.4,
  attributionControl: false,
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
// Map credits sit top-right, clear of the time bar at the bottom.
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');

// ---------- selection ----------

const legMatches = leg => (!sel.line || leg.route === sel.line) && (!sel.dir || leg.dir === sel.dir);
const trainMatches = rec => (rec.legs?.length ? rec.legs.some(legMatches) : !sel.line && !sel.dir);
const lineName = id => network.lines.find(l => l.id === id)?.name || id;

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  sel.line = network.lines.some(l => l.id === p.get('line')) ? p.get('line') : null;
  sel.dir = dirFromKey(p.get('dir'));
}
function writeHash() {
  const p = new URLSearchParams();
  if (sel.line) p.set('line', sel.line);
  if (sel.dir) p.set('dir', DIRS[sel.dir].key);
  history.replaceState(null, '', p.toString() ? `#${p}` : location.pathname);
}
function select({ line = sel.line, dir = sel.dir, fly = true } = {}) {
  const lineChanged = line !== sel.line;
  Object.assign(sel, { line, dir });
  writeHash();
  applySelection(fly && lineChanged);
}

function applySelection(fly) {
  for (const b of document.querySelectorAll('#line-chips .chip')) b.setAttribute('aria-pressed', String((b.dataset.line || null) === sel.line));
  for (const b of document.querySelectorAll('.dir-toggle .seg')) b.setAttribute('aria-pressed', String(dirFromKey(b.dataset.dir) === sel.dir));
  if (map.getLayer('network-focus')) map.setFilter('network-focus', sel.line ? ['==', ['get', 'id'], sel.line] : ['==', ['get', 'id'], '__none__']);
  if (map.getLayer('network')) map.setPaintProperty('network', 'line-opacity', sel.line ? 0.35 : 1);
  if (fly) fitTo(sel.line);
  if (latest) { renderLead(); renderSide(); render(currentT()); }
}

function fitTo(lineId) {
  const bounds = new maplibregl.LngLatBounds();
  for (const l of network.lines) if (!lineId || l.id === lineId) for (const p of l.paths) for (const c of p) bounds.extend(c);
  if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: { top: 60, bottom: 70, left: 30, right: 30 }, duration: 600, maxZoom: 12 });
}

// ---------- geometry over time ----------

function positionAt(rec, T) {
  const tr = rec.path;
  if (!tr?.length || T < tr[0].t) return null;
  const last = tr.at(-1);
  if (T >= last.t) {
    const stillListed = T <= (rec.last_seen ?? last.t) + (rec.status === 'running' ? 15 * 60 : 0);
    return stillListed ? { lon: last.lon, lat: last.lat, late: last.late } : null;
  }
  let i = 0;
  while (i < tr.length - 1 && tr[i + 1].t <= T) i++;
  const a = tr[i], b = tr[i + 1];
  if (b.gap) return { lon: a.lon, lat: a.lat, late: a.late };
  const [lon, lat] = along(a, b, rec.tracks, (T - a.t) / (b.t - a.t || 1)).at(-1);
  return { lon, lat, late: a.late };
}

/** The trail so far as pieces of track: a new piece starts wherever we lost the train. */
function trailUpTo(rec, T) {
  const pieces = [];
  const tr = rec.path || [];
  for (let i = 1; i < tr.length && tr[i - 1].t < T; i++) {
    const a = tr[i - 1], b = tr[i];
    if (b.gap) { pieces.push([]); continue; }
    if (!pieces.length) pieces.push([]);
    const whole = b.t <= T;
    pieces.at(-1).push(...(whole ? (b.line ||= along(a, b, rec.tracks)) : along(a, b, rec.tracks, (T - a.t) / (b.t - a.t || 1))));
  }
  return pieces.filter(p => p.length >= 2);
}

const finalLate = rec => (rec.path?.length ? rec.path.at(-1).late : rec.late_max ?? 0);

/** Ghosts: whole trains that never ran, plus legs a through train skipped (filtered by selection). */
function ghostsAt(T) {
  const out = [];
  for (const rec of trains) {
    if (rec.status === 'ghost' && rec.dep <= T && trainMatches(rec)) out.push({ rec, stop: rec.legs[0]?.from, kind: rec.ghost, dep: rec.dep });
    for (const leg of rec.legs || []) {
      if (rec.status !== 'ghost' && leg.ghost && leg.dep <= T && legMatches(leg)) out.push({ rec, stop: leg.from, kind: leg.ghost, leg, dep: leg.dep });
    }
  }
  return out.sort((a, b) => a.dep - b.dep);
}

// ---------- map rendering ----------

function render(T) {
  const points = [], lines = [];
  for (const rec of trains) {
    if (!trainMatches(rec)) continue;
    const pos = positionAt(rec, T);
    if (pos) {
      const b = band(pos.late);
      points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [pos.lon, pos.lat] }, properties: {
        train: rec.train, label: rec.train, color: b.color, radius: b.radius, late: pos.late > 5 ? `+${pos.late}` : '' } });
    }
    const coords = trailUpTo(rec, T);
    if (coords.length) {
      const finished = !pos;
      lines.push({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: coords }, properties: { train: rec.train, color: band(finished ? finalLate(rec) : pos.late).color, finished } });
    }
  }
  map.getSource('trains')?.setData({ type: 'FeatureCollection', features: points });
  map.getSource('trails')?.setData({ type: 'FeatureCollection', features: lines });
  renderGhosts(ghostsAt(T));
  setText('time-label', liveMode ? `Live · ${fmtTime(T)}` : fmtTime(T));
}

function renderGhosts(ghosts) {
  const byStop = new Map();
  for (const g of ghosts) {
    if (!network.stops[g.stop]) continue;
    if (!byStop.has(g.stop)) byStop.set(g.stop, []);
    byStop.get(g.stop).push(g);
  }
  for (const [stop, m] of ghostMarkers) if (!byStop.has(stop)) { m.marker.remove(); ghostMarkers.delete(stop); }
  for (const [stop, list] of byStop) {
    let entry = ghostMarkers.get(stop);
    if (!entry) {
      const inner = el('span', { class: 'ghost-inner' }, '👻');
      const node = el('div', { class: 'ghost-marker', role: 'img' }, inner);
      const [, lat, lon] = network.stops[stop];
      const marker = new maplibregl.Marker({ element: node }).setLngLat([lon, lat]).addTo(map);
      node.addEventListener('mouseenter', e => showGhostTooltip(e, stop, ghostMarkers.get(stop).list));
      node.addEventListener('mousemove', moveTooltip);
      node.addEventListener('mouseleave', hideTooltip);
      entry = { marker, node, inner };
      ghostMarkers.set(stop, entry);
    }
    entry.list = list;
    entry.inner.querySelector('.count')?.remove();
    if (list.length > 1) entry.inner.append(el('span', { class: 'count' }, list.length));
    entry.node.setAttribute('aria-label', `${list.length} canceled at ${stopName(network, stop)}`);
  }
}

// ---------- tooltip ----------

const tip = document.getElementById('tooltip');
function moveTooltip(e) {
  const box = document.querySelector('.map-wrap').getBoundingClientRect();
  const x = (e.clientX ?? e.originalEvent.clientX) - box.left, y = (e.clientY ?? e.originalEvent.clientY) - box.top;
  tip.style.left = `${Math.max(8, Math.min(x + 14, box.width - tip.offsetWidth - 8))}px`;
  tip.style.top = `${Math.max(8, Math.min(y + 14, box.height - tip.offsetHeight - 8))}px`;
}
function hideTooltip() { tip.hidden = true; }

function trainTooltip(rec, T) {
  const pos = positionAt(rec, T);
  const late = pos ? pos.late : finalLate(rec);
  const b = rec.status === 'ghost' ? { color: GHOST_COLOR, label: 'Canceled' } : band(late);
  const first = rec.legs?.[0], last = rec.legs?.at(-1);
  const rows = [
    el('div', { class: 'tt-head' }, el('span', { class: 'tt-key', style: `--c:${b.color}` }), `Train #${rec.trainno || rec.train}`),
    el('div', { class: 'tt-row' }, el('span', { class: 'tt-big' }, pos ? `${Math.max(0, late)} min late` : statusText(rec)), pos ? ` · ${b.label}` : ''),
    el('div', { class: 'tt-row' }, lineNames(rec, network)),
  ];
  if (first) rows.push(el('div', { class: 'tt-row' }, `${stopName(network, first.from)} → ${stopName(network, last.to)}`));
  if (rec.dep) rows.push(el('div', { class: 'tt-row' }, `Scheduled ${fmtTime(rec.dep)} – ${fmtTime(rec.arr)}`));
  if (rec.late_max != null) rows.push(el('div', { class: 'tt-row' }, `Worst delay today: ${rec.late_max} min`));
  if (rec.next && pos) rows.push(el('div', { class: 'tt-row' }, `Next stop: ${rec.next}`));
  if (rec.cars?.length) rows.push(el('div', { class: 'tt-row' }, `${rec.cars.length} cars`));
  for (const a of rec.alert_canceled || []) rows.push(el('div', { class: 'tt-alert' }, `SEPTA: ${a}`));
  tip.replaceChildren(...rows);
}

function ghostWhat(g) {
  return g.kind === 'skipped' ? 'skipped this part of its run' : g.kind === 'confirmed' ? 'SEPTA confirmed canceled'
    : g.kind === 'pre-canceled' ? 'removed from timetable' : 'never showed up';
}

function showGhostTooltip(e, stop, list) {
  const rows = [el('div', { class: 'tt-head' }, `${list.length} canceled at ${stopName(network, stop)}`)];
  for (const g of list) {
    rows.push(el('div', { class: 'tt-row' }, el('span', { class: 'tt-big' }, `#${g.rec.train}`), ` ${fmtTime(g.dep)} · ${lineNames(g.leg ? { legs: [g.leg] } : g.rec, network)} · ${ghostWhat(g)}`));
  }
  tip.replaceChildren(...rows);
  tip.hidden = false;
  moveTooltip(e);
}

function hookLayerTooltip(layer) {
  map.on('mousemove', layer, e => {
    const f = e.features?.[0];
    const rec = f && trains.find(t => t.train === f.properties.train);
    if (!rec) return;
    map.getCanvas().style.cursor = 'pointer';
    trainTooltip(rec, currentT());
    tip.hidden = false;
    moveTooltip(e);
  });
  map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; hideTooltip(); });
}

// ---------- numbers for the selection ----------

/** Today's trips per line and direction, counted the same way as everywhere else on the site. */
let today = {};
function countFor({ line = sel.line, dir = sel.dir } = {}) {
  const t = empty();
  for (const [k, v] of Object.entries(today)) { const [l, d] = k.split('|'); if ((!line || l === line) && (!dir || d === dir)) add(t, v); }
  return t;
}
const pct = t => (trips(t) ? `${Math.round(100 * share(t))}%` : '–');
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const ghostTag = kind => (kind === 'skipped' ? 'cut short' : kind === 'inferred' ? 'never showed up' : 'canceled');

/** Trains canceled or cut short, one row each, by the same rule as the ten-train picture. */
function missingTrains(match = legMatches) {
  const out = [];
  for (const rec of trains) {
    const leg = (rec.legs || []).find(l => match(l) && bucketOf(l) === 'none');
    if (!leg) continue;
    const whole = rec.status === 'ghost';
    out.push({ rec, leg: whole ? null : leg, dep: whole ? rec.dep : leg.dep, kind: whole ? rec.ghost : leg.ghost || 'skipped' });
  }
  return out.sort((a, b) => a.dep - b.dep);
}

function renderLead() {
  // One line or direction: each train is on it once. Everything together: count each train once.
  const t = countFor(), { min, n } = sel.line || sel.dir ? { min: t.min, n: ran(t) } : minutesByTrain(Object.values(day.trains));
  const who = sel.line ? `${lineName(sel.line)} trains` : 'trains';
  setText('lead-top', `Added together, today’s ${sel.dir ? `${sel.dir.toLowerCase()} ` : ''}${who} ran late by`);
  setText('lead-big', n ? spanText(min) : '–');
  setText('lead-sub', n ? `across ${plural(n, 'finished train')}. That’s ${(min / n).toFixed(1)} minutes a train.` : 'No finished trains yet today.');
  document.getElementById('lead-ten').replaceChildren(tenTrains(t));
  const k = document.getElementById('lead-key');
  if (!k.firstChild) k.append(key());
}

function renderChips() {
  const box = document.getElementById('line-chips');
  const chip = (id, label) => {
    const b = el('button', { type: 'button', class: 'chip', 'data-line': id || '', 'aria-pressed': String((id || null) === sel.line) }, el('span', { class: 'chip-name' }, label));
    if (id) b.append(el('span', { class: 'pct', title: 'On time today' }, pct(countFor({ line: id, dir: null }))));
    b.addEventListener('click', () => select({ line: id || null }));
    return b;
  };
  box.replaceChildren(chip(null, 'All lines'), ...[...network.lines].sort((a, b) => a.name.localeCompare(b.name)).map(l => chip(l.id, l.name)));
  box.querySelector('.chip[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

const latestRunning = (match, n) => trains.filter(t => t.status === 'running' && t.late_now != null && match(t)).sort((a, b) => b.late_now - a.late_now).slice(0, n);
const runningRow = t => el('li', {}, el('span', { class: 'mini-dot', style: `--c:${band(t.late_now).color}` }), el('strong', {}, `${Math.max(0, t.late_now)} min`), ` #${t.train} · ${lineNames(t, network)}`);

function statBlock(dir) {
  const t = countFor({ dir }), D = DIRS[dir];
  const here = l => l.dir === dir && (!sel.line || l.route === sel.line);
  const missing = missingTrains(here);
  const running = latestRunning(r => r.legs?.some(here), 3);
  const block = el('section', { class: `dir-block ${D.key}` },
    el('header', { class: 'dir-head' },
      el('button', { type: 'button', class: 'dir-title', title: `Show only ${D.label.toLowerCase()} trains` }, el('span', { class: 'dir-icon' }, D.icon), el('span', {}, el('strong', {}, D.label), el('small', {}, D.long)))),
    el('div', { class: 'dir-stats' },
      el('div', {}, el('b', {}, spanText(t.min)), el('span', {}, 'late in total')),
      el('div', {}, el('b', {}, pct(t)), el('span', {}, 'on time')),
      el('div', {}, el('b', {}, trips(t)), el('span', {}, 'trips so far'))));
  block.querySelector('.dir-title').addEventListener('click', () => select({ dir: sel.dir === dir ? null : dir }));
  if (running.length) block.append(el('ul', { class: 'mini-list' }, ...running.map(runningRow)));
  if (missing.length) block.append(el('ul', { class: 'mini-list' }, ...missing.slice(0, 6).map(g => el('li', {}, el('strong', {}, `#${g.rec.train}`), ` ${fmtTime(g.dep)}`, el('span', { class: 'badge' }, ghostTag(g.kind))))));
  return block;
}

function renderSide() {
  const side = document.getElementById('side');
  if (sel.line) {
    side.replaceChildren(el('div', { class: 'side-head' }, el('h2', {}, lineName(sel.line))), ...DIR_ORDER.filter(d => !sel.dir || d === sel.dir).map(statBlock),
      el('p', { class: 'side-note' }, el('a', { href: `lines.html#line=${sel.line}` }, 'See the past month')));
    return;
  }
  const running = latestRunning(trainMatches, 6), missing = missingTrains();
  side.replaceChildren(
    el('h2', {}, 'Latest trains right now'),
    el('ul', { class: 'mini-list' }, ...(running.length ? running.map(runningRow) : [el('li', { class: 'empty' }, 'No trains running.')])),
    el('h2', {}, `Canceled or cut short today: ${missing.length}`),
    el('ul', { class: 'mini-list' }, ...missing.map(g => {
      const li = el('li', { class: 'clickable', tabindex: '0' }, el('strong', {}, `#${g.rec.train}`), ` ${fmtTime(g.dep)} · ${lineNames(g.leg ? { legs: [g.leg] } : g.rec, network)}`, el('span', { class: 'badge' }, ghostTag(g.kind)));
      li.addEventListener('click', () => select({ line: (g.leg || g.rec.legs[0]).route }));
      return li;
    })));
}

function renderBanner() {
  const s = latest.summary;
  const lvl = document.getElementById('traffic-level');
  lvl.textContent = s.traffic.level;
  lvl.style.setProperty('--lvl', LEVEL_COLOR[s.traffic.level]);
  setText('traffic-detail', `${LEVEL_QUIP[s.traffic.level]} Avg ${s.traffic.avg_late_now} min late across ${s.traffic.running} trains.`);
  renderFreshness(latest.updated_at);
}

// ---------- time controls ----------

const slider = document.getElementById('time');
const liveBtn = document.getElementById('live');
const playBtn = document.getElementById('play');
const currentT = () => Number(slider.value);

function setLive(on) {
  liveMode = on;
  liveBtn.setAttribute('aria-pressed', String(on));
  if (on) { slider.value = slider.max; render(currentT()); }
}
slider.addEventListener('input', () => { stopPlay(); setLive(Number(slider.value) >= Number(slider.max)); render(currentT()); });
liveBtn.addEventListener('click', () => { stopPlay(); setLive(true); });
function stopPlay() { if (playTimer) { clearInterval(playTimer); playTimer = null; playBtn.textContent = '▶'; } }
playBtn.addEventListener('click', () => {
  if (playTimer) return stopPlay();
  if (currentT() >= Number(slider.max)) slider.value = slider.min;
  setLive(false);
  playBtn.textContent = '❚❚';
  playTimer = setInterval(() => {
    const next = currentT() + 5 * 60;
    if (next >= Number(slider.max)) { stopPlay(); setLive(true); return; }
    slider.value = next;
    render(next);
  }, 150);
});
for (const b of document.querySelectorAll('.dir-toggle .seg')) b.addEventListener('click', () => select({ dir: dirFromKey(b.dataset.dir) }));

// ---------- data ----------

let linePaths = null;
const pathCache = new Map();   // only trains with new points are worked out again

async function refresh() {
  ({ latest, day } = await loadLive());
  trains = [...Object.values(day.trains), ...Object.values(day.extras || {})];
  // Snap trails to the tracks and drop SEPTA's GPS glitches (see trails.js).
  linePaths ||= Object.fromEntries(network.lines.map(l => [l.id, l.paths.map(measure)]));
  for (const rec of trains) {
    if (!rec.trail?.length) continue;
    const cached = pathCache.get(`${latest.current}|${rec.train}`);
    if (cached?.n === rec.trail.length) { rec.path = cached.path; rec.tracks = cached.tracks; continue; }
    rec.tracks = cached?.tracks || tracksFor(rec, linePaths, network.stops);
    rec.path = cleanTrail(rec.trail.filter(p => !isPlaceholder([p[1], p[2]]) && inCorridor([p[1], p[2]], rec.legs, network.stops)), rec.tracks);
    pathCache.set(`${latest.current}|${rec.train}`, { n: rec.trail.length, path: rec.path, tracks: rec.tracks });
  }
  today = tallyDay(Object.values(day.trains));
  slider.min = String(day.polls?.[0]?.[0] ?? latest.updated_at);
  slider.max = String(latest.updated_at);
  if (liveMode) slider.value = slider.max;
  renderBanner();
  renderChips();
  renderLead();
  renderSide();
  render(currentT());
}

function addLayers() {
  map.addSource('network', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: network.lines.flatMap(l => l.paths.map(p => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: p }, properties: { id: l.id, line: l.name } }))) },
  });
  map.addSource('stations', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: Object.entries(network.stops).map(([id, [name, lat, lon]]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { id, name } })) },
  });
  map.addSource('trails', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('trains', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

  const width = ['interpolate', ['linear'], ['zoom'], 8, 1.5, 13, 4];
  map.addLayer({ id: 'network', type: 'line', source: 'network', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#5a5955', 'line-width': width } });
  map.addLayer({ id: 'network-focus', type: 'line', source: 'network', filter: ['==', ['get', 'id'], '__none__'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#c3c2b7', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 3, 13, 7] } });
  map.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 1.5, 13, 4], 'circle-color': '#898781' } });
  map.addLayer({ id: 'station-labels', type: 'symbol', source: 'stations', minzoom: 12, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 1], 'text-anchor': 'top' }, paint: { 'text-color': '#c3c2b7', 'text-halo-color': '#1a1a19', 'text-halo-width': 1.5 } });
  map.addLayer({ id: 'trails', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-opacity': ['case', ['get', 'finished'], 0.3, 0.75] } });
  map.addLayer({ id: 'trail-hit', type: 'line', source: 'trails', paint: { 'line-color': '#000', 'line-width': 12, 'line-opacity': 0 } });
  map.addLayer({ id: 'train-hit', type: 'circle', source: 'trains', paint: { 'circle-radius': 14, 'circle-opacity': 0 } });
  map.addLayer({ id: 'trains', type: 'circle', source: 'trains', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['get', 'radius'], 13, ['*', ['get', 'radius'], 1.4]], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#1a1a19', 'circle-stroke-width': 2 } });
  // Minutes late, always shown for late trains (color is never the only cue).
  map.addLayer({ id: 'train-late', type: 'symbol', source: 'trains', layout: { 'text-field': ['get', 'late'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-offset': [0.9, 0], 'text-anchor': 'left', 'text-allow-overlap': true }, paint: { 'text-color': '#f0efec', 'text-halo-color': '#1a1a19', 'text-halo-width': 2 } });
  map.addLayer({ id: 'train-labels', type: 'symbol', source: 'trains', minzoom: 11, layout: { 'text-field': ['concat', '#', ['get', 'label']], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, -1.4], 'text-anchor': 'bottom' }, paint: { 'text-color': '#c3c2b7', 'text-halo-color': '#1a1a19', 'text-halo-width': 1.5 } });
  hookLayerTooltip('train-hit');
  hookLayerTooltip('trail-hit');
  map.getCanvas().addEventListener('mouseleave', hideTooltip);
  // Click a line on the map to pick it.
  map.on('click', 'network', e => { const id = e.features?.[0]?.properties.id; if (id) select({ line: id }); });
}

async function start() {
  network = await getJson('static/network.json');
  readHash();
  // The numbers don't wait for the map: it draws whatever has arrived once its own tiles are ready.
  const mapReady = new Promise(r => (map.loaded() ? r() : map.on('load', r))).then(() => { addLayers(); applySelection(true); });
  try {
    await refresh();
  } catch (e) {
    setText('traffic-level', 'No data yet');
    setText('traffic-detail', 'The logger hasn’t produced data yet. Check back in a few minutes.');
    console.error(e);
  }
  everyMinute(() => refresh().catch(console.error));   // even if the map's tiles never load
  setInterval(() => latest && renderFreshness(latest.updated_at), 30_000);
  await mapReady;
  window.addEventListener('hashchange', () => { readHash(); applySelection(true); });
}
start();
