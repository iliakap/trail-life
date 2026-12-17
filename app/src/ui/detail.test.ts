// The detail view's legs match the rebuilt journey: times consistent, each leg starting where
// the previous one ended. A synthetic hit always runs; real data (dist/data) adds every result
// and option of several searches, plus the map geometry (skipped without built data).
import {
  searchHikes,
  type Manifest,
  type SearchContext,
  type SearchHit,
  type SearchParams,
  type SearchStop,
} from '@trail-transit/shared';
import { describe, expect, it } from 'vitest';
import { dataDir, loadSearchContext, readManifest } from '../../scripts/node-data.ts';
import { sectionGeometry } from '../loader/geometry.ts';
import type { SearchLeg, SearchPlace } from '../protocol.ts';
import {
  detailModel,
  googleMapsLink,
  mapPaths,
  mapRides,
  modelProblems,
  type LatLon,
} from './detail.ts';

const stop = (n: number): SearchStop => ({
  stop: n,
  name: `עצירה ${String(n)}`,
  city: '',
  code: String(n),
});
const st = (n: number): SearchPlace => ({ kind: 'stop', ...stop(n) });
const walk = (from: SearchPlace, to: SearchPlace, dep: number, arr: number): SearchLeg => ({
  kind: 'walk',
  from,
  to,
  departure: dep,
  arrival: arr,
  minutes: arr - dep,
  meters: 500,
});
const ride = (a: number, b: number, dep: number, arr: number): SearchLeg => ({
  kind: 'ride',
  line: '405',
  longName: '',
  routeType: 3,
  agency: 'Egged',
  agencyHe: 'אגד',
  from: stop(a),
  to: stop(b),
  departure: dep,
  arrival: arr,
  stopCount: 5,
  pattern: 7,
  fromPos: 0,
  toPos: 5,
});

function hit(): SearchHit {
  return {
    trailM: 8000,
    climbM: 300,
    trailMinutes: 180,
    trailStart: 600,
    startStop: stop(2),
    endStop: stop(3),
    legsOut: [
      walk({ kind: 'origin' }, st(1), 540, 545),
      ride(1, 2, 550, 590),
      walk(st(2), { kind: 'trail' }, 590, 600),
    ],
    legsBack: [
      walk({ kind: 'trail' }, st(3), 780, 790),
      ride(3, 1, 900, 950),
      walk(st(1), { kind: 'origin' }, 950, 955),
    ],
    legsAfterHike: [
      walk({ kind: 'trail' }, st(3), 780, 790),
      ride(3, 1, 800, 850),
      walk(st(1), { kind: 'origin' }, 850, 855),
    ],
  } as unknown as SearchHit;
}

describe('detailModel (synthetic hit)', () => {
  it('lists walk, ride, walk, hike, walk, then both ways home, and is sound', () => {
    const m = detailModel(hit());
    expect(m.out.map((s) => s.kind)).toEqual(['walk', 'ride', 'walk', 'hike', 'walk']);
    expect(m.sameWay).toBe(false);
    expect(m.afterHike.map((s) => s.kind)).toEqual(['ride', 'walk']);
    expect(m.lastRide.map((s) => s.kind)).toEqual(['ride', 'walk']);
    expect(modelProblems(m)).toEqual([]);
    expect(m.out[1]?.text).toContain('405');
    expect(m.out[1]?.text).toContain('[1]'); // the stop code is kept
  });

  it('flags a leg that starts elsewhere, or time running backwards', () => {
    const h = hit();
    h.legsOut[1] = ride(9, 2, 550, 590);
    expect(modelProblems(detailModel(h)).join()).toContain('starts at stop:9');
    const h2 = hit();
    h2.legsBack[1] = ride(3, 1, 700, 950); // leaves before the hike ends
    expect(modelProblems(detailModel(h2)).join()).toContain('before');
  });

  it('draws each ride from stop to stop, and the walks apart', () => {
    const coords = new Map<number, LatLon>([
      [1, [32, 34]],
      [2, [32.1, 34.1]],
      [3, [32.2, 34.2]],
    ]);
    const p = mapPaths(hit(), [31.9, 33.9], coords, [32.11, 34.11], [32.19, 34.19]);
    // Each ride straight from stop to stop; walks (from home, home) apart from the rides.
    expect(p.rides).toEqual([
      [
        [32, 34],
        [32.1, 34.1],
      ],
      [
        [32.2, 34.2],
        [32, 34],
      ],
    ]);
    expect(p.walks).toEqual([
      [
        [31.9, 33.9],
        [32, 34],
      ],
      [
        [32, 34],
        [31.9, 33.9],
      ],
    ]);
    expect(mapRides(hit()).map((l) => [l.from.stop, l.to.stop])).toEqual([
      [1, 2],
      [3, 1],
    ]);
    expect(p.walkIn).toEqual([
      [32.1, 34.1],
      [32.11, 34.11],
    ]);
    expect(p.walkOut).toEqual([
      [32.19, 34.19],
      [32.2, 34.2],
    ]);
  });

  it('builds a Google Maps transit link', () => {
    expect(googleMapsLink([32.0745, 34.792], [31.7, 35.1])).toBe(
      'https://www.google.com/maps/dir/?api=1&origin=32.07450,34.79200&destination=31.70000,35.10000&travelmode=transit',
    );
  });
});

