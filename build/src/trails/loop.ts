// Closed loops (a relation whose ways join into a ring, e.g. the Haifa Wadis Trail or the
// Jerusalem Trail).
//
// The contract (shared/trails.ts) stores a piece as a line with a first and a last point, and a
// section's direction and length come from the order of its two access points' point indexes.
// So on a ring as stored, no section could pass the arbitrary point where the line starts.
// Within the contract, a closed piece is stored with its first LOOP_REPEAT_M of points repeated
// after its end (distance and climb columns continuing), and every access point in that
// stretch gets a twin on the repeat. Sections may then run from an access point across the
// seam to a twin, as long as they don't go more than once round (assemble.ts filters them).
//
// Consequence for readers: a closed piece's distM.at(-1) is longer than the loop. The loop is
// the stretch from point 0 to the next point with the same coordinates as point 0.
import { fastMeters, MAX_SECTION_M } from '@trail-transit/shared';
import { JOIN_GAP_M, lineLength, type Line } from './join.ts';

/** How much of a loop is repeated after its end: the longest section. */
export const LOOP_REPEAT_M = MAX_SECTION_M;

/**
 * Is this line a ring: its ends within `maxGapM` (the gap joinWays bridges) and long enough
 * that the ends meeting isn't an accident of a short line?
 */
export function isClosedLoop(line: Line, maxGapM = JOIN_GAP_M): boolean {
  const n = line.lat.length;
  if (n < 4) return false;
  const gap = fastMeters(
    line.lat[0] ?? 0,
    line.lon[0] ?? 0,
    line.lat[n - 1] ?? 0,
    line.lon[n - 1] ?? 0,
  );
  return gap < maxGapM && lineLength(line) > 10 * maxGapM;
}

/** The ring with its last point set to exactly its first (bridging a small gap). */
export function closeLoop(line: Line): Line {
  const lat0 = line.lat[0] ?? 0;
  const lon0 = line.lon[0] ?? 0;
  if (line.lat.at(-1) === lat0 && line.lon.at(-1) === lon0) return line;
  return { lat: [...line.lat, lat0], lon: [...line.lon, lon0] };
}

/**
 * How many points after point 0 to repeat after the end of a sampled loop: every point
 * i ≥ 1 with distM[i] ≤ min(repeatM, loop length). `distM` is the closed loop's (last point =
 * first point, distM.at(-1) = loop length).
 */
export function loopRepeatCount(distM: readonly number[], repeatM = LOOP_REPEAT_M): number {
  const lapM = distM.at(-1) ?? 0;
  const limit = Math.min(repeatM, lapM);
  let k = 0;
  while (k + 1 < distM.length && (distM[k + 1] ?? Infinity) <= limit) k++;
  return k;
}

/**
 * Append points 1..k of the loop after its end: the columns repeat, distances continue from
 * the loop length. Returns new arrays; point n−1+i is point i again.
 */
export function repeatLoopStart(
  cols: { lat: number[]; lon: number[]; distM: number[]; ele: number[] },
  k: number,
): { lat: number[]; lon: number[]; distM: number[]; ele: number[] } {
  const lapM = cols.distM.at(-1) ?? 0;
  const rep = <T>(a: T[]) => a.slice(1, k + 1);
  return {
    lat: [...cols.lat, ...rep(cols.lat)],
    lon: [...cols.lon, ...rep(cols.lon)],
    distM: [...cols.distM, ...rep(cols.distM).map((d) => lapM + d)],
    ele: [...cols.ele, ...rep(cols.ele)],
  };
}
