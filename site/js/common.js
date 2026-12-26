// Shared helpers for every page: where data lives, formatting, and the lateness scale.

// GitHub repo that holds the data branches. Change this one line if the repo is named differently.
export const REPO = 'regional-fail/regional-fail.github.io';
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

// Live data comes from the Cloudflare Worker that polls SEPTA every minute.
export const WORKER_URL = 'https://regional-fail.regional-fail.workers.dev';
// Local preview: /live is the local logger; ?live=dev reads a local `wrangler dev` Worker, ?live=prod the real one.
const LIVE_PARAM = new URLSearchParams(location.search).get('live');
export const LIVE_BASE = LIVE_PARAM === 'dev' ? 'http://127.0.0.1:8787/live' : (LOCAL && LIVE_PARAM !== 'prod') ? '/live' : `${WORKER_URL}/live`;

// The permanent daily archive (main branch).
export const DATA_BASE = LOCAL ? '/data' : `https://raw.githubusercontent.com/${REPO}/main/data`;

export async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** How old the live data is. Over 10 minutes we say so on the page, in plain words. */
export const STALE_AFTER = 10 * 60;
export function freshness(updatedAt) {
  const age = Math.max(0, Math.floor(Date.now() / 1000) - updatedAt);
  const mins = Math.floor(age / 60);
  const text = age < 90 ? 'Updated just now' : mins < 60 ? `Updated ${mins} min ago` : `Updated ${Math.floor(mins / 60)} h ${mins % 60} min ago`;
  return { age, mins, stale: age > STALE_AFTER, text };
}

/** Show data age next to the traffic banner, and a plain warning when it's stale. */
export function renderFreshness(updatedAt) {
  if (!updatedAt) return;
  const f = freshness(updatedAt);
  const age = document.getElementById('traffic-age');
  if (age) { age.textContent = `${f.text} · checked every minute`; age.classList.toggle('stale-text', f.stale); }
  const warn = document.getElementById('stale');
  if (warn) {
    warn.hidden = !f.stale;
    warn.textContent = f.stale ? `Our data feed is running behind. Everything below is as of ${fmtTime(updatedAt)} ET (${f.text.replace('Updated ', '')}). Gaps in our own checks are never counted against SEPTA.` : '';
  }
}

export async function loadLive() {
  const latest = await getJson(`${LIVE_BASE}/latest.json`);
  const day = await getJson(`${LIVE_BASE}/days/${latest.current}.json`);
  return { latest, day };
}

const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
export const fmtTime = sec => (sec ? timeFmt.format(new Date(sec * 1000)) : '–');
export const fmtPct = v => (v == null ? '–' : `${Math.round(v * 100)}%`);
export const fmtMin = v => (v == null ? '–' : `${Math.round(v)} min`);
export const fmtDate = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/**
 * Lateness bands (fixed status palette). Green and red are hard to tell apart for red-green colorblind
 * readers, so color is never alone: late trains are drawn larger and always labeled with their minutes late.
 */
export const BANDS = [
  { max: 5, key: 'good', label: 'On time', color: '#0ca30c', radius: 5 },
  { max: 15, key: 'warning', label: 'Late', color: '#fab219', radius: 7 },
  { max: Infinity, key: 'critical', label: 'Very late', color: '#d03b3b', radius: 9 },
];
export const GHOST_COLOR = '#d03b3b';
export const band = late => BANDS.find(b => Math.max(0, late ?? 0) <= b.max);

/** Plain-language status for a train record. */
export function statusText(rec) {
  switch (rec.status) {
    case 'ghost': return rec.ghost === 'confirmed' ? 'Ghost 👻 (SEPTA confirmed canceled)'
      : rec.ghost === 'pre-canceled' ? 'Ghost 👻 (removed from timetable)' : 'Ghost 👻 (never showed up)';
    case 'partial': return rec.legs?.some(l => l.ghost === 'skipped') ? 'Cut short (skipped part of its run)' : 'Partial trip';
    case 'running': return 'Running';
    case 'done': return 'Finished';
    case 'missing': return 'Not seen yet (overdue)';
    case 'upcoming': return 'Scheduled';
    default: return 'Unknown (not enough evidence to judge)';
  }
}

