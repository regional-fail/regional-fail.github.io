// Map trails: follow the track, drop impossible points, never draw a line across a gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { measure, cleanTrail, along } from '../site/js/trails.js';

// An L-shaped line: 20 km east, then 20 km north.
const E = 1 / (111.32 * Math.cos(40 * Math.PI / 180)), N = 1 / 111.32;
const path = [...Array.from({ length: 21 }, (_, i) => [-75 + i * E, 40]), ...Array.from({ length: 20 }, (_, i) => [-75 + 20 * E, 40 + (i + 1) * N])];
const tracks = [measure(path)];
const at = (min, km) => km <= 20 ? [min * 60, 40, -75 + km * E, 0] : [min * 60, 40 + (km - 20) * N, -75 + 20 * E, 0];

test('a trail goes around the corner with the track, not across it', () => {
  const [a, b] = cleanTrail([at(0, 15), at(10, 25)], tracks);
  const line = along(a, b, tracks);
  assert.ok(line.some(p => Math.abs(p[0] - path[20][0]) < 1e-9 && Math.abs(p[1] - 40) < 1e-9), 'passes through the corner');
  const half = along(a, b, tracks, 0.5).at(-1);
  assert.ok(Math.abs(half[0] - path[20][0]) < 1e-6 && Math.abs(half[1] - 40) < 1e-6, 'halfway is at the corner');
});
test('one point far away, or off the track, is dropped', () => {
  const pts = cleanTrail([at(0, 1), at(2, 3), at(3, 38), [240, 40.2, -75.2, 0], at(5, 6), at(7, 8)], tracks);
  assert.deepEqual(pts.map(p => p.t / 60), [0, 2, 5, 7]);
  assert.ok(pts.every(p => !p.gap));
});
test('a train that really is somewhere else leaves a gap, not a line', () => {
  const pts = cleanTrail([at(0, 1), at(2, 3), at(3, 30), at(4, 31), at(5, 32), at(6, 33)], tracks);
  assert.deepEqual(pts.map(p => p.gap), [false, false, true, false, false, false]);
});
test('a bad first point does not discard the real trail', () => {
  const pts = cleanTrail([at(0, 38), at(1, 1), at(2, 2), at(3, 3), at(4, 4)], tracks);
  assert.deepEqual(pts.map(p => p.t / 60), [1, 2, 3, 4]);
  assert.equal(pts[0].gap, false);
});
