// Lookup tables worked out when a timetable is loaded (not shipped; TECH_DESIGN §5.1):
// the patterns serving each stop, walking transfers between nearby stops, and a spatial grid
// for finding stops near a point. About 70 ms on a full day.
import {
  fastMeters,
  METERS_PER_DEG_LAT,
  METERS_PER_DEG_LON_EQUATOR,
  walkMinutesFromStraight,
} from './geo.ts';
import type { Timetable } from './timetable.ts';

/** Walking transfers connect stops within this straight-line distance (meters). */
export const TRANSFER_RADIUS_M = 500;

export type IndexOptions = {
  /** Straight-line radius for walking transfers, meters. Default {@link TRANSFER_RADIUS_M}. */
  transferRadiusM?: number;
};

/** A timetable plus the derived lookup tables. The one index type used by RAPTOR and search. */
export type TimetableIndex = {
  tt: Timetable;
  /** Stop s is served at (stopPatPattern[i], stopPatPos[i]) for i in stopPatStart[s] .. stopPatStart[s+1]. */
  stopPatStart: Uint32Array;
  stopPatPattern: Uint32Array;
  stopPatPos: Uint32Array;
  /**
   * Walking transfers from stop s: to footTo[i] in footMinutes[i] minutes, for i in
   * footStart[s] .. footStart[s+1]. Symmetric: every transfer is listed from both ends.
   * Minutes = ceil(straight line × 1.3 / 75 m per min).
   */
  footStart: Uint32Array;
  footTo: Uint32Array;
  footMinutes: Uint16Array;
  /** Spatial grid over the stops, for {@link stopsNear}. */
  grid: StopGrid;
};

/** Stops bucketed into cells of CELL_DEG × CELL_DEG degrees. */
export type StopGrid = Map<number, number[]>;

const CELL_DEG = 0.005;
const cellOf = (deg: number) => Math.floor(deg / CELL_DEG);
const cellKey = (cy: number, cx: number) => cy * 100_000 + cx;

export function buildStopGrid(stopLat: ArrayLike<number>, stopLon: ArrayLike<number>): StopGrid {
  const grid: StopGrid = new Map();
  for (let s = 0; s < stopLat.length; s++) {
    const k = cellKey(cellOf(stopLat[s] ?? 0), cellOf(stopLon[s] ?? 0));
    const cell = grid.get(k);
    if (cell) cell.push(s);
    else grid.set(k, [s]);
  }
  return grid;
}

export type NearStop = {
  stop: number;
  /** Straight-line distance, meters. */
  meters: number;
  /** Walking minutes, rounded up (straight line × 1.3 at 75 m/min). */
  minutes: number;
};

/** Stops within `radiusM` (straight line) of a point, in no particular order. */
export function stopsNearPoint(
  grid: StopGrid,
  stopLat: ArrayLike<number>,
  stopLon: ArrayLike<number>,
  lat: number,
  lon: number,
  radiusM: number,
): NearStop[] {
  const out: NearStop[] = [];
  const ry = Math.ceil(radiusM / (CELL_DEG * METERS_PER_DEG_LAT));
  const rx = Math.ceil(
    radiusM /
      (CELL_DEG * METERS_PER_DEG_LON_EQUATOR * Math.cos(((Math.abs(lat) + 1) * Math.PI) / 180)),
  );
  const cy = cellOf(lat);
  const cx = cellOf(lon);
  for (let dy = -ry; dy <= ry; dy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const cell = grid.get(cellKey(cy + dy, cx + dx));
      if (!cell) continue;
      for (const s of cell) {
        const m = fastMeters(lat, lon, stopLat[s] ?? NaN, stopLon[s] ?? NaN);
        if (m <= radiusM) out.push({ stop: s, meters: m, minutes: walkMinutesFromStraight(m) });
      }
    }
  }
  return out;
}

/** Stops within `radiusM` (straight line) of a point. */
export function stopsNear(
  ix: TimetableIndex,
  lat: number,
  lon: number,
  radiusM: number,
): NearStop[] {
  return stopsNearPoint(ix.grid, ix.tt.stopLat, ix.tt.stopLon, lat, lon, radiusM);
}

export function buildIndex(tt: Timetable, options: IndexOptions = {}): TimetableIndex {
  const radius = options.transferRadiusM ?? TRANSFER_RADIUS_M;
  const S = tt.stopCount;
  const P = tt.patternStopStart.length - 1;
  const n = tt.patternStops.length;

  // Patterns at each stop (counting sort by stop).
  const stopPatStart = new Uint32Array(S + 1);
  for (let i = 0; i < n; i++) {
    const s = tt.patternStops[i] ?? 0;
    stopPatStart[s + 1] = (stopPatStart[s + 1] ?? 0) + 1;
  }
  for (let s = 0; s < S; s++)
    stopPatStart[s + 1] = (stopPatStart[s + 1] ?? 0) + (stopPatStart[s] ?? 0);
  const fill = stopPatStart.slice(0, S);
  const stopPatPattern = new Uint32Array(n);
  const stopPatPos = new Uint32Array(n);
  for (let p = 0; p < P; p++) {
    const start = tt.patternStopStart[p] ?? 0;
    const end = tt.patternStopStart[p + 1] ?? 0;
    for (let i = start; i < end; i++) {
      const s = tt.patternStops[i] ?? 0;
      const k = fill[s] ?? 0;
      fill[s] = k + 1;
      stopPatPattern[k] = p;
      stopPatPos[k] = i - start;
    }
  }

  // Walking transfers.
  const grid = buildStopGrid(tt.stopLat, tt.stopLon);
  const footStart = new Uint32Array(S + 1);
  const to: number[] = [];
  const minutes: number[] = [];
  for (let s = 0; s < S; s++) {
    footStart[s] = to.length;
    const near = stopsNearPoint(
      grid,
      tt.stopLat,
      tt.stopLon,
      tt.stopLat[s] ?? 0,
      tt.stopLon[s] ?? 0,
      radius,
    );
    near.sort((a, b) => a.stop - b.stop);
    for (const q of near) {
      if (q.stop === s) continue;
      to.push(q.stop);
      minutes.push(q.minutes);
    }
  }
  footStart[S] = to.length;

  return {
    tt,
    stopPatStart,
    stopPatPattern,
    stopPatPos,
    footStart,
    footTo: Uint32Array.from(to),
    footMinutes: Uint16Array.from(minutes),
    grid,
  };
}
