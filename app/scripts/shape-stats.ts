// Dev: how the detail map would draw the rides of real search results: along the route shapes,
// partly, or straight. Searches from a few cities on every day of the data folder and counts
// the rides the map draws (detail.ts mapRides), by mode.
// usage: node app/scripts/shape-stats.ts   (data: TRAIL_DATA_DIR or dist/data)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeShapes, legPath, searchHikes, type SearchParams } from '@trail-transit/shared';
import { mapRides } from '../src/ui/detail.ts';
import { dataDir, loadSearchContext, readManifest } from './node-data.ts';

const dir = dataDir();
const manifest = readManifest(dir);
if (!manifest?.shapes) throw new Error(`no data with shapes in ${dir}`);
const shapes = decodeShapes(
  new Uint8Array(gunzipSync(readFileSync(join(dir, manifest.shapes.path)))),
);

const ORIGINS = {
  'Tel Aviv': { lat: 32.0745, lon: 34.792 },
  Jerusalem: { lat: 31.7889, lon: 35.2033 },
  Haifa: { lat: 32.794, lon: 34.9896 },
  "Be'er Sheva": { lat: 31.2432, lon: 34.7983 },
};
type Count = { rides: number; shaped: number; partly: number; straight: number };
const byMode = new Map<string, Count>();
const mode = (t: number) =>
  t === 2 ? 'train' : t === 3 ? 'bus' : t === 0 ? 'light rail' : `type ${String(t)}`;
let pairs = { shaped: 0, straight: 0 };
for (const day of manifest.days) {
  const ctx = loadSearchContext(dir, manifest, day.date);
  const stopLat = ctx.meta.stops.map((s) => s.lat);
  const stopLon = ctx.meta.stops.map((s) => s.lon);
  const { tt } = ctx.index;
  for (const origin of Object.values(ORIGINS)) {
    const params: SearchParams = {
      date: day.date,
      origin,
      earliestDeparture: 7 * 60,
      maxTransportMinutes: 150,
      hikeMinutes: { min: 120, max: 300 },
    };
    const r = searchHikes(ctx, params);
    for (const hit of r.hits)
      for (const ride of mapRides(hit)) {
        const base = tt.patternStopStart[ride.pattern] ?? 0;
        const stops = tt.patternStops.subarray(base + ride.fromPos, base + ride.toPos + 1);
        if (stops[0] !== ride.from.stop || stops[stops.length - 1] !== ride.to.stop)
          throw new Error(`${day.date}: ride positions don't match its stops`);
        const p = legPath(shapes, stops, stopLat, stopLon);
        pairs = { shaped: pairs.shaped + p.shaped, straight: pairs.straight + p.straight };
        const c = byMode.get(mode(ride.routeType)) ?? {
          rides: 0,
          shaped: 0,
          partly: 0,
          straight: 0,
        };
        c.rides++;
        if (p.straight === 0) c.shaped++;
        else if (p.shaped > 0) c.partly++;
        else c.straight++;
        byMode.set(mode(ride.routeType), c);
      }
  }
}
console.log(
  `${String(manifest.days.length)} days × ${String(Object.keys(ORIGINS).length)} origins`,
);
for (const [m, c] of byMode)
  console.log(
    `${m}: ${String(c.rides)} rides drawn, ${String(c.shaped)} along shapes, ${String(c.partly)} partly, ${String(c.straight)} straight`,
  );
console.log(`stop pairs: ${String(pairs.shaped)} along shapes, ${String(pairs.straight)} straight`);
