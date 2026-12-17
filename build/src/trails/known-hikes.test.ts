// Known hikes (build/test/known-hikes.json) against a real trails.bin.gz, when one has been
// built (TRAIL_DATA_DIR, else <repo root>/dist/data; skipped otherwise, like output.test.ts):
// trail distance within ±10% and climb within ±25% of the published figures (TECH_DESIGN step 3).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  decodeTrails,
  fastMeters,
  pieceLengthM,
  TRAILS_FILE_NAME,
  type TrailPiece,
} from '@trail-transit/shared';
import { REPO_ROOT, testDataDir } from '../cache.ts';

type KnownHike = {
  name: string;
  relationId: number;
  from?: [number, number];
  to?: [number, number];
  distanceKm: number;
  climbM: number | null;
  climbChecked?: boolean;
  source: string;
};

const DISTANCE_TOLERANCE = 0.1;
const CLIMB_TOLERANCE = 0.25;
/** The farthest a hike's from/to point may lie from the trail, meters. */
const MAX_SNAP_M = 500;

const hikes = (
  JSON.parse(readFileSync(join(REPO_ROOT, 'build/test/known-hikes.json'), 'utf8')) as {
    hikes: KnownHike[];
  }
).hikes;

/** The point of the piece nearest to [lat, lon], and how far it is. */
function nearest(piece: TrailPiece, [lat, lon]: [number, number]): { i: number; m: number } {
  let best = { i: -1, m: Infinity };
  const { lat: la, lon: lo } = piece.points;
  for (let i = 0; i < la.length; i++) {
    const m = fastMeters(la[i] ?? 0, lo[i] ?? 0, lat, lon);
    if (m < best.m) best = { i, m };
  }
  return best;
}

/** Trail distance and climb of a hike on the built pieces of its relation. */
function measureHike(
  pieces: readonly TrailPiece[],
  hike: KnownHike,
): { distanceKm: number; climbM: number | null; snapM: number } | null {
  const own = pieces.filter((p) => p.relationId === hike.relationId);
  if (own.length === 0) return null;
  if (!hike.from || !hike.to) {
    // The whole route: its longest piece (one lap for a loop). No direction, so no climb.
    const km = Math.max(...own.map(pieceLengthM)) / 1000;
    return { distanceKm: km, climbM: null, snapM: 0 };
  }
  const { from, to } = hike;
  let best: { distanceKm: number; climbM: number; snapM: number } | null = null;
  for (const p of own) {
    const a = nearest(p, from);
    const b = nearest(p, to);
    const snapM = Math.max(a.m, b.m);
    if (best && snapM >= best.snapM) continue;
    const { distM, climbFwdM, climbBwdM } = p.points;
    const at = (col: Float64Array, i: number) => col[i] ?? NaN;
    best = {
      distanceKm: Math.abs(at(distM, b.i) - at(distM, a.i)) / 1000,
      climbM:
        a.i < b.i
          ? at(climbFwdM, b.i) - at(climbFwdM, a.i)
          : at(climbBwdM, b.i) - at(climbBwdM, a.i),
      snapM,
    };
  }
  return best;
}

const path = join(testDataDir(), TRAILS_FILE_NAME);
const present = existsSync(path);

describe('known-hikes.json', () => {
  it('lists at least 5 hikes, each with a source', () => {
    expect(hikes.length).toBeGreaterThanOrEqual(5);
    for (const h of hikes) expect(h.source.length, h.name).toBeGreaterThan(10);
  });
});

describe.skipIf(!present)(`known hikes on ${path}`, () => {
  const pieces = present ? decodeTrails(gunzipSync(readFileSync(path))).pieces : [];

  it.each(hikes.map((h) => [h.name, h] as const))('%s', (_, hike) => {
    const m = measureHike(pieces, hike);
    expect(m, `relation ${String(hike.relationId)} isn't in the trails file`).not.toBeNull();
    if (!m) return;
    expect(m.snapM, 'from/to too far from the trail').toBeLessThanOrEqual(MAX_SNAP_M);
    const dist = m.distanceKm / hike.distanceKm - 1;
    expect(Math.abs(dist), `distance ${m.distanceKm.toFixed(2)} km`).toBeLessThanOrEqual(
      DISTANCE_TOLERANCE,
    );
    if (hike.climbM !== null && hike.climbChecked !== false && m.climbM !== null) {
      const climb = m.climbM / hike.climbM - 1;
      expect(Math.abs(climb), `climb ${String(m.climbM)} m`).toBeLessThanOrEqual(CLIMB_TOLERANCE);
    }
  });
});
