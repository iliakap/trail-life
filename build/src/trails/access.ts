// Access points along a piece (DESIGN §5.2 "Access point", shared/trails.ts).
//
// 1. Every stop within MAX_ACCESS_WALK_M walk (straight line × 1.3) of any sample point of the
//    piece gets a candidate: the point closest to it.
// 2. Thinning: candidates are taken best first (shortest walk to their stop) and a candidate is
//    kept only if no kept point lies within `spacingM` along the piece. So there's at most one
//    access point per 500 m stretch, and it sits where a stop is closest to the trail.
// 3. Each kept point gets every stop within walking reach of it, nearest first, cut to the
//    nearest `maxStops` (MAX_STOPS_PER_ACCESS). The cut is counted so it can be measured.
import {
  buildStopGrid,
  MAX_ACCESS_WALK_M,
  MAX_STOPS_PER_ACCESS,
  stopsNearPoint,
  WALK_DETOUR,
  type AccessStop,
  type StopGrid,
} from '@trail-transit/shared';

/** Minimum spacing between access points along a piece, meters (DESIGN §5.2). */
export const ACCESS_SPACING_M = 500;

export type StopLocations = {
  lat: Float64Array;
  lon: Float64Array;
  grid: StopGrid;
};

export function stopLocations(stops: readonly { lat: number; lon: number }[]): StopLocations {
  const lat = Float64Array.from(stops, (s) => s.lat);
  const lon = Float64Array.from(stops, (s) => s.lon);
  return { lat, lon, grid: buildStopGrid(lat, lon) };
}

export type FoundAccessPoint = {
  /** Index into the piece's points. */
  point: number;
  /** Nearest first, at most maxStops. */
  stops: AccessStop[];
  /** Stops within reach that the cap left out, nearest first. */
  dropped: AccessStop[];
};

export type AccessOptions = {
  maxWalkM?: number;
  spacingM?: number;
  maxStops?: number;
};

/** Stops within `maxWalkM` walk of a point, nearest first (ties by stop number). */
export function stopsInReach(
  stops: StopLocations,
  lat: number,
  lon: number,
  maxWalkM = MAX_ACCESS_WALK_M,
): AccessStop[] {
  return stopsNearPoint(stops.grid, stops.lat, stops.lon, lat, lon, maxWalkM / WALK_DETOUR)
    .map((n) => ({ stop: n.stop, walkM: n.meters * WALK_DETOUR }))
    .filter((s) => s.walkM <= maxWalkM)
    .sort((a, b) => a.walkM - b.walkM || a.stop - b.stop);
}

export function findAccessPoints(
  points: { lat: ArrayLike<number>; lon: ArrayLike<number>; distM: ArrayLike<number> },
  stops: StopLocations,
  options: AccessOptions = {},
): FoundAccessPoint[] {
  const maxWalkM = options.maxWalkM ?? MAX_ACCESS_WALK_M;
  const spacingM = options.spacingM ?? ACCESS_SPACING_M;
  const maxStops = options.maxStops ?? MAX_STOPS_PER_ACCESS;
  const n = points.lat.length;

  // 1. Closest point of the piece to each stop in reach.
  const bestPoint = new Map<number, { point: number; walkM: number }>();
  for (let i = 0; i < n; i++) {
    for (const s of stopsInReach(stops, points.lat[i] ?? 0, points.lon[i] ?? 0, maxWalkM)) {
      const cur = bestPoint.get(s.stop);
      if (!cur || s.walkM < cur.walkM) bestPoint.set(s.stop, { point: i, walkM: s.walkM });
    }
  }

  // 2. Thin: best candidates first, at least spacingM apart along the piece.
  const candidates = [...bestPoint.values()].sort((a, b) => a.walkM - b.walkM || a.point - b.point);
  const kept: number[] = [];
  for (const c of candidates) {
    const d = points.distM[c.point] ?? 0;
    if (kept.some((k) => Math.abs((points.distM[k] ?? 0) - d) < spacingM)) continue;
    kept.push(c.point);
  }
  kept.sort((a, b) => a - b);

  // 3. Every stop in reach of each kept point, capped.
  return kept.map((point) => {
    const all = stopsInReach(stops, points.lat[point] ?? 0, points.lon[point] ?? 0, maxWalkM);
    return { point, stops: all.slice(0, maxStops), dropped: all.slice(maxStops) };
  });
}