const dir = dataDir();
const manifest: Manifest | undefined = (() => {
  try {
    return readManifest(dir);
  } catch {
    return undefined;
  }
})();
const hasData = manifest?.trails !== undefined && manifest.days.length > 0;
const date = manifest?.days[1]?.date ?? manifest?.days[0]?.date ?? '';

const ORIGINS: [string, number, number][] = [
  ['Azrieli', 32.0745, 34.792],
  ['Jerusalem', 31.7857, 35.2007],
  ['Haifa', 32.794, 34.9896],
];

const km = (a: LatLon, b: LatLon) => {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b[0] - a[0]) * r) / 2) ** 2 +
    Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

describe.skipIf(!hasData)('detail view on real data', () => {
  let ctx: SearchContext | undefined;
  const context = () => (ctx ??= loadSearchContext(dir, manifest as Manifest, date));

  it.each(ORIGINS)(
    'every result and option from %s hangs together; geometry matches',
    (_, lat, lon) => {
      const params: SearchParams = {
        date,
        origin: { lat, lon },
        earliestDeparture: 8 * 60,
        maxTransportMinutes: 150,
        hikeMinutes: { min: 120, max: 420 },
        homeBy: 23 * 60,
      };
      const { meta, trails } = context();
      const r = searchHikes(context(), params);
      expect(r.hits.length).toBeGreaterThan(0);
      for (const h of r.hits) {
        for (const x of [h, ...h.otherOptions]) {
          const label = `${x.name}, section ${String(x.section)}`;
          expect(modelProblems(detailModel(x)), label).toEqual([]);
          const ridden = [...x.legsOut, ...x.legsBack].flatMap((l) =>
            l.kind === 'ride' ? [l.from.stop, l.to.stop] : [],
          );
          const wanted = [x.startStop.stop, x.endStop.stop, ...ridden];
          const g = sectionGeometry(trails.trails, meta, x.section, wanted);
          // The polyline's length is the section's (loop seam sections included).
          let len = 0;
          for (let i = 2; i < g.line.length; i += 2)
            len += km(
              [g.line[i - 2] ?? 0, g.line[i - 1] ?? 0],
              [g.line[i] ?? 0, g.line[i + 1] ?? 0],
            );
          expect(len * 1000, label).toBeGreaterThan(x.trailM * 0.9 - 200);
          expect(len * 1000, label).toBeLessThan(x.trailM * 1.02 + 200);
          // The line runs from the first access point to the last, whichever way along the piece.
          const sec = trails.trails.sections[x.section];
          const from = sec && trails.trails.accessPoints[sec.from];
          const to = sec && trails.trails.accessPoints[sec.to];
          const pts = from && trails.trails.pieces[from.piece]?.points;
          expect([g.line[0], g.line[1]], label).toEqual([
            pts?.lat[from?.point ?? -1],
            pts?.lon[from?.point ?? -1],
          ]);
          expect([g.line[g.line.length - 2], g.line[g.line.length - 1]], label).toEqual([
            pts?.lat[to?.point ?? -1],
            pts?.lon[to?.point ?? -1],
          ]);
          expect(g.stops.length, label).toBe(new Set(wanted).size);
          // The profile: one distance and height per point, from 0, the distance the section's.
          expect(g.distM.length, label).toBe(g.line.length / 2);
          expect(g.elevM.length, label).toBe(g.line.length / 2);
          expect([g.distM[0], g.elevM[0]], label).toEqual([0, 0]);
          expect(Math.abs((g.distM[g.distM.length - 1] ?? 0) - x.trailM), label).toBeLessThan(2);
          // The net height change can't exceed the climb (up) or fall below minus the descent.
          expect(g.elevM[g.elevM.length - 1] ?? 0, label).toBeLessThanOrEqual(x.climbM + 1);
        }
      }
    },
  );
});
