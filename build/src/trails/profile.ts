// Sampling a line every 50 m and its climb profile (TECH_DESIGN §5.2 "Piece", §6.5).
import { fastMeters, TRAIL_SAMPLE_STEP_M } from '@trail-transit/shared';
import type { Line } from './join.ts';

/** Elevation changes smaller than this are treated as DEM noise (TECH_DESIGN §6.5). */
export const CLIMB_HYSTERESIS_M = 3;

export type Sampled = { lat: number[]; lon: number[]; distM: number[] };

/**
 * A point every `stepM` meters along the line (interpolated), plus the first and last points.
 * distM is the distance along the original line, so corners between samples still count.
 */
export function resample(line: Line, stepM = TRAIL_SAMPLE_STEP_M): Sampled {
  const n = line.lat.length;
  const lat0 = line.lat[0] ?? 0;
  const lon0 = line.lon[0] ?? 0;
  const out: Sampled = { lat: [lat0], lon: [lon0], distM: [0] };
  let d = 0; // distance to point i-1
  let next = stepM; // distance of the next sample
  for (let i = 1; i < n; i++) {
    const aLat = line.lat[i - 1] ?? 0;
    const aLon = line.lon[i - 1] ?? 0;
    const bLat = line.lat[i] ?? 0;
    const bLon = line.lon[i] ?? 0;
    const seg = fastMeters(aLat, aLon, bLat, bLon);
    while (next <= d + seg) {
      const f = seg > 0 ? (next - d) / seg : 0;
      out.lat.push(aLat + (bLat - aLat) * f);
      out.lon.push(aLon + (bLon - aLon) * f);
      out.distM.push(next);
      next += stepM;
    }
    d += seg;
  }
  // The last point, unless a sample landed on it (or so close it would round onto it).
  if (d - (out.distM.at(-1) ?? 0) >= 1) {
    out.lat.push(line.lat[n - 1] ?? 0);
    out.lon.push(line.lon[n - 1] ?? 0);
    out.distM.push(d);
  } else {
    out.lat[out.lat.length - 1] = line.lat[n - 1] ?? 0;
    out.lon[out.lon.length - 1] = line.lon[n - 1] ?? 0;
    out.distM[out.distM.length - 1] = d;
  }
  return out;
}

/** Replace NaN elevations with the nearest earlier known value (or the first known one). */
export function fillGaps(ele: readonly number[]): number[] {
  const firstKnown = ele.find((e) => !Number.isNaN(e)) ?? 0;
  let last = firstKnown;
  return ele.map((e) => (Number.isNaN(e) ? last : (last = e)));
}

/**
 * Cumulative climb along `ele` with hysteresis: a rise counts once the profile is at least
 * `hysteresisM` above the lowest point since the last climb, and then counts in full, from that
 * low point; a climb ends when the profile falls `hysteresisM` below its highest point. So
 * wiggles smaller than the hysteresis are ignored and a real climb counts whole. (An earlier
 * version moved a reference level in steps of the hysteresis, which lost up to hysteresisM at
 * both the bottom and the top of every climb: on Lower Nahal Amud, a mostly descending stretch
 * with many small rises, it counted 81 m where this counts 100 m at 5 m hysteresis.) 3 m, not
 * 5 m: it matched the published climbs of the known hikes better (build/test/known-hikes.json).
 */
export function cumulativeClimb(
  ele: readonly number[],
  hysteresisM = CLIMB_HYSTERESIS_M,
): number[] {
  const out: number[] = [];
  let rising = false;
  let low = ele[0] ?? 0;
  let high = low;
  let up = 0;
  for (const e of ele) {
    if (rising) {
      if (e > high) {
        up += e - high;
        high = e;
      } else if (high - e >= hysteresisM) {
        rising = false;
        low = e;
      }
    } else if (e < low) {
      low = e;
    } else if (e - low >= hysteresisM) {
      rising = true;
      up += e - low;
      high = e;
    }
    out.push(up);
  }
  return out;
}

/**
 * Climb in both directions, in the contract's form (shared/trails.ts): climbFwdM[i] is the
 * climb from the first point to i; climbBwdM[i] the climb walking from the last point back to i.
 */
export function climbProfile(
  ele: readonly number[],
  hysteresisM = CLIMB_HYSTERESIS_M,
): { climbFwdM: number[]; climbBwdM: number[] } {
  const climbFwdM = cumulativeClimb(ele, hysteresisM);
  const climbBwdM = cumulativeClimb([...ele].reverse(), hysteresisM).reverse();
  return { climbFwdM, climbBwdM };
}
