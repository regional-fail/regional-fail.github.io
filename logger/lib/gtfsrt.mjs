// Minimal GTFS-realtime (protocol buffers) decoder: only the fields Regional Fail uses.
// Pure ESM, no dependencies, so it runs the same in Node and in Cloudflare Workers.
// Field numbers from the GTFS-realtime spec (gtfs-realtime.proto).

const TRIP_REL = { 0: 'SCHEDULED', 1: 'ADDED', 2: 'UNSCHEDULED', 3: 'CANCELED', 5: 'REPLACEMENT', 6: 'DUPLICATED', 7: 'DELETED', 8: 'NEW' };
const STOP_REL = { 0: 'SCHEDULED', 1: 'SKIPPED', 2: 'NO_DATA', 3: 'UNSCHEDULED' };
const EFFECT = { 1: 'NO_SERVICE', 2: 'REDUCED_SERVICE', 3: 'SIGNIFICANT_DELAYS', 4: 'DETOUR', 5: 'ADDITIONAL_SERVICE', 6: 'MODIFIED_SERVICE', 7: 'OTHER_EFFECT', 8: 'UNKNOWN_EFFECT', 9: 'STOP_MOVED', 10: 'NO_EFFECT', 11: 'ACCESSIBILITY_ISSUE' };

const utf8 = new TextDecoder();

/** Iterate the fields of one message: yields [fieldNumber, wireType, value]; length-delimited values are byte views. */
function* fields(buf, start = 0, end = buf.length) {
  let i = start;
  const varint = () => {
    let result = 0, shift = 0, b;
    do {
      if (i >= end) throw new Error('truncated varint');
      b = buf[i++];
      result += (b & 0x7f) * 2 ** shift;   // safe beyond 32 bits
      shift += 7;
    } while (b & 0x80);
    return result;
  };
  while (i < end) {
    const key = varint();
    const field = Math.floor(key / 8), wire = key & 7;
    if (wire === 0) yield [field, wire, varint()];
    else if (wire === 2) { const len = varint(); yield [field, wire, buf.subarray(i, i + len)]; i += len; }
    else if (wire === 1) { i += 8; }
    else if (wire === 5) { i += 4; }
    else throw new Error(`unsupported wire type ${wire}`);
  }
}

const str = bytes => utf8.decode(bytes);

function tripDescriptor(buf) {
  const t = { tripId: null, routeId: null, rel: 'SCHEDULED' };
  for (const [f, , v] of fields(buf)) {
    if (f === 1) t.tripId = str(v);
    else if (f === 5) t.routeId = str(v);
    else if (f === 4) t.rel = TRIP_REL[v] || `UNKNOWN_${v}`;
  }
  return t;
}

function translated(buf) {
  const parts = [];
  for (const [f, , v] of fields(buf)) {
    if (f !== 1) continue;
    for (const [g, , w] of fields(v)) if (g === 1) parts.push(str(w));
  }
  return parts.join(' ');
}

function tripUpdate(buf) {
  let trip = null, skipped = 0;
  for (const [f, , v] of fields(buf)) {
    if (f === 1) trip = tripDescriptor(v);
    else if (f === 2) for (const [g, , w] of fields(v)) if (g === 5 && STOP_REL[w] === 'SKIPPED') skipped++;
  }
  return { trip: trip?.tripId ?? null, route: trip?.routeId ?? null, rel: trip?.rel ?? 'SCHEDULED', skipped };
}

function alert(buf, id) {
  const a = { id, routes: [], trips: [], effect: null, header: '', description: '' };
  for (const [f, , v] of fields(buf)) {
    if (f === 5) {
      for (const [g, , w] of fields(v)) {
        if (g === 2) a.routes.push(str(w));
        else if (g === 4) { const t = tripDescriptor(w); if (t.tripId) a.trips.push(t.tripId); }
      }
    } else if (f === 7) a.effect = EFFECT[v] || null;
    else if (f === 10) a.header = translated(v);
    else if (f === 11) a.description = translated(v);
  }
  return a;
}

/** Decode a FeedMessage into { tripUpdates: [...], alerts: [...] }. */
export function decodeFeed(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const out = { tripUpdates: [], alerts: [] };
  for (const [f, , entity] of fields(buf)) {
    if (f !== 2) continue;   // 1 = header
    let id = null;
    for (const [g, , v] of fields(entity)) {
      if (g === 1) id = str(v);
      else if (g === 3) out.tripUpdates.push(tripUpdate(v));
      else if (g === 5) out.alerts.push(alert(v, id));
    }
  }
  return out;
}
