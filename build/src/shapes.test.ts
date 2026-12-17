import { describe, expect, it } from 'vitest';
import { decodeShapes, encodeShapes, fastMeters, legPath, quantize } from '@trail-transit/shared';
import { cutShape, matchStops, PairCollector, simplify, type ShapeLine } from './shapes.ts';

/** A shape through (lat, lon) corners, with a point every `step` degrees along each side. */
function shapeThrough(corners: [number, number][], step = 0.0005): ShapeLine {
  const lat: number[] = [];
  const lon: number[] = [];
  corners.forEach((c, i) => {
    const next = corners[i + 1];
    if (!next) {
      lat.push(c[0]);
      lon.push(c[1]);
      return;
    }
    const n = Math.max(1, Math.round(Math.hypot(next[0] - c[0], next[1] - c[1]) / step));
    for (let k = 0; k < n; k++) {
      lat.push(c[0] + ((next[0] - c[0]) * k) / n);
      lon.push(c[1] + ((next[1] - c[1]) * k) / n);
    }
  });
  return { lat: Float64Array.from(lat), lon: Float64Array.from(lon) };
}

describe('matchStops', () => {
  // East along a street, then north: an L, 2 km + 1.1 km.
  const L = shapeThrough([
    [32.0, 34.8],
    [32.0, 34.82],
    [32.01, 34.82],
  ]);

  it('places each stop on the nearest stretch, in order, and leaves far stops out', () => {
    // 20 m south of the street, the corner, 30 m east of the northern leg, and one 1 km away.
    const m = matchStops(L, [31.9998, 32.0, 32.005, 32.02], [34.805, 34.82, 34.8203, 34.9]);
    expect(m[0]?.meters).toBeCloseTo(22, 0);
    expect(m[1]?.meters).toBeLessThan(1);
    expect(m[2]?.meters).toBeCloseTo(28, 0);
    expect(m[3]).toBeNull();
    const pos = m.slice(0, 3).map((x) => (x?.seg ?? 0) + (x?.t ?? 0));
    expect(pos).toEqual([...pos].sort((a, b) => a - b));
  });

  it('on an out-and-back loop, matches a stop served twice to each pass in turn', () => {
    // Out east along the street, round a small block, and back west along the same street.
    const loop = shapeThrough([
      [32.0, 34.8],
      [32.0, 34.82],
      [32.002, 34.82],
      [32.0001, 34.8],
    ]);
    const stopsLat = [32.0, 32.0, 32.001, 32.0, 32.0];
    const stopsLon = [34.8, 34.81, 34.82, 34.81, 34.8];
    const m = matchStops(loop, stopsLat, stopsLon);
    expect(m.every((x) => x !== null)).toBe(true);
    const pos = m.map((x) => (x?.seg ?? 0) + (x?.t ?? 0));
    // Strictly increasing: the second visit of (32, 34.81) is on the way back, not the way out.
    for (let i = 1; i < pos.length; i++) expect(pos[i]).toBeGreaterThan(pos[i - 1] ?? 0);
    expect((m[3]?.seg ?? 0) - (m[1]?.seg ?? 0)).toBeGreaterThan(40);
  });
});

describe('cutShape and the A→B slice', () => {
  const route = shapeThrough([
    [32.0, 34.8],
    [32.0, 34.82],
    [32.01, 34.82],
    [32.01, 34.84],
  ]);
  const stopLat = [32.0002, 32.0, 32.0102, 32.0101];
  const stopLon = [34.801, 34.815, 34.825, 34.839];

  it('cuts from stop to stop, simplified, and the joined slice starts at A and ends at B', () => {
    const m = matchStops(route, stopLat, stopLon);
    const cuts = [0, 1, 2].map((i) => {
      const a = m[i];
      const b = m[i + 1];
      if (!a || !b) throw new Error('unmatched');
      const c = cutShape(route, a, b, 1000);
      if (!c) throw new Error('rejected');
      return { a: i, b: i + 1, ...c };
    });
    // A straight stretch keeps its two ends only; the two corners add a point each.
    expect(cuts.map((c) => c.lat.length)).toEqual([2, 4, 2]);
    const qLat = stopLat.map(quantize);
    const qLon = stopLon.map(quantize);
    const shapes = decodeShapes(encodeShapes('0123456789abcdef', qLat, qLon, cuts));
    for (const [from, to] of [
      [0, 3],
      [1, 2],
      [0, 1],
    ] as const) {
      const stops = [0, 1, 2, 3].slice(from, to + 1);
      const p = legPath(shapes, stops, stopLat, stopLon);
      expect(p.straight).toBe(0);
      const n = p.line.length;
      const start = fastMeters(
        p.line[0] ?? 0,
        p.line[1] ?? 0,
        stopLat[from] ?? 0,
        stopLon[from] ?? 0,
      );
      const end = fastMeters(
        p.line[n - 2] ?? 0,
        p.line[n - 1] ?? 0,
        stopLat[to] ?? 0,
        stopLon[to] ?? 0,
      );
      expect(start).toBeLessThan(100);
      expect(end).toBeLessThan(100);
    }
  });

  it('rejects an implausible detour', () => {
    const m = matchStops(route, [32.0, 32.0101], [34.8, 34.84]);
    const [a, b] = m;
    if (!a || !b) throw new Error('unmatched');
    expect(cutShape(route, a, b, 100)).toBeNull(); // 4+ km of road for stops "100 m" apart
    expect(cutShape(route, a, b, 4000)).not.toBeNull();
  });

  it('simplify keeps the ends and the corners', () => {
    expect(simplify([0, 1, 2, 3, 3, 3], [0, 0, 0, 0, 1, 2], 0.1)).toEqual([0, 3, 5]);
    expect(simplify([0, 5], [0, 0], 1)).toEqual([0, 1]);
  });
});

describe('PairCollector', () => {
  const stopLat = [32.0, 32.0, 32.0];
  const stopLon = [34.8, 34.81, 34.82];
  const straight = shapeThrough([
    [32.0, 34.8],
    [32.0, 34.82],
  ]);
  const bent = shapeThrough([
    [32.0, 34.8],
    [32.001, 34.805],
    [32.0, 34.81],
    [32.0, 34.82],
  ]);

  it('gives each pair the polyline of the most trip-days, whatever the order', () => {
    const run = (order: number[]) => {
      const c = new PairCollector(stopLat, stopLon);
      const jobs = [
        () => {
          c.add(straight, [0, 1, 2], 3);
        },
        () => {
          c.add(bent, [0, 1], 5);
        },
      ];
      for (const i of order) jobs[i]?.();
      return c.finish();
    };
    const a = run([0, 1]);
    expect(a.pairs.map((p) => [p.a, p.b])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    // 0→1: the bent one (5 trip-days against 3), with its bend.
    expect(Math.max(...(a.pairs[0]?.lat ?? []))).toBeGreaterThan(quantize(32.0009));
    expect(a.stats).toMatchObject({ jobs: 2, pairs: 2, contestedPairs: 1, stopsUnmatched: 0 });
    expect(run([1, 0])).toEqual(a);
  });
});
