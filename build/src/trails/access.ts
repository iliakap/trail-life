// Access points along a piece (TECH_DESIGN §5.2 "Access point", shared/trails.ts).
//
// 1. Every stop within MAX_ACCESS_WALK_M walk (straight line × 1.3) of any sample point of the
//    piece gets a candidate: the point closest to it.
// 2. Thinning: candidates are taken best first (shortest walk to their stop) and a candidate is
//    kept only if no kept point lies within `spacingM` along the piece. So there's at most one
//    access point per 500 m stretch, and it sits where a stop is closest to the trail.
// 3. Each kept point gets every stop within walking reach of it, nearest first, cut to
//    `maxStops` (MAX_STOPS_PER_ACCESS) by chooseStops(): without service figures the nearest
//    ones; with them (`stopDepartures`) the nearest half plus the best-served of the rest. The
//    cut is counted so it can be measured.
//
// Closed loops (`closedLengthM`): the spacing in step 2 is measured around the loop, so two
// points either side of the start/end aren't both kept.
import {
  buildStopGrid,
  MAX_ACCESS_WALK_M,
  MAX_STOPS_PER_ACCESS,
  stopsNearPoint,
  WALK_DETOUR,
  type AccessStop,
  type StopGrid,
} from '@trail-transit/shared';

/** Minimum spacing between access points along a piece, meters (TECH_DESIGN §5.2). */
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
  /**
   * Boardable departures per stop number, summed over the days of the build run
   * (departures.ts). When given, an access point with more than `maxStops` stops in reach
   * keeps the nearest half and fills the rest by service (chooseStops). Left out: the nearest.
   */
  stopDepartures?: ArrayLike<number>;
  /** Set for a closed loop: its length, so spacing is measured around the loop. */
  closedLengthM?: number;
};

/**
 * Cut `all` (every stop in reach, nearest first) to `maxStops`. Without `departures`: the
 * nearest `maxStops`. With them: the nearest floor(maxStops / 2), then the remaining stops with
 * the most departures (ties: shorter walk, then lower stop number), skipping stops with none;
 * the kept stops are returned nearest first (ties by stop number). `dropped` is the rest,
 * nearest first.
 */
export function chooseStops(
  all: readonly AccessStop[],
  maxStops: number,
  departures?: ArrayLike<number>,
): { stops: AccessStop[]; dropped: AccessStop[] } {
  if (all.length <= maxStops) return { stops: [...all], dropped: [] };
  if (!departures) return { stops: all.slice(0, maxStops), dropped: all.slice(maxStops) };
  const nearest = Math.floor(maxStops / 2);
  const dep = (s: AccessStop) => departures[s.stop] ?? 0;
  const byService = all
    .slice(nearest)
    .filter((s) => dep(s) > 0)
    .sort((a, b) => dep(b) - dep(a) || a.walkM - b.walkM || a.stop - b.stop)
    .slice(0, maxStops - nearest);
  const kept = new Set([...all.slice(0, nearest), ...byService]);
  const byWalk = (a: AccessStop, b: AccessStop) => a.walkM - b.walkM || a.stop - b.stop;
  return {
    stops: [...kept].sort(byWalk),
    dropped: all.filter((s) => !kept.has(s)),
  };
}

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
  const loopM = options.closedLengthM;
  const n = points.lat.length;
  const apart = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return loopM === undefined ? d : Math.min(d, loopM - d);
  };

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
    if (kept.some((k) => apart(points.distM[k] ?? 0, d) < spacingM)) continue;
    kept.push(c.point);
  }
  kept.sort((a, b) => a - b);

  // 3. Every stop in reach of each kept point, capped.
  return kept.map((point) => {
    const all = stopsInReach(stops, points.lat[point] ?? 0, points.lon[point] ?? 0, maxWalkM);
    return { point, ...chooseStops(all, maxStops, options.stopDepartures) };
  });
}
