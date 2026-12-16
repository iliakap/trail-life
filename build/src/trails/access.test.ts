import { describe, expect, it } from 'vitest';
import { MAX_ACCESS_WALK_M, NO_PICKUP, WALK_DETOUR } from '@trail-transit/shared';
import { chooseStops, findAccessPoints, stopLocations } from './access.ts';
import { addBoardableDepartures } from './departures.ts';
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

describe('chooseStops (by service)', () => {
  // 14 stops 10 m apart in walk, stop i at walk 100 + 10 i.
  const all = Array.from({ length: 14 }, (_, i) => ({ stop: i, walkM: 100 + 10 * i }));

  it('keeps everything when at most maxStops are in reach, with or without departures', () => {
    const few = all.slice(0, 10);
    expect(chooseStops(few, 10, new Array<number>(14).fill(0))).toEqual({
      stops: few,
      dropped: [],
    });
  });

  it('keeps the nearest 10 without departures', () => {
    const r = chooseStops(all, 10);
    expect(r.stops.map((s) => s.stop)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(r.dropped.map((s) => s.stop)).toEqual([10, 11, 12, 13]);
  });

  it('keeps the nearest 5, then the best served, skipping unserved stops; sorted by walk', () => {
    //              0  1  2  3  4  5  6   7  8  9  10  11 12  13
    const dep = [0, 0, 0, 0, 0, 3, 0, 50, 0, 7, 50, 2, 0, 900];
    const r = chooseStops(all, 10, dep);
    // Nearest 5: 0-4 (even with no service). Then 13 (900), 7 and 10 (50 each, 7 is nearer),
    // 9 (7), 5 (3) — and no more: 11 (2) is the 6th, the rest have none.
    expect(r.stops.map((s) => s.stop)).toEqual([0, 1, 2, 3, 4, 5, 7, 9, 10, 13]);
    expect(r.dropped.map((s) => s.stop)).toEqual([6, 8, 11, 12]);
    for (let i = 1; i < r.stops.length; i++)
      expect(r.stops[i]?.walkM).toBeGreaterThanOrEqual(r.stops[i - 1]?.walkM ?? 0);
  });

  it('keeps fewer than maxStops when too few far stops have service', () => {
    const dep = new Array<number>(14).fill(0);
    dep[12] = 1;
    expect(chooseStops(all, 10, dep).stops.map((s) => s.stop)).toEqual([0, 1, 2, 3, 4, 12]);
  });

  it('ties on walk keep stop-number order', () => {
    const tied = Array.from({ length: 12 }, (_, i) => ({ stop: 11 - i, walkM: 100 }));
    tied.sort((a, b) => a.walkM - b.walkM || a.stop - b.stop);
    const r = chooseStops(tied, 10, new Array<number>(12).fill(1));
    expect(r.stops.map((s) => s.stop)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('is what findAccessPoints uses with stopDepartures', () => {
    const stops = stopLocations(Array.from({ length: 14 }, (_, i) => at(2500, 20 + i * 10)));
    const dep = new Array<number>(14).fill(0);
    dep[13] = 10;
    const found = findAccessPoints(piece, stops, { stopDepartures: dep });
    expect(found[0]?.stops.map((s) => s.stop)).toEqual([0, 1, 2, 3, 4, 13]);
  });
});

describe('addBoardableDepartures', () => {
  it('counts trips at every stop but the last, except where boarding is not allowed', () => {
    // Pattern 0: stops 0 → 1 → 2, 3 trips, no pickup at 1. Pattern 1: stops 2 → 0, 2 trips.
    const tt = {
      patternStopStart: Uint32Array.from([0, 3, 5]),
      patternStops: Uint32Array.from([0, 1, 2, 2, 0]),
      patternStopFlags: Uint8Array.from([0, NO_PICKUP, 0, 0, 0]),
      patternTripStart: Uint32Array.from([0, 3, 5]),
    };
    const into = new Float64Array(3);
    addBoardableDepartures(tt, into);
    addBoardableDepartures(tt, into); // a second day adds up
    expect([...into]).toEqual([6, 0, 4]);
  });
});
