// Geography helpers. Pure ESM: shared by the logger, the Cloudflare Worker and the website.

/** Distance in km between two [lat, lon] points (haversine). */
export function km([lat1, lon1], [lat2, lon2]) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * SEPTA's feed parks a train at this exact point (Suburban Station) when it has no GPS for it, and counts its
 * "delay" up like a clock from scheduled departure. Neither is a measurement. Trains really at Suburban report
 * slightly different coordinates, so only an exact match (about 5 cm) counts as the placeholder.
 */
export const PLACEHOLDER = [39.9538889, -75.1677778];
export function isPlaceholder([lat, lon]) {
  return Math.abs(lat - PLACEHOLDER[0]) < 5e-7 && Math.abs(lon - PLACEHOLDER[1]) < 5e-7;
}

/** Every Regional Rail line passes through Center City (Suburban Station). */
export const CENTER_CITY = [39.95389, -75.16778];
export const CORRIDOR_MARGIN_KM = 10;   // wide enough for lines that bend (e.g. the Main Line north of the Thorndale–Center City box)

/**
 * Is a reported position plausible for this train? SEPTA's feed sometimes reports a fixed default point
 * (seen near Frazer Yard) for trains that are really elsewhere. A position counts as plausible if it lies
 * inside the box spanned by the train's scheduled origin(s), destination(s) and Center City, plus a margin.
 * Unknown geography (no legs or stops) is treated as plausible.
 * @param {[number, number]} pos [lat, lon]
 * @param {Array<{from: string, to: string}>} legs
 * @param {Record<string, [string, number, number]>} stops stop_id -> [name, lat, lon]
 */
export function inCorridor(pos, legs, stops, marginKm = CORRIDOR_MARGIN_KM) {
  if (!Number.isFinite(pos?.[0]) || !Number.isFinite(pos?.[1]) || (pos[0] === 0 && pos[1] === 0)) return false;
  const pts = [CENTER_CITY];
  for (const l of legs || []) for (const id of [l.from, l.to]) if (stops?.[id]) pts.push([stops[id][1], stops[id][2]]);
  if (pts.length < 2) return true;
  const lats = pts.map(p => p[0]), lons = pts.map(p => p[1]);
  const dLat = marginKm / 111, dLon = marginKm / (111 * Math.cos((Math.min(...lats) + Math.max(...lats)) / 2 * Math.PI / 180));
  return pos[0] >= Math.min(...lats) - dLat && pos[0] <= Math.max(...lats) + dLat
      && pos[1] >= Math.min(...lons) - dLon && pos[1] <= Math.max(...lons) + dLon;
}
