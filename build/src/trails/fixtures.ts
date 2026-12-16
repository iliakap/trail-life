// Test helpers: lines laid out in meters around a fixed origin.
import { METERS_PER_DEG_LAT, METERS_PER_DEG_LON_EQUATOR } from '@trail-transit/shared';
import type { Line } from './join.ts';

export const ORIGIN = { lat: 31.5, lon: 35.0 };
const KX = METERS_PER_DEG_LON_EQUATOR * Math.cos((ORIGIN.lat * Math.PI) / 180);

/** A point `x` m east and `y` m north of ORIGIN. */
export function at(x: number, y: number): { lat: number; lon: number } {
  return { lat: ORIGIN.lat + y / METERS_PER_DEG_LAT, lon: ORIGIN.lon + x / KX };
}

/** Meters east/north of ORIGIN for a point. */
export function xy(lat: number, lon: number): { x: number; y: number } {
  return { x: (lon - ORIGIN.lon) * KX, y: (lat - ORIGIN.lat) * METERS_PER_DEG_LAT };
}

/** A line through the given [x, y] points (meters from ORIGIN). */
export function line(...pts: [number, number][]): Line {
  const ps = pts.map(([x, y]) => at(x, y));
  return { lat: ps.map((p) => p.lat), lon: ps.map((p) => p.lon) };
}

/** A straight east-going line from x0 to x1 at height y, with a point every `step` meters. */
export function straight(x0: number, x1: number, y = 0, step = 100): Line {
  const pts: [number, number][] = [];
  const dir = Math.sign(x1 - x0);
  for (let x = x0; dir * (x1 - x) > 0; x += dir * step) pts.push([x, y]);
  pts.push([x1, y]);
  return line(...pts);
}
