// Turn raw GPS points into trails that follow the tracks. Pure ESM (tested in Node).
// SEPTA's feed sometimes puts a train miles off its line, or somewhere it can't have reached. Those points are left out,
// and where we don't know what happened in between, the trail has a gap instead of a straight line across the map.

const OFF_TRACK_KM = 0.8;
const MAX_KMH = 170;          // faster than any Regional Rail train
const FREE_KM = 1.5;          // short hops are never judged by speed (whole-minute timestamps are too coarse)
const RESYNC = 3;             // this many consistent points in a new place: the train really is there

const CHUNK = 24, PAD = OFF_TRACK_KM;
const KY = 111.32, KX = KY * Math.cos(40 * Math.PI / 180);

/** A line's path ([lon, lat] points) with the distance along it at every point. */
export function measure(path) {
  const at = [0];
  for (let i = 1; i < path.length; i++) at.push(at[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * KX, (path[i][1] - path[i - 1][1]) * KY));
  // Boxes around short stretches, so finding the nearest track skips everything far away.
  const boxes = [];
  for (let i = 1; i < path.length; i += CHUNK) {
    const part = path.slice(i - 1, i + CHUNK), lons = part.map(p => p[0]), lats = part.map(p => p[1]);
    boxes.push([Math.min(...lons) - PAD / KX, Math.max(...lons) + PAD / KX, Math.min(...lats) - PAD / KY, Math.max(...lats) + PAD / KY]);
  }
  return { path, at, boxes };
}

/** Distance along the track nearest to a position, or null if it is off the track. */
function locate({ path, at, boxes }, lat, lon) {
  let best = OFF_TRACK_KM, s = null;
  for (let i = 1; i < path.length; i++) {
    if ((i - 1) % CHUNK === 0) {
      const b = boxes[(i - 1) / CHUNK];
      if (lon < b[0] || lon > b[1] || lat < b[2] || lat > b[3]) { i += CHUNK - 1; continue; }
    }
    const ax = (path[i - 1][0] - lon) * KX, ay = (path[i - 1][1] - lat) * KY;
    const len = at[i] - at[i - 1];
    if (Math.hypot(ax, ay) > best + len) continue;
    const dx = (path[i][0] - path[i - 1][0]) * KX, dy = (path[i][1] - path[i - 1][1]) * KY;
    const f = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (len * len))) : 0;
    const d = Math.hypot(ax + dx * f, ay + dy * f);
    if (d < best) { best = d; s = at[i - 1] + len * f; }
  }
  return s;
}

function pointAt({ path, at }, s) {
  let lo = 0, hi = at.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (at[mid] <= s) lo = mid; else hi = mid; }
  const f = at[hi] > at[lo] ? (s - at[lo]) / (at[hi] - at[lo]) : 0;
  return [path[lo][0] + (path[hi][0] - path[lo][0]) * f, path[lo][1] + (path[hi][1] - path[lo][1]) * f];
}

/** The track between two distances, in travel order. */
function slice(track, a, b) {
  const out = [], [lo, hi] = a < b ? [a, b] : [b, a];
  for (let i = 0; i < track.at.length; i++) if (track.at[i] > lo && track.at[i] < hi) out.push(track.path[i]);
  if (a > b) out.reverse();
  return [pointAt(track, a), ...out, pointAt(track, b)];
}

const straight = (a, b) => Math.hypot((a.lat - b.lat) * KY, (a.lon - b.lon) * KX);

/** The track both points are on (the one where they are closest together), or -1. */
function shared(a, b) {
  let best = -1, d = Infinity;
  a.on.forEach((s, k) => { if (s != null && b.on[k] != null && Math.abs(s - b.on[k]) < d) { d = Math.abs(s - b.on[k]); best = k; } });
  return best;
}
const apart = (a, b) => { const k = shared(a, b); return k < 0 ? straight(a, b) : Math.abs(a.on[k] - b.on[k]); };
const possible = (a, b) => { const d = apart(a, b); return d <= FREE_KM || d / Math.max(1 / 60, (b.t - a.t) / 3600) <= MAX_KMH; };

/**
 * @param {Array<[number, number, number, number]>} trail [time, lat, lon, late]
 * @param {Array<{path, at}>} tracks measured paths the train is scheduled to use
 * @returns points [{ t, lat, lon, late, on, gap }]; gap = we don't know how it got here from the point before
 */
export function cleanTrail(trail, tracks) {
  const out = [];
  let pending = [];
  for (const [t, lat, lon, late] of trail) {
    const p = { t, lat, lon, late, on: tracks.map(k => locate(k, lat, lon)), gap: false };
    if (tracks.length && p.on.every(s => s == null)) continue;
    const last = out.at(-1);
    if (!last || possible(last, p)) { pending = []; out.push(p); continue; }
    pending = pending.length && possible(pending.at(-1), p) ? [...pending, p] : [p];
    if (pending.length >= RESYNC) {
      // The very first point can be the bad one: then there is nothing before it worth keeping.
      if (out.length === 1) out.length = 0; else pending[0].gap = true;
      out.push(...pending);
      pending = [];
    }
  }
  // Two points on different tracks far apart: no honest way to draw between them.
  for (let i = 1; i < out.length; i++) if (shared(out[i - 1], out[i]) < 0 && straight(out[i - 1], out[i]) > FREE_KM) out[i].gap = true;
  return out;
}

/** Track-following coordinates from one point to the next (fraction `f` of the way), as [lon, lat]. */
export function along(a, b, tracks, f = 1) {
  const k = shared(a, b);
  if (k < 0) return [[a.lon, a.lat], [a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f]];
  return slice(tracks[k], a.on[k], a.on[k] + (b.on[k] - a.on[k]) * f);
}

/** The path each leg uses: of its line's paths, the one that runs closest to both its first and last station. */
const chosen = new Map();
export function tracksFor(rec, linePaths, stops) {
  const miss = (track, id) => {
    const s = stops[id];
    if (!s) return 0;
    return Math.min(...track.path.map(p => Math.hypot((p[0] - s[2]) * KX, (p[1] - s[1]) * KY)));
  };
  return (rec.legs || []).map(leg => {
    const key = `${leg.route}|${leg.from}|${leg.to}`;
    if (!chosen.has(key)) chosen.set(key, (linePaths[leg.route] || []).map(t => [miss(t, leg.from) + miss(t, leg.to), t]).sort((a, b) => a[0] - b[0])[0]?.[1]);
    return chosen.get(key);
  }).filter(Boolean);
}
