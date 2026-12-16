import { describe, expect, it } from 'vitest';
import { MAX_ACCESS_WALK_M, WALK_DETOUR } from '@trail-transit/shared';
import { findAccessPoints, stopLocations } from './access.ts';
import { at, straight } from './fixtures.ts';
import { resample } from './profile.ts';

// A 5 km piece along y = 0.
const piece = resample(straight(0, 5000));

describe('findAccessPoints', () => {
  it('puts an access point at the point closest to each stop, at least 500 m apart', () => {
    const stops = stopLocations([
      at(1000, 100), // 0: 130 m walk, at x = 1000
      at(1200, 50), // 1: 65 m walk, 200 m further: wins that stretch
      at(3000, 1000), // 2: 1300 m walk
      at(3000, 1600), // 3: too far (2080 m walk)
    ]);
    const found = findAccessPoints(piece, stops);
    expect(found.map((a) => Math.round(piece.distM[a.point] ?? 0))).toEqual([1200, 3000]);
    // Every stop in reach of the point, nearest first, with the walk = straight line × 1.3.
    expect(found[0]?.stops.map((s) => s.stop)).toEqual([1, 0]); // stop 2 is 2.7 km walk away
    expect(found[0]?.stops[0]?.walkM).toBeCloseTo(50 * WALK_DETOUR, 0);
    expect(found[0]?.stops[1]?.walkM).toBeCloseTo(Math.hypot(200, 100) * WALK_DETOUR, 0);
    expect(found[1]?.stops.map((s) => s.stop)).toEqual([2]);
    for (const a of found)
      for (const s of a.stops) expect(s.walkM).toBeLessThanOrEqual(MAX_ACCESS_WALK_M);
  });

  it('keeps the nearest 10 stops and reports the rest as dropped', () => {
    const stops = stopLocations(Array.from({ length: 14 }, (_, i) => at(2500, 20 + i * 10)));
    const found = findAccessPoints(piece, stops);
    expect(found).toHaveLength(1);
    expect(found[0]?.stops.map((s) => s.stop)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(found[0]?.dropped.map((s) => s.stop)).toEqual([10, 11, 12, 13]);
  });

  it('gives no access points without stops in reach', () => {
    expect(findAccessPoints(piece, stopLocations([at(2500, 3000)]))).toEqual([]);
  });
});