/** Direction language used everywhere: inbound is always left/first, outbound right/second. */
export const DIRS = {
  Inbound: { key: 'in', icon: '🏙️', label: 'Inbound', long: 'Into Center City' },
  Outbound: { key: 'out', icon: '🌳', label: 'Outbound', long: 'Out to the suburbs' },
};
export const DIR_ORDER = ['Inbound', 'Outbound'];
export const dirFromKey = k => DIR_ORDER.find(d => DIRS[d].key === k) || null;

/** Grade colors reuse the status palette; the letter always travels with the color. */
export const GRADES = {
  A: { color: '#0ca30c', ink: '#ffffff', quip: 'Suspiciously competent.' },
  B: { color: '#0ca30c', ink: '#ffffff', quip: 'Not bad. For SEPTA.' },
  C: { color: '#fab219', ink: '#0b0b0b', quip: 'Mid. Very mid.' },
  D: { color: '#d03b3b', ink: '#ffffff', quip: 'Bring a book.' },
  F: { color: '#d03b3b', ink: '#ffffff', quip: 'Traffic? LOL.' },
};

export function lineNames(rec, network) {
  const names = Object.fromEntries(network.lines.map(l => [l.id, l.name]));
  return rec.legs?.length ? rec.legs.map(l => `${names[l.route] || l.route} ${DIRS[l.dir]?.icon || ''} ${l.dir.toLowerCase()}`).join(' → ') : `${rec.tv_line || 'Unscheduled'} (not in timetable)`;
}

/** Grade sticker element: letter on its grade color. */
export function gradeBadge(grade, size = '') {
  if (!grade) return el('span', { class: `grade-badge none ${size}`, title: 'Not enough data yet' }, '–');
  const g = GRADES[grade];
  return el('span', { class: `grade-badge ${size}`, style: `--g:${g.color};--gi:${g.ink}`, title: `Grade ${grade}` }, grade);
}

export const stopName = (network, id) => network.stops[id]?.[0] || id;

/** Set text on an element by id (never innerHTML for data). */
export function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
  return el;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'style') node.style.cssText = v;
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

export function renderRules(rules) {
  const ul = document.getElementById('rules');
  if (!ul || !rules) return;
  const items = [
    `On time means ${rules.onTimeMaxLate} minutes late or less at the last stop: SEPTA's own "within 6 minutes" rule.`,
    `A ghost train is a scheduled train that never appears in SEPTA's live feed from ${rules.ghostBeforeDep / 60} minutes before its departure until ${rules.ghostAfterArr / 60} minutes after its scheduled arrival, while we were checking. "Confirmed" ghosts are ones SEPTA itself marked or announced as canceled.`,
    'Trains SEPTA removes from the timetable after we captured it (usually the day before) still count as canceled.',
    'A train that runs through Center City onto a second line is scored on each line separately. If it turns back early, the part it skipped counts as a ghost.',
    `If our own checks had a gap, affected trains are marked "unknown", never counted against SEPTA.`,
    "When SEPTA has no GPS for a train, its feed lists it at one fixed spot in Center City with a delay that just counts up. We ignore both. If a train is never located at all, it's a ghost if SEPTA canceled it and \"unknown\" if not. If GPS drops out for good mid-trip, the trip counts as run but not as late or on time.",
    'Lateness is the last delay SEPTA reported before the train left the feed. Checking once a minute can understate the final delay by up to a minute, which works in SEPTA\'s favor.',
  ];
  ul.replaceChildren(...items.map(t => el('li', {}, t)));
}

// ---------- "What is this?" note at the top ----------
// Shown on first visit; the ✕ hides it (remembered on this device); the "About" link in the header brings it back.
(function setupIntro() {
  const intro = document.getElementById('intro');
  if (!intro) return;
  const KEY = 'rf-intro-hidden';
  const hidden = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  const remember = v => { try { v ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch { /* private mode */ } };
  intro.hidden = hidden();
  document.getElementById('intro-close')?.addEventListener('click', () => { intro.hidden = true; remember(true); });
  document.getElementById('about-link')?.addEventListener('click', e => {
    e.preventDefault();
    intro.hidden = false;
    remember(false);
    intro.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
})();
